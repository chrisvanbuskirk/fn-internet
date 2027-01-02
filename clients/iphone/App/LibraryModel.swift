import Foundation
import Observation

/// Something to tell the person once: what a change or a sign-in ran into.
struct Notice: Equatable {
    let title: String
    let message: String
    static func notChanged(_ message: String) -> Notice { Notice(title: "Not changed", message: message) }
    /// No final answer came, so there's no telling whether the change was made.
    static let unconfirmed = Notice(title: "Change not confirmed", message: "Your library didn’t confirm this, so it may or may not have been made. Reload the list to see.")
}

/// The sign-in a request was made under was given up or replaced while the request was on its way. Its answer is
/// dropped and nothing is said, because the person already knows.
private struct Superseded: Error {}

@MainActor @Observable
final class LibraryModel {
    private let api: LibraryAPI
    private let store: any GrantStore
    private let cache: any LibraryCache
    private let images: MediaImageCache
    private let discovery = TailnetDiscovery()
    private var grant: Grant?
    private var snapshot: LibrarySnapshot?
    private var searchID: UUID?
    private var seen: [ServerOrigin: Date] = [:]
    private var probes: [ServerOrigin: Task<Void, Never>] = [:]
    private var nextAfter: String?
    private var retrySelection: (Collection, Bool) = (.today, false)
    /// What this server can do, asked once it's needed. See `fetch` for when it's asked again.
    private var capabilities: Set<String>?
    /// The swap of tokens on its way, by the refresh token it's swapping.
    private var renewing: (token: String, task: Task<Grant, Error>)?
    /// Goes up each time this device is signed out, so a request that outlives its sign-in can tell.
    private var session = 0
    /// How long to wait before asking again for a change the library says is still running.
    private let pause: Duration
    /// A pairing link opened before the Keychain finished restoring.
    private var pendingInvite: PairInvite?

    private(set) var ready = false
    private(set) var busy = false
    private(set) var syncing = false
    private var flushing = false
    private(set) var offline = false
    private(set) var lastSyncedAt: Date?
    private(set) var pendingChangeCount = 0
    private(set) var tunnel = false
    private(set) var waitedForServer = false
    private(set) var servers: [ServerOrigin] = []
    private(set) var sources: [LibrarySource] = []
    private(set) var selectedSourceId: String?
    private(set) var activeQuery: String = ""
    private(set) var items: [LibraryItem] = []
    private(set) var collection = Collection.today
    /// Items with a change on its way, so a second tap can't send another.
    private(set) var changing: Set<String> = []
    /// Saved items the Mac said only it can unsave, so that isn't offered here again.
    private(set) var unsaveOnMac: Set<String> = []
    /// Items the library said it no longer has, so a view showing one can close.
    private(set) var gone: Set<String> = []
    var message: String?
    var notice: Notice?
    var connected: Bool { grant != nil }
    /// Whether the Mac allowed this device to make changes. Without it the reader shows nothing that changes anything.
    var canChange: Bool { grant?.canChange == true }
    var canUseAgent: Bool { grant?.canUseAgent == true }
    var canApproveAgent: Bool { grant?.canApproveAgent == true }
    var permissionSummary: String {
        if canApproveAgent { return "Full Access (Agent + Approve)" }
        if canUseAgent { return canChange ? "Read, Change & Agent" : "Read & Agent" }
        return canChange ? "Read & Change" : "Read Only"
    }
    var canLoadMore: Bool { nextAfter != nil }
    var serverName: String? { grant.flatMap { ServerOrigin($0.origin)?.name } }
    var originAddress: String? { grant?.origin }
    var cacheBytes: Int64 { cache.estimatedBytes() }
    var usesPersistentCache: Bool { cache.persistsOffline }

    init(api: LibraryAPI = LibraryAPI(http: PrivateHTTP()), store: any GrantStore = PhoneKeychain(), cache: any LibraryCache = NoOpLibraryCache(), images: MediaImageCache = MediaImageCache(), pause: Duration = .milliseconds(500)) {
        self.api = api
        self.store = store
        self.cache = cache
        self.images = images
        self.pause = pause
    }

    func restore() async {
        guard !ready && !busy else { return }
        do {
            grant = try store.load()
            ready = true
            if let current = grant {
                pendingInvite = nil
                hydrateFromCache(origin: current.origin)
                await read(.today)
                if !offline && cache.persistsOffline {
                    await flushPendingChanges()
                    await syncChanges()
                }
            } else if let invite = pendingInvite {
                pendingInvite = nil
                await connectWithQR(invite)
            }
        } catch { show(error) }
    }

    private func hydrateFromCache(origin: String) {
        guard cache.persistsOffline, let loaded = cache.load(for: origin) else { return }
        snapshot = loaded
        sources = loaded.sources
        lastSyncedAt = loaded.syncedAt
        pendingChangeCount = loaded.totalPendingCount
        if let cachedToday = loaded.collections[Collection.today.rawValue], !cachedToday.isEmpty {
            items = cachedToday
            collection = .today
        }
    }

    private func saveSnapshot() {
        guard cache.persistsOffline, let snapshot else { return }
        pendingChangeCount = snapshot.totalPendingCount
        cache.save(snapshot)
    }

    private func ensureSnapshot(origin: String) -> LibrarySnapshot {
        if let existing = snapshot, existing.origin == origin { return existing }
        let created = LibrarySnapshot(origin: origin)
        snapshot = created
        return created
    }

