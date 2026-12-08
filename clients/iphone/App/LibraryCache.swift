import Foundation

struct PendingItemChange: Codable, Equatable, Sendable {
    let id: String
    let change: ItemChange
    let key: String
    let at: Date
}

struct PendingPodcastProgress: Codable, Equatable, Sendable {
    let itemId: String
    let position: Double
    let duration: Double
    let completed: Bool
    let key: String
    let at: Date
}

struct LibrarySnapshot: Codable, Equatable, Sendable {
    var origin: String
    var cursor: String?
    var syncedAt: Date?
    var sources: [LibrarySource] = []
    var collections: [String: [LibraryItem]] = [:]
    var texts: [String: ItemText] = [:]
    var textOrder: [String] = []
    var pendingChanges: [PendingItemChange] = []
    var pendingPodcastProgress: [PendingPodcastProgress] = []
    var podcastEpisodes: [String: PodcastEpisode] = [:]
    var podcastEpisodeOrder: [String] = []

    static let maxCachedTexts = 150
    static let maxCachedEpisodes = 50

    var totalPendingCount: Int {
        pendingChanges.count + pendingPodcastProgress.count
    }

    init(
        origin: String,
        cursor: String? = nil,
        syncedAt: Date? = nil,
        sources: [LibrarySource] = [],
        collections: [String: [LibraryItem]] = [:],
        texts: [String: ItemText] = [:],
        textOrder: [String] = [],
        pendingChanges: [PendingItemChange] = [],
        pendingPodcastProgress: [PendingPodcastProgress] = [],
        podcastEpisodes: [String: PodcastEpisode] = [:],
        podcastEpisodeOrder: [String] = []
    ) {
        self.origin = origin
        self.cursor = cursor
        self.syncedAt = syncedAt
        self.sources = sources
        self.collections = collections
        self.texts = texts
        self.textOrder = textOrder
        self.pendingChanges = pendingChanges
        self.pendingPodcastProgress = pendingPodcastProgress
        self.podcastEpisodes = podcastEpisodes
        self.podcastEpisodeOrder = podcastEpisodeOrder
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        origin = try c.decode(String.self, forKey: .origin)
        cursor = try c.decodeIfPresent(String.self, forKey: .cursor)
        syncedAt = try c.decodeIfPresent(Date.self, forKey: .syncedAt)
        sources = try c.decodeIfPresent([LibrarySource].self, forKey: .sources) ?? []
        collections = try c.decodeIfPresent([String: [LibraryItem]].self, forKey: .collections) ?? [:]
        texts = try c.decodeIfPresent([String: ItemText].self, forKey: .texts) ?? [:]
        textOrder = try c.decodeIfPresent([String].self, forKey: .textOrder) ?? []
        pendingChanges = try c.decodeIfPresent([PendingItemChange].self, forKey: .pendingChanges) ?? []
        pendingPodcastProgress = try c.decodeIfPresent([PendingPodcastProgress].self, forKey: .pendingPodcastProgress) ?? []
        podcastEpisodes = try c.decodeIfPresent([String: PodcastEpisode].self, forKey: .podcastEpisodes) ?? [:]
        podcastEpisodeOrder = try c.decodeIfPresent([String].self, forKey: .podcastEpisodeOrder) ?? []
    }

    mutating func storePodcastEpisode(_ episode: PodcastEpisode) {
        podcastEpisodes[episode.itemId] = episode
        podcastEpisodeOrder.removeAll { $0 == episode.itemId }
        podcastEpisodeOrder.append(episode.itemId)
        while podcastEpisodeOrder.count > Self.maxCachedEpisodes {
            let evicted = podcastEpisodeOrder.removeFirst()
            podcastEpisodes.removeValue(forKey: evicted)
        }
    }

    mutating func queuePodcastProgress(_ entry: PendingPodcastProgress) {
        if let existing = pendingPodcastProgress.firstIndex(where: { $0.itemId == entry.itemId }) {
            if entry.at >= pendingPodcastProgress[existing].at {
                pendingPodcastProgress[existing] = entry
            }
        } else {
            pendingPodcastProgress.append(entry)
        }
        if var cached = podcastEpisodes[entry.itemId] {
            cached.position = entry.position
            if entry.duration > 0 { cached.duration = entry.duration }
            cached.completed = entry.completed
            podcastEpisodes[entry.itemId] = cached
        }
    }

    mutating func storeText(_ text: ItemText) {
        texts[text.itemId] = text
        textOrder.removeAll { $0 == text.itemId }
        textOrder.append(text.itemId)
        while textOrder.count > Self.maxCachedTexts {
            let evicted = textOrder.removeFirst()
            texts.removeValue(forKey: evicted)
        }
    }

    mutating func apply(_ updated: LibraryItem) {
        for (key, var list) in collections {
            if let index = list.firstIndex(where: { $0.id == updated.id }) {
                var merged = list[index]
                merged.read = updated.read ?? merged.read
                merged.saved = updated.saved ?? merged.saved
                merged.hasText = updated.hasText ?? merged.hasText
                merged.textWhole = updated.textWhole ?? merged.textWhole
                merged.textTruncated = updated.textTruncated ?? merged.textTruncated
                list[index] = merged
                collections[key] = list
            }
        }
        if updated.saved == false, var saved = collections[Collection.saved.rawValue] {
            saved.removeAll { $0.id == updated.id }
            collections[Collection.saved.rawValue] = saved
        }
    }

    mutating func removeItem(id: String) {
        for (key, var list) in collections {
            list.removeAll { $0.id == id }
            collections[key] = list
        }
        texts.removeValue(forKey: id)
        textOrder.removeAll { $0 == id }
        podcastEpisodes.removeValue(forKey: id)
        podcastEpisodeOrder.removeAll { $0 == id }
    }
}

protocol LibraryCache: Sendable {
    var persistsOffline: Bool { get }
    func load(for origin: String) -> LibrarySnapshot?
    func save(_ snapshot: LibrarySnapshot)
    func clear()
    func estimatedBytes() -> Int64
}

struct NoOpLibraryCache: LibraryCache {
    var persistsOffline: Bool { false }
    func load(for origin: String) -> LibrarySnapshot? { nil }
    func save(_ snapshot: LibrarySnapshot) {}
    func clear() {}
    func estimatedBytes() -> Int64 { 0 }
}

struct DiskLibraryCache: LibraryCache {
    private let fileURL: URL

    var persistsOffline: Bool { true }

    init(directory: URL? = nil) {
        let base = directory ?? (FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory).appending(path: "fn-internet-cache", directoryHint: .isDirectory)
        fileURL = base.appending(path: "snapshot.json")
    }

    func load(for origin: String) -> LibrarySnapshot? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard let snapshot = try? decoder.decode(LibrarySnapshot.self, from: data),
              snapshot.origin == origin else { return nil }
        return snapshot
    }

    func save(_ snapshot: LibrarySnapshot) {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(snapshot) else { return }
        let dir = fileURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        #if targetEnvironment(macCatalyst)
        try? data.write(to: fileURL, options: [.atomic])
        #else
        try? data.write(to: fileURL, options: [.atomic, .completeFileProtection])
        #endif
    }

    func clear() {
        try? FileManager.default.removeItem(at: fileURL)
    }

    func estimatedBytes() -> Int64 {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path()),
              let size = attrs[.size] as? NSNumber else { return 0 }
        return size.int64Value
    }
}
