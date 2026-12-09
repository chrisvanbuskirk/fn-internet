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

    @MainActor @Test func syncChangesPreservesConcurrentSnapshotMutations() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-sync-race-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }

        let cache = DiskLibraryCache(directory: dir)
        let store = MemoryStore()
        store.stored = try grant("token-1", "refresh-1", scope: "library.read library.write")

        let http = HeldHTTP(holding: { req in
            req.url?.path == "/api/v1/changes"
        }, answer: { req, _ in
            switch req.url?.path {
            case "/api/v1/edition":
                return response(200, #"{"items":[{"id":"story-1","title":"Story","sourceName":"Feed","read":false,"saved":false,"hasText":true}]}"#)
            case "/api/v1/changes":
                return response(200, #"{"cursor":"cur-2","reset":false,"more":false,"items":[{"id":"story-1","title":"Story","sourceName":"Feed","read":true,"saved":false,"hasText":true}],"gone":[]}"#)
            case "/api/v1/server":
                return response(200, #"{"name":"fn-internet","apiVersion":"v1","tailscaleOrigin":"https://studio.example.ts.net:8444","capabilities":["sign-in","item-text","changes"]}"#)
            case "/api/v1/items/story-1/text":
                return response(200, #"{"itemId":"story-1","text":"Cached during sync.","whole":true,"truncated":false,"origin":"feed"}"#)
            default:
                return response(404, "{}")
            }
        })

        let model = LibraryModel(api: .init(http: http), store: store, cache: cache)
        let restoreTask = Task { await model.restore() }
        #expect(await eventually { await http.waiting == 1 })

        // While syncChanges() is awaiting /api/v1/changes, cache article text into snapshot.
        let item = try #require(model.items.first)
        let fetched = await model.text(for: item)
        #expect(fetched?.text == "Cached during sync.")

        await http.release()
        await restoreTask.value

        #expect(model.items.first?.read == true)
        let persisted = try #require(cache.load(for: syncOrigin.id))
        #expect(persisted.cursor == "cur-2")
        #expect(persisted.texts["story-1"]?.text == "Cached during sync.")
    }

    @MainActor @Test func flushPendingChangesGuardsReentrancyAndPreservesNewlyQueuedEntries() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-flush-race-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }

        let cache = DiskLibraryCache(directory: dir)
        let t1 = Date(timeIntervalSince1970: 1_765_000_000)
        let t2 = Date(timeIntervalSince1970: 1_765_000_120)
        var initial = LibrarySnapshot(origin: syncOrigin.id)
        initial.collections[Collection.today.rawValue] = [
            LibraryItem(id: "item-1", title: "One", sourceName: "Feed", summary: nil, author: nil, publishedAt: nil, url: nil, read: false, saved: false),
            LibraryItem(id: "item-2", title: "Two", sourceName: "Feed", summary: nil, author: nil, publishedAt: nil, url: nil, read: false, saved: false)
        ]
        initial.pendingChanges = [
            PendingItemChange(id: "item-1", change: .read(true), key: "k-item-1", at: t1)
        ]
        initial.pendingPodcastProgress = [
            PendingPodcastProgress(itemId: "ep-1", position: 100, duration: 1800, completed: false, key: "k-pod-1", at: t1)
        ]
        cache.save(initial)

        let store = MemoryStore()
        store.stored = try grant("token-1", "refresh-1", scope: "library.read library.write")

        let http = HeldHTTP(holding: { req in
            req.httpMethod == "PATCH" && req.url?.path == "/api/v1/items/item-1"
        }, answer: { req, _ in
            if req.httpMethod == "GET" && req.url?.path == "/api/v1/edition" {
                return response(200, #"{"items":[{"id":"item-1","title":"One","sourceName":"Feed","read":false,"saved":false},{"id":"item-2","title":"Two","sourceName":"Feed","read":false,"saved":false}]}"#)
            }
            if req.httpMethod == "GET" && req.url?.path == "/api/v1/changes" {
                return response(200, #"{"cursor":"c-1","reset":false,"more":false,"items":[],"gone":[]}"#)
            }
            if req.httpMethod == "PATCH" && req.url?.path == "/api/v1/items/item-1" {
                return response(200, #"{"id":"item-1","title":"One","sourceName":"Feed","read":true,"saved":false}"#)
            }
            if req.httpMethod == "PATCH" && req.url?.path == "/api/v1/podcasts/episodes/ep-1/progress" {
                // Initial queued progress (position 100) succeeds; concurrent new progress (position 300) simulates offline drop.
                if sent(req).contains("100") {
                    return response(200, #"{"position":100,"duration":1800,"completed":false}"#)
                }
                return nil
            }
            // Newly queued item-2 change simulates offline drop so it gets queued while flush is in flight.
            return nil
        })

        let model = LibraryModel(api: .init(http: http), store: store, cache: cache)
        let restoreTask = Task { await model.restore() }
        #expect(await eventually { await http.waiting == 1 })

        // Concurrent flush call must be ignored by re-entrancy guard.
        await model.flushPendingChanges()

        // Queue a new item change and a newer podcast progress while flush #1 is suspended.
        let item2 = try #require(model.items.first { $0.id == "item-2" })
        _ = await model.change(item2, .saved(true))
        await model.savePodcastProgress(id: "ep-1", position: 300, duration: 1800, completed: false, at: t2)

        await http.release()
        await restoreTask.value

        let requests = await http.requests
        let item1Patches = requests.filter { $0.httpMethod == "PATCH" && $0.url?.path == "/api/v1/items/item-1" }
        #expect(item1Patches.count == 1)

        let persisted = try #require(cache.load(for: syncOrigin.id))
        #expect(persisted.pendingChanges.map(\.id) == ["item-2"])
        #expect(persisted.pendingPodcastProgress.count == 1)
        #expect(persisted.pendingPodcastProgress.first?.position == 300)
        #expect(model.pendingChangeCount == 2)
    }
}
