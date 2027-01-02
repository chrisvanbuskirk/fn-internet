import AuthenticationServices
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

extension Collection {
    var icon: String {
        switch self {
        case .today: "sun.max"
        case .rss: "globe"
        case .youtube: "play.rectangle"
        case .podcast: "headphones"
        case .upNext: "text.line.first.and.arrowtriangle.forward"
        case .x: "bubble.left"
        case .bluesky: "cloud"
        case .mastodon: "person.2"
        case .saved: "bookmark"
        case .everything: "tray.full"
        }
    }

    static let libraryGroup: [Collection] = [.today, .saved, .everything]
    static let streamGroup: [Collection] = [.rss, .youtube, .podcast, .upNext]
    static let socialGroup: [Collection] = [.x, .bluesky, .mastodon]
}

private enum SidebarTarget: Hashable {
    case collection(Collection)
    case source(LibrarySource)
}

struct ReaderView: View {
    let library: LibraryModel
    @Bindable var preferences: AppPreferences
    @Bindable var player: PodcastPlayer
    @Bindable var agent: AgentChatModel
    @Environment(\.scenePhase) private var scene
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.webAuthenticationSession) private var webSession
    @Environment(\.openURL) private var openURL
    @State private var path: [LibraryItem] = []
    @State private var selectedItem: LibraryItem?
    @State private var sidebarTarget: SidebarTarget? = .collection(.today)
    @State private var localShowingSettings = false
    @State private var localShowingSaveURL = false
    @State private var localShowingAgent = false
    @State private var showingDirectory = false
    @State private var agentScopedItem: LibraryItem?
    private let externalShowingSettings: Binding<Bool>?
    private let externalShowingSaveURL: Binding<Bool>?
    private let externalShowingAgent: Binding<Bool>?
    @State private var showingScanner = false
    @State private var confirmMarkAllRead = false
    @State private var searchText = ""
    @State private var manualAddress = ""
    @State private var pairingLink = ""
    /// The notice being shown, kept so its words stay while the alert goes away.
    @State private var told: Notice?

    init(
        library: LibraryModel,
        preferences: AppPreferences? = nil,
        player: PodcastPlayer? = nil,
        agent: AgentChatModel? = nil,
        showingSettings: Binding<Bool>? = nil,
        showingSaveURL: Binding<Bool>? = nil,
        showingAgent: Binding<Bool>? = nil
    ) {
        self.library = library
        self.preferences = preferences ?? AppPreferences()
        self.player = player ?? PodcastPlayer()
        self.agent = agent ?? AgentChatModel()
        self.externalShowingSettings = showingSettings
        self.externalShowingSaveURL = showingSaveURL
        self.externalShowingAgent = showingAgent
    }

    private var showingSettingsBinding: Binding<Bool> {
        externalShowingSettings ?? $localShowingSettings
    }

    private var showingSaveURLBinding: Binding<Bool> {
        externalShowingSaveURL ?? $localShowingSaveURL
    }

    private var showingAgentBinding: Binding<Bool> {
        externalShowingAgent ?? $localShowingAgent
    }

    private var activeSource: LibrarySource? {
        guard let id = library.selectedSourceId else { return nil }
        return library.sources.first { $0.id == id }
    }

    private var streamTitle: String {
        activeSource?.name ?? library.collection.name
    }

    private var visibleItems: [LibraryItem] {
        var result = library.items
        if preferences.unreadOnly && library.collection != .saved && library.collection != .upNext {
            result = result.filter { $0.read != true }
        }
        // When offline and searching, filter cached items locally.
        let trimmed = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        if library.offline && !trimmed.isEmpty {
            let needle = trimmed.lowercased()
            result = result.filter {
                $0.title.lowercased().contains(needle)
                || ($0.summary?.lowercased().contains(needle) ?? false)
                || $0.sourceName.lowercased().contains(needle)
            }
        }
        return result
    }

    private var hasUnreadVisible: Bool {
        visibleItems.contains { $0.read == false }
    }

    private var sectionSources: [LibrarySource] {
        let active = library.sources.filter(\.enabled)
        switch library.collection {
        case .today, .saved, .everything, .upNext:
            return active.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        default:
            return active
                .filter { $0.connectorId == library.collection.rawValue }
                .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        }
    }

    private var groupedSources: [(folder: String, sources: [LibrarySource])] {
        let enabled = library.sources.filter(\.enabled)
        let byFolder = Dictionary(grouping: enabled) { source -> String in
            let folder = source.folder?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return folder.isEmpty ? "Sources" : folder
        }
        return byFolder.keys.sorted { lhs, rhs in
            if lhs == "Sources" { return false }
            if rhs == "Sources" { return true }
            return lhs.localizedCaseInsensitiveCompare(rhs) == .orderedAscending
        }.map { key in
            (folder: key, sources: (byFolder[key] ?? []).sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending })
        }
    }

    var body: some View {
        Group {
            if library.connected {
                if horizontalSizeClass == .regular {
                    splitReader
                } else {
                    compactReader
                }
            } else {
                NavigationStack {
                    connection
                        .navigationTitle("fn internet")
                        .toolbar {
                            ToolbarItem(placement: .topBarTrailing) {
                                Button("Settings", systemImage: "gearshape") { showingSettingsBinding.wrappedValue = true }
                            }
                        }
                }
            }
        }
        .sheet(isPresented: showingSettingsBinding) {
            SettingsView(library: library, preferences: preferences)
        }
        .sheet(isPresented: showingSaveURLBinding) {
            SaveURLSheet(library: library)
        }
        .sheet(isPresented: $showingDirectory) {
            DirectorySheet(library: library)
        }
        .sheet(isPresented: $player.showingNowPlaying) {
            NowPlayingSheet(library: library, player: player)
        }
        .sheet(isPresented: showingAgentBinding, onDismiss: { agentScopedItem = nil }) {
            AgentChatSheet(
                library: library,
                preferences: preferences,
                player: player,
                agent: agent,
                initialItem: agentScopedItem
            )
        }
        .safeAreaInset(edge: .bottom) {
            if library.connected && player.hasActiveEpisode {
                PodcastMiniPlayer(library: library, player: player)
            }
        }
        #if !targetEnvironment(macCatalyst)
        .fullScreenCover(isPresented: $showingScanner) {
            QRScannerView { invite in
                showingScanner = false
                Task { await library.connectWithQR(invite) }
            }
        }
        #endif
        .alert(Text(verbatim: told?.title ?? ""), isPresented: Binding(get: { library.notice != nil }, set: { if !$0 { library.notice = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(verbatim: told?.message ?? "")
        }
        .onChange(of: library.notice, initial: true) { _, notice in if let notice { told = notice } }
        .task {
            await library.restore()
            if library.connected && library.usesPersistentCache {
                await library.loadSources()
            }
        }
        .task(id: scene == .active && library.ready && !library.connected) {
            if scene == .active && library.ready && !library.connected { await library.search() }
        }
        .onChange(of: scene) { _, phase in
            if phase == .active && library.connected && !library.busy {
                library.reloadSharedGrantIfNewer()
                Task {
                    await library.flushPendingChanges()
                    await library.syncChanges()
                    await library.readTodayAgain()
                }
            }
        }
        .onChange(of: library.connected) { _, connected in
            if connected && library.usesPersistentCache {
                Task { await library.loadSources() }
            } else if !connected {
                player.stop()
                agent.reset()
                path = []
                selectedItem = nil
                searchText = ""
            }
        }
        .onChange(of: searchText) { _, next in
            let trimmed = next.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty && !library.activeQuery.isEmpty {
                Task { await library.read(library.collection, sourceId: library.selectedSourceId, query: "") }
            }
        }
    }

    /// Adaptive 3-column split view for iPad and Mac Catalyst.
    private var splitReader: some View {
        NavigationSplitView {
            List(selection: Binding<SidebarTarget?>(
                get: { sidebarTarget },
                set: { next in
                    guard let next else { return }
                    sidebarTarget = next
                    selectedItem = nil
                    searchText = ""
                    switch next {
                    case .collection(let col):
                        Task { await library.read(col, sourceId: nil, query: "") }
                    case .source(let src):
                        let col = Collection(rawValue: src.connectorId) ?? .everything
                        Task { await library.read(col, sourceId: src.id, query: "") }
                    }
                }
            )) {
                Section("Agent") {
                    Button {
                        agentScopedItem = nil
                        showingAgentBinding.wrappedValue = true
                    } label: {
                        Label("Ask Agent", systemImage: "sparkles")
                    }
                    .buttonStyle(.plain)
                }
                Section("Library") {
                    ForEach(Collection.libraryGroup) { col in
                        Label(col.name, systemImage: col.icon).tag(SidebarTarget.collection(col))
                    }
                }
                Section("Streams") {
                    ForEach(Collection.streamGroup) { col in
                        Label(col.name, systemImage: col.icon).tag(SidebarTarget.collection(col))
                    }
                }
                Section("Social") {
                    ForEach(Collection.socialGroup) { col in
                        Label(col.name, systemImage: col.icon).tag(SidebarTarget.collection(col))
                    }
                }
                if !groupedSources.isEmpty {
                    ForEach(groupedSources, id: \.folder) { group in
                        Section(group.folder) {
                            ForEach(group.sources) { source in
                                HStack(spacing: 8) {
                                    AvatarImageView(
                                        library: library,
                                        path: sourceAvatarPath(source),
                                        fallbackName: source.name,
                                        size: 20
                                    )
                                    Text(verbatim: source.name).lineLimit(1)
                                    Spacer(minLength: 4)
                                    if source.unread > 0 {
                                        Text("\(source.unread)")
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                .tag(SidebarTarget.source(source))
                            }
                        }
                    }
                }
                Section {
                    HStack(spacing: 8) {
                        Circle()
                            .fill(library.offline ? Color.orange : Color.green)
                            .frame(width: 8, height: 8)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: library.serverName ?? "Library")
                                .font(.footnote.weight(.medium))
                            Text(library.offline ? "Offline cache" : "Connected")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .listStyle(.sidebar)
            .navigationTitle("fn internet")
            .toolbar {
                if library.canChange {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Add sources", systemImage: "plus.circle") { showingDirectory = true }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Save link", systemImage: "bookmark.circle") { showingSaveURLBinding.wrappedValue = true }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { showingSettingsBinding.wrappedValue = true }
                }
            }
        } content: {
            streamList(forSplit: true)
                .navigationTitle(streamTitle)
                .searchable(text: $searchText, prompt: "Search \(streamTitle)")
                .onSubmit(of: .search) { runSearch() }
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button("Ask Agent", systemImage: "sparkles") {
                            agentScopedItem = nil
                            showingAgentBinding.wrappedValue = true
                        }
                        unreadFilterButton
                        if library.canChange && hasUnreadVisible {
                            Button("Mark all read", systemImage: "checkmark.circle") {
                                confirmMarkAllRead = true
                            }
                            .disabled(library.busy)
                        }
                        Button("Refresh", systemImage: "arrow.clockwise") {
                            Task {
                                await library.read(library.collection, sourceId: library.selectedSourceId, query: searchText)
                                await library.syncChanges()
                                if library.usesPersistentCache { await library.loadSources() }
                            }
                        }
                        .disabled(library.busy)
                    }
                }
                .confirmationDialog("Mark all visible items in \(streamTitle) as read?", isPresented: $confirmMarkAllRead) {
                    Button("Mark all read") { Task { await library.markVisibleRead() } }
                }
        } detail: {
            if let item = selectedItem {
                ItemView(library: library, item: item, preferences: preferences, player: player, onAskAgent: {
                    agentScopedItem = $0
                    showingAgentBinding.wrappedValue = true
                })
                    .id(item.id)
            } else {
                ContentUnavailableView(
                    "Select an item",
                    systemImage: library.collection.icon,
                    description: Text("Choose an article, video, or episode from \(streamTitle).")
                )
            }
        }
    }

    /// Compact NavigationStack layout for iPhone.
    private var compactReader: some View {
        NavigationStack(path: $path) {
            streamList(forSplit: false)
                .navigationTitle(streamTitle)
                .searchable(text: $searchText, prompt: "Search \(streamTitle)")
                .onSubmit(of: .search) { runSearch() }
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Menu {
                            Section("Agent") {
                    Button {
                        agentScopedItem = nil
                        showingAgentBinding.wrappedValue = true
                    } label: {
                        Label("Ask Agent", systemImage: "sparkles")
                    }
                    .buttonStyle(.plain)
                }
                Section("Library") {
                                ForEach(Collection.libraryGroup) { collectionButton($0) }
                            }
                            Section("Streams") {
                                ForEach(Collection.streamGroup) { collectionButton($0) }
                            }
                            Section("Social") {
                                ForEach(Collection.socialGroup) { collectionButton($0) }
                            }
                            if !sectionSources.isEmpty {
                                Section("Filter by source") {
                                    if library.selectedSourceId != nil {
                                        Button {
                                            Task { await library.read(library.collection, sourceId: nil, query: searchText) }
                                        } label: {
                                            Label("All in \(library.collection.name)", systemImage: "line.3.horizontal")
                                        }
                                    }
                                    ForEach(sectionSources.prefix(30)) { source in
                                        Button {
                                            Task { await library.read(library.collection, sourceId: source.id, query: searchText) }
                                        } label: {
                                            if library.selectedSourceId == source.id {
                                                Label(source.name, systemImage: "checkmark")
                                            } else {
                                                Text(verbatim: source.unread > 0 ? "\(source.name) (\(source.unread))" : source.name)
                                            }
                                        }
                                    }
                                }
                            }
                        } label: {
                            Label("Library", systemImage: "books.vertical").labelStyle(.titleAndIcon)
                        }
                        .disabled(library.busy)
                    }
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button("Ask Agent", systemImage: "sparkles") {
                            agentScopedItem = nil
                            showingAgentBinding.wrappedValue = true
                        }
                        unreadFilterButton
                        Menu("More", systemImage: "ellipsis.circle") {
                            if library.canChange {
                                Button("Add & manage sources…", systemImage: "plus.circle") {
                                    showingDirectory = true
                                }
                                Button("Save web link…", systemImage: "bookmark") {
                                    showingSaveURLBinding.wrappedValue = true
                                }
                            }
                            if library.canChange && hasUnreadVisible {
                                Button("Mark all read", systemImage: "checkmark.circle") {
                                    confirmMarkAllRead = true
                                }
                            }
                            Button("Settings", systemImage: "gearshape") {
                                showingSettingsBinding.wrappedValue = true
                            }
                        }
                    }
                }
                .confirmationDialog("Mark all visible items in \(streamTitle) as read?", isPresented: $confirmMarkAllRead) {
                    Button("Mark all read") { Task { await library.markVisibleRead() } }
                }
                .navigationDestination(for: LibraryItem.self) {
                    ItemView(library: library, item: $0, preferences: preferences, player: player, onAskAgent: {
                        agentScopedItem = $0
                        showingAgentBinding.wrappedValue = true
                    })
                }
        }
    }

    private func runSearch() {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { await library.read(library.collection, sourceId: library.selectedSourceId, query: q) }
    }

    private func sourceAvatarPath(_ source: LibrarySource) -> String? {
        guard source.avatarUrl != nil || source.imageUrl != nil,
              let encoded = LibraryAPI.encodedSegment(source.id) else { return nil }
        return "/api/v1/sources/\(encoded)/avatar"
    }

    @ViewBuilder
    private func collectionButton(_ collection: Collection) -> some View {
        Button {
            searchText = ""
            sidebarTarget = .collection(collection)
            Task { await library.read(collection, sourceId: nil, query: "") }
        } label: {
            if collection == library.collection && library.selectedSourceId == nil {
                Label(collection.name, systemImage: "checkmark")
            } else {
                Label(collection.name, systemImage: collection.icon)
            }
        }
    }

    private var unreadFilterButton: some View {
        Button {
            preferences.unreadOnly.toggle()
        } label: {
            Image(systemName: preferences.unreadOnly ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
        .accessibilityLabel(preferences.unreadOnly ? "Showing unread only" : "Filter unread")
        .disabled(library.collection == .saved || library.collection == .upNext)
    }

    @ViewBuilder
    private func streamList(forSplit: Bool) -> some View {
        Group {
            if forSplit {
                List(selection: $selectedItem) {
                    streamListRows(forSplit: true)
                }
            } else {
                List {
                    streamListRows(forSplit: false)
                }
            }
        }
        .refreshable {
            await library.read(library.collection, sourceId: library.selectedSourceId, query: searchText)
            await library.syncChanges()
            if library.usesPersistentCache { await library.loadSources() }
        }
    }

    @ViewBuilder
    private func streamListRows(forSplit: Bool) -> some View {
        if library.offline {
            Section {
                HStack(spacing: 8) {
                    Image(systemName: "wifi.slash").foregroundStyle(.orange)
                    Text("Offline — showing cached library.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Retry") { Task { await library.retry() } }
                        .font(.footnote)
                        .disabled(library.busy)
                }
            }
        }
        if let source = activeSource, !forSplit {
            Section {
                HStack {
                    Text(verbatim: "Filtered to \(source.name)")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Clear") {
                        Task { await library.read(library.collection, sourceId: nil, query: searchText) }
                    }
                    .font(.footnote)
                }
            }
        }
        if let message = library.message {
            Section {
                Text(message)
                Button("Try again") { Task { await library.retry() } }.disabled(library.busy)
            }
        }
        if visibleItems.isEmpty && library.message == nil {
            if library.busy {
                ProgressView("Loading library…")
            } else if !library.activeQuery.isEmpty {
                ContentUnavailableView.search(text: library.activeQuery)
            } else if preferences.unreadOnly && !library.items.isEmpty {
                ContentUnavailableView("All caught up", systemImage: "checkmark.circle")
                Button("Show read items") { preferences.unreadOnly = false }
            } else {
                ContentUnavailableView("No items in \(streamTitle)", systemImage: "tray")
                if library.collection != .everything {
                    Button("Browse everything") { Task { await library.read(.everything) } }
                }
            }
        }
        ForEach(visibleItems) { item in
            if forSplit {
                rowContent(for: item).tag(item)
            } else {
                NavigationLink(value: item) { rowContent(for: item) }
            }
        }
        if library.canLoadMore {
            Button("Load more") { Task { await library.read(library.collection, more: true) } }
                .disabled(library.busy)
        }
    }

    @ViewBuilder
    private func rowContent(for item: LibraryItem) -> some View {
        Group {
            if item.isSocialPost {
                SocialPostRow(library: library, item: item)
            } else if item.isYouTubeVideo {
                YouTubeVideoRow(library: library, item: item)
            } else if item.isPodcastEpisode || library.collection == .podcast || library.collection == .upNext {
                PodcastEpisodeRow(library: library, player: player, item: item)
            } else {
                editorialRow(item)
            }
        }
        .accessibilityValue(item.read == true ? "Read" : "")
        .swipeActions(edge: .leading) {
            if library.canChange, let read = item.read {
                Button(read ? "Mark unread" : "Mark read", systemImage: read ? "circle" : "checkmark.circle") {
                    Task { await library.change(item, .read(!read)) }
                }.tint(.blue)
            }
        }
        .swipeActions(edge: .trailing) {
            if library.canChange, let saved = item.saved, !(saved && library.unsaveOnMac.contains(item.id)) {
                Button(saved ? "Unsave" : "Save", systemImage: saved ? "bookmark.slash" : "bookmark") {
                    Task { await library.change(item, .saved(!saved)) }
                }.tint(.orange)
            }
        }
        .contextMenu {
            if item.isPodcastEpisode || library.collection == .podcast || library.collection == .upNext {
                Button {
                    Task { await player.play(item: item) }
                } label: {
                    Label(player.currentItem?.id == item.id && player.isPlaying ? "Pause episode" : "Play episode",
                          systemImage: player.currentItem?.id == item.id && player.isPlaying ? "pause.fill" : "play.fill")
                }
            }
            if library.canChange, let read = item.read {
                Button {
                    Task { await library.change(item, .read(!read)) }
                } label: {
                    Label(read ? "Mark unread" : "Mark read", systemImage: read ? "circle" : "checkmark.circle")
                }
            }
            if library.canChange, let saved = item.saved, !(saved && library.unsaveOnMac.contains(item.id)) {
                Button {
                    Task { await library.change(item, .saved(!saved)) }
                } label: {
                    Label(saved ? "Unsave" : "Save", systemImage: saved ? "bookmark.slash" : "bookmark")
                }
            }
            Button {
                agentScopedItem = item
                showingAgentBinding.wrappedValue = true
            } label: {
                Label("Ask Agent about this", systemImage: "sparkles")
            }
            if let original = item.original {
                Divider()
                Button {
                    UIPasteboard.general.url = original
                } label: {
                    Label("Copy link", systemImage: "doc.on.doc")
                }
                Button {
                    openURL(original)
                } label: {
                    Label("Open in browser", systemImage: "safari")
                }
            }
        }
    }

    private func editorialRow(_ item: LibraryItem) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    if item.read == false {
                        Circle().fill(Color.accentColor).frame(width: 7, height: 7)
                    }
                    Text(verbatim: item.sourceName)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if let date = item.displayDate {
                        Text("·").font(.caption).foregroundStyle(.tertiary)
                        Text(date, style: .relative)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    if item.saved == true {
                        Image(systemName: "bookmark.fill")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                            .accessibilityLabel("Saved")
                    }
                }
                Text(verbatim: item.title)
                    .font(.headline)
                    .foregroundStyle(item.read == true ? .secondary : .primary)
                    .lineLimit(3)
                if let summary = item.summary, !summary.isEmpty {
                    Text(verbatim: summary)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if item.imageUrl != nil, let encoded = LibraryAPI.encodedSegment(item.id) {
                LibraryImageView(library: library, path: "/api/v1/items/\(encoded)/image", contentMode: .fill, cornerRadius: 8)
                    .frame(width: 72, height: 72)
                    .clipped()
            }
        }
        .padding(.vertical, 4)
    }

    /// The system sign-in browser, with nothing kept from one sign-in to the next.
    private func signInBrowser(_ url: URL) async throws -> URL {
        do {
            return try await webSession.authenticate(using: url, callback: .customScheme("fninternet"), preferredBrowserSession: .ephemeral, additionalHeaderFields: [:])
        } catch { throw ReaderError.declined }
    }

    private var connection: some View {
        List {
            if let message = library.message {
                Section {
                    Text(message)
                    if !library.ready { Button("Try again") { Task { await library.restore() } } }
                }
            }
            Section {
                if library.busy {
                    ProgressView("Waiting for sign-in…")
                } else if library.servers.isEmpty {
                    if library.tunnel {
                        #if targetEnvironment(macCatalyst)
                        if library.waitedForServer {
                            Label("No other libraries found on your tailnet yet", systemImage: "desktopcomputer")
                        } else {
                            HStack { ProgressView(); Text("Looking for your library Mac…") }
                        }
                        Text("Another Mac running fn internet with tailnet sharing on appears here automatically. If you’re on the same Mac as your library, use Quick pairing or Enter address manually below.")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                        #else
                        if library.waitedForServer { Label("No libraries found yet", systemImage: "desktopcomputer") }
                        else { HStack { ProgressView(); Text("Looking for your Mac…") } }
                        Text("Keep your library computer awake with tailnet sharing on in fn internet.").foregroundStyle(.secondary)
                        #endif
                    } else {
                        Label("Connect Tailscale on this device.", systemImage: "network")
                    }
                }
                ForEach(library.servers) { server in
                    Button {
                        Task { await library.connect(server, browser: signInBrowser) }
                    } label: {
                        HStack {
                            VStack(alignment: .leading) {
                                Text(verbatim: server.name).font(.headline)
                                Text(verbatim: server.id).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text("Connect")
                        }
                    }
                    .accessibilityLabel("Connect to \(server.name)")
                    .disabled(library.busy)
                }
            } header: {
                Text("Connect to your library")
            } footer: {
                #if targetEnvironment(macCatalyst)
                Text("Selecting a discovered library never connects automatically—you’ll still approve a 4-letter check code on your library Mac.")
                #else
                Text("Scan a QR code in Settings → Remote access on your Mac to connect immediately, or tap a discovered library and approve in the Mac menu bar.")
                #endif
            }
            #if targetEnvironment(macCatalyst)
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text("1. Open fn internet on your library Mac → Settings → Remote access → Pair with QR.")
                    Text("2. Click Copy link (Universal Clipboard carries it between your Macs).")
                    Text("3. Paste it below and click Connect with pairing link.")
                }
                .font(.callout)
                .foregroundStyle(.secondary)
                .padding(.vertical, 2)
                HStack(spacing: 10) {
                    TextField("fninternet://pair?origin=…", text: $pairingLink)
                        .autocorrectionDisabled()
                        .submitLabel(.go)
                        .onSubmit { claimPastedLink() }
                        .disabled(library.busy || !library.ready)
                    Button {
                        if let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                            pairingLink = text
                        }
                    } label: {
                        Label("Paste", systemImage: "doc.on.clipboard")
                    }
                    .disabled(library.busy || !library.ready)
                }
                Button("Connect with pairing link") { claimPastedLink() }
                    .disabled(library.busy || !library.ready || pairingLink.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } header: {
                Text("Quick pairing")
            } footer: {
                Text("Fastest when pairing a Mac—no browser check code required because the one-time link was created on your library Mac.")
            }
            #else
            Section {
                Button {
                    showingScanner = true
                } label: {
                    Label("Scan QR code", systemImage: "qrcode.viewfinder")
                }
                .disabled(library.busy || !library.ready)
            } header: {
                Text("Quick pairing")
            }
            #endif
            Section {
                TextField("https://your-mac.tailnet.ts.net:8444", text: $manualAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .submitLabel(.go)
                    .onSubmit {
                        let address = manualAddress
                        Task { await library.connectManual(address, browser: signInBrowser) }
                    }
                    .disabled(library.busy || !library.ready)
                Button("Connect to address") {
                    let address = manualAddress
                    Task { await library.connectManual(address, browser: signInBrowser) }
                }
                .disabled(library.busy || !library.ready || manualAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } header: {
                Text("Enter address manually")
            } footer: {
                #if targetEnvironment(macCatalyst)
                Text("Enter the Tailscale Serve address shown in Settings → Remote access. Sign-in opens a browser window with a 4-letter check code to approve on your library Mac.")
                #else
                Text("Use this if your library computer wasn’t found automatically on your tailnet.")
                #endif
            }
        }
    }

    private func claimPastedLink() {
        guard let invite = PairInvite(string: pairingLink) else {
            library.message = "Paste a pairing link starting with fninternet://pair?…"
            return
        }
        pairingLink = ""
        Task { await library.connectWithQR(invite) }
    }
}

/// One item. The library's text for it, when it has any, replaces the summary once it arrives. That text is strangers'
/// words, so each paragraph is shown exactly as written and nothing in it is ever markup.
struct ItemView: View {
    let library: LibraryModel
    @Bindable var preferences: AppPreferences
    let player: PodcastPlayer
    let onAskAgent: ((LibraryItem) -> Void)?
    @State private var item: LibraryItem
    @State private var text: ItemText?
    @State private var showingTypography = false
    @Environment(\.dismiss) private var dismiss

    init(
        library: LibraryModel,
        item: LibraryItem,
        preferences: AppPreferences? = nil,
        player: PodcastPlayer? = nil,
        onAskAgent: ((LibraryItem) -> Void)? = nil
    ) {
        self.library = library
        self.preferences = preferences ?? AppPreferences()
        self.player = player ?? PodcastPlayer()
        self.onAskAgent = onAskAgent
        _item = State(initialValue: item)
    }

    private var isPodcast: Bool {
        item.isPodcastEpisode || library.collection == .upNext || library.collection == .podcast
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if item.isSocialPost {
                    SocialPostRow(library: library, item: item, expanded: true)
                    if let original = item.original {
                        Link(destination: original) { Label("Open original post", systemImage: "safari") }
                            .font(.subheadline)
                    }
                    SocialThreadSection(library: library, item: item)
                } else if item.isYouTubeVideo, let video = item.youtubeVideo {
                    YouTubeDetailView(library: library, item: item, video: video, preferences: preferences) {
                        guard library.canChange else { return }
                        Task { await change(.read(true)) }
                    }
                } else if isPodcast {
                    PodcastDetailView(library: library, player: player, item: item, preferences: preferences)
                } else {
                    if item.imageUrl != nil, let encoded = LibraryAPI.encodedSegment(item.id) {
                        LibraryImageView(library: library, path: "/api/v1/items/\(encoded)/image", contentMode: .fill, cornerRadius: 12)
                            .frame(maxWidth: .infinity)
                            .frame(maxHeight: 260)
                            .clipped()
                    }
                    HStack(spacing: 8) {
                        Text(verbatim: item.sourceName).font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                        if let date = item.displayDate {
                            Text("·").foregroundStyle(.tertiary)
                            Text(date, style: .date).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    Text(verbatim: item.title).font(.title).bold().accessibilityAddTraits(.isHeader)
                    if let author = item.author, !author.isEmpty {
                        Text(verbatim: author).font(.subheadline).foregroundStyle(.secondary)
                    }
                    if let text {
                        ForEach(Array(text.paragraphs.enumerated()), id: \.offset) {
                            Text(verbatim: $0.element)
                                .font(preferences.bodyFont)
                                .lineSpacing(preferences.textSize.lineSpacing)
                                .textSelection(.enabled)
                        }
                        Text(verbatim: text.note(for: item)).font(.footnote).foregroundStyle(.secondary)
                    } else if let summary = item.summary, !summary.isEmpty {
                        Text(verbatim: summary)
                            .font(preferences.bodyFont)
                            .lineSpacing(preferences.textSize.lineSpacing)
                            .textSelection(.enabled)
                    }
                    if let original = item.original {
                        Link(destination: original) { Label("Open original", systemImage: "safari") }
                    }
                }
            }
            .frame(maxWidth: 720, alignment: .leading)
            .padding()
            .frame(maxWidth: .infinity)
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if let onAskAgent {
                    Button("Ask about this", systemImage: "sparkles") {
                        onAskAgent(item)
                    }
                }
                if !item.isSocialPost {
                    Button("Reading appearance", systemImage: "textformat.size") {
                        showingTypography.toggle()
                    }
                    .popover(isPresented: $showingTypography) {
                        VStack(alignment: .leading, spacing: 14) {
                            Text("Appearance").font(.headline)
                            Picker("Size", selection: $preferences.textSize) {
                                ForEach(ReaderTextSize.allCases) { Text($0.label).tag($0) }
                            }
                            .pickerStyle(.segmented)
                            Picker("Font", selection: $preferences.fontStyle) {
                                ForEach(ReaderFontStyle.allCases) { Text($0.label).tag($0) }
                            }
                            .pickerStyle(.segmented)
                        }
                        .padding()
                        .frame(minWidth: 280)
                        .presentationCompactAdaptation(.popover)
                    }
                }
                if library.canChange, let read = item.read, let saved = item.saved {
                    Button(read ? "Mark unread" : "Mark read", systemImage: read ? "checkmark.circle.fill" : "checkmark.circle") {
                        Task { await change(.read(!read)) }
                    }.disabled(library.changing.contains(item.id))
                    // Still shown as saved once the Mac has said only it can unsave this, and no longer offered.
                    Button(saved ? "Unsave" : "Save", systemImage: saved ? "bookmark.fill" : "bookmark") {
                        Task { await change(.saved(!saved)) }
                    }.disabled(library.changing.contains(item.id) || (saved && library.unsaveOnMac.contains(item.id)))
                }
            }
        }
        .task(id: item.id) {
            if !item.isSocialPost && !item.isYouTubeVideo && !isPodcast {
                text = await library.text(for: item)
            }
        }
    }

    private func change(_ change: ItemChange) async {
        if let updated = await library.change(item, change) { item = updated }
        // Only an item the library no longer has closes. Any other failure leaves the article open.
        else if library.gone.contains(item.id) { dismiss() }
    }
}
