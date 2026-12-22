import AVFoundation
import CryptoKit
import Foundation
import MediaPlayer
import Observation
import UIKit

/// Manages on-device offline audio downloads for podcast episodes.
actor PodcastAudioStore {
    private let directory: URL
    private let session: URLSession

    init(directory: URL? = nil) {
        self.directory = directory ?? (FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory).appending(path: "fn-internet-audio", directoryHint: .isDirectory)
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 600
        self.session = URLSession(configuration: config)
    }

    deinit {
        session.finishTasksAndInvalidate()
    }

    private func fileURL(for itemId: String, ext: String = "mp3") -> URL {
        let digest = SHA256.hash(data: Data(itemId.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appending(path: "\(digest).\(ext)")
    }

    func existingFile(for itemId: String) -> URL? {
        for ext in ["mp3", "m4a", "aac", "ogg", "opus", "wav"] {
            let url = fileURL(for: itemId, ext: ext)
            if FileManager.default.fileExists(atPath: url.path()) { return url }
        }
        return nil
    }

    func download(itemId: String, from remoteURL: URL, mime: String?) async throws -> URL {
        let ext = Self.fileExtension(mime: mime, url: remoteURL)
        let target = fileURL(for: itemId, ext: ext)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let (tempURL, response) = try await session.download(from: remoteURL)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            try? FileManager.default.removeItem(at: tempURL)
            throw ReaderError.unavailable
        }
        if FileManager.default.fileExists(atPath: target.path()) {
            try? FileManager.default.removeItem(at: target)
        }
        try FileManager.default.moveItem(at: tempURL, to: target)
        return target
    }

    func remove(itemId: String) {
        if let existing = existingFile(for: itemId) {
            try? FileManager.default.removeItem(at: existing)
        }
    }

    func removeAll() {
        try? FileManager.default.removeItem(at: directory)
    }

    private static func fileExtension(mime: String?, url: URL) -> String {
        switch mime?.lowercased() {
        case "audio/mp4", "audio/x-m4a", "audio/m4a": return "m4a"
        case "audio/aac": return "aac"
        case "audio/ogg": return "ogg"
        case "audio/opus": return "opus"
        case "audio/wav", "audio/x-wav": return "wav"
        default:
            let pathExt = url.pathExtension.lowercased()
            if ["mp3", "m4a", "aac", "ogg", "opus", "wav"].contains(pathExt) { return pathExt }
            return "mp3"
        }
    }
}

@MainActor @Observable
final class PodcastPlayer {
    static let speedOptions: [Double] = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0]

    private let audioStore: PodcastAudioStore
    private let bumper = SkipBumper()
    private var player: AVPlayer?
    private var timeObserver: Any?
    @ObservationIgnored nonisolated(unsafe) private var endObserver: NSObjectProtocol?
    private weak var library: LibraryModel?
    private var lastSavedAt: Date = .distantPast
    private var lastSkippedBreakEnd: Double = -1
    private var nowPlayingArtwork: MPMediaItemArtwork?
    private var remoteCommandsConfigured = false
    private var playRequestID = UUID()
    private var finishingEpisode = false

    private(set) var currentItem: LibraryItem?
    private(set) var episode: PodcastEpisode?
    private(set) var queue: [PodcastQueueEntry] = []
    private(set) var isPlaying = false
    private(set) var isLoading = false
    private(set) var currentTime: Double = 0
    private(set) var duration: Double = 0
    private(set) var speed: Double = 1.0
    var skipSponsors = false
    private(set) var activeAdBreak: PodcastAdBreak?
    private(set) var skipNotice: String?
    private(set) var errorMessage: String?
    private(set) var downloadingIDs: Set<String> = []
    private(set) var localDownloadedIDs: Set<String> = []
    var showingNowPlaying = false

    var hasActiveEpisode: Bool { currentItem != nil }

    var progressFraction: Double {
        guard duration > 0 else { return 0 }
        return min(1, max(0, currentTime / duration))
    }

    init(audioStore: PodcastAudioStore = PodcastAudioStore()) {
        self.audioStore = audioStore
    }

    deinit {
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
    }

    func attach(library: LibraryModel) {
        self.library = library
        configureRemoteCommandsIfNeeded()
    }

    func play(item: LibraryItem, startAt overrideSeconds: Double? = nil) async {
        guard let library else { return }
        if currentItem?.id == item.id, player != nil {
            if let overrideSeconds {
                await seek(to: overrideSeconds)
                if !isPlaying { resume() }
            } else {
                togglePlayPause()
            }
            return
        }

        let requestID = UUID()
        playRequestID = requestID
        finishingEpisode = false

        // Save progress of any previous loaded episode before switching.
        if let previousItemId = currentItem?.id, previousItemId != item.id, player != nil {
            await persistProgress(
                itemId: previousItemId,
                position: currentTime,
                duration: duration,
                completed: false,
                force: true
            )
            guard playRequestID == requestID else { return }
        }

        isLoading = true
        errorMessage = nil
        skipNotice = nil
        activeAdBreak = nil
        lastSkippedBreakEnd = -1
        currentItem = item
        nowPlayingArtwork = nil

        do {
            let localFile = await audioStore.existingFile(for: item.id)
            guard playRequestID == requestID else { return }
            let detail: PodcastEpisode?
            if localFile != nil {
                localDownloadedIDs.insert(item.id)
                // Offline-resilient: use fresh or cached metadata when available, or play the local file without it.
                detail = try? await library.podcastEpisode(id: item.id)
            } else {
                detail = try await library.podcastEpisode(id: item.id)
            }
            guard playRequestID == requestID else { return }

            episode = detail
            duration = max(detail?.duration ?? 0, detail?.details?.effectiveDuration ?? 0)
            speed = detail?.playback?.settings.speed ?? 1.0
            skipSponsors = detail?.playback?.settings.skipSponsors ?? false

            let mediaURL: URL
            if let localFile {
                mediaURL = localFile
            } else {
                let link = try await library.podcastPlayLink(id: item.id)
                guard playRequestID == requestID else { return }
                guard let url = link.resolvedURL else { throw ReaderError.unavailable }
                mediaURL = url
            }

            configureAudioSession()
            installPlayer(url: mediaURL)

            let startPosition: Double
            if let overrideSeconds {
                startPosition = max(0, overrideSeconds)
            } else if detail?.completed == true {
                startPosition = Double(detail?.playback?.settings.introSeconds ?? 0)
            } else if let pos = detail?.position, pos > 1 {
                startPosition = pos
            } else {
                startPosition = Double(detail?.playback?.settings.introSeconds ?? 0)
            }

            if startPosition > 0 {
                await seek(to: startPosition)
                guard playRequestID == requestID else { return }
            }
            resume()
            isLoading = false

            // Load artwork & Up Next queue in background for lock screen and Now Playing.
            Task { await loadArtwork(for: item) }
            Task { await refreshQueue() }
        } catch {
            guard playRequestID == requestID else { return }
            isLoading = false
            errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not start playback for this episode."
        }
    }

    func playQueueEntry(_ entry: PodcastQueueEntry) async {
        let synthetic = LibraryItem(
            id: entry.id,
            title: entry.title,
            sourceName: entry.sourceName,
            summary: nil,
            author: nil,
            publishedAt: nil,
            url: nil,
            connectorId: "podcast"
        )
        await play(item: synthetic)
    }

    func togglePlayPause() {
        if isPlaying { pause() } else { resume() }
    }

    func resume() {
        guard let player else { return }
        configureAudioSession()
        player.play()
        player.rate = Float(speed)
        isPlaying = true
        updateNowPlayingInfo()
    }

    func pause() {
        player?.pause()
        isPlaying = false
        updateNowPlayingInfo()
        Task { await persistProgress(completed: false, force: true) }
    }

    func stop() {
        let savedItemId = currentItem?.id
        let savedPosition = currentTime
        let savedDuration = duration
        playRequestID = UUID()
        finishingEpisode = false
        isLoading = false
        tearDownPlayer()
        currentItem = nil
        episode = nil
        isPlaying = false
        currentTime = 0
        duration = 0
        activeAdBreak = nil
        skipNotice = nil
        nowPlayingArtwork = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        if let savedItemId {
            Task {
                await persistProgress(
                    itemId: savedItemId,
                    position: savedPosition,
                    duration: savedDuration,
                    completed: false,
                    force: true
                )
            }
        }
    }

    func seek(to seconds: Double) async {
        guard let player else { return }
        let clamped = max(0, duration > 0 ? min(seconds, duration) : seconds)
        let cm = CMTime(seconds: clamped, preferredTimescale: 600)
        await player.seek(to: cm, toleranceBefore: .zero, toleranceAfter: .zero)
        currentTime = clamped
        updateNowPlayingInfo()
        await persistProgress(completed: false, force: true)
    }

    func skip(by delta: Double) {
        Task { await seek(to: currentTime + delta) }
    }

    func setSpeed(_ next: Double) {
        let clamped = min(3.0, max(0.5, next))
        speed = clamped
        if isPlaying { player?.rate = Float(clamped) }
        updateNowPlayingInfo()
    }

    func skipCurrentAdBreak() {
        guard let adBreak = activeAdBreak else { return }
        activeAdBreak = nil
        lastSkippedBreakEnd = adBreak.end
        bumper.play()
        showSkipNotice("Skipped ad")
        Task { await seek(to: adBreak.end) }
    }

    func refreshQueue() async {
        guard let library else { return }
        if let fetched = try? await library.podcastQueue() {
            queue = fetched
        }
    }

    func checkOfflineStatus(for itemId: String) async {
        if await audioStore.existingFile(for: itemId) != nil {
            localDownloadedIDs.insert(itemId)
        } else {
            localDownloadedIDs.remove(itemId)
        }
    }

    func downloadOffline(item: LibraryItem) async {
        guard let library, !downloadingIDs.contains(item.id) else { return }
        downloadingIDs.insert(item.id)
        defer { downloadingIDs.remove(item.id) }
        do {
            // Cache episode metadata (chapters, transcript, ad breaks, position) alongside the downloaded audio.
            _ = try? await library.podcastEpisode(id: item.id)
            let link = try await library.podcastPlayLink(id: item.id)
            guard let url = link.resolvedURL else { throw ReaderError.unavailable }
            _ = try await audioStore.download(itemId: item.id, from: url, mime: link.mime)
            localDownloadedIDs.insert(item.id)
        } catch {
            errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not download episode."
        }
    }

    func removeOfflineDownload(itemId: String) async {
        await audioStore.remove(itemId: itemId)
        localDownloadedIDs.remove(itemId)
    }

    private func installPlayer(url: URL) {
        tearDownPlayer()
        configureRemoteCommandsIfNeeded()
        let item = AVPlayerItem(url: url)
        let avPlayer = AVPlayer(playerItem: item)
        avPlayer.automaticallyWaitsToMinimizeStalling = true
        player = avPlayer

        let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
        timeObserver = avPlayer.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            let secs = time.seconds
            guard secs.isFinite else { return }
            Task { @MainActor [weak self] in
                self?.handleTick(seconds: secs)
            }
        }

        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.handleEpisodeFinished()
            }
        }
    }

    private func tearDownPlayer() {
        if let observer = timeObserver, let player {
            player.removeTimeObserver(observer)
        }
        timeObserver = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        endObserver = nil
        player?.pause()
        player = nil
    }

    func handleTick(seconds: Double) {
        currentTime = seconds
        if let itemDuration = player?.currentItem?.duration.seconds, itemDuration.isFinite, itemDuration > 0 {
            let changed = abs(itemDuration - duration) > 1.0
            duration = itemDuration
            if changed { updateNowPlayingInfo() }
        }

        // Check outro trim.
        if !finishingEpisode,
           let outro = episode?.playback?.settings.outroSeconds, outro > 0, duration > Double(outro) + 10,
           seconds >= duration - Double(outro) {
            finishingEpisode = true
            player?.pause()
            isPlaying = false
            let finishedItemId = currentItem?.id
            Task { await completeFinishedEpisode(expectedItemId: finishedItemId) }
            return
        }

        // Check ad / sponsor breaks.
        if let breaks = episode?.adBreaks, !breaks.isEmpty {
            if let hit = PodcastAdBreak.activeBreak(at: seconds, in: breaks) {
                if skipSponsors && abs(hit.end - lastSkippedBreakEnd) > 1.0 {
                    lastSkippedBreakEnd = hit.end
                    activeAdBreak = nil
                    bumper.play()
                    showSkipNotice("Skipped ad")
                    Task { await seek(to: hit.end) }
                    return
                } else if !skipSponsors {
                    activeAdBreak = hit
                }
            } else {
                activeAdBreak = nil
            }
        }

        // Periodically sync progress to Mac every 15 seconds while playing.
        if isPlaying && Date().timeIntervalSince(lastSavedAt) >= 15 {
            Task { await persistProgress(completed: false, force: false) }
        }
    }

    private func handleEpisodeFinished() async {
        guard !finishingEpisode else { return }
        finishingEpisode = true
        player?.pause()
        isPlaying = false
        await completeFinishedEpisode(expectedItemId: currentItem?.id)
    }

    private func completeFinishedEpisode(expectedItemId: String?) async {
        defer {
            if currentItem?.id == expectedItemId {
                finishingEpisode = false
            }
        }
        guard let currentId = expectedItemId, currentItem?.id == currentId else { return }
        await persistProgress(completed: true, force: true)
        guard currentItem?.id == currentId else { return }
        if let idx = queue.firstIndex(where: { $0.id == currentId }),
           idx + 1 < queue.count {
            finishingEpisode = false
            await playQueueEntry(queue[idx + 1])
        } else {
            updateNowPlayingInfo()
        }
    }

    private func persistProgress(completed: Bool, force: Bool) async {
        guard let item = currentItem else { return }
        await persistProgress(
            itemId: item.id,
            position: completed ? duration : currentTime,
            duration: duration,
            completed: completed,
            force: force
        )
    }

    private func persistProgress(itemId: String, position: Double, duration: Double, completed: Bool, force: Bool) async {
        guard let library else { return }
        if !force && Date().timeIntervalSince(lastSavedAt) < 12 { return }
        lastSavedAt = Date()
        await library.savePodcastProgress(
            id: itemId,
            position: position,
            duration: duration,
            completed: completed
        )
    }

    private func showSkipNotice(_ text: String) {
        skipNotice = text
        Task {
            try? await Task.sleep(for: .seconds(3))
            if skipNotice == text { skipNotice = nil }
        }
    }

    private func configureAudioSession() {
        #if !targetEnvironment(macCatalyst)
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio)
        try? session.setActive(true)
        #endif
    }

    private func loadArtwork(for item: LibraryItem) async {
        guard let library, let encoded = LibraryAPI.encodedSegment(item.id) else { return }
        if let data = await library.imageData(for: "/api/v1/items/\(encoded)/image"),
           let image = UIImage(data: data) {
            guard currentItem?.id == item.id else { return }
            nowPlayingArtwork = Self.makeNowPlayingArtwork(from: image)
            updateNowPlayingInfo()
        }
    }

    /// Creates `MPMediaItemArtwork` outside `@MainActor` isolation so MediaPlayer can invoke its
    /// request handler safely on its internal background queue without triggering a Swift concurrency trap.
    nonisolated static func makeNowPlayingArtwork(from image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    private func configureRemoteCommandsIfNeeded() {
        guard !remoteCommandsConfigured else { return }
        remoteCommandsConfigured = true
        Self.registerRemoteCommands(for: self)
    }

    /// Registers `MPRemoteCommandCenter` targets outside `@MainActor` isolation so MediaRemote
    /// callbacks invoked off the main queue safely hop to `@MainActor`.
    private nonisolated static func registerRemoteCommands(for player: PodcastPlayer) {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak player] _ in
            Task { @MainActor [weak player] in player?.resume() }
            return .success
        }
        center.pauseCommand.addTarget { [weak player] _ in
            Task { @MainActor [weak player] in player?.pause() }
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak player] _ in
            Task { @MainActor [weak player] in player?.togglePlayPause() }
            return .success
        }
        center.skipBackwardCommand.preferredIntervals = [15]
        center.skipBackwardCommand.addTarget { [weak player] _ in
            Task { @MainActor [weak player] in player?.skip(by: -15) }
            return .success
        }
        center.skipForwardCommand.preferredIntervals = [30]
        center.skipForwardCommand.addTarget { [weak player] _ in
            Task { @MainActor [weak player] in player?.skip(by: 30) }
            return .success
        }
        center.changePlaybackPositionCommand.addTarget { [weak player] event in
            guard let pos = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let target = pos.positionTime
            Task { @MainActor [weak player] in await player?.seek(to: target) }
            return .success
        }
    }

    private func updateNowPlayingInfo() {
        guard let item = currentItem else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: item.title,
            MPMediaItemPropertyArtist: item.sourceName,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? speed : 0.0
        ]
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        if let artwork = nowPlayingArtwork {
            info[MPMediaItemPropertyArtwork] = artwork
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}
