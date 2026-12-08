import Foundation

/// Parsed YouTube video metadata derived strictly from a validated YouTube URL.
struct YouTubeVideo: Equatable, Hashable, Sendable {
    let id: String
    let isShort: Bool

    static let allowedHosts: Set<String> = [
        "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
        "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"
    ]

    init?(url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = parts.scheme?.lowercased(), ["https", "http"].contains(scheme),
              parts.user == nil, parts.password == nil,
              let host = parts.host?.lowercased(), Self.allowedHosts.contains(host) else {
            return nil
        }

        let segments = parts.path.split(separator: "/").map(String.init)
        var candidate: String?
        var short = false

        if host == "youtu.be" || host == "www.youtu.be" {
            candidate = segments.first
        } else if segments.first == "watch" {
            candidate = parts.queryItems?.first(where: { $0.name == "v" })?.value
        } else if segments.count >= 2, ["shorts", "embed", "live", "v"].contains(segments[0]) {
            candidate = segments[1]
            short = segments[0] == "shorts"
        }

        guard let id = candidate, Self.isValidVideoID(id) else { return nil }
        self.id = id
        self.isShort = short
    }

    init?(urlString: String) {
        guard let url = URL(string: urlString) else { return nil }
        self.init(url: url)
    }

    static func isValidVideoID(_ raw: String) -> Bool {
        raw.count == 11 && raw.unicodeScalars.allSatisfy { validIDChars.contains($0) }
    }

    private static let validIDChars = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")

    var watchURL: URL { watchURL(startSeconds: 0) }

    func watchURL(startSeconds: Int) -> URL {
        if isShort {
            return URL(string: "https://www.youtube.com/shorts/\(id)")!
        }
        var components = URLComponents(string: "https://www.youtube.com/watch")!
        var items = [URLQueryItem(name: "v", value: id)]
        if startSeconds > 0 { items.append(.init(name: "t", value: "\(startSeconds)s")) }
        components.queryItems = items
        return components.url!
    }

    func embedURL(startSeconds: Int = 0, autoplay: Bool = true) -> URL {
        var components = URLComponents(string: "https://www.youtube-nocookie.com/embed/\(id)")!
        var items: [URLQueryItem] = [
            .init(name: "playsinline", value: "1"),
            .init(name: "rel", value: "0"),
            .init(name: "modestbranding", value: "1")
        ]
        if autoplay { items.append(.init(name: "autoplay", value: "1")) }
        if startSeconds > 0 { items.append(.init(name: "start", value: "\(startSeconds)")) }
        components.queryItems = items
        return components.url!
    }

    struct ChapterMarker: Equatable, Identifiable, Sendable {
        let seconds: Int
        let timeLabel: String
        let title: String
        var id: Int { seconds }
    }

    /// Extracts timestamped chapters (e.g. `0:00 Intro`, `12:34 Deep dive`, `1:05:22 Q&A`) from a video description.
    static func extractChapters(from description: String) -> [ChapterMarker] {
        var markers: [ChapterMarker] = []
        var seen = Set<Int>()
        let pattern = #"^(?:[-•*]\s*)?(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—|:]?\s+(.+)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }

        for rawLine in description.components(separatedBy: .newlines) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty else { continue }
            let ns = line as NSString
            guard let match = regex.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)),
                  match.numberOfRanges >= 3 else { continue }
            let timeStr = ns.substring(with: match.range(at: 1))
            let title = ns.substring(with: match.range(at: 2)).trimmingCharacters(in: .whitespaces)
            guard !title.isEmpty, let seconds = parseTimestamp(timeStr), seen.insert(seconds).inserted else { continue }
            markers.append(ChapterMarker(seconds: seconds, timeLabel: timeStr, title: title))
        }
        return markers.sorted { $0.seconds < $1.seconds }
    }

    static func parseTimestamp(_ text: String) -> Int? {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        switch parts.count {
        case 2:
            guard parts[1] < 60 else { return nil }
            return parts[0] * 60 + parts[1]
        case 3:
            guard parts[1] < 60, parts[2] < 60 else { return nil }
            return parts[0] * 3600 + parts[1] * 60 + parts[2]
        default:
            return nil
        }
    }
}

extension LibraryItem {
    var youtubeVideo: YouTubeVideo? {
        guard let url else { return nil }
        return YouTubeVideo(urlString: url)
    }

    var isYouTubeVideo: Bool {
        youtubeVideo != nil && (connectorId == "youtube" || kind == "video" || url?.lowercased().contains("youtu") == true)
    }
}
