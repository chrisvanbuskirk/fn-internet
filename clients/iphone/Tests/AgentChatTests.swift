import Foundation
import Testing
@testable import FnInternet

struct AgentChatTests {
    @Test func citationParserMatchesItemsTimestampsAndIgnoresMalformedTokens() {
        let parts = CitationParser.parse("Read item:art-1 and hear item:pod-2@142.5 plus bad item:pod-3@abc.")
        #expect(parts == [
            .text("Read "),
            .reference(id: "art-1", seconds: nil, raw: "item:art-1"),
            .text(" and hear "),
            .reference(id: "pod-2", seconds: 142.5, raw: "item:pod-2@142.5"),
            .text(" plus bad "),
            .text("item:pod-3@abc"),
            .text(".")
        ])
        #expect(parts[1].lookupKey == "art-1")
        #expect(parts[3].lookupKey == "pod-2@142.5")

        #expect(CitationParser.workingLabel(for: "library_research") == "Reading your library")
        #expect(CitationParser.workingLabel(for: "web_search") == "Searching the web")
        #expect(CitationParser.workingLabel(for: "item_article") == "Reading a page")
        #expect(CitationParser.workingLabel(for: nil) == "Working")
    }

    @Test func streamEventDecoderHandlesAllEventsAndIgnoresUnknownOnes() throws {
        #expect(AgentStreamEvent.decode(line: #"{"type":"started","chatId":"c1","messageId":"m1","runtime":"claude","model":"claude-sonnet-4"}"#)
                == .started(chatId: "c1", messageId: "m1", runtime: "claude", model: "claude-sonnet-4"))
        #expect(AgentStreamEvent.decode(line: #"{"type":"repeated","chatId":"c1","messageId":"m1"}"#)
                == .repeated(chatId: "c1", messageId: "m1"))
        #expect(AgentStreamEvent.decode(line: #"{"type":"text","text":"Hello "}"#) == .text("Hello "))
        #expect(AgentStreamEvent.decode(line: #"{"type":"tool","name":"library_research","status":"ok"}"#) == .tool(name: "library_research", status: "ok"))
        #expect(AgentStreamEvent.decode(line: #"{"type":"replies","replies":["Tell me more","Save it"]}"#) == .replies(["Tell me more", "Save it"]))
        #expect(AgentStreamEvent.decode(line: #"{"type":"done"}"#) == .done)
        #expect(AgentStreamEvent.decode(line: #"{"type":"future_event","x":1}"#) == .ignored)
    }

    @Test func grantRecognizesAgentAndApproveScopes() throws {
        let full = try grant("a", "r", scope: "library.read library.write agent agent.approve")
        #expect(full.canChange && full.canUseAgent && full.canApproveAgent)

        let askOnly = try grant("a", "r", scope: "library.read agent")
        #expect(!askOnly.canChange && askOnly.canUseAgent && !askOnly.canApproveAgent)
    }

    @MainActor @Test func agentChatModelStreamsTurnCitationsAndDecidesProposal() async throws {
        let store = MemoryStore()
        store.stored = try grant("agent-access", "agent-refresh", scope: "library.read library.write agent agent.approve")

        let streamNDJSON = [
            #"{"type":"started","chatId":"chat-1","messageId":"msg-2","runtime":"claude","model":"sonnet"}"#,
            #"{"type":"tool","name":"library_research","status":"ok"}"#,
            #"{"type":"text","text":"Check out item:ep-7@90 for details."}"#,
            #"{"type":"citations","items":[{"id":"ep-7","seconds":90,"title":"Deep Dive Podcast","sourceName":"Tech Show","url":"https://example.com/ep7","available":true}]}"#,
            #"{"type":"proposal","proposal":{"id":"prop-1","chatId":"chat-1","messageId":"msg-2","digest":"abc123","level":"review","title":"Save this episode","changes":["Save Deep Dive Podcast"],"windowChange":null,"afterReading":true,"status":"open","outcome":null,"createdAt":"2026-12-07T00:00:00Z","expiresAt":"2026-12-08T00:00:00Z","decidedAt":null}}"#,
            #"{"type":"replies","replies":["Summarize it"]}"#,
            #"{"type":"done"}"#
        ].joined(separator: "\n")

        let settledChat = """
        {
          "chat": {"id":"chat-1","title":"Podcast question","named":false,"runtime":"claude","model":"sonnet","archived":false,"messageCount":2,"createdAt":"2026-12-07T00:00:00Z","updatedAt":"2026-12-07T00:01:00Z"},
          "messages": {
            "items": [
              {"id":"msg-1","chatId":"chat-1","seq":1,"role":"user","text":"What did they say?","citations":[],"tools":[],"runtime":"claude","model":"sonnet","complete":true,"readUntrusted":false,"error":null,"createdAt":"2026-12-07T00:00:00Z","proposals":[]},
              {"id":"msg-2","chatId":"chat-1","seq":2,"role":"assistant","text":"Check out item:ep-7@90 for details.","citations":[{"id":"ep-7","seconds":90,"title":"Deep Dive Podcast","sourceName":"Tech Show","url":"https://example.com/ep7","available":true}],"tools":[{"name":"library_research","status":"ok"}],"runtime":"claude","model":"sonnet","complete":true,"readUntrusted":true,"error":null,"createdAt":"2026-12-07T00:00:01Z","proposals":[{"id":"prop-1","chatId":"chat-1","messageId":"msg-2","digest":"abc123","level":"review","title":"Save this episode","changes":["Save Deep Dive Podcast"],"windowChange":null,"afterReading":true,"status":"open","outcome":null,"createdAt":"2026-12-07T00:00:00Z","expiresAt":"2026-12-08T00:00:00Z","decidedAt":null}]}
            ]
          }
        }
        """

        let http = FixtureHTTP([
            // restore -> today
            response(200, #"{"items":[]}"#),
            // status
            response(200, #"{"available":true,"busy":false,"readable":["rss","podcast"],"runtimes":[{"id":"claude","name":"Claude Code","provider":"Anthropic","dataUrl":"https://anthropic.com","ready":true,"version":"2.0","method":"subscription","plan":"Max","versionChecked":true,"problem":null}]}"#),
            // chats
            response(200, #"{"items":[],"nextAfter":null}"#),
            // models
            response(200, #"{"runtime":"claude","available":true,"items":[{"id":"sonnet","name":"Claude Sonnet","description":null,"isDefault":true}]}"#),
            // stream message (starts chat atomically via POST /api/v1/agent/messages)
            response(200, streamNDJSON),
            // reload settled chat
            response(200, settledChat),
            // decide proposal
            response(200, #"{"status":"applied","title":"Save this episode","detail":"Saved Deep Dive Podcast."}"#)
        ])

        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()

        let chatModel = AgentChatModel()
        chatModel.attach(library: library)
        await chatModel.loadStatus()
        await chatModel.loadChats()
        await chatModel.loadModels()
        #expect(chatModel.status?.readyRuntimes.first?.id == "claude")
        #expect(chatModel.models.map(\.id) == ["sonnet"])

        await chatModel.send(question: "What did they say?")
        #expect(!chatModel.isStreaming)
        #expect(chatModel.activeChat?.title == "Podcast question")
        #expect(chatModel.messages.count == 2)
        let answer = try #require(chatModel.messages.last)
        #expect(answer.citations.first?.citationKey == "ep-7@90")
        #expect(chatModel.suggestedReplies == ["Summarize it"])

        let proposal = try #require(answer.proposals.first)
        #expect(proposal.afterReading && !proposal.hasWindowChange && proposal.isOpen)
        await chatModel.decide(proposal, decision: "apply")

        let updatedProposal = try #require(chatModel.messages.last?.proposals.first)
        #expect(updatedProposal.status == "applied")
        #expect(updatedProposal.outcome == "Saved Deep Dive Podcast.")

        let requests = await http.requests
        let decideReq = try #require(requests.last)
        #expect(decideReq.httpMethod == "POST")
        #expect(decideReq.url?.path == "/api/v1/agent/proposals/prop-1")
        #expect(decideReq.value(forHTTPHeaderField: "X-Fn-Internet") == "1")
        #expect(sent(decideReq).contains(#""decision":"apply""#))
        #expect(sent(decideReq).contains(#""digest":"abc123""#))
    }

    @Test func answerMarkdownParsesBlocksTablesInlineStylesAndKeepsUntrustedMarkupInert() {
        let md = """
        ## Space Feeds

        **Websites:**
        - **Spaceflight Now:** live coverage of *Starship* and `Falcon 9`
        - ~~Old feed~~ and `my_var_name` with snake_case_literal

        | Feed | Type | Cadence |
        | :--- | :---: | ---: |
        | **SpaceNews** | RSS \\| Atom | Daily |
        | NASASpaceflight | Video | 3×/wk |

        > Quoted launch note

        ```
        let x = 1
        ```

        ---

        Untrusted [link](https://evil.example) and <script>alert(1)</script> stay plain text.
        """

        let blocks = AnswerMarkdownParser.parseBlocks(md)
        #expect(blocks.count == 8)
        #expect(blocks[0] == .heading(level: 2, text: "Space Feeds"))
        #expect(blocks[1] == .paragraph("**Websites:**"))
        #expect(blocks[2] == .unorderedList([
            "**Spaceflight Now:** live coverage of *Starship* and `Falcon 9`",
            "~~Old feed~~ and `my_var_name` with snake_case_literal"
        ]))
        #expect(blocks[3] == .table(MarkdownTable(
            headers: ["Feed", "Type", "Cadence"],
            alignments: [.left, .center, .right],
            rows: [
                ["**SpaceNews**", "RSS | Atom", "Daily"],
                ["NASASpaceflight", "Video", "3×/wk"]
            ]
        )))
        #expect(blocks[4] == .quote(["Quoted launch note"]))
        #expect(blocks[5] == .code("let x = 1"))
        #expect(blocks[6] == .horizontalRule)

        let inline = AnswerMarkdownParser.parseInline("**Spaceflight Now:** *Starship* `F9` ~~old~~ snake_case_var")
        #expect(inline == [
            .strong([.text("Spaceflight Now:")]),
            .text(" "),
            .emphasis([.text("Starship")]),
            .text(" "),
            .code("F9"),
            .text(" "),
            .strikethrough([.text("old")]),
            .text(" snake_case_var")
        ])

        // Security: arbitrary markdown links and HTML are never turned into link or HTML nodes.
        let untrusted = AnswerMarkdownParser.parseInline("Visit [evil](https://evil.example) and <b>bold</b>")
        #expect(untrusted == [.text("Visit [evil](https://evil.example) and <b>bold</b>")])
    }

    @Test func showMatcherAndSuggestedShowDecodingMatchExactAndAmbiguousResults() throws {
        let showEvent = AgentStreamEvent.decode(line: #"{"type":"shows","shows":[{"name":"Spaceflight Now","kind":"website","address":"https://spaceflightnow.com"},{"name":"Space Minds","kind":"podcast","id":"pod-123"}]}"#)
        #expect(showEvent == .shows([
            SuggestedShow(name: "Spaceflight Now", kind: "website", address: "https://spaceflightnow.com", directoryId: nil),
            SuggestedShow(name: "Space Minds", kind: "podcast", address: nil, directoryId: "pod-123")
        ]))

        let feedEvent = AgentStreamEvent.decode(line: #"{"type":"feeds","feeds":[{"title":"SpaceNews","url":"https://spacenews.com/feed/"}]}"#)
        #expect(feedEvent == .feeds([SearchFeed(title: "SpaceNews", url: "https://spacenews.com/feed/")]))

        #expect(ShowMatcher.sameName("Space-Minds!", "space minds"))

        let items = [
            DirectorySearchItem(id: "pod-123", name: "Space Minds", author: "SpaceNews", genre: "Science", feedUrl: "https://example.com/1.xml", connectorId: "podcast", added: false, sourceId: nil),
            DirectorySearchItem(id: "pod-456", name: "Space Minds", author: "Other", genre: "Tech", feedUrl: "https://example.com/2.xml", connectorId: "podcast", added: false, sourceId: nil)
        ]
        // Exact ID match resolves immediately
        #expect(ShowMatcher.match(name: "Space Minds", in: items, id: "pod-123") == .add(items[0]))
        // Duplicate names without ID offer choices
        #expect(ShowMatcher.match(name: "Space Minds", in: items, id: nil) == .choose(items))
        // Single exact match resolves immediately
        #expect(ShowMatcher.match(name: "Space Minds", in: [items[0]], id: nil) == .add(items[0]))

        let note = ShowMatcher.suggestionNote(kinds: ["podcast", "website", "youtube"])
        #expect(note == "Adding a website reads the address shown to find its feed, a podcast looks its name up at Apple, and a channel looks its name up at YouTube.")
    }

    @MainActor @Test func catalogUndoAndSourceToggleWorkThroughAPI() async throws {
        let store = MemoryStore()
        store.stored = try grant("m5-access", "m5-refresh", scope: "library.read library.write agent agent.approve")

        let http = FixtureHTTP([
            // restore -> today
            response(200, #"{"items":[]}"#),
            // catalog
            response(200, #"{"sections":[{"id":"news","title":"News","items":[{"id":"npr","section":"news","connectorId":"rss","name":"NPR","description":"Public radio","config":{"url":"https://feeds.npr.org/1001/rss.xml"},"hasIcon":true,"added":false}]}]}"#),
            // addSource from catalog
            response(201, #"{"id":"src-npr","name":"NPR","connectorId":"rss"}"#),
            // syncSource
            response(200, #"{"items":[]}"#),
            // loadSources after add
            response(200, #"{"items":[{"id":"src-npr","connectorId":"rss","name":"NPR","enabled":true,"items":5,"unread":5,"saved":0}]}"#),
            // updateSource (pause)
            response(200, #"{"id":"src-npr","name":"NPR","connectorId":"rss"}"#),
            // loadSources after toggle
            response(200, #"{"items":[{"id":"src-npr","connectorId":"rss","name":"NPR","enabled":false,"items":5,"unread":5,"saved":0}]}"#),
            // undoAgentChange
            response(200, #"{"undone":true}"#),
            // loadSources after undo
            response(200, #"{"items":[]}"#)
        ])

        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()

        let sections = try await library.loadCatalog()
        #expect(sections.count == 1 && sections[0].items.first?.id == "npr")

        let added = try await library.addCatalogEntry(try #require(sections[0].items.first))
        #expect(added.id == "src-npr")
        #expect(library.sources.first?.enabled == true)

        try await library.setSourceEnabled(try #require(library.sources.first), enabled: false)
        #expect(library.sources.first?.enabled == false)

        let undone = try await library.undoAgentChange(id: "00000000-0000-0000-0000-000000000001")
        #expect(undone)
        #expect(library.sources.isEmpty)

        let undoEvent = AgentStreamEvent.decode(line: #"{"type":"undo","undo":{"id":"u-1","text":"Added NPR"}}"#)
        #expect(undoEvent == .undo(AgentUndoAction(id: "u-1", text: "Added NPR")))
    }

    @Test func agentProposalRoundTripsWindowChangeFlag() throws {
        let withChange = AgentProposal(
            id: "p1", chatId: "c1", messageId: "m1", digest: "d1",
            level: "review", title: "Home", changes: ["Update Home"],
            hasWindowChange: true
        )
        let withoutChange = AgentProposal(
            id: "p2", chatId: "c1", messageId: "m1", digest: "d2",
            level: "review", title: "Save", changes: ["Save item"],
            hasWindowChange: false
        )
        let decodedWith = try JSONDecoder().decode(AgentProposal.self, from: JSONEncoder().encode(withChange))
        let decodedWithout = try JSONDecoder().decode(AgentProposal.self, from: JSONEncoder().encode(withoutChange))
        #expect(decodedWith.hasWindowChange == true)
        #expect(decodedWithout.hasWindowChange == false)
    }

    @MainActor @Test func switchingChatMidStreamPreventsStaleChunksAndTrailingReadFromOverwritingNewChat() async throws {
        actor StreamSwitchHTTP: HTTPClient {
            private var streamContinuation: CheckedContinuation<Void, Never>?
            private var streamReleased = false
            private var chunkSent = false
            var firstChunkDelivered: Bool { chunkSent }

            func releaseStream() {
                streamReleased = true
                streamContinuation?.resume()
                streamContinuation = nil
            }

            func send(_ request: URLRequest, limit: Int) async throws -> HTTPReply {
                switch (request.httpMethod ?? "GET", request.url?.path ?? "") {
                case ("GET", "/api/v1/edition"):
                    return response(200, #"{"items":[]}"#)
                case ("POST", "/api/v1/agent/chats"):
                    return response(201, #"{"id":"chat-1","title":"Chat One","named":false,"runtime":"claude","model":null,"archived":false,"messageCount":0,"createdAt":"2026-12-07T00:00:00Z","updatedAt":"2026-12-07T00:00:00Z"}"#)
                case ("GET", "/api/v1/agent/chats/chat-1"):
                    return response(200, """
                    {"chat":{"id":"chat-1","title":"Chat One Settled","named":false,"runtime":"claude","model":null,"archived":false,"messageCount":2,"createdAt":"2026-12-07T00:00:00Z","updatedAt":"2026-12-07T00:01:00Z"},"messages":{"items":[{"id":"m1","chatId":"chat-1","seq":1,"role":"assistant","text":"Stale chat 1","citations":[],"tools":[],"complete":true,"readUntrusted":false,"createdAt":"2026-12-07T00:00:00Z","proposals":[]}]}}
                    """)
                case ("GET", "/api/v1/agent/chats/chat-2"):
                    return response(200, """
                    {"chat":{"id":"chat-2","title":"Chat Two","named":true,"runtime":"claude","model":null,"archived":false,"messageCount":1,"createdAt":"2026-12-07T00:00:00Z","updatedAt":"2026-12-07T00:02:00Z"},"messages":{"items":[{"id":"m2","chatId":"chat-2","seq":1,"role":"assistant","text":"Fresh chat 2","citations":[],"tools":[],"complete":true,"readUntrusted":false,"createdAt":"2026-12-07T00:02:00Z","proposals":[]}]}}
                    """)
                default:
                    return response(200, "{}")
                }
            }

            func streamLines(_ request: URLRequest, onLine: @Sendable (String) async -> Void) async throws -> HTTPReply {
                await onLine(#"{"type":"started","chatId":"chat-1","messageId":"m1","runtime":"claude","model":null}"#)
                await onLine(#"{"type":"text","text":"First chunk"}"#)
                chunkSent = true
                if !streamReleased {
                    await withCheckedContinuation { streamContinuation = $0 }
                }
                await onLine(#"{"type":"text","text":" stale late chunk"}"#)
                await onLine(#"{"type":"done"}"#)
                return HTTPReply(status: 200, body: Data())
            }
        }

        let store = MemoryStore()
        store.stored = try grant("agent-access", "agent-refresh", scope: "library.read library.write agent agent.approve")
        let http = StreamSwitchHTTP()
        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()

        let chatModel = AgentChatModel()
        chatModel.attach(library: library)

        let sendTask = Task { await chatModel.send(question: "Question for chat 1") }
        #expect(await eventually { await http.firstChunkDelivered && chatModel.messages.last?.text == "First chunk" })

        let chat2 = AgentChat(id: "chat-2", title: "Chat Two", named: true, runtime: "claude", model: nil, archived: false, messageCount: 1, createdAt: "", updatedAt: "")
        await chatModel.openChat(chat2)
        #expect(chatModel.activeChat?.id == "chat-2")
        #expect(chatModel.messages.map(\.text) == ["Fresh chat 2"])

        await http.releaseStream()
        await sendTask.value

        #expect(chatModel.activeChat?.id == "chat-2")
        #expect(chatModel.messages.map(\.text) == ["Fresh chat 2"])
        #expect(!chatModel.isStreaming)
        #expect(chatModel.errorMessage == nil)
    }

    @MainActor @Test func openChatIgnoresStaleResponseAndResetClearsInFlightFlags() async throws {
        let store = MemoryStore()
        store.stored = try grant("agent-access", "agent-refresh", scope: "library.read library.write agent agent.approve")

        let http = HeldHTTP(holding: { req in
            req.url?.path == "/api/v1/agent/chats/chat-a" || req.url?.path == "/api/v1/agent/chats" || req.url?.path == "/api/v1/agent/undo/undo-1"
        }, answer: { req, _ in
            switch req.url?.path {
            case "/api/v1/edition":
                return response(200, #"{"items":[]}"#)
            case "/api/v1/agent/chats/chat-a":
                return response(200, """
                {"chat":{"id":"chat-a","title":"Chat A","named":true,"runtime":"claude","model":null,"archived":false,"messageCount":1,"createdAt":"","updatedAt":""},"messages":{"items":[{"id":"msg-a","chatId":"chat-a","seq":1,"role":"assistant","text":"From A","citations":[],"tools":[],"complete":true,"readUntrusted":false,"createdAt":"","proposals":[]}]}}
                """)
            case "/api/v1/agent/chats/chat-b":
                return response(200, """
                {"chat":{"id":"chat-b","title":"Chat B","named":true,"runtime":"claude","model":null,"archived":false,"messageCount":1,"createdAt":"","updatedAt":""},"messages":{"items":[{"id":"msg-b","chatId":"chat-b","seq":1,"role":"assistant","text":"From B","citations":[],"tools":[],"complete":true,"readUntrusted":false,"createdAt":"","proposals":[]}]}}
                """)
            case "/api/v1/agent/chats":
                return response(200, #"{"items":[{"id":"chat-a","title":"Chat A","named":true,"runtime":"claude","model":null,"archived":false,"messageCount":1,"createdAt":"","updatedAt":""}],"nextAfter":null}"#)
            case "/api/v1/agent/undo/undo-1":
                return response(200, #"{"undone":true}"#)
            default:
                return response(200, #"{"items":[]}"#)
            }
        })

        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()

        let chatModel = AgentChatModel()
        chatModel.attach(library: library)

        let chatA = AgentChat(id: "chat-a", title: "Chat A", named: true, runtime: "claude", model: nil, archived: false, messageCount: 1, createdAt: "", updatedAt: "")
        let chatB = AgentChat(id: "chat-b", title: "Chat B", named: true, runtime: "claude", model: nil, archived: false, messageCount: 1, createdAt: "", updatedAt: "")

        let openATask = Task { await chatModel.openChat(chatA) }
        #expect(await eventually { await http.waiting == 1 })

        await chatModel.openChat(chatB)
        #expect(chatModel.activeChat?.id == "chat-b")
        #expect(chatModel.messages.map(\.id) == ["msg-b"])

        // Start loadChats and undo, then call reset() while both are in flight.
        let loadChatsTask = Task { await chatModel.loadChats() }
        let undoTask = Task { await chatModel.undo(AgentUndoAction(id: "undo-1", text: "Added feed")) }
        #expect(await eventually { chatModel.isLoadingChats && chatModel.undoingIDs.contains("undo-1") })

        chatModel.reset()
        #expect(!chatModel.isLoadingChats)
        #expect(!chatModel.isLoadingMessages)
        #expect(chatModel.undoingIDs.isEmpty)
        #expect(chatModel.activeChat == nil)
        #expect(chatModel.messages.isEmpty)

        await http.release()
        await openATask.value
        await loadChatsTask.value
        await undoTask.value

        #expect(chatModel.activeChat == nil)
        #expect(chatModel.chats.isEmpty)
        #expect(!chatModel.isLoadingChats)
        #expect(!chatModel.isLoadingMessages)
    }

    @MainActor @Test func sharedKeychainTokenRotationIsAdoptedWithoutReplayingStaleRefreshToken() async throws {
        let store = MemoryStore()
        store.stored = try grant("old-access", "old-refresh", scope: "library.read", expiresIn: 10)
        let http = FixtureHTTP([
            // restore -> today succeeds on initial load (wait: expiresIn 10 triggers renewed() first)
            response(200, #"{"items":[{"id":"s1","title":"Fresh Story","sourceName":"Site"}]}"#)
        ])
        let model = LibraryModel(api: .init(http: http), store: store)
        // Simulate Share Extension rotating tokens in shared Keychain after restore started
        let initialGrant = try grant("old-access", "old-refresh", scope: "library.read", expiresIn: 3600)
        store.stored = initialGrant
        let http2 = FixtureHTTP([
            response(200, #"{"items":[]}"#),
            response(401, #"{"code":"invalid_token"}"#),
            response(200, #"{"items":[{"id":"s2","title":"Adopted","sourceName":"Site"}]}"#)
        ])
        let model2 = LibraryModel(api: .init(http: http2), store: store)
        await model2.restore()
        // Share Extension rotates tokens in the shared Keychain
        store.stored = try grant("ext-access", "ext-refresh", scope: "library.read", expiresIn: 3600)
        await model2.read(.today)
        let requests = await http2.requests
        #expect(!requests.contains { $0.url?.path == "/oauth/token" })
        #expect(requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer ext-access")
        #expect(model2.items.first?.id == "s2")
    }

    @MainActor @Test func signOutDisconnectsLocallyEvenWhenMacIsUnreachable() async throws {
        let store = MemoryStore()
        store.stored = try grant("access-1", "refresh-1", scope: "library.read")
        let http = FixtureHTTP([
            response(200, #"{"items":[]}"#),
            response(503, #"{"code":"unavailable"}"#)
        ])
        let model = LibraryModel(api: .init(http: http), store: store)
        await model.restore()
        #expect(model.connected)

        await model.signOut()
        #expect(!model.connected)
        #expect(store.stored == nil)
    }

    @MainActor @Test func askOnlyOmitsModelAndApprovingDeviceEncodesExplicitNullOnDefaultReset() async throws {
        // Ask-only device omits model
        let askStore = MemoryStore()
        askStore.stored = try grant("ask-access", "ask-refresh", scope: "library.read agent")
        let askHttp = FixtureHTTP([
            response(200, #"{"items":[]}"#),
            response(200, #"{"type":"started","chatId":"c-ask","messageId":"m-1","runtime":"claude","model":null}\n{"type":"done"}"#),
            response(200, #"{"chat":{"id":"c-ask","title":"Ask","named":false,"runtime":"claude","model":null,"archived":false,"messageCount":2,"createdAt":"","updatedAt":""},"messages":{"items":[]}}"#)
        ])
        let askLibrary = LibraryModel(api: .init(http: askHttp), store: askStore)
        await askLibrary.restore()
        let askChat = AgentChatModel()
        askChat.attach(library: askLibrary)
        askChat.selectedModel = "claude-opus"
        await askChat.send(question: "Hello")
        let askReqs = await askHttp.requests
        let askMsgReq = try #require(askReqs.first { $0.url?.path == "/api/v1/agent/messages" })
        #expect(askMsgReq.value(forHTTPHeaderField: "Idempotency-Key")?.isEmpty == false)
        #expect(!sent(askMsgReq).contains(#""model""#))

        // Approving device sends explicit null when clearing back to default on an existing chat
        let appStore = MemoryStore()
        appStore.stored = try grant("app-access", "app-refresh", scope: "library.read agent agent.approve")
        let appHttp = FixtureHTTP([
            response(200, #"{"items":[]}"#),
            response(200, #"{"chat":{"id":"c-app","title":"App","named":false,"runtime":"claude","model":"claude-opus","archived":false,"messageCount":1,"createdAt":"","updatedAt":""},"messages":{"items":[]}}"#),
            response(200, #"{"type":"started","chatId":"c-app","messageId":"m-2","runtime":"claude","model":null}\n{"type":"done"}"#),
            response(200, #"{"chat":{"id":"c-app","title":"App","named":false,"runtime":"claude","model":null,"archived":false,"messageCount":2,"createdAt":"","updatedAt":""},"messages":{"items":[]}}"#)
        ])
        let appLibrary = LibraryModel(api: .init(http: appHttp), store: appStore)
        await appLibrary.restore()
        let appChat = AgentChatModel()
        appChat.attach(library: appLibrary)
        await appChat.openChat(AgentChat(id: "c-app", title: "App", named: false, runtime: "claude", model: "claude-opus", archived: false, messageCount: 1, createdAt: "", updatedAt: ""))
        appChat.selectedModel = nil
        await appChat.send(question: "Back to default")
        let appReqs = await appHttp.requests
        let appMsgReq = try #require(appReqs.first { $0.url?.path == "/api/v1/agent/chats/c-app/messages" })
        #expect(sent(appMsgReq).contains(#""model":null"#))
    }

    @Test func changes410ReturnsResetFeedAndPodcastDetailsDecodesDurationAndSafePlayURL() async throws {
        let http = FixtureHTTP([response(410, #"{"code":"cursor_expired"}"#)])
        let api = LibraryAPI(http: http)
        let origin = try #require(ServerOrigin("https://studio.example.ts.net"))
        let feed = try await api.changes(since: "old-cursor", origin: origin, access: "tok")
        #expect(feed.reset == true)

        let details = try JSONDecoder().decode(PodcastDetails.self, from: Data(#"{"duration":1845,"episodeNumber":12}"#.utf8))
        #expect(details.effectiveDuration == 1845)

        let badLink = PodcastPlayLink(from: "library", url: "file:///etc/passwd")
        #expect(badLink.resolvedURL == nil)
        let credLink = PodcastPlayLink(from: "library", url: "https://user:pass@example.com/a.mp3")
        #expect(credLink.resolvedURL == nil)
        let goodLink = PodcastPlayLink(from: "library", url: "https://studio.example.ts.net/api/v1/media/tok")
        #expect(goodLink.resolvedURL?.host == "studio.example.ts.net")
    }
}
