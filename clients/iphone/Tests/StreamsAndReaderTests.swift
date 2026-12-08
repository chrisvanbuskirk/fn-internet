import Foundation
import Testing
@testable import FnInternet

struct StreamsAndReaderTests {
    @Test func mediaImageCacheRevalidatesWithETagAndHandles304() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-img-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }

        let sampleBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        let firstCache = MediaImageCache(directory: dir)
        let first = await firstCache.load(key: "origin|/api/v1/items/a/image") { etag in
            #expect(etag == nil)
            return (sampleBytes, "\"v1-etag\"")
        }
        #expect(first == sampleBytes)

        // Fresh cache pointing at the same disk folder sends If-None-Match and keeps disk bytes on 304 (nil data).
        let secondCache = MediaImageCache(directory: dir)
        let revalidated = await secondCache.load(key: "origin|/api/v1/items/a/image") { etag in
            #expect(etag == "\"v1-etag\"")
            return (nil, "\"v1-etag\"")
        }
        #expect(revalidated == sampleBytes)
    }

    @MainActor @Test func sourcesSearchMarkAllReadAndSaveURLWorkThroughAPI() async throws {
        let store = MemoryStore()
        store.stored = try grant("tok", "ref", scope: "library.read library.write")

        let http = FixtureHTTP([
            // restore -> Today
            response(200, #"{"items":[{"id":"i1","title":"First","sourceName":"Site","read":false,"saved":false}]}"#),
            // loadSources
            response(200, #"{"items":[{"id":"s1","connectorId":"rss","name":"Site","enabled":true,"folder":"News","where":"example.org","favorite":false,"items":10,"unread":3,"saved":1}],"nextOffset":null}"#),
            // read with sourceId + query
            response(200, #"{"items":[{"id":"i2","title":"Swift News","sourceName":"Site","sourceId":"s1","connectorId":"rss","read":false,"saved":false}],"nextAfter":null}"#),
            // markVisibleRead -> POST /items/mark-read
            response(200, #"{"marked":1}"#),
            // saveWebURL -> POST /items/save-url
            response(201, #"{"item":{"id":"saved-1","title":"Saved Article","sourceName":"Saved","url":"https://example.org/post","read":false,"saved":true},"existing":false,"fetched":true}"#),
            // thread -> POST /items/p1/thread
            response(200, #"{"itemId":"p1","status":"loaded","ancestors":[{"kind":"post","ref":"a1","url":"https://bsky.app/1","post":{"text":"Parent post","author":{"name":"Alice","handle":"@alice.bsky.social"},"media":[]},"replies":[],"moreReplies":false}],"replies":[{"kind":"unavailable","ref":"g1","replies":[]}],"notes":["Only public replies shown."]}"#)
        ])

        let model = LibraryModel(api: .init(http: http), store: store)
        await model.restore()

        await model.loadSources()
        #expect(model.sources.count == 1)
        #expect(model.sources.first?.folder == "News")
        #expect(model.sources.first?.unread == 3)

        await model.read(.rss, sourceId: "s1", query: "Swift")
        #expect(model.items.map(\.id) == ["i2"])

        let marked = await model.markVisibleRead()
        #expect(marked == 1)
        #expect(model.items.first?.read == true)

        let saved = try await model.saveWebURL("example.org/post", title: "Custom")
        #expect(saved.item.id == "saved-1")
        #expect(saved.fetched)

        await #expect(throws: ReaderError.self) {
            _ = try await model.saveWebURL("javascript:alert(1)")
        }

        let socialItem = LibraryItem(id: "p1", title: "Post", sourceName: "Bluesky", summary: nil, author: "Bob", publishedAt: nil, url: "https://bsky.app/2", connectorId: "bluesky", kind: "post")
        let thread = try await model.thread(for: socialItem, refresh: true)
        #expect(thread.status == "loaded")
        #expect(thread.ancestors.first?.post?.text == "Parent post")
        #expect(thread.replies.first?.kind == "unavailable")
        #expect(thread.notes == ["Only public replies shown."])

        let requests = await http.requests
        #expect(requests[2].url?.query()?.contains("sourceId=s1") == true)
        #expect(requests[2].url?.query()?.contains("query=Swift") == true)
        #expect(requests[3].url?.path == "/api/v1/items/mark-read" && requests[3].httpMethod == "POST")
        #expect(requests[3].value(forHTTPHeaderField: "Idempotency-Key")?.isEmpty == false)
        #expect(requests[4].url?.path == "/api/v1/items/save-url" && requests[4].httpMethod == "POST")
        #expect(sent(requests[4]).contains("https://example.org/post"))
        #expect(requests[5].url?.path == "/api/v1/items/p1/thread" && requests[5].httpMethod == "POST")
    }
}
