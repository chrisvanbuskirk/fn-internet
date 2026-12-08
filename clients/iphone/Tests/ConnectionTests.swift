import Foundation
import Testing
@testable import FnInternet

struct ConnectionTests {
    @MainActor @Test func twoPhonesReadIndependentlyAndOneCanSignOut() async throws {
        let server = ServerOrigin("https://studio.example.ts.net:8444")!
        let identity = response(200, #"{"name":"fn-internet","apiVersion":"v1","tailscaleOrigin":"https://studio.example.ts.net:8444","capabilities":["sign-in"]}"#)
        let metadata = response(200, #"{"issuer":"https://studio.example.ts.net:8444","authorization_endpoint":"https://studio.example.ts.net:8444/oauth/authorize","token_endpoint":"https://studio.example.ts.net:8444/oauth/token","revocation_endpoint":"https://studio.example.ts.net:8444/oauth/revoke","code_challenge_methods_supported":["S256"],"scopes_supported":["library.read"],"grant_types_supported":["refresh_token","authorization_code"],"response_types_supported":["code"]}"#)
        let content = response(200, #"{"items":[{"id":"story","title":"Morning edition","sourceName":"Example"}]}"#)
        var phones: [LibraryModel] = []
        var stores: [MemoryStore] = []
        var states: Set<String> = []
        for index in 0..<2 {
            let tokens = response(200, "{\"access_token\":\"phone-\(index)\",\"refresh_token\":\"refresh-\(index)\",\"expires_in\":3600,\"scope\":\"library.read\",\"token_type\":\"Bearer\"}")
            let http = FixtureHTTP([identity, metadata, tokens, content, index == 0 ? response(200, "{}") : content])
            let store = MemoryStore()
            let phone = LibraryModel(api: .init(http: http), store: store)
            await phone.restore()
            await phone.connect(server) { address in
                let query = URLComponents(url: address, resolvingAgainstBaseURL: false)!.queryItems!
                let state = try #require(query.first { $0.name == "state" }?.value)
                #expect(states.insert(state).inserted)
                #expect(query.first { $0.name == "scope" }?.value == "library.read")
                return URL(string: SignIn.callback + "?state=" + state + "&code=approved")!
            }
            #expect(phone.items.first?.title == "Morning edition")
            let sent = await http.requests
            #expect(sent[2].url?.path == "/oauth/token" && sent[2].value(forHTTPHeaderField: "Authorization") == nil)
            #expect(sent[3].value(forHTTPHeaderField: "Authorization") == "Bearer phone-\(index)")
            phones.append(phone)
            stores.append(store)
        }
        await phones[0].signOut()
        await phones[1].read(.today)
        #expect(phones[0].items.isEmpty && stores[0].stored == nil)
        #expect(phones[1].items.first?.id == "story" && stores[1].stored?.access == "phone-1")
    }

    @Test func pairInviteParsesOnlyStrictOriginAndTicket() throws {
        let valid = try #require(PairInvite(string: "fninternet://pair?origin=https%3A%2F%2Fstudio.example.ts.net%3A8444&ticket=AbCd_1234-ef"))
        #expect(valid.origin.id == "https://studio.example.ts.net:8444")
        #expect(valid.ticket == "AbCd_1234-ef")

        for invalid in [
            "https://studio.example.ts.net:8444",
            "fninternet://other?origin=https%3A%2F%2Fstudio.example.ts.net&ticket=abc",
            "fninternet://pair?origin=http%3A%2F%2Fstudio.example.ts.net&ticket=abc",
            "fninternet://pair?origin=https%3A%2F%2Fevil.example.com&ticket=abc",
            "fninternet://pair?origin=https%3A%2F%2Fstudio.example.ts.net&ticket=abc#frag",
            "fninternet://pair?origin=https%3A%2F%2Fstudio.example.ts.net&ticket=abc&ticket=def",
            "fninternet://pair?origin=https%3A%2F%2Fstudio.example.ts.net&ticket=bad%20space",
            "fninternet://pair?origin=https%3A%2F%2Fstudio.example.ts.net&ticket=",
        ] {
            #expect(PairInvite(string: invalid) == nil)
        }
    }

    @Test func parseUserInputNormalizesBareHostAndRejectsNonTailnet() {
        #expect(ServerOrigin.parseUserInput("Studio.Example.ts.net:8444/")?.id == "https://studio.example.ts.net:8444")
        #expect(ServerOrigin.parseUserInput("  https://studio.example.ts.net/  ")?.id == "https://studio.example.ts.net")
        #expect(ServerOrigin.parseUserInput("http://studio.example.ts.net") == nil)
        #expect(ServerOrigin.parseUserInput("example.com") == nil)
        #expect(ServerOrigin.parseUserInput("") == nil)
    }

    @MainActor @Test func qrDeepLinkClaimsTicketAndLoadsToday() async throws {
        let identity = response(200, #"{"name":"fn-internet","apiVersion":"v1","tailscaleOrigin":"https://studio.example.ts.net:8444","capabilities":["sign-in"]}"#)
        let metadata = response(200, #"{"issuer":"https://studio.example.ts.net:8444","authorization_endpoint":"https://studio.example.ts.net:8444/oauth/authorize","token_endpoint":"https://studio.example.ts.net:8444/oauth/token","revocation_endpoint":"https://studio.example.ts.net:8444/oauth/revoke","code_challenge_methods_supported":["S256"],"scopes_supported":["library.read","library.write"],"grant_types_supported":["refresh_token","authorization_code","urn:fn-internet:qr-pair"],"response_types_supported":["code"]}"#)
        let tokens = response(200, #"{"access_token":"qr-access","refresh_token":"qr-refresh","expires_in":3600,"scope":"library.read library.write","token_type":"Bearer"}"#)
        let content = response(200, #"{"items":[{"id":"qr-story","title":"Paired by QR","sourceName":"Example"}]}"#)
        let http = FixtureHTTP([identity, metadata, tokens, content])
        let store = MemoryStore()
        let phone = LibraryModel(api: .init(http: http), store: store)

        // Deep link arriving before restore() is queued and claimed as soon as restore finishes.
        let url = try #require(URL(string: "fninternet://pair?origin=https%3A%2F%2Fstudio.example.ts.net%3A8444&ticket=qr_ticket_123"))
        await phone.handleOpenURL(url)
        #expect(!phone.connected)
        await phone.restore()

        #expect(phone.connected && phone.canChange)
        #expect(phone.items.map(\.title) == ["Paired by QR"])
        #expect(store.stored?.access == "qr-access")

        let requests = await http.requests
        #expect(requests.count == 4)
        let body = sent(requests[2])
        #expect(requests[2].url?.path == "/oauth/token")
        #expect(body.contains("grant_type=urn%3Afn-internet%3Aqr-pair") || body.contains("grant_type=urn:fn-internet:qr-pair"))
        #expect(body.contains("ticket=qr_ticket_123"))
        #expect(body.contains("client_id=fn-internet-ios"))
    }

    @MainActor @Test func manualAddressRejectsInvalidWithoutNetworkCalls() async {
        let http = FixtureHTTP([])
        let phone = LibraryModel(api: .init(http: http), store: MemoryStore())
        await phone.restore()
        await phone.connectManual("not-a-tailnet.example.com") { _ in throw ReaderError.declined }
        #expect(!phone.connected)
        #expect(phone.message?.contains("Tailscale") == true)
        #expect(await http.requests.isEmpty)
    }
}
