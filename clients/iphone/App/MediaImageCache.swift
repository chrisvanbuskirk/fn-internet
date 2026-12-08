import CryptoKit
import Foundation

/// ETag-aware in-memory + disk cache for authenticated library images (thumbnails, avatars, post photos).
actor MediaImageCache {
    private let directory: URL
    private var memory: [String: Data] = [:]
    private var memoryOrder: [String] = []
    private var inFlight: [String: Task<Data?, Never>] = [:]
    private static let maxMemoryEntries = 120

    init(directory: URL? = nil) {
        self.directory = directory ?? (FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory).appending(path: "fn-internet-images", directoryHint: .isDirectory)
    }

    private func fileKey(_ key: String) -> String {
        let digest = SHA256.hash(data: Data(key.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private func dataURL(for key: String) -> URL { directory.appending(path: fileKey(key) + ".bin") }
    private func etagURL(for key: String) -> URL { directory.appending(path: fileKey(key) + ".etag") }

    func cachedData(for key: String) -> Data? {
        if let hit = memory[key] { return hit }
        guard let disk = try? Data(contentsOf: dataURL(for: key)), !disk.isEmpty else { return nil }
        rememberInMemory(key, data: disk)
        return disk
    }

    func cachedETag(for key: String) -> String? {
        guard let raw = try? String(contentsOf: etagURL(for: key), encoding: .utf8) else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    func store(_ data: Data, etag: String?, for key: String) {
        rememberInMemory(key, data: data)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? data.write(to: dataURL(for: key), options: [.atomic])
        if let etag, !etag.isEmpty {
            try? etag.write(to: etagURL(for: key), atomically: true, encoding: .utf8)
        }
    }

    /// Loads an image once per key at a time, revalidating with `If-None-Match` when an ETag is cached.
    func load(key: String, fetch: @escaping @Sendable (_ etag: String?) async -> (data: Data?, etag: String?)?) async -> Data? {
        if let hit = memory[key] { return hit }
        let diskHit = cachedData(for: key)
        if let diskHit, cachedETag(for: key) == nil { return diskHit }
        if let existing = inFlight[key] { return await existing.value }

        let etag = cachedETag(for: key)
        let task = Task<Data?, Never> { [weak self] in
            let fetched = await fetch(etag)
            if let data = fetched?.data, !data.isEmpty {
                await self?.store(data, etag: fetched?.etag, for: key)
                return data
            }
            // 304 Not Modified or transient offline error: serve cached bytes if present.
            return diskHit
        }
        inFlight[key] = task
        let result = await task.value
        inFlight[key] = nil
        return result
    }

    func clear() {
        memory.removeAll()
        memoryOrder.removeAll()
        try? FileManager.default.removeItem(at: directory)
    }

    private func rememberInMemory(_ key: String, data: Data) {
        memory[key] = data
        memoryOrder.removeAll { $0 == key }
        memoryOrder.append(key)
        while memoryOrder.count > Self.maxMemoryEntries {
            let evicted = memoryOrder.removeFirst()
            memory.removeValue(forKey: evicted)
        }
    }
}
