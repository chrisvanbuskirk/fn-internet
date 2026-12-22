import AuthenticationServices
import SwiftUI

struct AgentChatSheet: View {
    let library: LibraryModel
    let preferences: AppPreferences
    let player: PodcastPlayer
    @Bindable var agent: AgentChatModel
    var initialItem: LibraryItem? = nil

    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var webSession
    @State private var draft = ""
    @State private var scopedItem: LibraryItem?
    @State private var showingChatList = false
    @State private var openedCitationItem: LibraryItem?
    @State private var citationError: String?

    var body: some View {
        NavigationStack {
            Group {
                if !library.canUseAgent {
                    permissionGate
                } else {
                    conversationBody
                }
            }
            .navigationTitle(agent.activeChat?.title ?? "Ask Agent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                if library.canUseAgent {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if library.canApproveAgent || ((agent.status?.readyRuntimes.count ?? 0) > 1 && agent.activeChat == nil) {
                            modelMenu
                        }
                        Button("Chats", systemImage: "bubble.left.and.bubble.right") {
                            showingChatList = true
                        }
                        Button("New chat", systemImage: "square.and.pencil") {
                            agent.startNewChat()
                            scopedItem = nil
                        }
                        .disabled(agent.isStreaming)
                    }
                }
            }
            .sheet(isPresented: $showingChatList) {
                AgentChatsListSheet(library: library, agent: agent)
            }
            .navigationDestination(item: $openedCitationItem) { item in
                ItemView(library: library, item: item, preferences: preferences, player: player)
            }
            .alert("Could not open citation", isPresented: Binding(get: { citationError != nil }, set: { if !$0 { citationError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(citationError ?? "")
            }
        }
        .task {
            if let initialItem, scopedItem == nil {
                scopedItem = initialItem
                agent.startNewChat()
            }
            await agent.bootstrap()
        }
        #if targetEnvironment(macCatalyst)
        .frame(minWidth: 560, minHeight: 640)
        #endif
    }

    private var permissionGate: some View {
        VStack(spacing: 18) {
            ContentUnavailableView(
                "Agent access not enabled",
                systemImage: "sparkles",
                description: Text("Turn on Chat with the agent for this device in Settings → Other devices on your Mac, then tap Refresh permissions, or sign in again to request access.")
            )
            VStack(spacing: 10) {
                Button {
                    Task {
                        await library.refreshPermissions()
                        if library.canUseAgent { await agent.bootstrap() }
                    }
                } label: {
                    Label("Refresh permissions", systemImage: "arrow.clockwise")
                        .frame(maxWidth: 260)
                }
                .buttonStyle(.borderedProminent)
                .disabled(library.busy)

                Button {
                    Task {
                        await library.requestMorePermissions(browser: signInBrowser)
                        if library.canUseAgent { await agent.bootstrap() }
                    }
                } label: {
                    Label("Sign in again for Agent", systemImage: "person.badge.key")
                        .frame(maxWidth: 260)
                }
                .buttonStyle(.bordered)
                .disabled(library.busy)
            }
            .padding(.bottom, 24)
        }
        .padding()
    }

    private var conversationBody: some View {
        VStack(spacing: 0) {
            if let status = agent.status, !status.available || status.readyRuntimes.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text("No signed-in agent CLI is ready on your Mac right now.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                .padding(.horizontal)
                .padding(.vertical, 8)
                .background(Color.orange.opacity(0.1))
            }

            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        if agent.isLoadingMessages {
                            ProgressView("Loading chat…")
                                .frame(maxWidth: .infinity)
                                .padding(.top, 40)
                        } else if agent.messages.isEmpty {
                            emptyChatPrompt
                        } else {
                            ForEach(agent.messages) { msg in
                                AgentMessageBubble(
                                    library: library,
                                    preferences: preferences,
                                    agent: agent,
                                    message: msg,
                                    onOpenCitation: { citation in
                                        Task { await openCitation(citation) }
                                    }
                                )
                                .id(msg.id)
                            }
                        }

                        if !agent.suggestedReplies.isEmpty && !agent.isStreaming {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 8) {
                                    ForEach(agent.suggestedReplies, id: \.self) { reply in
                                        Button(reply) {
                                            Task { await agent.send(question: reply, suggested: true) }
                                        }
                                        .buttonStyle(.bordered)
                                        .controlSize(.small)
                                    }
                                }
                            }
                            .padding(.top, 4)
                        }

                        if let err = agent.errorMessage {
                            Text(err)
                                .font(.footnote)
                                .foregroundStyle(.red)
                                .padding(.top, 4)
                        }

                        Color.clear.frame(height: 4).id("bottom-anchor")
                    }
                    .frame(maxWidth: 740, alignment: .leading)
                    .padding()
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: agent.messages.count) { _, _ in
                    withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                }
            }

            Divider()
            composer
        }
    }

    private var emptyChatPrompt: some View {
        VStack(alignment: .leading, spacing: 14) {
            ContentUnavailableView(
                scopedItem != nil ? "Ask about this item" : "Ask your library",
                systemImage: "sparkles",
                description: Text(scopedItem?.title ?? "Search articles, podcasts, YouTube transcripts, and notes on your Mac.")
            )
            if scopedItem == nil {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Try asking")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    ForEach([
                        "What are the most interesting stories in Today?",
                        "Summarize my latest podcast episodes",
                        "What did people post about AI this week?"
                    ], id: \.self) { prompt in
                        Button {
                            Task { await sendDraft(prompt) }
                        } label: {
                            HStack {
                                Text(prompt).font(.subheadline)
                                Spacer()
                                Image(systemName: "arrow.up.right").font(.caption)
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 9)
                            .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .padding(.top, 20)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let item = scopedItem {
                HStack(spacing: 6) {
                    Image(systemName: item.isPodcastEpisode ? "headphones" : item.isYouTubeVideo ? "play.rectangle" : "doc.text")
                        .font(.caption2)
                        .foregroundStyle(Color.accentColor)
                    Text(verbatim: "About: \(item.title)")
                        .font(.caption)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Button {
                        scopedItem = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Color.accentColor.opacity(0.1), in: Capsule())
            }

            HStack(alignment: .bottom, spacing: 10) {
                TextField("Ask your library…", text: $draft, axis: .vertical)
                    .lineLimit(1...5)
                    .textFieldStyle(.plain)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 18))
                    .onSubmit {
                        #if targetEnvironment(macCatalyst)
                        Task { await sendCurrentDraft() }
                        #endif
                    }
                    .disabled(agent.isStreaming)

                if agent.isStreaming {
                    Button {
                        Task { await agent.stop() }
                    } label: {
                        Image(systemName: "stop.circle.fill")
                            .font(.system(size: 32))
                            .foregroundStyle(.red)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop response")
                } else {
                    Button {
                        Task { await sendCurrentDraft() }
                    } label: {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 32))
                            .foregroundStyle(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? Color.secondary.opacity(0.4) : Color.accentColor)
                    }
                    .buttonStyle(.plain)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel("Send message")
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private var modelMenu: some View {
        Menu {
            if let ready = agent.status?.readyRuntimes, ready.count > 1, agent.activeChat == nil {
                Section("Agent runtime") {
                    ForEach(ready) { rt in
                        Button {
                            agent.selectedRuntime = rt.id
                            agent.selectedModel = nil
                            Task { await agent.loadModels(runtime: rt.id) }
                        } label: {
                            if agent.selectedRuntime == rt.id {
                                Label(rt.name, systemImage: "checkmark")
                            } else {
                                Text(rt.name)
                            }
                        }
                    }
                }
            }
            if library.canApproveAgent {
                Section("Model") {
                    Button {
                        agent.selectedModel = nil
                    } label: {
                        if agent.selectedModel == nil {
                            Label("Default", systemImage: "checkmark")
                        } else {
                            Text("Default")
                        }
                    }
                    ForEach(agent.models) { model in
                        Button {
                            agent.selectedModel = model.id
                        } label: {
                            let label = model.isDefault ? "\(model.name) (default)" : model.name
                            if agent.selectedModel == model.id {
                                Label(label, systemImage: "checkmark")
                            } else {
                                Text(label)
                            }
                        }
                    }
                }
            }
        } label: {
            Image(systemName: "cpu")
        }
        .accessibilityLabel("Choose model")
    }

    private func sendCurrentDraft() async {
        let text = draft
        draft = ""
        await sendDraft(text)
    }

    private func sendDraft(_ text: String) async {
        let scope: AgentRequestScope? = scopedItem.map { .item($0.id) }
        await agent.send(question: text, scope: scope)
    }

    private func openCitation(_ citation: AgentCitation) async {
        if let seconds = citation.seconds {
            let item: LibraryItem
            if let fetched = try? await library.fetchItem(id: citation.id) {
                item = fetched
            } else {
                item = LibraryItem(
                    id: citation.id,
                    title: citation.title,
                    sourceName: citation.sourceName,
                    summary: nil,
                    author: nil,
                    publishedAt: nil,
                    url: citation.url,
                    connectorId: "podcast"
                )
            }
            await player.play(item: item, startAt: seconds)
            dismiss()
            player.showingNowPlaying = true
        } else {
            do {
                let fetched = try await library.fetchItem(id: citation.id)
                openedCitationItem = fetched
            } catch {
                citationError = (error as? ReaderError)?.errorDescription ?? "That cited item is no longer in your library."
            }
        }
    }

    private func signInBrowser(_ url: URL) async throws -> URL {
        do {
            return try await webSession.authenticate(using: url, callback: .customScheme("fninternet"), preferredBrowserSession: .ephemeral, additionalHeaderFields: [:])
        } catch { throw ReaderError.declined }
    }
}

private struct AgentMessageBubble: View {
    let library: LibraryModel
    let preferences: AppPreferences
    let agent: AgentChatModel
    let message: AgentMessage
    let onOpenCitation: (AgentCitation) -> Void
    @State private var copied = false

    var body: some View {
        if message.role == "user" {
            HStack {
                Spacer(minLength: 44)
                Text(verbatim: message.text)
                    .font(.body)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.accentColor.opacity(0.16), in: RoundedRectangle(cornerRadius: 16))
            }
        } else {
            VStack(alignment: .leading, spacing: 10) {
                if !message.text.isEmpty {
                    AnswerMarkdownView(
                        text: message.text,
                        citations: message.citations,
                        complete: message.complete,
                        preferences: preferences,
                        onOpenCitation: onOpenCitation
                    )
                }

                if !message.complete {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(CitationParser.workingLabel(for: agent.activeTool) + "…")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if let error = message.error, !error.isEmpty {
                    Text(verbatim: error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }

                if !message.citations.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(message.citations) { citation in
                                Button {
                                    onOpenCitation(citation)
                                } label: {
                                    HStack(spacing: 5) {
                                        Image(systemName: citation.seconds != nil ? "headphones" : "doc.text")
                                            .font(.caption2)
                                        Text(verbatim: citationLabel(citation))
                                            .font(.caption.weight(.medium))
                                            .lineLimit(1)
                                    }
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(Color.accentColor.opacity(0.12), in: Capsule())
                                    .foregroundStyle(Color.accentColor)
                                }
                                .buttonStyle(.plain)
                                .disabled(citation.available == false)
                            }
                        }
                    }
                }

                if !message.feeds.isEmpty {
                    SearchFeedsSection(
                        library: library,
                        chatId: message.chatId,
                        messageId: message.id,
                        feeds: message.feeds
                    )
                }

                if !message.shows.isEmpty {
                    SuggestedShowsSection(
                        library: library,
                        shows: message.shows
                    )
                }

                if !message.undos.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(message.undos) { action in
                            HStack(spacing: 8) {
                                Image(systemName: action.undone ? "arrow.uturn.backward.circle.fill" : "checkmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(action.undone ? Color.secondary : Color.green)
                                Text(verbatim: action.undone ? "Undone: \(action.text)" : action.text)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Spacer(minLength: 6)
                                if !action.undone && action.problem == nil && library.canApproveAgent {
                                    Button("Undo") {
                                        Task { await agent.undo(action) }
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.mini)
                                    .disabled(agent.undoingIDs.contains(action.id))
                                }
                            }
                            if let problem = action.problem {
                                Text(verbatim: problem)
                                    .font(.caption2)
                                    .foregroundStyle(.red)
                            }
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                }

                ForEach(message.proposals) { proposal in
                    AgentProposalCard(library: library, agent: agent, proposal: proposal)
                }

                if message.complete && !message.text.isEmpty {
                    HStack(spacing: 12) {
                        Button {
                            UIPasteboard.general.string = message.text
                            copied = true
                            Task {
                                try? await Task.sleep(for: .seconds(1.5))
                                copied = false
                            }
                        } label: {
                            Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                                .font(.caption)
                                .foregroundStyle(copied ? Color.green : Color.secondary)
                        }
                        .buttonStyle(.plain)

                        if let model = message.model ?? message.runtime {
                            Text(verbatim: model)
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func citationLabel(_ citation: AgentCitation) -> String {
        let shortTitle = citation.title.count > 44 ? String(citation.title.prefix(43)) + "…" : citation.title
        if let seconds = citation.seconds {
            return "\(shortTitle) · \(PodcastTime.format(seconds))"
        }
        return shortTitle
    }
}

private struct SearchFeedsSection: View {
    let library: LibraryModel
    let chatId: String
    let messageId: String
    let feeds: [SearchFeed]

    @State private var busyURLs: Set<String> = []
    @State private var addedSourceByURL: [String: String] = [:]
    @State private var problemByURL: [String: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(feeds) { feed in
                let isBusy = busyURLs.contains(feed.url)
                let isAdded = addedSourceByURL[feed.url].map { id in library.sources.isEmpty || library.sources.contains { $0.id == id } } ?? false
                let problem = problemByURL[feed.url]

                HStack(spacing: 12) {
                    Image(systemName: "dot.radiowaves.up.forward")
                        .font(.callout)
                        .foregroundStyle(Color.accentColor)
                        .frame(width: 30, height: 30)
                        .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))

                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: feed.title)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(2)
                        Text(verbatim: problem ?? feed.host)
                            .font(.caption)
                            .foregroundStyle(problem != nil ? Color.red : Color.secondary)
                            .lineLimit(problem != nil ? 3 : 1)
                    }

                    Spacer(minLength: 8)

                    if isAdded {
                        Label("Added", systemImage: "checkmark")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.green)
                    } else {
                        Button {
                            Task { await addFeed(feed) }
                        } label: {
                            if isBusy {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "plus")
                                    .font(.body.weight(.semibold))
                            }
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(isBusy || !library.canChange)
                        .accessibilityLabel("Add \(feed.title)")
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
            }
        }
    }

    private func addFeed(_ feed: SearchFeed) async {
        guard !busyURLs.contains(feed.url) else { return }
        busyURLs.insert(feed.url)
        problemByURL[feed.url] = nil
        defer { busyURLs.remove(feed.url) }
        do {
            let outcome = try await library.addSearchFeed(chatId: chatId, messageId: messageId, url: feed.url)
            if outcome.status == "added", let source = outcome.source {
                addedSourceByURL[feed.url] = source.id
            } else {
                problemByURL[feed.url] = outcome.message ?? "Could not add this feed."
            }
        } catch {
            problemByURL[feed.url] = (error as? ReaderError)?.errorDescription ?? "Could not add this feed."
        }
    }
}

private struct SuggestedShowsSection: View {
    let library: LibraryModel
    let shows: [SuggestedShow]

    @State private var busyKeys: Set<String> = []
    @State private var addedSourceByKey: [String: String] = [:]
    @State private var directoryChoicesByKey: [String: [DirectorySearchItem]] = [:]
    @State private var connectionChoicesByKey: [String: [ConnectionChoice]] = [:]
    @State private var problemByKey: [String: String] = [:]
    @State private var confirmingAddAll = false
    @State private var addingAll = false
    @State private var addAllStatus: String?

    private var remainingShows: [SuggestedShow] {
        shows.filter { !isAdded($0) }
    }

    private func isAdded(_ show: SuggestedShow) -> Bool {
        guard let id = addedSourceByKey[show.id] else { return false }
        return library.sources.isEmpty || library.sources.contains { $0.id == id }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(shows) { show in
                showRow(show)
            }

            if remainingShows.count > 1 && library.canChange && !confirmingAddAll {
                Button {
                    confirmingAddAll = true
                } label: {
                    if addingAll {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.small)
                            Text("Adding…")
                        }
                    } else {
                        Label("Add all \(remainingShows.count)", systemImage: "plus")
                    }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(addingAll)
                .padding(.top, 2)
            }

            if confirmingAddAll && !remainingShows.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Add these \(remainingShows.count) sources to your library?")
                        .font(.subheadline.weight(.semibold))
                    ForEach(remainingShows) { show in
                        HStack(spacing: 6) {
                            Text("•").foregroundStyle(.secondary)
                            Text(verbatim: show.name).font(.caption.weight(.semibold))
                            if let whereText = show.whereLabel {
                                Text(verbatim: "· \(whereText)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            } else {
                                Text(verbatim: "· \(show.kindLabel)").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    HStack(spacing: 10) {
                        Button("Add \(remainingShows.count)") {
                            confirmingAddAll = false
                            Task { await runAddAll() }
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)

                        Button("Cancel") {
                            confirmingAddAll = false
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.accentColor.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .stroke(Color.accentColor.opacity(0.25), lineWidth: 1)
                )
            }

            if let status = addAllStatus {
                Text(verbatim: status)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            let note = ShowMatcher.suggestionNote(kinds: shows.map(\.kind))
            if !note.isEmpty {
                Text(verbatim: note)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func showRow(_ show: SuggestedShow) -> some View {
        let isBusy = busyKeys.contains(show.id)
        let added = isAdded(show)
        let problem = problemByKey[show.id]
        let dirChoices = directoryChoicesByKey[show.id]
        let connChoices = connectionChoicesByKey[show.id]
        let waitingChoice = (dirChoices != nil && !(dirChoices!.isEmpty)) || (connChoices != nil && !(connChoices!.isEmpty))

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Image(systemName: show.kindIcon)
                    .font(.callout)
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 30, height: 30)
                    .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))

                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: show.name)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(2)
                    let subtitle = problem ?? (waitingChoice ? "Which one?" : [show.whereLabel, show.kindLabel].compactMap { $0 }.joined(separator: " · "))
                    Text(verbatim: subtitle)
                        .font(.caption)
                        .foregroundStyle(problem != nil ? Color.red : Color.secondary)
                        .lineLimit(problem != nil ? 3 : 1)
                }

                Spacer(minLength: 8)

                if added {
                    Label("Added", systemImage: "checkmark")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.green)
                } else if !waitingChoice {
                    Button {
                        Task { _ = await addShow(show) }
                    } label: {
                        if isBusy {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "plus")
                                .font(.body.weight(.semibold))
                        }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(isBusy || addingAll || !library.canChange)
                    .accessibilityLabel("Add \(show.name)")
                }
            }

            if let dirChoices, !added {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(dirChoices) { found in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(verbatim: found.name)
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                let meta = [found.author, found.genre].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                                if !meta.isEmpty {
                                    Text(verbatim: meta)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }
                            Spacer()
                            Button {
                                Task {
                                    busyKeys.insert(show.id)
                                    defer { busyKeys.remove(show.id) }
                                    _ = await addDirectoryItem(found, for: show)
                                }
                            } label: {
                                Image(systemName: "plus").font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.mini)
                            .disabled(isBusy)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                    }
                }
                .padding(.leading, 42)
            }

            if let connChoices, !added {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(connChoices) { option in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(verbatim: option.label)
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                Text(verbatim: option.kind)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button {
                                Task {
                                    busyKeys.insert(show.id)
                                    defer { busyKeys.remove(show.id) }
                                    connectionChoicesByKey[show.id] = nil
                                    _ = await planAndAdd(input: option.input, kind: option.kind, for: show)
                                }
                            } label: {
                                Image(systemName: "plus").font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.mini)
                            .disabled(isBusy)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                    }
                }
                .padding(.leading, 42)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
    }

    private func runAddAll() async {
        let targets = remainingShows
        guard !targets.isEmpty else { return }
        addingAll = true
        addAllStatus = nil
        var count = 0
        for show in targets {
            if await addShow(show) { count += 1 }
        }
        addingAll = false
        addAllStatus = count == targets.count
            ? "Added all \(targets.count)."
            : "Added \(count) of \(targets.count). The rest say why, or which to choose."
    }

    private func addShow(_ show: SuggestedShow) async -> Bool {
        if isAdded(show) { return true }
        guard !busyKeys.contains(show.id) else { return false }
        busyKeys.insert(show.id)
        problemByKey[show.id] = nil
        defer { busyKeys.remove(show.id) }

        if show.kind == "website" || show.kind == "bluesky" {
            return await planAndAdd(
                input: show.address ?? "",
                kind: show.kind == "bluesky" ? "bluesky" : nil,
                for: show
            )
        }

        do {
            let found = try await library.directorySearch(query: show.name, kind: show.kind)
            switch ShowMatcher.match(name: show.name, in: found.items, id: show.directoryId) {
            case .add(let item):
                return await addDirectoryItem(item, for: show)
            case .choose(let list):
                if list.isEmpty {
                    problemByKey[show.id] = "\(found.provider) has nothing called that."
                } else {
                    directoryChoicesByKey[show.id] = list
                }
                return false
            }
        } catch {
            problemByKey[show.id] = (error as? ReaderError)?.errorDescription ?? "Could not look up this show."
            return false
        }
    }

    private func addDirectoryItem(_ found: DirectorySearchItem, for show: SuggestedShow) async -> Bool {
        if found.added, let sourceId = found.sourceId {
            addedSourceByKey[show.id] = sourceId
            directoryChoicesByKey[show.id] = nil
            return true
        }
        guard let feedUrl = found.feedUrl else {
            problemByKey[show.id] = "No feed URL available for \(found.name)."
            return false
        }
        do {
            let outcome = try await library.directoryAdd(kind: show.kind, feedUrl: feedUrl)
            if outcome.status == "added", let source = outcome.source {
                addedSourceByKey[show.id] = source.id
                directoryChoicesByKey[show.id] = nil
                return true
            }
            problemByKey[show.id] = outcome.message ?? "Could not add \(found.name)."
            return false
        } catch {
            problemByKey[show.id] = (error as? ReaderError)?.errorDescription ?? "Could not add \(found.name)."
            return false
        }
    }

    private func planAndAdd(input: String, kind: String?, for show: SuggestedShow) async -> Bool {
        do {
            let plan = try await library.planConnection(input: input, kind: kind)
            if let planned = plan.source, !plan.hasMissingRequirement {
                let source = try await library.addPlannedSource(planned)
                addedSourceByKey[show.id] = source.id
                connectionChoicesByKey[show.id] = nil
                return true
            } else if let choices = plan.choices, !choices.isEmpty {
                connectionChoicesByKey[show.id] = choices
                return false
            } else {
                problemByKey[show.id] = plan.message
                return false
            }
        } catch {
            problemByKey[show.id] = (error as? ReaderError)?.errorDescription ?? "Could not find a feed for \(show.name)."
            return false
        }
    }
}

private struct AgentProposalCard: View {
    let library: LibraryModel
    let agent: AgentChatModel
    let proposal: AgentProposal

    private var isWorking: Bool {
        proposal.status == "working" || agent.decidingProposalIDs.contains(proposal.id)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let badge = proposal.levelLabel {
                Text(badge)
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.orange.opacity(0.18), in: Capsule())
                    .foregroundStyle(.orange)
            }

            Text(verbatim: proposal.title.hasSuffix("?") ? proposal.title : proposal.title + "?")
                .font(.subheadline.weight(.semibold))

            if proposal.afterReading && proposal.isOpen {
                Text("The agent had read feed text when it suggested this, and that text can try to steer it. Apply this only if it’s what you asked for.")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }

            if !proposal.changes.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(proposal.changes, id: \.self) { change in
                        HStack(alignment: .top, spacing: 6) {
                            Text("•").foregroundStyle(.secondary)
                            Text(verbatim: change).font(.footnote)
                        }
                    }
                }
            }

            if proposal.isOpen {
                if library.canApproveAgent && !proposal.hasWindowChange {
                    HStack(spacing: 10) {
                        Button(proposal.applyButtonTitle) {
                            Task { await agent.decide(proposal, decision: "apply") }
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(isWorking)

                        Button("No") {
                            Task { await agent.decide(proposal, decision: "decline") }
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(isWorking)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(proposal.hasWindowChange
                             ? "This changes how the Mac app runs, so apply it on your Mac."
                             : "This device can ask only — apply this on your Mac or enable card approval in Remote access.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Button("Decline") {
                            Task { await agent.decide(proposal, decision: "decline") }
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(isWorking)
                    }
                }
            } else {
                Text(verbatim: settledMessage)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(proposal.status == "failed" ? Color.red : Color.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(proposal.level == "cost" || proposal.level == "send" || proposal.level == "removes"
                        ? Color.orange.opacity(0.45) : Color.secondary.opacity(0.2), lineWidth: 1)
        )
    }

    private var settledMessage: String {
        if let outcome = proposal.outcome, !outcome.isEmpty { return outcome }
        switch proposal.status {
        case "applied": return "Done."
        case "declined": return "Not changed."
        case "expired": return "This ran out without being applied."
        default: return proposal.status.capitalized
        }
    }
}

private struct AgentChatsListSheet: View {
    let library: LibraryModel
    let agent: AgentChatModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if agent.isLoadingChats && agent.chats.isEmpty {
                    ProgressView("Loading chats…")
                } else if agent.chats.isEmpty {
                    ContentUnavailableView("No chats yet", systemImage: "bubble.left.and.bubble.right")
                } else {
                    ForEach(agent.chats) { chat in
                        Button {
                            dismiss()
                            Task { await agent.openChat(chat) }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(verbatim: chat.title)
                                        .font(.subheadline.weight(chat.id == agent.activeChat?.id ? .semibold : .regular))
                                        .lineLimit(2)
                                    HStack(spacing: 6) {
                                        if let rt = chat.runtime {
                                            Text(verbatim: rt)
                                        }
                                        Text("· \(chat.messageCount) msgs")
                                    }
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                }
                                Spacer()
                                if chat.id == agent.activeChat?.id {
                                    Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .swipeActions(edge: .trailing) {
                            Button("Archive", systemImage: "archivebox") {
                                Task { await agent.archiveChat(chat) }
                            }.tint(.orange)
                            if library.canApproveAgent {
                                Button("Delete", systemImage: "trash", role: .destructive) {
                                    Task { await agent.deleteChat(chat) }
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Chats")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New", systemImage: "square.and.pencil") {
                        agent.startNewChat()
                        dismiss()
                    }
                }
            }
            .refreshable { await agent.loadChats() }
            .task { await agent.loadChats() }
        }
    }
}
