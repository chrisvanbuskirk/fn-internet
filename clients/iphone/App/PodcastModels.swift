import Foundation

struct PodcastChapter: Codable, Hashable, Identifiable, Sendable {
    let startTime: Double
    let title: String
    var endTime: Double? = nil
    var id: String { "\(startTime)-\(title)" }
}

struct PodcastAdBreak: Codable, Hashable, Identifiable, Sendable {
    let start: Double
    let end: Double
    let source: String
    var id: String { "\(start)-\(end)-\(source)" }

    /// Returns the jump destination if `time` falls inside a skippable ad break (matching desktop's 0.75s end margin).
    static func activeBreak(at time: Double, in breaks: [PodcastAdBreak]) -> PodcastAdBreak? {
        breaks.first { time >= $0.start && time < $0.end - 0.75 }
    }
}

struct PodcastTranscriptSegment: Codable, Hashable, Identifiable, Sendable {
    let start: Double?
    let end: Double?
    let text: String
    var speaker: String? = nil
    var id: String { "\(start ?? -1)-\(text.prefix(24))" }
}

struct PodcastTranscript: Codable, Hashable, Sendable {
    let origin: String
    let createdAt: String
    var speakers: [String: String]? = nil
    let segments: [PodcastTranscriptSegment]
    let audioMatch: String

    func speakerLabel(for raw: String?) -> String? {
        guard let raw, !raw.isEmpty else { return nil }
        return speakers?[raw] ?? raw
    }

    /// Finds the index of the timed segment active at `seconds`.
    func activeIndex(at seconds: Double) -> Int? {
        var lastMatch: Int?
        for (idx, seg) in segments.enumerated() {
            guard let start = seg.start else { continue }
            if start <= seconds + 0.25 {
                if let end = seg.end, seconds <= end + 0.35 { return idx }
                lastMatch = idx
            } else {
                break
            }
        }
        return lastMatch
    }
}

struct PodcastPlaybackSettings: Codable, Hashable, Sendable {
    var speed: Double = 1.0
    var introSeconds: Int = 0
    var outroSeconds: Int = 0
    var shortenSilences: Bool = false
    var voiceBoost: Bool = false
    var skipSponsors: Bool = false
}

struct PodcastEpisodePlayback: Codable, Hashable, Sendable {
    let sourceId: String
    let settings: PodcastPlaybackSettings
}

struct PodcastDetails: Codable, Hashable, Sendable {
    var duration: Double? = nil
    var durationSeconds: Double? = nil
    var episodeNumber: Int? = nil
    var seasonNumber: Int? = nil

    var effectiveDuration: Double? { duration ?? durationSeconds }
}

struct PodcastEpisode: Codable, Hashable, Sendable {
    let itemId: String
    var position: Double
    var duration: Double
    var completed: Bool
    var downloaded: Bool = false
    var available: Bool = true
    var details: PodcastDetails? = nil
    var transcript: PodcastTranscript? = nil
    var chapters: [PodcastChapter] = []
    var adBreaks: [PodcastAdBreak] = []
    var playback: PodcastEpisodePlayback? = nil
    var chapterSource: String? = nil
}

struct PodcastPlayLink: Codable, Hashable, Sendable {
    let from: String
    let url: String
    var expiresAt: String? = nil
    var mime: String? = nil
    var bytes: Int? = nil

    var resolvedURL: URL? { LibraryItem.safeWebURL(url) }
    var isFromLibrary: Bool { from == "library" }
}

struct PodcastQueueEntry: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let title: String
    let sourceName: String
    let downloaded: Bool
    let downloading: Bool
}

struct PodcastQueueResponse: Codable, Hashable, Sendable {
    let items: [PodcastQueueEntry]
    let revision: String
}

enum PodcastTime {
    static func format(_ seconds: Double) -> String {
        guard seconds.isFinite && seconds >= 0 else { return "0:00" }
        let total = Int(seconds.rounded(.down))
        let h = total / 3600
        let m = (total % 3600) / 60
        let s = total % 60
        if h > 0 {
            return String(format: "%d:%02d:%02d", h, m, s)
        }
        return String(format: "%d:%02d", m, s)
    }
}

extension LibraryItem {
    var isPodcastEpisode: Bool {
        connectorId == "podcast"
    }
}
