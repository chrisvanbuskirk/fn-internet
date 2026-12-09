import Foundation
import Security
import Testing
@testable import FnInternet

private let origin = ServerOrigin("https://studio.example.ts.net:8444")!

/// Answers in order. A nil is a request whose answer never arrives, as on a connection that drops.
actor FixtureHTTP: HTTPClient {
    private let replies: [HTTPReply?]
    private(set) var requests: [URLRequest] = []
    init(_ replies: [HTTPReply?]) { self.replies = replies }
    func send(_ request: URLRequest, limit: Int) throws -> HTTPReply {
        requests.append(request)
        guard replies.indices.contains(requests.count - 1) else { throw ReaderError.response }
        guard let reply = replies[requests.count - 1] else { throw URLError(.networkConnectionLost) }
        return reply
    }
}

/// Answers by what was asked, and holds back the answers it's told to until released, so several requests can be on
/// their way at once. `answer` also gets how many requests that path has had, counting this one. Once released it
/// holds nothing more, so a request that arrives late can't leave a test waiting for ever.
actor HeldHTTP: HTTPClient {
    private let holds: @Sendable (URLRequest) -> Bool
    private let answer: @Sendable (URLRequest, Int) -> HTTPReply?
    private(set) var requests: [URLRequest] = []
    private var held: [CheckedContinuation<Void, Never>] = []
    private var released = false
    var waiting: Int { held.count }
    init(holding holds: @escaping @Sendable (URLRequest) -> Bool, answer: @escaping @Sendable (URLRequest, Int) -> HTTPReply?) {
        self.holds = holds
        self.answer = answer
    }
    func send(_ request: URLRequest, limit: Int) async throws -> HTTPReply {
        requests.append(request)
        let nth = requests.filter { $0.url?.path == request.url?.path }.count
        if !released && holds(request) { await withCheckedContinuation { held.append($0) } }
        guard let reply = answer(request, nth) else { throw URLError(.networkConnectionLost) }
        return reply
    }
    func release() {
        released = true
        let waiting = held
        held = []
        for one in waiting { one.resume() }
    }
}

/// Waits for something to be so, and gives up after five seconds, so a test fails where it would otherwise hang.
@MainActor func eventually(_ condition: () async -> Bool) async -> Bool {
    let end = ContinuousClock.now + .seconds(5)
    while ContinuousClock.now < end {
        if await condition() { return true }
        await Task.yield()
    }
    return false
}

func response(_ status: Int, _ json: String) -> HTTPReply { HTTPReply(status: status, body: Data(json.utf8)) }
/// What a request's form or JSON body says.
func sent(_ request: URLRequest) -> String { request.httpBody.flatMap { String(data: $0, encoding: .utf8) } ?? "" }
final class MemoryStore: GrantStore {
    var stored: Grant?
    /// A Keychain that can't be written, as when the iPhone is locked.
    var failing = false
    func load() -> Grant? { stored }
    func save(_ grant: Grant) throws {
        if failing { throw ReaderError.storage }
        stored = grant
    }
    func remove() { stored = nil }
}

func grant(_ access: String, _ refresh: String, scope: String = "library.read", expiresIn: Int = 3600) throws -> Grant {
    try Grant(origin: origin, tokens: DeviceTokens(access_token: access, refresh_token: refresh, expires_in: expiresIn, scope: scope, token_type: "Bearer"))
}

