import CryptoKit
import Foundation
import MediaPlayer
import Testing
import UIKit
@testable import FnInternet

struct PodcastPlayerTests {
    @Test func adBreakMatchingAndTimeFormattingAndTranscriptHelpers() {
        let breaks = [
            PodcastAdBreak(start: 30, end: 90, source: "transcript"),
            PodcastAdBreak(start: 600, end: 645, source: "chapter")
        ]
        #expect(PodcastAdBreak.activeBreak(at: 29.5, in: breaks) == nil)
        #expect(PodcastAdBreak.activeBreak(at: 30.0, in: breaks)?.end == 90)
        #expect(PodcastAdBreak.activeBreak(at: 89.2, in: breaks)?.end == 90)
        #expect(PodcastAdBreak.activeBreak(at: 89.5, in: breaks) == nil)
        #expect(PodcastAdBreak.activeBreak(at: 610, in: breaks)?.source == "chapter")

        #expect(PodcastTime.format(0) == "0:00")
        #expect(PodcastTime.format(65) == "1:05")
        #expect(PodcastTime.format(3661) == "1:01:01")
        #expect(PodcastTime.format(-5) == "0:00")

        let transcript = PodcastTranscript(
            origin: "elevenlabs",
            createdAt: "2026-12-07T00:00:00Z",
            speakers: ["speaker_0": "Nick Underhill"],
            segments: [
                .init(start: 0, end: 15, text: "Welcome back.", speaker: "speaker_0"),
                .init(start: 16, end: 42, text: "Let's break down the game.", speaker: "speaker_1")
            ],
            audioMatch: "current"
        )
        #expect(transcript.speakerLabel(for: "speaker_0") == "Nick Underhill")
        #expect(transcript.speakerLabel(for: "speaker_1") == "speaker_1")
        #expect(transcript.activeIndex(at: 5) == 0)
        #expect(transcript.activeIndex(at: 25) == 1)
    }

