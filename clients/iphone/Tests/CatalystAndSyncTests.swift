import Foundation
import Testing
@testable import FnInternet

private let syncOrigin = ServerOrigin("https://studio.example.ts.net:8444")!

struct CatalystAndSyncTests {
    @Test func diskCachePersistsAndIsolatesByOrigin() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-cache-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }

        let cache = DiskLibraryCache(directory: dir)
        var snap = LibrarySnapshot(origin: syncOrigin.id)
        snap.cursor = "c-10"
        snap.collections[Collection.today.rawValue] = [
            LibraryItem(id: "a", title: "Cached story", sourceName: "Feed", summary: "Hello", author: nil, publishedAt: nil, url: nil, read: false, saved: false)
        ]
        snap.storeText(ItemText(itemId: "a", text: "Whole cached body.", whole: true, truncated: false, origin: "feed"))
        cache.save(snap)

        let loaded = try #require(cache.load(for: syncOrigin.id))
        #expect(loaded.cursor == "c-10")
        #expect(loaded.collections[Collection.today.rawValue]?.map(\.title) == ["Cached story"])
        #expect(loaded.texts["a"]?.text == "Whole cached body.")
        #expect(cache.load(for: "https://other.example.ts.net:8444") == nil)
        #expect(cache.estimatedBytes() > 0)

        cache.clear()
        #expect(cache.load(for: syncOrigin.id) == nil)
    }

    @MainActor @Test func offlineLaunchHydratesCacheAndQueuesChangesWithAtTimestamp() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-offline-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }

        let cache = DiskLibraryCache(directory: dir)
        let store = MemoryStore()
        store.stored = try grant("token-1", "refresh-1", scope: "library.read library.write")

        // First launch online populates cache and initial cursor.
        let onlineHTTP = FixtureHTTP([
            response(200, #"{"items":[{"id":"story-1","title":"Morning briefing","sourceName":"Daily","read":false,"saved":false,"hasText":true}]}"#),
            response(200, #"{"cursor":"cur-1","reset":false,"more":false,"items":[],"gone":[]}"#),
            response(200, #"{"name":"fn-internet","apiVersion":"v1","tailscaleOrigin":"https://studio.example.ts.net:8444","capabilities":["sign-in","item-text","changes"]}"#),
            response(200, #"{"itemId":"story-1","text":"Full offline article text.","whole":true,"truncated":false,"origin":"feed"}"#)
        ])
        let onlineModel = LibraryModel(api: .init(http: onlineHTTP), store: store, cache: cache)
        await onlineModel.restore()
        #expect(!onlineModel.offline)
        #expect(onlineModel.items.map(\.id) == ["story-1"])
        let fetchedText = await onlineModel.text(for: try #require(onlineModel.items.first))
        #expect(fetchedText?.text == "Full offline article text.")

        // Second launch offline: server drops every request, yet cached items and cached text remain readable!
        let offlineHTTP = FixtureHTTP([nil, nil, nil])
        let offlineModel = LibraryModel(api: .init(http: offlineHTTP), store: store, cache: cache)
        await offlineModel.restore()
        #expect(offlineModel.offline)
        #expect(offlineModel.items.map(\.title) == ["Morning briefing"])
        let cachedText = await offlineModel.text(for: try #require(offlineModel.items.first))
        #expect(cachedText?.text == "Full offline article text.")

        // Marking read offline queues the change optimistically.
        let updated = await offlineModel.change(try #require(offlineModel.items.first), .read(true))
        #expect(updated?.read == true)
        #expect(offlineModel.items.first?.read == true)
        #expect(offlineModel.pendingChangeCount == 1)

        // Third launch back online flushes queued change with its original `at` timestamp and Idempotency-Key.
        let reconnectHTTP = FixtureHTTP([
            response(200, #"{"items":[{"id":"story-1","title":"Morning briefing","sourceName":"Daily","read":false,"saved":false}]}"#),
            response(200, #"{"id":"story-1","title":"Morning briefing","sourceName":"Daily","read":true,"saved":false}"#),
            response(200, #"{"cursor":"cur-2","reset":false,"more":false,"items":[{"id":"story-1","title":"Morning briefing","sourceName":"Daily","read":true,"saved":false}],"gone":[]}"#)
        ])
        let reconnected = LibraryModel(api: .init(http: reconnectHTTP), store: store, cache: cache)
        await reconnected.restore()
        #expect(!reconnected.offline)
        #expect(reconnected.pendingChangeCount == 0)
        #expect(reconnected.items.first?.read == true)

        let requests = await reconnectHTTP.requests
        let patch = try #require(requests.first { $0.httpMethod == "PATCH" })
        #expect(patch.value(forHTTPHeaderField: "Idempotency-Key")?.isEmpty == false)
        let body = sent(patch)
        #expect(body.contains(#""read":true"#))
        #expect(body.contains(#""at":""#))
    }

    @MainActor @Test func incrementalChangesUpdateAndRemoveGoneItems() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-changes-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }

        let cache = DiskLibraryCache(directory: dir)
        let store = MemoryStore()
        store.stored = try grant("token-1", "refresh-1", scope: "library.read")

        let http = FixtureHTTP([
            response(200, #"{"items":[{"id":"keep","title":"Keep me","sourceName":"Feed","read":false,"saved":false},{"id":"drop","title":"Remove me","sourceName":"Feed","read":false,"saved":false}]}"#),
            response(200, #"{"cursor":"cur-10","reset":false,"more":false,"items":[{"id":"keep","title":"Keep me","sourceName":"Feed","read":true,"saved":true}],"gone":[{"kind":"item","id":"drop"}]}"#)
        ])
        let model = LibraryModel(api: .init(http: http), store: store, cache: cache)
        await model.restore()

        #expect(model.items.map(\.id) == ["keep"])
        #expect(model.items.first?.read == true && model.items.first?.saved == true)
        #expect(model.lastSyncedAt != nil)
    }

    @MainActor @Test func preferencesPersistInUserDefaults() throws {
        let suite = "fn.prefs.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let first = AppPreferences(defaults: defaults)
        first.textSize = .large
        first.fontStyle = .serif
        first.unreadOnly = true

        let second = AppPreferences(defaults: defaults)
        #expect(second.textSize == .large)
        #expect(second.fontStyle == .serif)
        #expect(second.unreadOnly == true)
    }
}