    func search() async {
        let id = UUID()
        searchID = id
        let began = Date()
        waitedForServer = false
        defer {
            if searchID == id {
                discovery.stop()
                for probe in probes.values { probe.cancel() }
                probes.removeAll()
                seen.removeAll()
                servers.removeAll()
                searchID = nil
            }
        }
        while !Task.isCancelled && !connected {
            tunnel = discovery.update { [weak self] server, peer in self?.verifyHint(server, peer: peer, search: id) }
            waitedForServer = Date().timeIntervalSince(began) > 15
            let cutoff = Date().addingTimeInterval(-40)
            servers.removeAll { (seen[$0] ?? .distantPast) < cutoff }
            seen = seen.filter { $0.value >= cutoff }
            do { try await Task.sleep(for: .seconds(3)) } catch { break }
        }
    }

    private func verifyHint(_ server: ServerOrigin, peer: String, search: UUID) {
        guard searchID == search, !connected, probes[server] == nil else { return }
        if servers.contains(server) { seen[server] = Date(); return }
        guard probes.count < 4, seen.count < 64 || seen[server] != nil,
              Date().timeIntervalSince(seen[server] ?? .distantPast) > 8 else { return }
        seen[server] = Date()
        probes[server] = Task {
            defer { if searchID == search { probes[server] = nil } }
            guard await Task.detached(priority: .utility, operation: { TailnetDiscovery.matchesDNS(server, peer: peer) }).value,
                  !Task.isCancelled else { return }
            do {
                try await api.verify(server)
                guard !Task.isCancelled, searchID == search, !connected else { return }
                servers = Array(Set(servers + [server])).sorted { $0.id < $1.id }
            } catch { /* Other servers and future announcements can still be checked. */ }
        }
    }

