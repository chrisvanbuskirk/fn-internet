import Foundation
import Testing
@testable import FnInternet

private let server = ServerOrigin("https://studio.example.ts.net:8444")!
private let both = "library.read library.write"

private func identity(_ capabilities: String) -> HTTPReply {
    response(200, #"{"name":"fn-internet","apiVersion":"v1","tailscaleOrigin":"https://studio.example.ts.net:8444","capabilities":[\#(capabilities)]}"#)
}
private func metadata(scopes: String) -> HTTPReply {
    response(200, #"{"issuer":"https://studio.example.ts.net:8444","authorization_endpoint":"https://studio.example.ts.net:8444/oauth/authorize","token_endpoint":"https://studio.example.ts.net:8444/oauth/token","revocation_endpoint":"https://studio.example.ts.net:8444/oauth/revoke","code_challenge_methods_supported":["S256"],"scopes_supported":[\#(scopes)],"grant_types_supported":["refresh_token","authorization_code"],"response_types_supported":["code"]}"#)
}
private func tokens(_ access: String, _ refresh: String, scope: String) -> HTTPReply {
    response(200, #"{"access_token":"\#(access)","refresh_token":"\#(refresh)","expires_in":3600,"scope":"\#(scope)","token_type":"Bearer"}"#)
}
private func stored(_ id: String, read: Bool = false, saved: Bool = false, more: String = "") -> String {
    #"{"id":"\#(id)","title":"A synthetic story","sourceName":"Example","summary":"The summary.","read":\#(read),"saved":\#(saved)\#(more)}"#
}
private func asked(_ name: String, in address: URL) -> String? {
    URLComponents(url: address, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == name })?.value
}
/// The Mac approved, or declined, and the browser comes back to the app.
private func comeBack(_ address: URL, _ answer: String = "code=approved") -> URL {
    URL(string: SignIn.callback + "?" + answer + "&state=" + (asked("state", in: address) ?? ""))!
}
private func list(_ items: String...) -> HTTPReply { response(200, #"{"items":[\#(items.joined(separator: ","))]}"#) }

/// A reader signed in and showing one list, with the answers that follow.
@MainActor private func reader(scope: String, showing: HTTPReply, then replies: [HTTPReply?]) async throws -> (LibraryModel, FixtureHTTP, MemoryStore) {
    let store = MemoryStore()
    store.stored = try grant("phone", "refresh-one", scope: scope)
    let http = FixtureHTTP([showing] + replies)
    let model = LibraryModel(api: .init(http: http), store: store, pause: .milliseconds(1))
    await model.restore()
    return (model, http, store)
}

struct ReadAndChangeTests {
    // Step 1: an article's whole text.

    @Test @MainActor func textIsFetchedForAnItemThatHasItFromAServerThatCan() async throws {
        let text = response(200, #"{"itemId":"a","text":"First paragraph.\n<b>Not</b> **markup** [here](https://example.org).\n\nLast.","truncated":false,"whole":true,"origin":"feed","keptAt":"2026-11-28T10:00:00.000Z"}"#)
        let (model, http, _) = try await reader(scope: "library.read", showing: list(stored("a", more: #","hasText":true,"textWhole":true"#), stored("b")),
                                                then: [identity(#""sign-in","item-text","item-text.whole""#), text, text])
        // An item without text asks for nothing.
        #expect(await model.text(for: model.items[1]) == nil)
        #expect(await http.requests.count == 1)
        let found = try #require(await model.text(for: model.items[0]))
        #expect(found.paragraphs == ["First paragraph.", "<b>Not</b> **markup** [here](https://example.org).", "Last."])
        #expect(found.note(for: model.items[0]) == "The whole article, from this site’s feed, kept in your library.")
        // What the server can do is asked once, without the token, and the text is read with it.
        #expect(await model.text(for: model.items[0]) != nil)
        let sent = await http.requests
        #expect(sent.map(\.url?.path) == ["/api/v1/edition", "/api/v1/server", "/api/v1/items/a/text", "/api/v1/items/a/text"])
        #expect(sent[1].value(forHTTPHeaderField: "Authorization") == nil)
        #expect(sent[2].value(forHTTPHeaderField: "Authorization") == "Bearer phone" && sent[2].httpMethod == "GET")
    }

    @Test @MainActor func anOlderServerOrMissingTextKeepsTheSummaryWithNoError() async throws {
        // No `item-text`: the text is never asked for, and what the server can do isn't asked again.
        let (older, olderHTTP, _) = try await reader(scope: "library.read", showing: list(stored("a", more: #","hasText":true"#)), then: [identity(#""sign-in""#)])
        #expect(await older.text(for: older.items[0]) == nil)
        #expect(await older.text(for: older.items[0]) == nil)
        #expect(await olderHTTP.requests.count == 2 && older.message == nil && older.notice == nil && older.connected)

        // The text went since the list was read, the answer is for another item, or the library can't be reached.
        let other = response(200, #"{"itemId":"z","text":"Another item's words.","truncated":false,"whole":true,"origin":"feed","keptAt":"2026-11-28T10:00:00.000Z"}"#)
        let (model, _, _) = try await reader(scope: "library.read", showing: list(stored("a", more: #","hasText":true"#)),
                                             then: [identity(#""item-text""#), response(404, #"{"error":"No text.","code":"not_found"}"#), other, nil])
        for _ in 0..<3 { #expect(await model.text(for: model.items[0]) == nil) }
        #expect(model.message == nil && model.notice == nil && model.connected && model.items.count == 1)
    }

    @Test func theReaderSaysWhetherItIsTheWholeArticleInTheMacsWords() throws {
        #expect(ItemText.note(whole: true, truncated: false, origin: "feed") == "The whole article, from this site’s feed, kept in your library.")
        #expect(ItemText.note(whole: false, truncated: true, origin: "feed") == "The first part of the article, from this site’s feed, kept in your library. It had more than the library keeps, so open the article for the rest.")
        #expect(ItemText.note(whole: false, truncated: false, origin: "feed") == "From this site’s feed, kept in your library. It may be only part of the article, so open the article to read all of it.")
        #expect(ItemText.note(whole: true, truncated: false, origin: "private_feed") == "The whole article, from your subscriber feed, kept in your library.")
        // A source this build has no words for is left unsaid, and what it is still is said.
        #expect(ItemText.note(whole: true, truncated: false, origin: "later") == "The whole article, kept in your library.")
        #expect(ItemText.note(whole: false, truncated: false, origin: nil) == "Kept in your library. It may be only part of the article, so open the article to read all of it.")

        // A server with `item-text` alone sends neither flag, so the item's own fields decide, and with none it may be part.
        let bare = try JSONDecoder().decode(ItemText.self, from: Data(#"{"itemId":"a","text":"Words.","origin":"feed"}"#.utf8))
        func item(_ more: String) throws -> LibraryItem { try JSONDecoder().decode(LibraryItem.self, from: Data(stored("a", more: more).utf8)) }
        #expect(bare.note(for: try item(#","hasText":true"#)).hasPrefix("From this site’s feed, kept in your library. It may be only part"))
        #expect(bare.note(for: try item(#","hasText":true,"textWhole":true"#)).hasPrefix("The whole article,"))
        #expect(bare.note(for: try item(#","hasText":true,"textTruncated":true"#)).hasPrefix("The first part of the article,"))
        // The answer's own word wins over a list read earlier.
        let cut = try JSONDecoder().decode(ItemText.self, from: Data(#"{"itemId":"a","text":"Words.","origin":"feed","whole":false,"truncated":true}"#.utf8))
        #expect(cut.note(for: try item(#","hasText":true,"textWhole":true"#)).hasPrefix("The first part of the article,"))
    }

    // Step 2: scopes.

    @Test func aGrantKeepsWhatTheMacAllowedAndOneSavedBeforeChangesStillReads() throws {
        #expect(try grant("a", "r", scope: both).canChange)
        #expect(try grant("a", "r", scope: "library.write library.read").scopes == ["library.read", "library.write"])
        #expect(try !grant("a", "r", scope: "library.read").canChange)
        // Never more than was asked for, never without reading, and never a scope named twice.
        for scope in ["library.write", "library.read admin", "library.read library.write unknown.scope", "library.read library.read", ""] {
            #expect(throws: ReaderError.signIn) { try grant("a", "r", scope: scope) }
        }
        // What an earlier build kept in the Keychain has no scopes, and keeps working as it did.
        let earlier = Data(#"{"origin":"https://studio.example.ts.net:8444","access":"old","refresh":"old-refresh","expires":800000000}"#.utf8)
        let kept = try JSONDecoder().decode(Grant.self, from: earlier)
        #expect(kept.scopes == ["library.read"] && !kept.canChange && kept.access == "old" && kept.refresh == "old-refresh")
        let again = try JSONDecoder().decode(Grant.self, from: JSONEncoder().encode(try grant("a", "r", scope: both)))
        #expect(again.canChange)
        #expect(!again.readingOnly.canChange && again.readingOnly.refresh == "r")
    }

    @Test @MainActor func signInAsksForChangesAndWorksWhenTheMacAllowsReadingAlone() async throws {
        for (allowed, changes) in [(both, true), ("library.read", false)] {
            let http = FixtureHTTP([identity(#""sign-in""#), metadata(scopes: #""library.read","library.write","agent","agent.approve""#),
                                    tokens("phone", "refresh", scope: allowed), list(stored("a")), response(200, stored("a", read: true))])
            let store = MemoryStore()
            let model = LibraryModel(api: .init(http: http), store: store)
            await model.restore()
            await model.connect(server) { address in
                #expect(asked("scope", in: address) == "library.read library.write agent agent.approve")
                return comeBack(address)
            }
            #expect(model.connected && model.message == nil && model.items.count == 1)
            #expect(model.canChange == changes && store.stored?.canChange == changes)
            // Without the scope nothing is sent, so there is nothing to fail.
            let changed = await model.change(model.items[0], .read(true))
            #expect((changed != nil) == changes)
            #expect(await http.requests.count == (changes ? 5 : 4) && model.notice == nil)
        }
    }

    @Test @MainActor func aReadOnlyPhoneKeepsReadingAndCanSignInAgainForChanges() async throws {
        // Declined on the Mac: the sign-in it had is untouched and still reads.
        let (declined, declinedHTTP, declinedStore) = try await reader(scope: "library.read", showing: list(stored("a")),
            then: [identity(#""sign-in""#), metadata(scopes: #""library.read","library.write""#), list(stored("a"), stored("b"))])
        #expect(!declined.canChange)
        await declined.allowChanges { comeBack($0, "error=access_denied") }
        #expect(declined.connected && !declined.canChange && declinedStore.stored?.refresh == "refresh-one" && declined.notice != nil)
        await declined.read(.everything)
        #expect(declined.items.count == 2)
        #expect(await declinedHTTP.requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer phone")

        // Approved: the new sign-in is saved first, then the old one is given up, so the Mac lists this iPhone once.
        let (model, http, store) = try await reader(scope: "library.read", showing: list(stored("a")),
            then: [identity(#""sign-in""#), metadata(scopes: #""library.read","library.write""#), tokens("writer", "refresh-two", scope: both), response(200, "{}"), response(200, stored("a", saved: true))])
        await model.allowChanges { address in
            #expect(asked("scope", in: address) == both)
            return comeBack(address)
        }
        #expect(model.canChange && model.notice == nil && store.stored?.refresh == "refresh-two" && model.items.count == 1)
        let revoke = try #require(await http.requests[4].httpBody.flatMap { String(data: $0, encoding: .utf8) })
        #expect(await http.requests[4].url?.path == "/oauth/revoke" && revoke == "token=refresh-one")
        #expect(await model.change(model.items[0], .saved(true))?.saved == true)
        #expect(await http.requests[5].value(forHTTPHeaderField: "Authorization") == "Bearer writer")
    }

    // Step 2: changes.

    @Test @MainActor func aChangeWhoseAnswerIsLostIsSentAgainWithTheSameKey() async throws {
        let (model, http, _) = try await reader(scope: both, showing: list(stored("a", more: #","hasText":true"#), stored("b")),
                                                then: [nil, response(200, stored("a", read: true)), response(200, stored("b", saved: true)), nil, nil])
        let changed = try #require(await model.change(model.items[0], .read(true)))
        // The answer's read and saved are taken, and the rest of the item stays as the list gave it.
        #expect(changed.read == true && changed.hasText == true && model.items[0] == changed && model.notice == nil)
        let sent = await http.requests
        #expect(sent.count == 3)
        for request in sent[1...2] {
            #expect(request.httpMethod == "PATCH" && request.url?.path == "/api/v1/items/a")
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer phone")
            #expect(request.value(forHTTPHeaderField: "X-Fn-Internet") == "1")
            #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
            #expect(request.httpBody == Data(#"{"read":true}"#.utf8))
        }
        let key = try #require(sent[1].value(forHTTPHeaderField: "Idempotency-Key"))
        #expect(UUID(uuidString: key) != nil && sent[2].value(forHTTPHeaderField: "Idempotency-Key") == key)

        // Another change is another key.
        #expect(await model.change(model.items[1], .saved(true))?.saved == true)
        let fourth = await http.requests[3]
        let next = try #require(fourth.value(forHTTPHeaderField: "Idempotency-Key"))
        #expect(next != key && fourth.httpBody == Data(#"{"saved":true}"#.utf8))

        // Lost twice: it stops, says so, and leaves the item as it was.
        #expect(await model.change(model.items[1], .read(true)) == nil)
        #expect(model.items[1].read == false && model.notice == .unconfirmed && model.changing.isEmpty)
        let last = await http.requests.suffix(2).map { $0.value(forHTTPHeaderField: "Idempotency-Key") }
        #expect(last[0] != nil && last[0] == last[1] && last[0] != next)
    }

    @Test @MainActor func aChangeStillRunningAndATokenThatRanOutAreAskedAgainWithTheSameKey() async throws {
        let (model, http, store) = try await reader(scope: both, showing: list(stored("a")),
            then: [response(409, #"{"error":"Still running.","code":"busy"}"#), response(200, stored("a", read: true)),
                   response(401, #"{"error":"Expired.","code":"invalid_token"}"#), tokens("second", "refresh-two", scope: both), response(200, stored("a", read: true, saved: true))])
        #expect(await model.change(model.items[0], .read(true))?.read == true)
        #expect(await model.change(model.items[0], .saved(true))?.saved == true)
        let sent = await http.requests
        #expect(sent[1].value(forHTTPHeaderField: "Idempotency-Key") == sent[2].value(forHTTPHeaderField: "Idempotency-Key"))
        #expect(sent[4].url?.path == "/oauth/token" && store.stored?.refresh == "refresh-two")
        #expect(sent[3].value(forHTTPHeaderField: "Idempotency-Key") == sent[5].value(forHTTPHeaderField: "Idempotency-Key"))
        #expect(sent[5].value(forHTTPHeaderField: "Authorization") == "Bearer second" && model.items[0].saved == true)
    }

    @Test @MainActor func aRefusalIsActedOnByItsCodeAndNeverItsWords() async throws {
        // Each sentence names a different code, so acting on the words would do the wrong thing.
        let (model, http, store) = try await reader(scope: both, showing: list(stored("a", saved: true), stored("b"), stored("c")), then: [
            response(403, #"{"error":"not_found: sign in again, scope_missing.","code":"this_computer_only"}"#),
            response(404, #"{"error":"this_computer_only","code":"not_found"}"#),
            response(404, "not json"),
            response(409, #"{"error":"The item can’t be changed as things stand.","code":"conflict"}"#),
            response(403, #"{"error":"this_computer_only, not_found.","code":"scope_missing"}"#)])
        let saved = model.items[0]

        // Only the Mac can unsave this one, so it stays saved and unsaving it isn't offered again.
        #expect(await model.change(saved, .saved(false)) == nil)
        #expect(model.unsaveOnMac == ["a"] && model.items.count == 3 && model.items[0].saved == true && model.canChange)
        #expect(model.notice?.title == "Not changed" && model.notice?.message.contains("on your Mac") == true && model.gone.isEmpty)

        // Gone from the library: what was kept of it is dropped. A server too old for codes says the same by its status.
        #expect(await model.change(model.items[1], .read(true)) == nil)
        #expect(model.items.map(\.id) == ["a", "c"] && model.notice == .notChanged(ReaderError.gone.errorDescription!))
        #expect(await model.change(model.items[1], .read(true)) == nil)
        // Only these are marked gone, which is what closes an open article. No other failure does.
        #expect(model.items.map(\.id) == ["a"] && model.gone == ["b", "c"])

        // A refusal with no meaning here shows the server's sentence, and changes nothing else.
        #expect(await model.change(saved, .read(true)) == nil)
        #expect(model.notice == .notChanged("The item can’t be changed as things stand.") && model.canChange && model.connected)

        // The Mac no longer allows changes: reading carries on, the controls go, and nothing more is sent.
        #expect(await model.change(saved, .read(true)) == nil)
        #expect(!model.canChange && model.connected && store.stored?.canChange == false && store.stored?.refresh == "refresh-one")
        #expect(model.notice == .notChanged(ReaderError.readOnly.errorDescription!) && model.gone == ["b", "c"])
        let before = await http.requests.count
        #expect(await model.change(saved, .read(true)) == nil)
        #expect(await http.requests.count == before)
    }

    @Test func anItemsIDNeverReadsAsPartOfThePath() async throws {
        let http = FixtureHTTP([response(200, stored("x")), response(404, #"{"error":"No text.","code":"not_found"}"#)])
        let api = LibraryAPI(http: http)
        _ = try await api.change("../a b/é?x#y", .read(false), key: "key-1", origin: server, access: "phone")
        await #expect(throws: ReaderError.gone) { try await api.text(of: "feed:1/2", origin: server, access: "phone") }
        let sent = await http.requests
        #expect(sent[0].url?.absoluteString == server.id + "/api/v1/items/..%2Fa%20b%2F%C3%A9%3Fx%23y")
        #expect(sent[0].httpBody == Data(#"{"read":false}"#.utf8))
        #expect(sent[1].url?.absoluteString == server.id + "/api/v1/items/feed%3A1%2F2/text")
        for id in ["", ".", ".."] {
            await #expect(throws: ReaderError.response) { try await api.text(of: id, origin: server, access: "phone") }
        }
        #expect(await http.requests.count == 2)
    }
}

/// What the review of the first version asked for: a swap of tokens that survives a lost answer and a sign-out, and
/// signing in again when something goes wrong part way.
struct RefreshAndSignInTests {
    private static let hasText = #","hasText":true"#
    private static let words = #"{"itemId":"a","text":"Words.","truncated":false,"whole":true,"origin":"feed","keptAt":"2026-11-28T10:00:00.000Z"}"#
    private func paths(_ requests: [URLRequest]) -> [String?] { requests.map(\.url?.path) }

    // A swap whose answer is lost.

    @Test @MainActor func aSwapWhoseAnswerIsLostIsSentAgainAtOnceWithTheSameToken() async throws {
        // The token ran out while the app was closed, the Mac swapped it, and the answer never arrived.
        let store = MemoryStore()
        store.stored = try grant("phone", "refresh-one", expiresIn: 1)
        let http = FixtureHTTP([nil, tokens("second", "refresh-two", scope: "library.read"), list(stored("a"))])
        let model = LibraryModel(api: .init(http: http), store: store)
        await model.restore()
        #expect(model.connected && model.message == nil && model.items.count == 1 && store.stored?.refresh == "refresh-two")
        let asked = await http.requests
        try #require(paths(asked) == ["/oauth/token", "/oauth/token", "/api/v1/edition"])
        #expect(sent(asked[0]) == sent(asked[1]) && sent(asked[0]).contains("refresh_token=refresh-one"))
        #expect(asked[2].value(forHTTPHeaderField: "Authorization") == "Bearer second")
    }

    @Test @MainActor func openingAnArticleSurvivesALostSwapAndTwoLostLeaveTheSignInAsItWas() async throws {
        let text = response(200, Self.words)
        let expired = response(401, #"{"error":"Expired.","code":"invalid_token"}"#)
        // Opening an article is what finds the token turned away. Nothing but this request would ask again in time.
        let (model, http, store) = try await reader(scope: "library.read", showing: list(stored("a", more: Self.hasText)),
            then: [identity(#""sign-in","item-text""#), expired, nil, tokens("second", "refresh-two", scope: "library.read"), text])
        #expect(await model.text(for: model.items[0])?.text == "Words.")
        let asked = await http.requests
        try #require(paths(asked) == ["/api/v1/edition", "/api/v1/server", "/api/v1/items/a/text", "/oauth/token", "/oauth/token", "/api/v1/items/a/text"])
        #expect(sent(asked[3]) == sent(asked[4]) && sent(asked[4]).contains("refresh_token=refresh-one"))
        #expect(asked[5].value(forHTTPHeaderField: "Authorization") == "Bearer second" && store.stored?.refresh == "refresh-two")
        #expect(model.connected && model.message == nil)

        // Lost twice: it stops there, keeps the token it has, and says nothing. The next open inside the Mac's minute
        // still works with that token.
        let (twice, twiceHTTP, twiceStore) = try await reader(scope: "library.read", showing: list(stored("a", more: Self.hasText)),
            then: [identity(#""item-text""#), expired, nil, nil, expired, tokens("third", "refresh-three", scope: "library.read"), text])
        #expect(await twice.text(for: twice.items[0]) == nil)
        #expect(twice.connected && twice.message == nil && twice.notice == nil && twiceStore.stored?.refresh == "refresh-one")
        #expect(await twiceHTTP.requests.count == 5)
        #expect(await twice.text(for: twice.items[0])?.text == "Words.")
        #expect(twiceStore.stored?.refresh == "refresh-three")
        let last = await twiceHTTP.requests
        try #require(last.count == 8)
        #expect(sent(last[6]).contains("refresh_token=refresh-one") && last[7].value(forHTTPHeaderField: "Authorization") == "Bearer third")
    }

    // Requests in flight together.

    @Test @MainActor func aListAndTwoChangesAskingTogetherShareOneSwap() async throws {
        let store = MemoryStore()
        store.stored = try grant("phone", "refresh-one", scope: both, expiresIn: 1)
        let http = HeldHTTP(holding: { $0.url?.path == "/oauth/token" }) { request, nth in
            switch request.url?.path {
            // A second swap with the same token is what ends a sign-in on the Mac once the first has been used.
            case "/oauth/token": nth == 1 ? tokens("second", "refresh-two", scope: both) : response(400, #"{"error":"invalid_grant"}"#)
            case "/api/v1/edition": list(stored("a"), stored("b"))
            case "/api/v1/items/a": response(200, stored("a", read: true))
            case "/api/v1/items/b": response(200, stored("b", saved: true))
            default: response(404, "{}")
            }
        }
        let model = LibraryModel(api: .init(http: http), store: store)
        let a = try JSONDecoder().decode(LibraryItem.self, from: Data(stored("a").utf8))
        let b = try JSONDecoder().decode(LibraryItem.self, from: Data(stored("b").utf8))
        async let listed: Void = model.restore()
        #expect(await eventually { await http.waiting == 1 })
        async let first = model.change(a, .read(true))
        async let second = model.change(b, .saved(true))
        // Both changes have begun, and with a swap on its way there's nowhere for them to be but waiting on it. A swap
        // of their own would show up here as another request.
        #expect(await eventually { model.changing.count == 2 })
        for _ in 0..<50 { await Task.yield() }
        #expect(await http.requests.count == 1)
        await http.release()
        await listed
        let (one, two) = await (first, second)
        #expect(one?.read == true && two?.saved == true)
        let asked = await http.requests
        try #require(asked.filter { $0.url?.path == "/oauth/token" }.count == 1 && asked.count == 4)
        #expect(asked.dropFirst().allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer second" })
        #expect(model.connected && model.message == nil && model.notice == nil && model.items.count == 2 && store.stored?.refresh == "refresh-two")
    }

    @Test @MainActor func signingOutWaitsForASwapOnItsWayAndGivesUpTheTokenTheMacNowKnows() async throws {
        let store = MemoryStore()
        store.stored = try grant("phone", "refresh-one", scope: both)
        let http = HeldHTTP(holding: { $0.url?.path == "/oauth/token" }) { request, _ in
            switch request.url?.path {
            case "/api/v1/edition": list(stored("a"))
            case "/api/v1/items/a": request.value(forHTTPHeaderField: "Authorization") == "Bearer second" ? response(200, stored("a", read: true)) : response(401, "{}")
            case "/oauth/token": tokens("second", "refresh-two", scope: both)
            case "/oauth/revoke": response(200, "{}")
            default: response(404, "{}")
            }
        }
        let model = LibraryModel(api: .init(http: http), store: store)
        await model.restore()
        let item = model.items[0]
        async let changed = model.change(item, .read(true))
        #expect(await eventually { await http.waiting == 1 })
        async let left: Void = model.signOut()
        #expect(await eventually { model.busy })
        for _ in 0..<50 { await Task.yield() }
        // Giving up `refresh-one` now would do nothing on the Mac, which has already swapped it.
        #expect(await !http.requests.contains { $0.url?.path == "/oauth/revoke" })
        #expect(model.busy && model.connected)
        await http.release()
        _ = await changed
        await left
        let revokes = await http.requests.filter { $0.url?.path == "/oauth/revoke" }
        #expect(revokes.map(sent) == ["token=refresh-two"])
        // The swap's answer came back to a device signing out, and didn't sign it back in.
        #expect(!model.connected && store.stored == nil && model.message == nil && model.notice == nil && model.items.isEmpty)
    }

    // A change that ends badly.

    @Test @MainActor func aChangeStillRunningAfterThreeAsksIsNotCalledUnchanged() async throws {
        let busy = response(409, #"{"error":"Still running.","code":"busy"}"#)
        let (model, http, _) = try await reader(scope: both, showing: list(stored("a")), then: [busy, busy, busy])
        #expect(await model.change(model.items[0], .read(true)) == nil)
        // It may yet be made, so the reader doesn't say it wasn't, and the article stays open.
        #expect(model.notice == .unconfirmed && model.notice?.title != "Not changed" && model.gone.isEmpty)
        #expect(model.items[0].read == false && model.changing.isEmpty && model.connected)
        let asked = await http.requests
        try #require(asked.count == 4)
        #expect(Set(asked[1...].map { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)

        // An answer that can't be read is the same: the library answered, so the change may have been made.
        let (garbled, _, _) = try await reader(scope: both, showing: list(stored("a")), then: [response(200, "not json")])
        #expect(await garbled.change(garbled.items[0], .read(true)) == nil)
        #expect(garbled.notice == .unconfirmed && garbled.gone.isEmpty)
    }

    @Test @MainActor func aChangeTurnedAwayTwiceSignsThePhoneOutAndSaysWhy() async throws {
        let expired = response(401, #"{"error":"Expired.","code":"invalid_token"}"#)
        let (model, http, store) = try await reader(scope: both, showing: list(stored("a")),
                                                    then: [expired, tokens("second", "refresh-two", scope: both), expired])
        #expect(await model.change(model.items[0], .saved(true)) == nil)
        #expect(!model.connected && model.items.isEmpty && store.stored == nil)
        #expect(model.message == ReaderError.signedOut.errorDescription && model.notice == nil)
        let asked = await http.requests
        try #require(paths(asked) == ["/api/v1/edition", "/api/v1/items/a", "/oauth/token", "/api/v1/items/a"])
        #expect(asked[1].value(forHTTPHeaderField: "Idempotency-Key") == asked[3].value(forHTTPHeaderField: "Idempotency-Key"))
        #expect(asked[3].value(forHTTPHeaderField: "Authorization") == "Bearer second")
    }

    // Signing in, and signing in again.

    @Test @MainActor func tokensThatAllowMoreThanWasAskedAreGivenUpAndNotKept() async throws {
        // More than the reader ever asks for, and more than this sign-in asked a Mac that offers reading alone.
        for (offered, allowed, asks) in [(#""library.read","library.write","admin""#, "library.read library.write admin", both),
                                         (#""library.read""#, both, "library.read")] {
            let http = FixtureHTTP([identity(#""sign-in""#), metadata(scopes: offered), tokens("phone", "refresh", scope: allowed), response(200, "{}")])
            let store = MemoryStore()
            let model = LibraryModel(api: .init(http: http), store: store)
            await model.restore()
            await model.connect(server) { address in
                #expect(asked("scope", in: address) == asks)
                return comeBack(address)
            }
            #expect(!model.connected && store.stored == nil && model.message == ReaderError.signIn.errorDescription)
            let requests = await http.requests
            try #require(requests.count == 4)
            #expect(requests[3].url?.path == "/oauth/revoke" && sent(requests[3]) == "token=refresh")
        }
    }

    @Test @MainActor func signingInAgainWhenTheMacAllowsReadingOnlySaysSoAndListsThePhoneOnce() async throws {
        let (model, http, store) = try await reader(scope: "library.read", showing: list(stored("a")),
            then: [identity(#""sign-in""#), metadata(scopes: #""library.read","library.write""#), tokens("reader", "refresh-two", scope: "library.read"), response(200, "{}")])
        await model.allowChanges { comeBack($0) }
        #expect(model.connected && !model.canChange && store.stored?.refresh == "refresh-two")
        #expect(model.notice == Notice(title: "Still reading only", message: "Your Mac allowed reading only, so this iPhone still can’t make changes."))
        let asked = await http.requests
        try #require(asked.count == 5)
        #expect(asked[4].url?.path == "/oauth/revoke" && sent(asked[4]) == "token=refresh-one")
    }

    @Test @MainActor func aSignInAgainThatCannotBeSavedIsGivenUpAndTheOldOneKeepsWorking() async throws {
        let sheet = [identity(#""sign-in""#), metadata(scopes: #""library.read","library.write""#), tokens("writer", "refresh-two", scope: both)]
        let (model, http, store) = try await reader(scope: "library.read", showing: list(stored("a")), then: sheet + [response(200, "{}"), list(stored("a"), stored("b"))])
        await model.allowChanges { address in
            store.failing = true
            return comeBack(address)
        }
        #expect(model.connected && !model.canChange && store.stored?.refresh == "refresh-one")
        #expect(model.notice == Notice(title: "Not signed in again", message: ReaderError.storage.errorDescription!))
        let asked = await http.requests
        try #require(asked.count == 5)
        #expect(asked[4].url?.path == "/oauth/revoke" && sent(asked[4]) == "token=refresh-two")
        await model.read(.everything)
        #expect(model.items.count == 2)
        #expect(await http.requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer phone")

        // The new one can't be given up either, so the Mac lists two and only the person can remove one.
        let (stuck, stuckHTTP, stuckStore) = try await reader(scope: "library.read", showing: list(stored("a")), then: sheet + [nil, response(500, "{}")])
        await stuck.allowChanges { address in
            stuckStore.failing = true
            return comeBack(address)
        }
        #expect(stuck.connected && !stuck.canChange && stuckStore.stored?.refresh == "refresh-one")
        #expect(stuck.notice?.title == "Not signed in again" && stuck.notice?.message.contains("Remove the newer one under Other devices in Settings on your Mac") == true)
        #expect(await stuckHTTP.requests.suffix(2).map(sent) == ["token=refresh-two", "token=refresh-two"])
    }

    @Test @MainActor func signingInAgainGivesUpTheTokenTheOldSignInHoldsByThenAndSaysWhenItCannot() async throws {
        let text = response(200, Self.words)
        // While the Mac is asked, opening an article swaps the old sign-in's tokens. The Mac no longer knows
        // `refresh-one`, so giving that up would leave the old sign-in listed.
        let (model, http, store) = try await reader(scope: "library.read", showing: list(stored("a", more: Self.hasText)), then: [
            identity(#""sign-in","item-text""#), metadata(scopes: #""library.read","library.write""#),
            identity(#""sign-in","item-text""#), response(401, "{}"), tokens("reader-two", "refresh-one-b", scope: "library.read"), text,
            tokens("writer", "refresh-two", scope: both), response(200, "{}")])
        await model.allowChanges { address in
            #expect(await model.text(for: model.items[0]) != nil)
            return comeBack(address)
        }
        #expect(model.canChange && model.notice == nil && store.stored?.refresh == "refresh-two")
        let asked = await http.requests
        try #require(asked.count == 9)
        #expect(asked[8].url?.path == "/oauth/revoke" && sent(asked[8]) == "token=refresh-one-b")

        // The Mac can't be reached to give the old one up. It's asked twice, and then the person is told.
        let (apart, apartHTTP, apartStore) = try await reader(scope: "library.read", showing: list(stored("a")),
            then: [identity(#""sign-in""#), metadata(scopes: #""library.read","library.write""#), tokens("writer", "refresh-two", scope: both), nil, nil])
        await apart.allowChanges { comeBack($0) }
        #expect(apart.canChange && apartStore.stored?.refresh == "refresh-two")
        #expect(apart.notice?.title == "Signed in again" && apart.notice?.message.contains("Remove the older one under Other devices in Settings on your Mac") == true)
        #expect(await apartHTTP.requests.suffix(2).map(sent) == ["token=refresh-one", "token=refresh-one"])
    }

    // What the server can do.

    @Test @MainActor func aMacUpdatedSinceIsNoticedWhenAListIsReadAgain() async throws {
        let text = response(200, Self.words)
        let page = list(stored("a", more: Self.hasText))
        let (model, http, _) = try await reader(scope: "library.read", showing: page,
            then: [identity(#""sign-in""#), page, identity(#""sign-in","item-text""#), text, page, text])
        #expect(await model.text(for: model.items[0]) == nil)
        await model.read(.today)
        #expect(await model.text(for: model.items[0]) != nil)
        // Once it can, that's kept: a server only gains abilities.
        await model.read(.today)
        #expect(await model.text(for: model.items[0]) != nil)
        #expect(paths(await http.requests) == ["/api/v1/edition", "/api/v1/server", "/api/v1/edition", "/api/v1/server", "/api/v1/items/a/text", "/api/v1/edition", "/api/v1/items/a/text"])
    }

    /// The server picks Today again after a refresh, so coming back to it reads it again. Any other list stays as it was.
    @Test @MainActor func comingBackReadsTodayAgain() async throws {
        let (model, http, _) = try await reader(scope: both, showing: list(stored("a"), stored("b")), then: [
            list(stored("c"), stored("b")),
            list(stored("e1")),
        ])
        await model.readTodayAgain()
        #expect(model.items.map(\.id) == ["c", "b"])
        await model.read(.everything)
        await model.readTodayAgain()
        #expect(model.items.map(\.id) == ["e1"] && model.collection == .everything)
        #expect(paths(await http.requests) == ["/api/v1/edition", "/api/v1/edition", "/api/v1/items"])
    }
}
