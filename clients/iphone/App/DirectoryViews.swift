import SwiftUI

struct DirectorySheet: View {
    let library: LibraryModel
    @Environment(\.dismiss) private var dismiss

    @State private var tab: Tab = .browse
    @State private var sections: [CatalogSection] = []
    @State private var selectedSectionID: String?
    @State private var loadingCatalog = false
    @State private var catalogError: String?
    @State private var addedEntryIDs: Set<String> = []
    @State private var busyEntryIDs: Set<String> = []

    // Direct URL / handle add
    @State private var directInput = ""
    @State private var planningDirect = false
    @State private var directChoices: [ConnectionChoice] = []
    @State private var directStatus: String?
    @State private var directError: String?

    // Online directory search
    @State private var searchKind = "podcast"
    @State private var searchQuery = ""
    @State private var searching = false
    @State private var searchResults: [DirectorySearchItem] = []
    @State private var searchProvider: String?
    @State private var searchError: String?
    @State private var addedSearchIDs: Set<String> = []
    @State private var busySearchIDs: Set<String> = []

    // Manage sources
    @State private var busySourceIDs: Set<String> = []
    @State private var manageError: String?

    private enum Tab: String, CaseIterable, Identifiable {
        case browse = "Directory"
        case search = "Search"
        case manage = "Sources"
        var id: Self { self }
    }