struct ClientTests {
    @Test func upNextReadsTheHostsOrderWithLibraryReadAccess() async throws {
        let body = #"{"revision":"fixture","items":[{"id":"b","title":"Second","sourceName":"Show","downloaded":true},{"id":"a","title":"First","sourceName":"Show","downloaded":false}]}"#
        let http = FixtureHTTP([response(200, body), response(404, "{}")])
        let api = LibraryAPI(http: http)
        let page = try await api.items(.upNext, origin: origin, access: "phone", cursor: nil)
        #expect(page.items.map(\.id) == ["b", "a"] && page.nextAfter == nil)
        let request = try #require(await http.requests.first)
        #expect(request.url?.path == "/api/v1/podcasts/queue" && request.httpMethod == "GET")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer phone")
        await #expect(throws: ReaderError.queueUnavailable) {
            try await api.items(.upNext, origin: origin, access: "phone", cursor: nil)
        }
    }

    @Test func todayUsesTheServersDayAndOriginalLinksOpenOnlyWebAddresses() throws {
        #expect(Collection.today.address(at: origin, cursor: nil).absoluteString == origin.id + "/api/v1/edition")
        func original(_ address: String) -> URL? {
            LibraryItem(id: "story", title: "Story", sourceName: "Example", summary: nil,
                        author: nil, publishedAt: nil, url: address).original
        }
        #expect(original("https://example.org/article")?.absoluteString == "https://example.org/article")
        for address in ["javascript:alert(1)", "file:///private/story", "https://user:secret@example.org/story", "/story"] {
            #expect(original(address) == nil)
        }
    }

    @Test @MainActor func discoveryAcceptsOnlyAnOverlaySenderAndExactServeOrigin() {
        let message = Data(("fn-internet/1 " + origin.id).utf8)
        #expect(TailnetDiscovery.announcement(message, from: "100.64.2.3") == origin)
        #expect(TailnetDiscovery.announcement(message, from: "fd7a:115c:a1e0::123") == origin)
        for ip in ["192.168.1.3", "100.128.0.1", "100.63.255.255", "::1"] {
            #expect(TailnetDiscovery.announcement(message, from: ip) == nil)
        }
        for address in ["http://studio.example.ts.net", "https://studio.example.ts.net.evil.test", "https://evil@studio.example.ts.net",
                        origin.id + "/", origin.id + "?token=a", origin.id + "#x", origin.id + "\n", "https://studio.example.ts.net:99999"] {
            #expect(ServerOrigin(address) == nil)
        }
        #expect(TailnetDiscovery.announcement(Data("fn-internet/2 fake".utf8), from: "100.64.2.3") == nil)
    }

    @Test func independentSignInsValidateCallbackStateAndAskToReadAndChange() throws {
        let first = try SignIn(origin: origin), second = try SignIn(origin: origin)
        #expect(first.state != second.state && first.verifier != second.verifier)
        let query = URLComponents(url: first.authorizationURL, resolvingAgainstBaseURL: false)!.queryItems!
        #expect(query.first(where: { $0.name == "scope" })?.value == "library.read library.write agent agent.approve")
        #expect(first.authorizationURL.absoluteString.contains("scope=library.read%20library.write%20agent%20agent.approve"))
        #expect(query.first(where: { $0.name == "code_challenge_method" })?.value == "S256")
        #expect(!first.authorizationURL.absoluteString.contains(first.verifier))
        let valid = URL(string: SignIn.callback + "?code=sample&state=" + first.state)!
        #expect(try first.code(from: valid) == "sample")
        #expect(throws: ReaderError.signIn) { try second.code(from: valid) }
        for invalid in ["fninternet://other/callback", "fninternet://oauth/other", "fninternet://user@oauth/callback", "fninternet://oauth:443/callback"] {
            #expect(throws: ReaderError.signIn) { try first.code(from: URL(string: invalid + "?code=x&state=" + first.state)!) }
        }
        #expect(throws: ReaderError.signIn) { try first.code(from: URL(string: valid.absoluteString + "&state=x")!) }
        #expect(throws: ReaderError.declined) { try first.code(from: URL(string: SignIn.callback + "?error=access_denied&state=" + first.state)!) }
    }

    @Test func refusesMetadataThatWouldSendACodeToAnotherHost() async {
        let identity = response(200, #"{"name":"fn-internet","apiVersion":"v1","tailscaleOrigin":"https://studio.example.ts.net:8444","capabilities":["sign-in"]}"#)
        let meta = response(200, #"{"issuer":"https://studio.example.ts.net:8444","authorization_endpoint":"https://other.example.ts.net/oauth/authorize","token_endpoint":"https://studio.example.ts.net:8444/oauth/token","revocation_endpoint":"https://studio.example.ts.net:8444/oauth/revoke","code_challenge_methods_supported":["S256"],"scopes_supported":["library.read"],"grant_types_supported":["refresh_token","authorization_code"],"response_types_supported":["code"]}"#)
        let http = FixtureHTTP([identity, meta])
        await #expect(throws: ReaderError.identity) { try await LibraryAPI(http: http).verify(origin) }
        let requests = await http.requests
        #expect(requests.count == 2 && requests.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == nil })
    }

    @Test @MainActor func rotatedGrantIsSavedBeforeRetryAndRevocationClearsContent() async throws {
        let store = MemoryStore()
        store.stored = try grant("first", "refresh-one")
        let http = FixtureHTTP([response(401, "{}"),
            response(200, #"{"access_token":"second","refresh_token":"refresh-two","scope":"library.read","token_type":"Bearer","expires_in":3600}"#),
            response(200, #"{"items":[{"id":"a","title":"One story","sourceName":"A synthetic source"}]}"#),
            response(401, "{}"), response(400, #"{"error":"invalid_grant"}"#)])
        let model = LibraryModel(api: .init(http: http), store: store)
        await model.restore()
        #expect(model.items.map(\.title) == ["One story"])
        #expect(store.stored?.refresh == "refresh-two")
        let requests = await http.requests
        #expect(requests.map { $0.value(forHTTPHeaderField: "Authorization") } == ["Bearer first", nil, "Bearer second"])
        await model.read(.saved)
        #expect(!model.connected && model.items.isEmpty && store.stored == nil)
    }

    @Test @MainActor func cursorPagesPreserveServerOrderAndSignOutRevokes() async throws {
        let store = MemoryStore()
        store.stored = try grant("reader", "refresh")
        let http = FixtureHTTP([response(200, #"{"items":[]}"#),
            response(200, #"{"items":[{"id":"1","title":"First","sourceName":"Feed"}],"nextAfter":"p1"}"#),
            response(200, #"{"items":[{"id":"1","title":"First","sourceName":"Feed"},{"id":"2","title":"Second","sourceName":"Feed"}],"nextAfter":null}"#),
            response(200, "{}")])
        let model = LibraryModel(api: .init(http: http), store: store)
        await model.restore()
        await model.read(.rss)
        await model.read(.rss, more: true)
        #expect(model.items.map(\.id) == ["1","2"] && !model.canLoadMore)
        await model.signOut()
        let requests = await http.requests
        #expect(requests[2].url?.query()?.contains("after=p1") == true)
        #expect(requests[2].url?.query()?.contains("connectorId=rss") == true)
        #expect(requests.last?.url?.path == "/oauth/revoke" && store.stored == nil)
    }

    @Test func keychainSavePreservesExistingGrantOnWriteFailureAndCleansLegacyAfterSuccess() throws {
        final class FakeKeychainBackend: KeychainBackend {
            let defaultGroup = "TEAM.com.fninternet.reader.shared"
            var items: [String: Data] = [:]
            var failAdd: OSStatus?
            var failUpdate: OSStatus?
            var addCount = 0
            var updateCount = 0
            var deleteCount = 0

            func copyMatching(_ query: [String: Any]) -> (OSStatus, Any?) {
                if let group = query[kSecAttrAccessGroup as String] as? String {
                    guard let data = items[group] else { return (errSecItemNotFound, nil) }
                    return (errSecSuccess, [kSecAttrAccessGroup as String: group, kSecValueData as String: data])
                }
                if (query[kSecMatchLimit as String] as? String) == (kSecMatchLimitAll as String) {
                    if items.isEmpty { return (errSecItemNotFound, nil) }
                    let entries: [[String: Any]] = items.map { group, data in
                        [kSecAttrAccessGroup as String: group, kSecValueData as String: data]
                    }
                    return (errSecSuccess, entries)
                }
                guard let (group, data) = items.first(where: { $0.key == defaultGroup }) ?? items.first else {
                    return (errSecItemNotFound, nil)
                }
                return (errSecSuccess, [kSecAttrAccessGroup as String: group, kSecValueData as String: data])
            }

            func add(_ query: [String: Any]) -> (OSStatus, Any?) {
                addCount += 1
                let group = (query[kSecAttrAccessGroup as String] as? String) ?? defaultGroup
                if items[group] != nil { return (errSecDuplicateItem, nil) }
                if let failAdd { return (failAdd, nil) }
                guard let data = query[kSecValueData as String] as? Data else { return (errSecParam, nil) }
                items[group] = data
                return (errSecSuccess, [kSecAttrAccessGroup as String: group])
            }

            func update(_ query: [String: Any], attributes: [String: Any]) -> OSStatus {
                updateCount += 1
                if let failUpdate { return failUpdate }
                guard let data = attributes[kSecValueData as String] as? Data else { return errSecParam }
                if let group = query[kSecAttrAccessGroup as String] as? String {
                    guard items[group] != nil else { return errSecItemNotFound }
                    items[group] = data
                    return errSecSuccess
                }
                guard !items.isEmpty else { return errSecItemNotFound }
                for group in items.keys { items[group] = data }
                return errSecSuccess
            }

            func delete(_ query: [String: Any]) -> OSStatus {
                deleteCount += 1
                if let group = query[kSecAttrAccessGroup as String] as? String {
                    return items.removeValue(forKey: group) != nil ? errSecSuccess : errSecItemNotFound
                }
                let had = !items.isEmpty
                items.removeAll()
                return had ? errSecSuccess : errSecItemNotFound
            }
        }

        let oldGrant = try grant("old-access", "old-refresh")
        let newGrant = try grant("new-access", "new-refresh")

        // 1. Update failure in default group leaves prior grant intact without deleting it.
        let updateFailBackend = FakeKeychainBackend()
        let updateFailStore = PhoneKeychain(backend: updateFailBackend)
        try updateFailStore.save(oldGrant)
        updateFailBackend.failUpdate = errSecInteractionNotAllowed
        #expect(throws: ReaderError.storage) { try updateFailStore.save(newGrant) }
        #expect(updateFailBackend.deleteCount == 0)
        #expect(try updateFailStore.load()?.refresh == "old-refresh")

        // 2. Successful update in place replaces grant without deleting.
        updateFailBackend.failUpdate = nil
        try updateFailStore.save(newGrant)
        #expect(updateFailBackend.deleteCount == 0)
        #expect(try updateFailStore.load()?.refresh == "new-refresh")

        // 3. Add failure when only a legacy-group item exists preserves the legacy grant.
        let legacyBackend = FakeKeychainBackend()
        let legacyGroup = "TEAM.com.fninternet.reader"
        legacyBackend.items[legacyGroup] = try JSONEncoder().encode(oldGrant)
        let legacyStore = PhoneKeychain(backend: legacyBackend)
        legacyBackend.failAdd = errSecInteractionNotAllowed
        #expect(throws: ReaderError.storage) { try legacyStore.save(newGrant) }
        #expect(legacyBackend.deleteCount == 0)
        #expect(legacyBackend.items[legacyGroup] != nil)

        // 4. Successful save migrates into shared group first, then cleans up legacy group.
        legacyBackend.failAdd = nil
        try legacyStore.save(newGrant)
        #expect(legacyBackend.items[legacyBackend.defaultGroup] != nil)
        #expect(legacyBackend.items[legacyGroup] == nil)
        #expect(try legacyStore.load()?.refresh == "new-refresh")
    }

    @Test @MainActor func tailnetDiscoveryUpdatesCallbackClosureOnRestart() {
        let discovery = TailnetDiscovery()
        var firstCalls = 0
        var secondCalls = 0
        _ = discovery.update { _, _ in firstCalls += 1 }
        _ = discovery.update { _, _ in secondCalls += 1 }
        discovery.deliverHint(origin, peer: "100.64.2.3")
        #expect(firstCalls == 0 && secondCalls == 1)
        discovery.stop()
        discovery.deliverHint(origin, peer: "100.64.2.3")
        #expect(secondCalls == 1)
    }

    @Test func libraryItemDisplayDateParsesFractionalStandardAndOffsetISO() {
        let frac = LibraryItem(id: "1", title: "A", sourceName: "S", summary: nil, author: nil, publishedAt: "2026-12-07T10:15:30.250Z", url: nil)
        let std = LibraryItem(id: "2", title: "B", sourceName: "S", summary: nil, author: nil, publishedAt: "2026-12-07T10:15:30Z", url: nil)
        let offset = LibraryItem(id: "3", title: "C", sourceName: "S", summary: nil, author: nil, publishedAt: "2026-12-07T12:15:30+02:00", url: nil)
        let bad = LibraryItem(id: "4", title: "D", sourceName: "S", summary: nil, author: nil, publishedAt: "not-a-date", url: nil)
        #expect(frac.displayDate != nil)
        #expect(std.displayDate != nil)
        #expect(offset.displayDate == std.displayDate)
        #expect(bad.displayDate == nil)
    }
}