    @Test func nowPlayingArtworkHandlerRunsSafelyOffMainThread() async {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32))
        let image = renderer.image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
        }
        struct SendableArtworkBox: @unchecked Sendable { let artwork: MPMediaItemArtwork }
        let box = SendableArtworkBox(artwork: PodcastPlayer.makeNowPlayingArtwork(from: image))
        let resolvedSize: CGSize? = await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let result = box.artwork.image(at: CGSize(width: 32, height: 32))
                continuation.resume(returning: result?.size)
            }
        }
        #expect(resolvedSize == CGSize(width: 32, height: 32))
    }

    @Test func skipBumperSynthesizesValidWAVBuffer() {
        let wav = SkipBumper.buildChimeWAV()
        #expect(wav.count > 44)
        #expect(String(data: wav.prefix(4), encoding: .ascii) == "RIFF")
        #expect(String(data: wav.subdata(in: 8..<12), encoding: .ascii) == "WAVE")
    }

    @MainActor @Test func podcastEndpointsDecodeEpisodePlayLinkQueueAndSaveProgress() async throws {
        let store = MemoryStore()
        store.stored = try grant("pod-access", "pod-refresh", scope: "library.read library.write")

        let http = FixtureHTTP([
            response(200, #"{"items":[]}"#),
            response(200, """
            {
              "itemId":"ep-1","position":120,"duration":1800,"completed":false,"downloaded":true,"available":true,
              "chapters":[{"startTime":0,"title":"Intro","endTime":180}],
              "adBreaks":[{"start":30,"end":75,"source":"transcript"}],
              "transcript":{"origin":"elevenlabs","createdAt":"2026-12-07T00:00:00Z","speakers":{"s0":"Host"},"segments":[{"start":0,"end":10,"text":"Hello","speaker":"s0"}],"audioMatch":"current"},
              "playback":{"sourceId":"show-1","settings":{"speed":1.25,"introSeconds":10,"outroSeconds":15,"shortenSilences":false,"voiceBoost":false,"skipSponsors":true}}
            }
            """),
            response(200, #"{"from":"library","url":"https://studio.example.ts.net:8444/api/v1/media/tok123","expiresAt":"2026-12-08T12:00:00Z","mime":"audio/mpeg","bytes":5000000}"#),
            response(200, #"{"items":[{"id":"ep-1","title":"Episode 1","sourceName":"Show","downloaded":true,"downloading":false}],"revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#),
            response(200, #"{"position":240,"duration":1800,"completed":false}"#)
        ])

        let model = LibraryModel(api: .init(http: http), store: store)
        await model.restore()

        let ep = try await model.podcastEpisode(id: "ep-1")
        #expect(ep.position == 120 && ep.duration == 1800)
        #expect(ep.playback?.settings.skipSponsors == true)
        #expect(ep.playback?.settings.speed == 1.25)
        #expect(ep.chapters.count == 1 && ep.adBreaks.count == 1)
        #expect(ep.transcript?.speakerLabel(for: "s0") == "Host")

        let link = try await model.podcastPlayLink(id: "ep-1")
        #expect(link.isFromLibrary)
        #expect(link.resolvedURL?.path == "/api/v1/media/tok123")

        let queue = try await model.podcastQueue()
        #expect(queue.map(\.id) == ["ep-1"])

        await model.savePodcastProgress(id: "ep-1", position: 240, duration: 1800, completed: false)

        let requests = await http.requests
        let patch = try #require(requests.last)
        #expect(patch.httpMethod == "PATCH")
        #expect(patch.url?.path == "/api/v1/podcasts/episodes/ep-1/progress")
        #expect(patch.value(forHTTPHeaderField: "Idempotency-Key")?.isEmpty == false)
        #expect(sent(patch).contains(#""position":240"#))
        #expect(sent(patch).contains(#""at":""#))
    }

    @MainActor @Test func offlinePodcastProgressQueuesCoalescesAndReplaysOnReconnect() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-pod-offline-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }
        let cache = DiskLibraryCache(directory: dir)
        let store = MemoryStore()
        store.stored = try grant("pod-access", "pod-refresh", scope: "library.read library.write")

        let epJSON = #"{"itemId":"ep-9","position":60,"duration":1800,"completed":false,"downloaded":true,"available":true,"chapters":[],"adBreaks":[]}"#
        let onlineHTTP = FixtureHTTP([
            response(200, #"{"items":[]}"#),
            response(200, #"{"cursor":"c1","reset":false,"more":false,"items":[],"gone":[]}"#),
            response(200, epJSON),
            // Two offline failures while listening
            nil,
            nil,
            // Offline episode lookup fails -> should serve cached episode with latest queued position
            nil
        ])

        let model = LibraryModel(api: .init(http: onlineHTTP), store: store, cache: cache)
        await model.restore()

        let initial = try await model.podcastEpisode(id: "ep-9")
        #expect(initial.position == 60)

        let t1 = Date(timeIntervalSince1970: 1_765_000_000)
        let t2 = Date(timeIntervalSince1970: 1_765_000_060)
        await model.savePodcastProgress(id: "ep-9", position: 180, duration: 1800, completed: false, at: t1)
        await model.savePodcastProgress(id: "ep-9", position: 420, duration: 1800, completed: false, at: t2)
        // Coalesced to a single pending entry for ep-9
        #expect(model.pendingChangeCount == 1)

        // Cached episode reflects the latest local offline position
        let offlineEp = try await model.podcastEpisode(id: "ep-9")
        #expect(offlineEp.position == 420)

        // Reconnect in a fresh LibraryModel instance reading the same disk cache
        let reconnectHTTP = FixtureHTTP([
            response(200, #"{"items":[]}"#),
            response(200, #"{"position":420,"duration":1800,"completed":false}"#),
            response(200, #"{"cursor":"c2","reset":false,"more":false,"items":[],"gone":[]}"#)
        ])
        let reconnected = LibraryModel(api: .init(http: reconnectHTTP), store: store, cache: cache)
        await reconnected.restore()

        #expect(reconnected.pendingChangeCount == 0)
        let requests = await reconnectHTTP.requests
        let patch = try #require(requests.first { $0.httpMethod == "PATCH" && $0.url?.path == "/api/v1/podcasts/episodes/ep-9/progress" })
        #expect(patch.value(forHTTPHeaderField: "Idempotency-Key")?.isEmpty == false)
        #expect(sent(patch).contains(#""position":420"#))
        #expect(sent(patch).contains(#""at":"\#(ISO8601DateFormatter().string(from: t2))""#))
    }

    private static func writeTempAudio(directory: URL, itemId: String) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let digest = SHA256.hash(data: Data(itemId.utf8)).map { String(format: "%02x", $0) }.joined()
        let file = directory.appending(path: "\(digest).wav")
        try SkipBumper.buildChimeWAV().write(to: file)
    }

    @MainActor @Test func stopPersistsPositionAndOutroTrimFinishesOnce() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-pod-player-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }
        try Self.writeTempAudio(directory: dir, itemId: "ep-stop")
        try Self.writeTempAudio(directory: dir, itemId: "ep-outro")

        let store = MemoryStore()
        store.stored = try grant("pod-access", "pod-refresh", scope: "library.read library.write")

        let http = HeldHTTP(holding: { req in
            req.httpMethod == "PATCH" && req.url?.path == "/api/v1/podcasts/episodes/ep-outro/progress"
        }, answer: { req, _ in
            switch (req.httpMethod ?? "GET", req.url?.path ?? "") {
            case ("GET", "/api/v1/edition"):
                return response(200, #"{"items":[]}"#)
            case ("GET", "/api/v1/podcasts/episodes/ep-stop"):
                return response(200, #"{"itemId":"ep-stop","position":0,"duration":600,"completed":false,"downloaded":true,"available":true,"chapters":[],"adBreaks":[]}"#)
            case ("GET", "/api/v1/podcasts/episodes/ep-outro"):
                return response(200, #"{"itemId":"ep-outro","position":0,"duration":600,"completed":false,"downloaded":true,"available":true,"chapters":[],"adBreaks":[],"playback":{"sourceId":"show-1","settings":{"speed":1.0,"introSeconds":0,"outroSeconds":30,"shortenSilences":false,"voiceBoost":false,"skipSponsors":false}}}"#)
            case ("GET", "/api/v1/podcasts/queue"):
                return response(200, #"{"items":[],"revision":"r1"}"#)
            case ("PATCH", "/api/v1/podcasts/episodes/ep-stop/progress"), ("PATCH", "/api/v1/podcasts/episodes/ep-outro/progress"):
                return response(200, #"{"position":245,"duration":600,"completed":false}"#)
            default:
                return response(404, "{}")
            }
        })

        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()

        let player = PodcastPlayer(audioStore: PodcastAudioStore(directory: dir))
        player.attach(library: library)

        // 1. stop() captures item & currentTime before clearing so progress is saved.
        let stopItem = LibraryItem(id: "ep-stop", title: "Stop Ep", sourceName: "Show", summary: nil, author: nil, publishedAt: nil, url: nil, connectorId: "podcast")
        await player.play(item: stopItem)
        player.handleTick(seconds: 245)
        player.stop()
        #expect(player.currentItem == nil && player.currentTime == 0)
        #expect(await eventually {
            let reqs = await http.requests
            return reqs.contains { $0.httpMethod == "PATCH" && $0.url?.path == "/api/v1/podcasts/episodes/ep-stop/progress" && sent($0).contains(#""position":245"#) }
        })

        // 2. Outro trim pauses playback and triggers completion save only once across rapid ticks.
        let outroItem = LibraryItem(id: "ep-outro", title: "Outro Ep", sourceName: "Show", summary: nil, author: nil, publishedAt: nil, url: nil, connectorId: "podcast")
        await player.play(item: outroItem)
        player.handleTick(seconds: 575)
        #expect(!player.isPlaying)
        player.handleTick(seconds: 576)
        player.handleTick(seconds: 577)

        #expect(await eventually { await http.waiting == 1 })
        await http.release()
        // Allow any stray tasks a chance to run if the guard were missing.
        try? await Task.sleep(for: .milliseconds(50))

        let outroPatches = await http.requests.filter {
            $0.httpMethod == "PATCH" && $0.url?.path == "/api/v1/podcasts/episodes/ep-outro/progress" && sent($0).contains(#""completed":true"#)
        }
        #expect(outroPatches.count == 1)
    }

    @MainActor @Test func playFastSeeksLoadedEpisodeAndSupersedesStaleEpisodeLoad() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "fn-pod-switch-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }
        try Self.writeTempAudio(directory: dir, itemId: "ep-slow")
        try Self.writeTempAudio(directory: dir, itemId: "ep-fast")

        let store = MemoryStore()
        store.stored = try grant("pod-access", "pod-refresh", scope: "library.read library.write")

        let http = HeldHTTP(holding: { req in
            req.url?.path == "/api/v1/podcasts/episodes/ep-slow"
        }, answer: { req, _ in
            switch (req.httpMethod ?? "GET", req.url?.path ?? "") {
            case ("GET", "/api/v1/edition"):
                return response(200, #"{"items":[]}"#)
            case ("GET", "/api/v1/podcasts/episodes/ep-slow"):
                return response(200, #"{"itemId":"ep-slow","position":0,"duration":600,"completed":false,"downloaded":true,"available":true,"chapters":[],"adBreaks":[]}"#)
            case ("GET", "/api/v1/podcasts/episodes/ep-fast"):
                return response(200, #"{"itemId":"ep-fast","position":0,"duration":600,"completed":false,"downloaded":true,"available":true,"chapters":[],"adBreaks":[]}"#)
            case ("GET", "/api/v1/podcasts/queue"):
                return response(200, #"{"items":[],"revision":"r1"}"#)
            case ("PATCH", _):
                return response(200, #"{"position":120,"duration":600,"completed":false}"#)
            default:
                return response(404, "{}")
            }
        })

        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()

        let player = PodcastPlayer(audioStore: PodcastAudioStore(directory: dir))
        player.attach(library: library)

        let slowItem = LibraryItem(id: "ep-slow", title: "Slow Ep", sourceName: "Show", summary: nil, author: nil, publishedAt: nil, url: nil, connectorId: "podcast")
        let fastItem = LibraryItem(id: "ep-fast", title: "Fast Ep", sourceName: "Show", summary: nil, author: nil, publishedAt: nil, url: nil, connectorId: "podcast")

        // 1. Start loading ep-slow, switch to ep-fast before ep-slow returns -> ep-fast wins.
        let slowTask = Task { await player.play(item: slowItem) }
        #expect(await eventually { await http.waiting == 1 })

        await player.play(item: fastItem)
        #expect(player.currentItem?.id == "ep-fast")

        await http.release()
        await slowTask.value
        #expect(player.currentItem?.id == "ep-fast")

        // 2. Fast seek within already-loaded ep-fast does not re-fetch episode metadata.
        let episodeFetchesBefore = await http.requests.filter { $0.url?.path == "/api/v1/podcasts/episodes/ep-fast" }.count
        await player.play(item: fastItem, startAt: 120)
        let episodeFetchesAfter = await http.requests.filter { $0.url?.path == "/api/v1/podcasts/episodes/ep-fast" }.count
        #expect(episodeFetchesAfter == episodeFetchesBefore)
        #expect(player.currentTime == 120)
        #expect(player.isPlaying)
        player.stop()
    }
}