    private var visibleSections: [CatalogSection] {
        guard let selectedSectionID else { return sections }
        return sections.filter { $0.id == selectedSectionID }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("View", selection: $tab) {
                    ForEach(Tab.allCases) { t in
                        Text(t.rawValue).tag(t)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                .padding(.vertical, 10)

                switch tab {
                case .browse: browseView
                case .search: searchView
                case .manage: manageView
                }
            }
            .navigationTitle("Add & Manage Sources")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                await fetchCatalog()
                await library.loadSources()
            }
        }
        #if targetEnvironment(macCatalyst)
        .frame(minWidth: 520, minHeight: 620)
        #endif
    }

    // MARK: - Browse Catalog + Direct URL/Handle

    private var browseView: some View {
        List {
            Section("Add by web address or handle") {
                HStack(spacing: 8) {
                    TextField("https://site.com or @user.bsky.social", text: $directInput)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.go)
                        .onSubmit { Task { await planDirect() } }
                        .disabled(planningDirect || !library.canChange)

                    Button {
                        Task { await planDirect() }
                    } label: {
                        if planningDirect {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "plus.circle.fill").font(.title3)
                        }
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.accentColor)
                    .disabled(planningDirect || !library.canChange || directInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel("Add source")
                }

                if let status = directStatus {
                    Label(status, systemImage: "checkmark.circle.fill")
                        .font(.footnote)
                        .foregroundStyle(.green)
                }
                if let err = directError {
                    Text(err)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
                if !directChoices.isEmpty {
                    ForEach(directChoices) { choice in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: choice.label).font(.subheadline.weight(.medium))
                                Text(verbatim: choice.kind).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button("Add") {
                                Task { await planDirect(overrideInput: choice.input, kind: choice.kind) }
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .disabled(planningDirect)
                        }
                    }
                }
            }

            if !sections.isEmpty {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            categoryChip(title: "All", id: nil)
                            ForEach(sections) { section in
                                categoryChip(title: section.title, id: section.id)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }

            if loadingCatalog && sections.isEmpty {
                ProgressView("Loading directory…")
            } else if let catalogError {
                Text(catalogError).foregroundStyle(.red)
            } else {
                ForEach(visibleSections) { section in
                    Section(section.title) {
                        ForEach(section.items) { entry in
                            let isAdded = entry.added || addedEntryIDs.contains(entry.id)
                            let isBusy = busyEntryIDs.contains(entry.id)
                            HStack(spacing: 12) {
                                if entry.hasIcon, let encoded = LibraryAPI.encodedSegment(entry.id) {
                                    LibraryImageView(library: library, path: "/api/v1/catalog/\(encoded)/icon", contentMode: .fill, cornerRadius: 8)
                                        .frame(width: 36, height: 36)
                                        .clipped()
                                } else {
                                    Image(systemName: iconName(for: entry.connectorId))
                                        .font(.callout)
                                        .foregroundStyle(Color.accentColor)
                                        .frame(width: 36, height: 36)
                                        .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                                }

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: entry.name)
                                        .font(.subheadline.weight(.semibold))
                                        .lineLimit(1)
                                    Text(verbatim: entry.description)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                }

                                Spacer(minLength: 8)

                                if isAdded {
                                    Label("Added", systemImage: "checkmark")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.green)
                                } else {
                                    Button {
                                        Task { await addCatalog(entry) }
                                    } label: {
                                        if isBusy {
                                            ProgressView().controlSize(.small)
                                        } else {
                                            Image(systemName: "plus").font(.body.weight(.semibold))
                                        }
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                    .disabled(isBusy || !library.canChange)
                                    .accessibilityLabel("Add \(entry.name)")
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }
            }
        }
    }

    private func categoryChip(title: String, id: String?) -> some View {
        let active = selectedSectionID == id
        return Button(title) {
            selectedSectionID = id
        }
        .font(.caption.weight(.semibold))
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(active ? Color.accentColor : Color.secondary.opacity(0.14), in: Capsule())
        .foregroundStyle(active ? .white : .primary)
        .buttonStyle(.plain)
    }

    // MARK: - Online Directory Search

    private var searchView: some View {
        List {
            Section {
                Picker("Directory", selection: $searchKind) {
                    Text("Podcasts").tag("podcast")
                    Text("YouTube").tag("youtube")
                }
                .pickerStyle(.segmented)

                HStack(spacing: 8) {
                    TextField(searchKind == "podcast" ? "Search Apple Podcasts…" : "Search YouTube channels…", text: $searchQuery)
                        .submitLabel(.search)
                        .onSubmit { Task { await runDirectorySearch() } }
                    Button("Search") {
                        Task { await runDirectorySearch() }
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .disabled(searching || searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }

            if searching {
                ProgressView("Searching…")
            } else if let searchError {
                Text(searchError).foregroundStyle(.red)
            } else if !searchResults.isEmpty {
                Section(searchProvider ?? "Results") {
                    ForEach(searchResults) { item in
                        let isAdded = item.added || addedSearchIDs.contains(item.id)
                        let isBusy = busySearchIDs.contains(item.id)
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: item.name)
                                    .font(.subheadline.weight(.semibold))
                                    .lineLimit(2)
                                let meta = [item.author, item.genre].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                                if !meta.isEmpty {
                                    Text(verbatim: meta)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }
                            Spacer(minLength: 8)
                            if isAdded {
                                Label("Added", systemImage: "checkmark")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.green)
                            } else if let feedUrl = item.feedUrl {
                                Button {
                                    Task { await addSearchResult(item, feedUrl: feedUrl) }
                                } label: {
                                    if isBusy {
                                        ProgressView().controlSize(.small)
                                    } else {
                                        Image(systemName: "plus").font(.body.weight(.semibold))
                                    }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                                .disabled(isBusy || !library.canChange)
                                .accessibilityLabel("Add \(item.name)")
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Manage Existing Sources

    private var manageView: some View {
        let grouped = Dictionary(grouping: library.sources) { source -> String in
            let folder = source.folder?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return folder.isEmpty ? "Sources" : folder
        }
        let sortedKeys = grouped.keys.sorted { lhs, rhs in
            if lhs == "Sources" { return false }
            if rhs == "Sources" { return true }
            return lhs.localizedCaseInsensitiveCompare(rhs) == .orderedAscending
        }

        return List {
            if let manageError {
                Section {
                    Text(manageError).font(.footnote).foregroundStyle(.red)
                }
            }
            if library.sources.isEmpty {
                ContentUnavailableView("No sources yet", systemImage: "tray", description: Text("Add feeds from Directory or Search."))
            } else {
                ForEach(sortedKeys, id: \.self) { folder in
                    Section(folder) {
                        let list = (grouped[folder] ?? []).sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
                        ForEach(list) { source in
                            HStack(spacing: 10) {
                                Image(systemName: iconName(for: source.connectorId))
                                    .foregroundStyle(source.enabled ? Color.accentColor : Color.secondary)
                                    .frame(width: 22)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: source.name)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(source.enabled ? .primary : .secondary)
                                        .lineLimit(1)
                                    Text(verbatim: source.enabled ? "\(source.unread) unread · \(source.items) items" : "Paused")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                if library.canChange {
                                    Toggle("", isOn: Binding(
                                        get: { source.enabled },
                                        set: { next in Task { await toggleSource(source, enabled: next) } }
                                    ))
                                    .labelsHidden()
                                    .disabled(busySourceIDs.contains(source.id))
                                }
                            }
                        }
                    }
                }
            }
        }
        .refreshable { await library.loadSources() }
    }

    // MARK: - Actions

    private func fetchCatalog() async {
        guard sections.isEmpty else { return }
        loadingCatalog = true
        catalogError = nil
        defer { loadingCatalog = false }
        do {
            sections = try await library.loadCatalog()
        } catch {
            catalogError = (error as? ReaderError)?.errorDescription ?? "Could not load directory."
        }
    }

    private func addCatalog(_ entry: CatalogEntryItem) async {
        guard !busyEntryIDs.contains(entry.id) else { return }
        busyEntryIDs.insert(entry.id)
        defer { busyEntryIDs.remove(entry.id) }
        do {
            _ = try await library.addCatalogEntry(entry)
            addedEntryIDs.insert(entry.id)
        } catch {
            catalogError = (error as? ReaderError)?.errorDescription ?? "Could not add \(entry.name)."
        }
    }

    private func planDirect(overrideInput: String? = nil, kind: String? = nil) async {
        let raw = (overrideInput ?? directInput).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return }
        planningDirect = true
        directError = nil
        directStatus = nil
        defer { planningDirect = false }
        do {
            let plan = try await library.planConnection(input: raw, kind: kind)
            if let planned = plan.source, !plan.hasMissingRequirement {
                let added = try await library.addPlannedSource(planned)
                directChoices = []
                directInput = ""
                directStatus = "Added \(added.name)."
            } else if let choices = plan.choices, !choices.isEmpty {
                directChoices = choices
            } else {
                directChoices = []
                directError = plan.message
            }
        } catch {
            directError = (error as? ReaderError)?.errorDescription ?? "Could not find a feed at that address."
        }
    }

    private func runDirectorySearch() async {
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        searching = true
        searchError = nil
        defer { searching = false }
        do {
            let res = try await library.directorySearch(query: q, kind: searchKind)
            searchProvider = res.provider
            searchResults = res.items
            if res.items.isEmpty {
                searchError = "\(res.provider) returned no matches for “\(q)”."
            }
        } catch {
            searchError = (error as? ReaderError)?.errorDescription ?? "Search failed."
        }
    }

    private func addSearchResult(_ item: DirectorySearchItem, feedUrl: String) async {
        guard !busySearchIDs.contains(item.id) else { return }
        busySearchIDs.insert(item.id)
        searchError = nil
        defer { busySearchIDs.remove(item.id) }
        do {
            let outcome = try await library.directoryAdd(kind: searchKind, feedUrl: feedUrl)
            if outcome.status == "added" {
                addedSearchIDs.insert(item.id)
            } else {
                searchError = outcome.message ?? "Could not add \(item.name)."
            }
        } catch {
            searchError = (error as? ReaderError)?.errorDescription ?? "Could not add \(item.name)."
        }
    }

    private func toggleSource(_ source: LibrarySource, enabled: Bool) async {
        guard !busySourceIDs.contains(source.id) else { return }
        busySourceIDs.insert(source.id)
        manageError = nil
        defer { busySourceIDs.remove(source.id) }
        do {
            try await library.setSourceEnabled(source, enabled: enabled)
        } catch {
            manageError = (error as? ReaderError)?.errorDescription ?? "Could not update \(source.name)."
        }
    }

    private func iconName(for connectorId: String) -> String {
        switch connectorId {
        case "podcast": "headphones"
        case "youtube": "play.rectangle"
        case "bluesky": "cloud"
        case "mastodon": "person.2"
        case "x": "bubble.left"
        default: "dot.radiowaves.up.forward"
        }
    }
}