    func connect(_ server: ServerOrigin, browser: (URL) async throws -> URL) async {
        guard ready && !busy && !connected else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let request = try SignIn(origin: server, scopes: try await api.verify(server))
            let callback = try await browser(request.authorizationURL)
            let fresh = try await api.exchange(request, callback: callback)
            try await remember(fresh, at: server)
            try await fetch(.today, append: false)
        } catch { show(error) }
    }

    func connectManual(_ rawAddress: String, browser: (URL) async throws -> URL) async {
        guard ready && !busy && !connected else { return }
        guard let server = ServerOrigin.parseUserInput(rawAddress) else {
            message = "Enter your Mac’s Tailscale address (https://….ts.net)."
            return
        }
        await connect(server, browser: browser)
    }

    func connectWithQR(_ invite: PairInvite) async {
        guard !busy && !connected else { return }
        if !ready {
            pendingInvite = invite
            return
        }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let fresh = try await api.claimQR(invite)
            try await remember(fresh, at: invite.origin)
            try await fetch(.today, append: false)
        } catch { show(error) }
    }

    func handleOpenURL(_ url: URL) async {
        guard let invite = PairInvite(url: url) else { return }
        await connectWithQR(invite)
    }

    /// Signs in again to ask the Mac for changes too. The reading this device already has stays until the new sign-in
    /// is saved, so declining or closing the browser changes nothing. Then the old sign-in is given up, so the Mac
    /// lists this iPhone once. When that can't be done the person is told, because only they can remove it on the Mac.
    func allowChanges(browser: (URL) async throws -> URL) async {
        guard ready, !busy, !canChange, let before = grant, let server = ServerOrigin(before.origin) else { return }
        busy = true
        defer { busy = false }
        do {
            let request = try SignIn(origin: server, scopes: try await api.verify(server))
            let callback = try await browser(request.authorizationURL)
            let fresh = try await api.exchange(request, callback: callback)
            // The sign-in this device had can swap its tokens while the Mac is asked, and the Mac ignores a token it
            // has already swapped. So a swap on its way finishes first, and what's held then is what's given up.
            _ = try? await renewing?.task.value
            guard let old = grant else {
                // Signed out while the Mac was asked, so the new sign-in is the only one, as when connecting.
                try await remember(fresh, at: server)
                message = nil
                retrySelection = (.today, false)
                do { try await fetch(.today, append: false) } catch { show(error) }
                return
            }
            do { try store.save(fresh) }
            catch {
                // The sign-in it had is still the one saved, and still works.
                guard await giveUp(fresh.refresh, at: server) else {
                    notice = Notice(title: "Not signed in again", message: "The new sign-in couldn’t be saved on this iPhone, or given up on your Mac, which may now list this iPhone twice. Remove the newer one under Other devices in Settings on your Mac. This iPhone can still read your library.")
                    return
                }
                throw ReaderError.storage
            }
            grant = fresh
            var said: [String] = []
            if !fresh.canChange { said.append("Your Mac allowed reading only, so this iPhone still can’t make changes.") }
            if !(await giveUp(old.refresh, at: server)) {
                said.append("This iPhone’s earlier sign-in couldn’t be given up, so your Mac may list it twice. Remove the older one under Other devices in Settings on your Mac.")
            }
            if !said.isEmpty { notice = Notice(title: fresh.canChange ? "Signed in again" : "Still reading only", message: said.joined(separator: " ")) }
        } catch ReaderError.declined {
            notice = Notice(title: "Not signed in again", message: "That sign-in was declined or expired. This iPhone can still read your library.")
        } catch {
            notice = Notice(title: "Not signed in again", message: words(error))
        }
    }

    private func remember(_ fresh: Grant, at origin: ServerOrigin) async throws {
        do { try store.save(fresh) }
        catch {
            await giveUp(fresh.refresh, at: origin)
            try? clear()
            throw ReaderError.revokedLocally
        }
        grant = fresh
    }

    /// Gives up a sign-in on the Mac, asking twice at most. The Mac answers the same whether or not it knew the
    /// token, so this says only whether it heard.
    @discardableResult
    private func giveUp(_ token: String, at origin: ServerOrigin) async -> Bool {
        for _ in 0..<2 {
            if (try? await api.revoke(origin, token: token)) != nil { return true }
        }
        return false
    }

    func read(_ selection: Collection, more: Bool = false, sourceId: String? = nil, query: String? = nil) async {
        let effectiveSource = more ? selectedSourceId : sourceId
        let effectiveQuery = more ? activeQuery : (query ?? "")
        guard !busy, connected, !more || (selection == collection && canLoadMore) else { return }
        busy = true
        retrySelection = (selection, more)
        message = nil
        if !more {
            selectedSourceId = effectiveSource
            activeQuery = effectiveQuery
        }
        let isDefaultView = effectiveSource == nil && effectiveQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if !more, isDefaultView, cache.persistsOffline, let cached = snapshot?.collections[selection.rawValue] {
            items = cached
            collection = selection
            nextAfter = nil
        }
        defer { busy = false }
        do {
            try await fetch(selection, append: more, sourceId: effectiveSource, query: effectiveQuery)
            offline = false
            if cache.persistsOffline && !more {
                await flushPendingChanges()
            }
        } catch {
            if cache.persistsOffline, !more, isDefaultView, let cached = snapshot?.collections[selection.rawValue], !cached.isEmpty,
               !Self.endsSignIn.contains((error as? ReaderError) ?? .unavailable) {
                items = cached
                collection = selection
                offline = true
                message = nil
            } else {
                show(error)
            }
        }
    }

    /// Reads Today again for someone coming back to it, because the server picks it again after each refresh that brings
    /// something in. Nothing else that's showing is read again.
    func readTodayAgain() async {
        guard collection == .today, selectedSourceId == nil,
              activeQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        await read(.today)
    }

    func loadSources() async {
        guard connected else { return }
        let began = session
        do {
            let loaded = try await authorized { try await api.sources(origin: $0, access: $1) }
            guard session == began else { return }
            sources = loaded
            if cache.persistsOffline, let origin = grant?.origin {
                var current = ensureSnapshot(origin: origin)
                current.sources = loaded
                snapshot = current
                saveSnapshot()
            }
        } catch let error as ReaderError where Self.endsSignIn.contains(error) {
            show(error)
        } catch {
            // Non-fatal: sidebar keeps any previously cached sources.
        }
    }

    @discardableResult
    func markVisibleRead() async -> Int? {
        guard canChange, connected else { return nil }
        let key = UUID().uuidString
        let began = session
        let connectorId: String?
        let sourceId: String?
        let ids: [String]?
        if let selectedSourceId {
            connectorId = nil; sourceId = selectedSourceId; ids = nil
        } else if collection == .today || !activeQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let unreadIds = items.filter { $0.read != true }.map(\.id)
            guard !unreadIds.isEmpty else { return 0 }
            connectorId = nil; sourceId = nil; ids = unreadIds
        } else if collection == .saved || collection == .upNext || collection == .everything {
            let unreadIds = items.filter { $0.read != true }.map(\.id)
            guard !unreadIds.isEmpty else { return 0 }
            connectorId = nil; sourceId = nil; ids = unreadIds
        } else {
            connectorId = collection.rawValue; sourceId = nil; ids = nil
        }
        do {
            let result = try await authorized {
                try await api.markAllRead(connectorId: connectorId, sourceId: sourceId, ids: ids, key: key, origin: $0, access: $1)
            }
            guard session == began else { return nil }
            items = items.map { item in
                var copy = item
                if copy.read != nil { copy.read = true }
                return copy
            }
            if cache.persistsOffline, let origin = grant?.origin {
                var current = ensureSnapshot(origin: origin)
                if selectedSourceId == nil && activeQuery.isEmpty {
                    current.collections[collection.rawValue] = items
                }
                snapshot = current
                saveSnapshot()
            }
            return result.marked
        } catch {
            notice = .notChanged(words(error))
            return nil
        }
    }

    func saveWebURL(_ rawURL: String, title: String? = nil) async throws -> SaveURLResult {
        guard canChange else { throw ReaderError.readOnly }
        var normalized = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !normalized.contains("://"), !normalized.isEmpty { normalized = "https://" + normalized }
        guard LibraryItem.safeWebURL(normalized) != nil else {
            throw ReaderError.refused("Enter a valid https:// or http:// web address.")
        }
        let key = UUID().uuidString
        let result = try await authorized {
            try await api.saveURL(normalized, title: title, key: key, origin: $0, access: $1)
        }
        if collection == .saved && !items.contains(where: { $0.id == result.item.id }) {
            items.insert(result.item, at: 0)
        }
        return result
    }

    func thread(for item: LibraryItem, refresh: Bool = false) async throws -> ThreadView {
        let key = UUID().uuidString
        return try await authorized { try await api.thread(of: item.id, refresh: refresh, key: key, origin: $0, access: $1) }
    }

    func podcastEpisode(id: String) async throws -> PodcastEpisode {
        do {
            var fetched = try await authorized { try await api.podcastEpisode(id, origin: $0, access: $1) }
            if cache.persistsOffline, let origin = grant?.origin {
                var snap = ensureSnapshot(origin: origin)
                if let pending = snap.pendingPodcastProgress.first(where: { $0.itemId == id }) {
                    fetched.position = pending.position
                    if pending.duration > 0 { fetched.duration = pending.duration }
                    fetched.completed = pending.completed
                }
                snap.storePodcastEpisode(fetched)
                snapshot = snap
                saveSnapshot()
            }
            return fetched
        } catch let error as ReaderError where Self.endsSignIn.contains(error) {
            throw error
        } catch {
            if cache.persistsOffline, var cached = snapshot?.podcastEpisodes[id] {
                if let pending = snapshot?.pendingPodcastProgress.first(where: { $0.itemId == id }) {
                    cached.position = pending.position
                    if pending.duration > 0 { cached.duration = pending.duration }
                    cached.completed = pending.completed
                }
                return cached
            }
            throw error
        }
    }

    func podcastPlayLink(id: String) async throws -> PodcastPlayLink {
        try await authorized { try await api.podcastPlayLink(id, origin: $0, access: $1) }
    }

    func savePodcastProgress(id: String, position: Double, duration: Double, completed: Bool, at timestamp: Date = Date()) async {
        guard canChange else { return }
        let key = UUID().uuidString
        let cleanPos = max(0, position)
        let cleanDur = max(0, duration)
        if cache.persistsOffline, let origin = grant?.origin {
            var snap = ensureSnapshot(origin: origin)
            if var cached = snap.podcastEpisodes[id] {
                cached.position = cleanPos
                if cleanDur > 0 { cached.duration = cleanDur }
                cached.completed = completed
                snap.podcastEpisodes[id] = cached
                snapshot = snap
                saveSnapshot()
            }
        }
        do {
            try await authorized {
                try await api.savePodcastProgress(id, position: cleanPos, duration: cleanDur, completed: completed, at: timestamp, key: key, origin: $0, access: $1)
            }
            if cache.persistsOffline, var snap = snapshot {
                let before = snap.pendingPodcastProgress.count
                snap.pendingPodcastProgress.removeAll { $0.itemId == id && $0.at <= timestamp }
                if snap.pendingPodcastProgress.count != before {
                    snapshot = snap
                    saveSnapshot()
                }
            }
        } catch let error as ReaderError where Self.endsSignIn.contains(error) {
            show(error)
        } catch ReaderError.gone, ReaderError.readOnly, ReaderError.macOnly, ReaderError.refused {
            // Terminal rejection; do not queue for retry.
        } catch {
            // Offline or transient server error: queue latest timestamped progress to replay on reconnect.
            if cache.persistsOffline, let origin = grant?.origin {
                var snap = ensureSnapshot(origin: origin)
                snap.queuePodcastProgress(PendingPodcastProgress(
                    itemId: id,
                    position: cleanPos,
                    duration: cleanDur,
                    completed: completed,
                    key: key,
                    at: timestamp
                ))
                snapshot = snap
                saveSnapshot()
            }
        }
    }

    /// Refreshes the OAuth token to pick up any permission changes toggled on the Mac in Settings → Other devices.
    func refreshPermissions() async {
        guard ready, !busy, let current = grant, let server = ServerOrigin(current.origin) else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await renewed(current, at: server)
        } catch {
            show(error)
        }
    }

    /// Re-signs in via OAuth to ask the Mac for broader permissions (including Agent chat / approval).
    func requestMorePermissions(browser: (URL) async throws -> URL) async {
        guard ready, !busy, let before = grant, let server = ServerOrigin(before.origin) else { return }
        busy = true
        defer { busy = false }
        do {
            let request = try SignIn(origin: server, scopes: try await api.verify(server))
            let callback = try await browser(request.authorizationURL)
            let fresh = try await api.exchange(request, callback: callback)
            _ = try? await renewing?.task.value
            guard let old = grant else {
                try await remember(fresh, at: server)
                message = nil
                return
            }
            do { try store.save(fresh) }
            catch {
                _ = await giveUp(fresh.refresh, at: server)
                throw ReaderError.storage
            }
            grant = fresh
            _ = await giveUp(old.refresh, at: server)
        } catch ReaderError.declined {
            notice = Notice(title: "Permissions unchanged", message: "That sign-in was declined or expired.")
        } catch {
            notice = Notice(title: "Permissions unchanged", message: words(error))
        }
    }

    func fetchItem(id: String) async throws -> LibraryItem {
        if let loaded = items.first(where: { $0.id == id }) { return loaded }
        return try await authorized { try await api.item(id, origin: $0, access: $1) }
    }

    func agentStatus() async throws -> AgentStatus {
        try await authorized { try await api.agentStatus(origin: $0, access: $1) }
    }

    func agentModels(runtime: String? = nil) async throws -> AgentModelsResponse {
        try await authorized { try await api.agentModels(runtime: runtime, origin: $0, access: $1) }
    }

    func agentChats(archived: Bool = false) async throws -> [AgentChat] {
        try await authorized { try await api.agentChats(archived: archived, origin: $0, access: $1).items }
    }

    func createAgentChat(title: String? = nil, runtime: String? = nil) async throws -> AgentChat {
        let key = UUID().uuidString
        return try await authorized { try await api.createAgentChat(title: title, runtime: runtime, key: key, origin: $0, access: $1) }
    }

    func readAgentChat(id: String) async throws -> AgentChatDetail {
        try await authorized { try await api.readAgentChat(id, origin: $0, access: $1) }
    }

    func updateAgentChat(id: String, title: String? = nil, archived: Bool? = nil) async throws -> AgentChat {
        let key = UUID().uuidString
        return try await authorized { try await api.updateAgentChat(id, title: title, archived: archived, key: key, origin: $0, access: $1) }
    }

    func deleteAgentChat(id: String) async throws {
        let key = UUID().uuidString
        try await authorized { try await api.deleteAgentChat(id, key: key, origin: $0, access: $1) }
    }

    func streamAgentMessage(
        chatId: String?,
        question: String,
        scope: AgentRequestScope? = nil,
        runtime: String? = nil,
        model: AgentModelSelection = .unchanged,
        suggested: Bool = false,
        fresh: Bool = false,
        onEvent: @Sendable (AgentStreamEvent) async -> Void
    ) async throws {
        let key = UUID().uuidString
        try await authorized { origin, access in
            try await api.streamAgentMessage(
                chatId: chatId,
                question: question,
                scope: scope,
                runtime: runtime,
                model: model,
                suggested: suggested,
                fresh: fresh,
                key: key,
                origin: origin,
                access: access,
                onEvent: onEvent
            )
        }
    }

    func stopAgentChat(id: String) async throws -> Bool {
        let key = UUID().uuidString
        return try await authorized { try await api.stopAgentChat(id, key: key, origin: $0, access: $1) }
    }

    func decideProposal(id: String, digest: String, decision: String) async throws -> ProposalOutcome {
        let key = UUID().uuidString
        return try await authorized { try await api.decideProposal(id, digest: digest, decision: decision, key: key, origin: $0, access: $1) }
    }

    func undoAgentChange(id: String) async throws -> Bool {
        let key = UUID().uuidString
        let undone = try await authorized { try await api.undoAgentChange(id, key: key, origin: $0, access: $1) }
        if undone { await loadSources() }
        return undone
    }

    func addSearchFeed(chatId: String, messageId: String, url: String) async throws -> SearchFeedAddResult {
        let key = UUID().uuidString
        let outcome = try await authorized { try await api.addSearchFeed(chatId: chatId, messageId: messageId, url: url, key: key, origin: $0, access: $1) }
        if outcome.status == "added" { await loadSources() }
        return outcome
    }

    func planConnection(input: String, kind: String? = nil) async throws -> ConnectionPlan {
        let key = UUID().uuidString
        return try await authorized { try await api.planConnection(input: input, kind: kind, key: key, origin: $0, access: $1) }
    }

    func addPlannedSource(_ planned: PlannedSource) async throws -> AddedSourceRef {
        let addKey = UUID().uuidString
        let source = try await authorized { try await api.addSource(planned, key: addKey, origin: $0, access: $1) }
        let syncKey = UUID().uuidString
        _ = try? await authorized { try await api.syncSource(source.id, key: syncKey, origin: $0, access: $1) }
        await loadSources()
        return source
    }

    func directorySearch(query: String, kind: String) async throws -> DirectorySearchResult {
        let key = UUID().uuidString
        return try await authorized { try await api.directorySearch(query: query, kind: kind, key: key, origin: $0, access: $1) }
    }

    func directoryAdd(kind: String, feedUrl: String) async throws -> DirectoryAddResult {
        let addKey = UUID().uuidString
        let outcome = try await authorized { try await api.directoryAdd(kind: kind, feedUrl: feedUrl, key: addKey, origin: $0, access: $1) }
        if outcome.status == "added", let source = outcome.source, outcome.existing != true {
            let syncKey = UUID().uuidString
            _ = try? await authorized { try await api.syncSource(source.id, key: syncKey, origin: $0, access: $1) }
        }
        if outcome.status == "added" { await loadSources() }
        return outcome
    }

    func loadCatalog() async throws -> [CatalogSection] {
        try await authorized { try await api.catalog(origin: $0, access: $1).sections }
    }

    func addCatalogEntry(_ entry: CatalogEntryItem) async throws -> AddedSourceRef {
        let planned = PlannedSource(connectorId: entry.connectorId, name: entry.name, config: entry.config)
        return try await addPlannedSource(planned)
    }

    func setSourceEnabled(_ source: LibrarySource, enabled: Bool) async throws {
        let key = UUID().uuidString
        _ = try await authorized { try await api.updateSource(source.id, enabled: enabled, key: key, origin: $0, access: $1) }
        await loadSources()
    }

    func podcastQueue() async throws -> [PodcastQueueEntry] {
        try await authorized { try await api.podcastQueue(origin: $0, access: $1).items }
    }

    func imageData(for path: String) async -> Data? {
        guard connected, let origin = grant?.origin else { return nil }
        let key = origin + "|" + path
        return await images.load(key: key) { [weak self] etag in
            guard let self else { return nil }
            return try? await self.authorized { try await self.api.image(path: path, etag: etag, origin: $0, access: $1) }
        }
    }

    func retry() async {
        await read(retrySelection.0, more: retrySelection.1, sourceId: selectedSourceId, query: activeQuery)
        if !offline && cache.persistsOffline { await syncChanges() }
    }

    /// Pulls incremental updates since the stored cursor via `GET /api/v1/changes`.
    func syncChanges() async {
        guard cache.persistsOffline, connected, !syncing, let origin = grant?.origin else { return }
        syncing = true
        defer { syncing = false }
        let began = session
        var cursor = ensureSnapshot(origin: origin).cursor
        var pages = 0
        var needsReload = false
        do {
            while pages < 10 {
                pages += 1
                let feed = try await authorized { try await api.changes(since: cursor, origin: $0, access: $1) }
                guard session == began else { return }
                var latest = ensureSnapshot(origin: origin)
                if feed.reset {
                    latest.collections.removeAll()
                    latest.texts.removeAll()
                    latest.textOrder.removeAll()
                    latest.cursor = feed.cursor
                    snapshot = latest
                    needsReload = true
                    break
                }
                for updated in feed.items {
                    latest.apply(updated)
                    if let idx = items.firstIndex(where: { $0.id == updated.id }) {
                        var merged = items[idx]
                        merged.read = updated.read ?? merged.read
                        merged.saved = updated.saved ?? merged.saved
                        merged.hasText = updated.hasText ?? merged.hasText
                        merged.textWhole = updated.textWhole ?? merged.textWhole
                        merged.textTruncated = updated.textTruncated ?? merged.textTruncated
                        items[idx] = merged
                    }
                }
                for removed in feed.gone where removed.kind == "item" {
                    latest.removeItem(id: removed.id)
                    items.removeAll { $0.id == removed.id }
                }
                cursor = feed.cursor
                latest.cursor = feed.cursor
                snapshot = latest
                if !feed.more { break }
            }
            var latest = ensureSnapshot(origin: origin)
            latest.syncedAt = Date()
            snapshot = latest
            lastSyncedAt = latest.syncedAt
            offline = false
            saveSnapshot()
            if needsReload && !busy { await read(collection) }
        } catch let error as ReaderError where Self.endsSignIn.contains(error) {
            show(error)
        } catch {
            // Non-fatal: incremental sync will retry on next foreground or refresh.
        }
    }

    /// Replays queued offline read/save changes and podcast playback progress with their original `at` timestamps and idempotency keys.
    func flushPendingChanges() async {
        guard cache.persistsOffline, canChange, !flushing, let current = snapshot,
              (!current.pendingChanges.isEmpty || !current.pendingPodcastProgress.isEmpty) else { return }
        flushing = true
        defer { flushing = false }
        let began = session
        var resolvedChangeKeys: Set<String> = []
        var failedNetwork = false
        for pending in current.pendingChanges {
            guard session == began else { return }
            if failedNetwork { break }
            do {
                let answer = try await authorized { try await api.change(pending.id, pending.change, key: pending.key, at: pending.at, origin: $0, access: $1) }
                guard session == began else { return }
                resolvedChangeKeys.insert(pending.key)
                applyUpdatedItem(id: pending.id, read: answer.read, saved: answer.saved)
            } catch let error as ReaderError where Self.endsSignIn.contains(error) {
                show(error)
                return
            } catch ReaderError.gone, ReaderError.readOnly, ReaderError.macOnly, ReaderError.refused {
                // Terminal server rejection for this queued item; drop it rather than retrying forever.
                resolvedChangeKeys.insert(pending.key)
            } catch {
                failedNetwork = true
            }
        }
        var resolvedPodcastKeys: Set<String> = []
        for pending in current.pendingPodcastProgress {
            guard session == began else { return }
            if failedNetwork { break }
            do {
                try await authorized {
                    try await api.savePodcastProgress(
                        pending.itemId,
                        position: pending.position,
                        duration: pending.duration,
                        completed: pending.completed,
                        at: pending.at,
                        key: pending.key,
                        origin: $0,
                        access: $1
                    )
                }
                guard session == began else { return }
                resolvedPodcastKeys.insert(pending.key)
            } catch let error as ReaderError where Self.endsSignIn.contains(error) {
                show(error)
                return
            } catch ReaderError.gone, ReaderError.readOnly, ReaderError.macOnly, ReaderError.refused {
                // Terminal server rejection; drop it rather than retrying forever.
                resolvedPodcastKeys.insert(pending.key)
            } catch {
                failedNetwork = true
            }
        }
        guard session == began, var updated = snapshot else { return }
        if !resolvedChangeKeys.isEmpty {
            updated.pendingChanges.removeAll { resolvedChangeKeys.contains($0.key) }
        }
        if !resolvedPodcastKeys.isEmpty {
            updated.pendingPodcastProgress.removeAll { resolvedPodcastKeys.contains($0.key) }
        }
        snapshot = updated
        saveSnapshot()
    }

    func clearCachedArticles() {
        Task { await images.clear() }
        guard var current = snapshot else { cache.clear(); return }
        current.collections.removeAll()
        current.texts.removeAll()
        current.textOrder.removeAll()
        current.cursor = nil
        snapshot = current
        saveSnapshot()
    }

    private func applyUpdatedItem(id: String, read: Bool?, saved: Bool?) {
        if let index = items.firstIndex(where: { $0.id == id }) {
            var updated = items[index]
            if let read { updated.read = read }
            if let saved { updated.saved = saved }
            items[index] = updated
        }
        if var snap = snapshot {
            for (key, var list) in snap.collections {
                if let index = list.firstIndex(where: { $0.id == id }) {
                    var updated = list[index]
                    if let read { updated.read = read }
                    if let saved { updated.saved = saved }
                    list[index] = updated
                    snap.collections[key] = list
                }
            }
            snapshot = snap
            saveSnapshot()
        }
    }

    /// Makes one request with this device's access token. A token about to run out is swapped first, and one the
    /// server turns away gets one swap and one more try. When that fails too, the device is signed out. A request only
    /// ever ends the sign-in it used: one given up or replaced while it was on its way is left alone.
    private func authorized<T: Sendable>(_ call: (ServerOrigin, String) async throws -> T) async throws -> T {
        guard var current = grant, let origin = ServerOrigin(current.origin) else { throw ReaderError.signedOut }
        let began = session
        do {
            let swapped = current.expires.timeIntervalSinceNow < 30
            if swapped { current = try await renewed(current, at: origin) }
            do { return try await call(origin, current.access) }
            catch ReaderError.signedOut where !swapped || grant?.refresh != current.refresh {
                guard session == began else { throw Superseded() }
                current = try await renewed(current, at: origin)
                return try await call(origin, current.access)
            }
        } catch ReaderError.signedOut {
            guard session == began, grant?.refresh == current.refresh else { throw Superseded() }
            try clear()
            throw ReaderError.signedOut
        }
    }

    /// Reloads the shared Keychain grant if another process (such as the Share Extension) rotated the refresh token.
    func reloadSharedGrantIfNewer() {
        guard let held = grant, let stored = try? store.load(),
              stored.origin == held.origin, stored.refresh != held.refresh else { return }
        grant = stored
    }

    /// The tokens to use in place of `old`: what's held when that's already newer, or a swap. One swap at a time,
    /// because two at once with the same token leave only the second answer's tokens working, so a list and an article
    /// asking together share the one.
    private func renewed(_ old: Grant, at origin: ServerOrigin) async throws -> Grant {
        // Another library's tokens are never this request's to send.
        guard let held = grant, held.origin == old.origin else { throw Superseded() }
        if held.refresh != old.refresh { return held }
        // Adopt tokens already rotated in the shared Keychain by the Share Extension so we never replay a stale refresh token.
        if let stored = try? store.load(), stored.origin == old.origin, stored.refresh != old.refresh {
            grant = stored
            return stored
        }
        if let renewing, renewing.token == old.refresh { return try await renewing.task.value }
        let began = session
        let task = Task {
            let fresh = try await swap(old.refresh, at: origin)
            // Signed out, or signed in again, while the answer was on its way. These tokens continue a sign-in that
            // was given up, so they're given up too, and never saved over what's held now.
            guard session == began, grant?.refresh == old.refresh else {
                await giveUp(fresh.refresh, at: origin)
                throw Superseded()
            }
            try await remember(fresh, at: origin)
            return fresh
        }
        renewing = (old.refresh, task)
        defer { if renewing?.token == old.refresh { renewing = nil } }
        return try await task.value
    }

    /// Swaps a refresh token for new tokens. When no answer comes the Mac may have swapped it all the same, and it
    /// takes the old one again only for a minute (`REFRESH_GRACE_MS` in `src/core/devices.ts`). After that the old one
    /// signs this device out. So it's sent again at once, not left for whenever the next request happens to be.
    private func swap(_ token: String, at origin: ServerOrigin) async throws -> Grant {
        do { return try await api.refresh(origin, token: token) }
        catch let error as ReaderError { throw error }
        catch { return try await api.refresh(origin, token: token) }
    }

    private func fetch(_ selection: Collection, append: Bool, sourceId: String? = nil, query: String? = nil) async throws {
        let cursor = append ? nextAfter : nil
        let began = session
        // A server only gains abilities, so one it lacked is asked about again when a list is read afresh. That way a
        // Mac updated since is noticed without signing out.
        if !append, capabilities?.contains("item-text") != true { capabilities = nil }
        let trimmedQuery = query?.trimmingCharacters(in: .whitespacesAndNewlines)
        let page = try await authorized { try await api.items(selection, origin: $0, access: $1, cursor: cursor, sourceId: sourceId, query: trimmedQuery) }
        guard session == began else { throw Superseded() }
        var ids = Set(append ? items.map(\.id) : [])
        let fresh = page.items.filter { ids.insert($0.id).inserted }
        items = append ? items + fresh : fresh
        collection = selection
        nextAfter = page.nextAfter == cursor ? nil : page.nextAfter
        let isDefaultView = sourceId == nil && (trimmedQuery?.isEmpty ?? true)
        if cache.persistsOffline, isDefaultView, let origin = grant?.origin {
            var current = ensureSnapshot(origin: origin)
            current.collections[selection.rawValue] = items
            current.syncedAt = Date()
            snapshot = current
            lastSyncedAt = current.syncedAt
            saveSnapshot()
        }
    }

    /// The text the library holds for the item being opened, where the server has it. Nil leaves the summary showing:
    /// an older server, text that has gone, and a library out of reach all look the same, and none is worth an error.
    func text(for item: LibraryItem) async -> ItemText? {
        if cache.persistsOffline, let cached = snapshot?.texts[item.id] { return cached }
        guard item.hasText == true, let current = grant, let origin = ServerOrigin(current.origin) else { return nil }
        let began = session
        do {
            if capabilities == nil {
                let found = try await api.capabilities(origin)
                guard session == began else { return nil }
                capabilities = found
            }
            guard capabilities?.contains("item-text") == true else { return nil }
            let text = try await authorized { try await api.text(of: item.id, origin: $0, access: $1) }
            guard text.itemId == item.id else { return nil }
            if cache.persistsOffline, session == began {
                var snap = ensureSnapshot(origin: current.origin)
                snap.storeText(text)
                snapshot = snap
                saveSnapshot()
            }
            return text
        } catch let error as ReaderError where Self.endsSignIn.contains(error) {
            // This request is what found the sign-in had ended, so the screen it leaves says why.
            show(error)
            return nil
        } catch { return nil }
    }

    /// What a request throws once it has signed this device out.
    private static let endsSignIn: [ReaderError] = [.signedOut, .revokedLocally, .storage]

    /// Marks an item read or saved, or takes that back. The change has one key however many times it's sent, so an
    /// answer lost on the way is asked for again and the change is still made once. Returns the item as the library
    /// now has it, or nil when it didn't change or there's no telling.
    @discardableResult
    func change(_ item: LibraryItem, _ change: ItemChange) async -> LibraryItem? {
        guard canChange, !changing.contains(item.id) else { return nil }
        changing.insert(item.id)
        defer { changing.remove(item.id) }
        let began = session
        let key = UUID().uuidString
        let changedAt = Date()
        var resent = 0
        // Signed out while it was on its way: nothing more is sent, least of all to another library.
        while session == began {
            do {
                let answer = try await authorized { try await api.change(item.id, change, key: key, origin: $0, access: $1) }
                guard session == began else { return nil }
                var updated = item
                updated.read = answer.read
                updated.saved = answer.saved
                applyUpdatedItem(id: item.id, read: answer.read, saved: answer.saved)
                return updated
            } catch ReaderError.busy where resent < 2 {
                // The first send is still running. The same key asks for its answer once it has one.
                resent += 1
                try? await Task.sleep(for: pause)
            } catch ReaderError.busy {
                // Still running after three asks, so it may yet be made.
                notice = .unconfirmed
                return nil
            } catch let error as ReaderError {
                refused(error, item: item, change: change)
                return nil
            } catch is Superseded {
                return nil
            } catch _ where resent < 1 {
                // No answer came, so there's no telling whether the change was made. The same key finds out.
                resent += 1
            } catch {
                if cache.persistsOffline, let origin = grant?.origin {
                    var snap = ensureSnapshot(origin: origin)
                    snap.pendingChanges.append(PendingItemChange(id: item.id, change: change, key: key, at: changedAt))
                    snapshot = snap
                    var optimistic = item
                    switch change {
                    case .read(let value): optimistic.read = value
                    case .saved(let value): optimistic.saved = value
                    }
                    applyUpdatedItem(id: item.id, read: optimistic.read, saved: optimistic.saved)
                    offline = true
                    return optimistic
                }
                notice = .unconfirmed
                return nil
            }
        }
        return nil
    }

    private func refused(_ error: ReaderError, item: LibraryItem, change: ItemChange) {
        switch error {
        case .signedOut, .revokedLocally, .storage:
            show(error)
        case .response:
            // The library answered and the answer couldn't be read, so the change may have been made.
            notice = .unconfirmed
        case .readOnly:
            // The Mac no longer allows changes, so stop offering them until this device signs in again.
            if let current = grant?.readingOnly {
                grant = current
                try? store.save(current)
            }
            notice = .notChanged(words(error))
        case .macOnly where change == .saved(false):
            unsaveOnMac.insert(item.id)
            notice = .notChanged("Unsave this on your Mac. Its connection keeps things for a limited time, so unsaving it could remove it for good.")
        case .gone:
            items.removeAll { $0.id == item.id }
            gone.insert(item.id)
            notice = .notChanged(words(error))
        default:
            notice = .notChanged(words(error))
        }
    }

    func signOut() async {
        guard !busy, grant != nil else { return }
        busy = true
        message = nil
        defer { busy = false }
        // A swap on its way finishes first, so the token given up is one the Mac still knows.
        _ = try? await renewing?.task.value
        reloadSharedGrantIfNewer()
        guard let current = grant, let origin = ServerOrigin(current.origin) else { return }
        // Best-effort revoke on the Mac; always allow disconnecting locally even if the Mac is unreachable.
        try? await api.revoke(origin, token: current.refresh)
        do { try clear() }
        catch { show(error) }
    }

    private func clear() throws {
        session += 1
        grant = nil
        snapshot = nil
        sources = []
        selectedSourceId = nil
        activeQuery = ""
        offline = false
        lastSyncedAt = nil
        pendingChangeCount = 0
        items.removeAll()
        nextAfter = nil
        collection = .today
        capabilities = nil
        unsaveOnMac.removeAll()
        gone.removeAll()
        cache.clear()
        Task { await images.clear() }
        if cache.persistsOffline {
            Task { await PodcastAudioStore().removeAll() }
        }
        do { try store.remove() }
        catch { ready = false; throw error }
    }

    private func words(_ error: Error) -> String {
        (error as? ReaderError)?.errorDescription ?? ReaderError.unavailable.errorDescription ?? ""
    }

    private func show(_ error: Error) {
        if error is Superseded { return }
        message = words(error)
    }
}
