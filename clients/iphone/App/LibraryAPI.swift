import Foundation

struct PostPerson: Codable, Hashable, Sendable {
    let name: String
    let handle: String
    var avatar: String? = nil
}

struct PostMedia: Codable, Hashable, Sendable {
    let kind: String
    var preview: String? = nil
    var alt: String? = nil
    var width: Int? = nil
    var height: Int? = nil
}

struct PostCard: Codable, Hashable, Sendable {
    let url: String
    let title: String
    var description: String? = nil
    var site: String? = nil
    var image: String? = nil

    var safeURL: URL? { LibraryItem.safeWebURL(url) }
}

struct PostQuote: Codable, Hashable, Sendable {
    let author: PostPerson
    let text: String
    var media: [PostMedia] = []
    var url: String? = nil
    var at: String? = nil
    var warning: String? = nil
    var sensitive: Bool? = nil
}

struct PostReplyTo: Codable, Hashable, Sendable {
    let handle: String
    var name: String? = nil
}

struct PostCounts: Codable, Hashable, Sendable {
    var replies: Int? = nil
    var reposts: Int? = nil
    var likes: Int? = nil
    var quotes: Int? = nil
}

struct PostDetails: Codable, Hashable, Sendable {
    let text: String
    var author: PostPerson? = nil
    var media: [PostMedia] = []
    var card: PostCard? = nil
    var quote: PostQuote? = nil
    var quotesUrl: String? = nil
    var repostedBy: PostPerson? = nil
    var replyTo: PostReplyTo? = nil
    var counts: PostCounts? = nil
    var warning: String? = nil
    var sensitive: Bool? = nil
    var postedAt: String? = nil
}

struct LibrarySource: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let connectorId: String
    let name: String
    var enabled: Bool = true
    var folder: String? = nil
    var `where`: String? = nil
    var favorite: Bool = false
    var items: Int = 0
    var unread: Int = 0
    var saved: Int = 0
    var avatarUrl: String? = nil
    var imageUrl: String? = nil

    enum CodingKeys: String, CodingKey {
        case id, connectorId, name, enabled, folder, `where`, favorite, items, unread, saved, avatarUrl, imageUrl
    }

    init(
        id: String,
        connectorId: String,
        name: String,
        enabled: Bool = true,
        folder: String? = nil,
        where: String? = nil,
        favorite: Bool = false,
        items: Int = 0,
        unread: Int = 0,
        saved: Int = 0,
        avatarUrl: String? = nil,
        imageUrl: String? = nil
    ) {
        self.id = id
        self.connectorId = connectorId
        self.name = name
        self.enabled = enabled
        self.folder = folder
        self.where = `where`
        self.favorite = favorite
        self.items = items
        self.unread = unread
        self.saved = saved
        self.avatarUrl = avatarUrl
        self.imageUrl = imageUrl
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        connectorId = try c.decode(String.self, forKey: .connectorId)
        name = try c.decode(String.self, forKey: .name)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        folder = try c.decodeIfPresent(String.self, forKey: .folder)
        `where` = try c.decodeIfPresent(String.self, forKey: .where)
        favorite = try c.decodeIfPresent(Bool.self, forKey: .favorite) ?? false
        items = try c.decodeIfPresent(Int.self, forKey: .items) ?? 0
        unread = try c.decodeIfPresent(Int.self, forKey: .unread) ?? 0
        saved = try c.decodeIfPresent(Int.self, forKey: .saved) ?? 0
        avatarUrl = try c.decodeIfPresent(String.self, forKey: .avatarUrl)
        imageUrl = try c.decodeIfPresent(String.self, forKey: .imageUrl)
    }
}

struct SourcePage: Decodable, Sendable {
    let items: [LibrarySource]
    let nextOffset: Int?
}

struct ThreadNode: Decodable, Identifiable, Sendable {
    let kind: String
    let ref: String
    var url: String? = nil
    var publishedAt: String? = nil
    var post: PostDetails? = nil
    var replies: [ThreadNode] = []
    var moreReplies: Bool? = nil

    var id: String { ref }
    var isPost: Bool { kind == "post" }
}

struct ThreadView: Decodable, Sendable {
    let itemId: String
    let status: String
    var reason: String? = nil
    var provider: String? = nil
    var fetchedAt: String? = nil
    var ancestors: [ThreadNode] = []
    var replies: [ThreadNode] = []
    var notes: [String] = []
    var error: String? = nil
}

struct MarkReadResult: Decodable, Sendable {
    let marked: Int
}

struct SaveURLResult: Decodable, Sendable {
    let item: LibraryItem
    let existing: Bool
    let fetched: Bool
}

struct LibraryItem: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let title: String
    let sourceName: String
    let summary: String?
    let author: String?
    let publishedAt: String?
    let url: String?
    var sourceId: String? = nil
    var connectorId: String? = nil
    var kind: String? = nil
    var fetchedAt: String? = nil
    var imageUrl: String? = nil
    var post: PostDetails? = nil
    /// Left out of a list that isn't items, such as Up Next, and nothing offers to change those.
    var read: Bool? = nil
    var saved: Bool? = nil
    /// The library holds text for this item beside its summary. A server sends these only when they're true.
    var hasText: Bool? = nil
    var textWhole: Bool? = nil
    var textTruncated: Bool? = nil

    var isSocialPost: Bool {
        if post != nil || kind == "post" { return true }
        return connectorId.map { ["x", "bluesky", "mastodon"].contains($0) } ?? false
    }

    var original: URL? { url.flatMap(Self.safeWebURL) }

    static func safeWebURL(_ raw: String) -> URL? {
        guard let parts = URLComponents(string: raw), let scheme = parts.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil else { return nil }
        return parts.url
    }

    var displayDate: Date? {
        guard let raw = publishedAt ?? fetchedAt else { return nil }
        return Self.parseISO(raw)
    }

    private static let isoWithFractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let isoStandard = Date.ISO8601FormatStyle(includingFractionalSeconds: false)

    private static func parseISO(_ raw: String) -> Date? {
        if let date = try? isoWithFractional.parse(raw) { return date }
        return try? isoStandard.parse(raw)
    }
}

/// What the library holds of an article beyond its summary. It is strangers' words in plain text, one paragraph a line,
/// so it's only ever shown as text, never parsed or rendered as markup.
struct ItemText: Codable, Equatable, Sendable {
    let itemId: String
    let text: String
    /// A server with `item-text` and not `item-text.whole` sends neither, and its text may be an excerpt.
    var whole: Bool?
    var truncated: Bool?
    var origin: String?

    var paragraphs: [String] { text.split(separator: "\n", omittingEmptySubsequences: true).map(String.init) }

    /// Where the text came from, in the Mac's words. A source this build doesn't know is left unsaid.
    private static func from(_ origin: String?) -> String? {
        switch origin {
        case "feed": "from this site’s feed"
        case "site": "from the site, with your sign-in"
        case "saved": "from the page you saved"
        case "private_feed": "from your subscriber feed"
        case "mail": "from your newsletter"
        default: nil
        }
    }

    /// What the reader says under the text, in the Mac's words (`textNote` in `ui/src/components/ItemPane.tsx`). A feed
    /// often carries only an excerpt, so text that isn't surely whole is called what it is.
    static func note(whole: Bool, truncated: Bool, origin: String?) -> String {
        let from = from(origin)
        let source = from.map { ", " + $0 + "," } ?? ","
        if whole { return "The whole article\(source) kept in your library." }
        if truncated { return "The first part of the article\(source) kept in your library. It had more than the library keeps, so open the article for the rest." }
        let opening = from.map { $0.prefix(1).uppercased() + $0.dropFirst() + ", kept" } ?? "Kept"
        return "\(opening) in your library. It may be only part of the article, so open the article to read all of it."
    }

    /// The server decides whether it's whole. The item's own fields say the same, for an answer without them.
    func note(for item: LibraryItem) -> String {
        Self.note(whole: whole ?? item.textWhole ?? false, truncated: truncated ?? item.textTruncated ?? false, origin: origin)
    }
}

/// One change to an item. A value sets the state: it doesn't toggle it.
enum ItemChange: Codable, Equatable, Sendable {
    case read(Bool), saved(Bool)
    func body(at timestamp: Date?) -> Data {
        let field: String
        let value: Bool
        switch self {
        case .read(let v): field = "read"; value = v
        case .saved(let v): field = "saved"; value = v
        }
        guard let timestamp else { return Data(#"{"\#(field)":\#(value)}"#.utf8) }
        let iso = ISO8601DateFormatter().string(from: timestamp)
        return Data(#"{"\#(field)":\#(value),"at":"\#(iso)"}"#.utf8)
    }
}

struct GoneEntry: Codable, Equatable, Sendable {
    let kind: String
    let id: String
}

struct ChangeFeed: Decodable, Sendable {
    let cursor: String
    let reset: Bool
    let more: Bool
    let items: [LibraryItem]
    let gone: [GoneEntry]
}

struct ItemPage: Decodable {
    let items: [LibraryItem]
    let nextAfter: String?
}

struct Edition: Decodable { let items: [LibraryItem] }

enum Collection: String, CaseIterable, Identifiable {
    case today, rss, youtube, podcast, upNext, x, bluesky, mastodon, saved, everything
    var id: Self { self }
    var name: String {
        switch self {
        case .today: "Today"
        case .rss: "Websites"
        case .youtube: "YouTube"
        case .podcast: "Podcasts"
        case .upNext: "Up Next"
        case .x: "X"
        case .bluesky: "Bluesky"
        case .mastodon: "Mastodon"
        case .saved: "Saved"
        case .everything: "Everything"
        }
    }
    func address(at origin: ServerOrigin, cursor: String?, sourceId: String? = nil, query searchQuery: String? = nil) -> URL {
        let trimmedQuery = searchQuery?.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasQuery = trimmedQuery.map { !$0.isEmpty } ?? false
        if self == .upNext && !hasQuery && sourceId == nil { return origin.endpoint("api/v1/podcasts/queue") }
        if self == .today && !hasQuery && sourceId == nil { return origin.endpoint("api/v1/edition") }
        var query = [URLQueryItem(name: "limit", value: "30")]
        if self == .saved { query.append(.init(name: "saved", value: "true")) }
        else if let sourceId { query.append(.init(name: "sourceId", value: sourceId)) }
        else if self != .everything && self != .today && self != .upNext { query.append(.init(name: "connectorId", value: rawValue)) }
        if hasQuery, let trimmedQuery { query.append(.init(name: "query", value: String(trimmedQuery.prefix(200)))) }
        if let cursor { query.append(.init(name: "after", value: cursor)) }
        return origin.endpoint("api/v1/items").appending(queryItems: query)
    }
}

struct LibraryAPI {
    let http: any HTTPClient

    private struct Identity: Decodable { let name, apiVersion, tailscaleOrigin: String; let capabilities: [String] }
    private struct Metadata: Decodable {
        let issuer, authorization_endpoint, token_endpoint, revocation_endpoint: String
        let code_challenge_methods_supported, scopes_supported, grant_types_supported, response_types_supported: [String]
    }

    private func identity(_ origin: ServerOrigin) async throws -> Identity {
        let identity = try await http.send(URLRequest(url: origin.endpoint("api/v1/server")), limit: 32768).decoded(Identity.self)
        guard identity.name == "fn-internet", identity.apiVersion == "v1", ServerOrigin(identity.tailscaleOrigin) == origin else { throw ReaderError.identity }
        return identity
    }

    /// What this server can do, by the names in `GET /server`. Within v1 a name is only ever added.
    func capabilities(_ origin: ServerOrigin) async throws -> Set<String> { Set(try await identity(origin).capabilities) }

    /// Checks the server is this library's, and returns the scopes to ask it for.
    @discardableResult
    func verify(_ origin: ServerOrigin) async throws -> [String] {
        guard try await identity(origin).capabilities.contains("sign-in") else { throw ReaderError.identity }
        let meta = try await http.send(URLRequest(url: origin.endpoint(".well-known/oauth-authorization-server")), limit: 32768).decoded(Metadata.self)
        guard ServerOrigin(meta.issuer) == origin, meta.authorization_endpoint == origin.endpoint("oauth/authorize").absoluteString,
              meta.token_endpoint == origin.endpoint("oauth/token").absoluteString,
              meta.revocation_endpoint == origin.endpoint("oauth/revoke").absoluteString,
              meta.code_challenge_methods_supported.contains("S256"), meta.scopes_supported.contains(SignIn.read),
              meta.grant_types_supported.contains("authorization_code"), meta.grant_types_supported.contains("refresh_token"),
              meta.response_types_supported.contains("code") else { throw ReaderError.identity }
        return SignIn.scopes.filter(meta.scopes_supported.contains)
    }

    private func post(_ origin: ServerOrigin, _ path: String, _ form: [URLQueryItem]) async throws -> HTTPReply {
        var request = URLRequest(url: origin.endpoint(path))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var parts = URLComponents()
        parts.queryItems = form
        request.httpBody = Data((parts.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B").utf8)
        return try await http.send(request, limit: 32768)
    }

    func exchange(_ signIn: SignIn, callback: URL) async throws -> Grant {
        let code = try signIn.code(from: callback)
        let response = try await post(signIn.origin, "oauth/token", [.init(name: "grant_type", value: "authorization_code"),
            .init(name: "client_id", value: SignIn.client), .init(name: "redirect_uri", value: SignIn.callback),
            .init(name: "code_verifier", value: signIn.verifier), .init(name: "code", value: code)])
        return try await grant(response, origin: signIn.origin, asked: signIn.scopes)
    }

    /// Exchanges a single-use QR pairing ticket generated on the Mac for OAuth tokens.
    func claimQR(_ invite: PairInvite) async throws -> Grant {
        let scopes = try await verify(invite.origin)
        let response = try await post(invite.origin, "oauth/token", [
            .init(name: "grant_type", value: SignIn.qrGrantType),
            .init(name: "client_id", value: SignIn.client),
            .init(name: "ticket", value: invite.ticket),
            .init(name: "scope", value: scopes.joined(separator: " ")),
            .init(name: "device_name", value: SignIn.defaultDeviceName)
        ])
        struct Problem: Decodable { let error: String }
        if response.status == 400, (try? JSONDecoder().decode(Problem.self, from: response.body))?.error == "invalid_grant" {
            throw ReaderError.declined
        }
        return try await grant(response, origin: invite.origin, asked: scopes)
    }

    /// Tokens the reader won't keep are given up at once, so the Mac doesn't go on listing a device nobody holds.
    private func grant(_ reply: HTTPReply, origin: ServerOrigin, asked: [String] = SignIn.scopes) async throws -> Grant {
        let tokens = try reply.decoded(DeviceTokens.self)
        do { return try Grant(origin: origin, tokens: tokens, asked: asked) }
        catch {
            if !tokens.refresh_token.isEmpty { try? await revoke(origin, token: tokens.refresh_token) }
            throw ReaderError.signIn
        }
    }

    func refresh(_ origin: ServerOrigin, token: String) async throws -> Grant {
        let response = try await post(origin, "oauth/token", [.init(name: "grant_type", value: "refresh_token"),
            .init(name: "client_id", value: SignIn.client), .init(name: "refresh_token", value: token)])
        struct Problem: Decodable { let error: String }
        if response.status == 400, (try? JSONDecoder().decode(Problem.self, from: response.body))?.error == "invalid_grant" { throw ReaderError.signedOut }
        return try await grant(response, origin: origin)
    }

    func revoke(_ origin: ServerOrigin, token: String) async throws {
        let response = try await post(origin, "oauth/revoke", [.init(name: "token", value: token)])
        guard response.status == 200 else { throw ReaderError.unavailable }
    }

    func items(_ collection: Collection, origin: ServerOrigin, access: String, cursor: String?, sourceId: String? = nil, query: String? = nil) async throws -> ItemPage {
        let trimmedQuery = query?.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasQuery = trimmedQuery.map { !$0.isEmpty } ?? false
        var request = URLRequest(url: collection.address(at: origin, cursor: cursor, sourceId: sourceId, query: trimmedQuery))
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 4 * 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        if collection == .upNext && !hasQuery && sourceId == nil && reply.status == 404 { throw ReaderError.queueUnavailable }
        if (collection == .today || collection == .upNext) && !hasQuery && sourceId == nil {
            return try ItemPage(items: reply.decoded(Edition.self).items, nextAfter: nil)
        }
        return try reply.decoded(ItemPage.self)
    }

    func sources(origin: ServerOrigin, access: String) async throws -> [LibrarySource] {
        var all: [LibrarySource] = []
        var offset: Int? = 0
        var pages = 0
        while let current = offset, pages < 10 {
            pages += 1
            let url = origin.endpoint("api/v1/sources").appending(queryItems: [
                .init(name: "limit", value: "100"),
                .init(name: "offset", value: "\(current)")
            ])
            var request = URLRequest(url: url)
            request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
            let reply = try await http.send(request, limit: 2 * 1024 * 1024)
            if reply.status == 401 { throw ReaderError.signedOut }
            let page = try reply.decoded(SourcePage.self)
            all.append(contentsOf: page.items)
            offset = page.nextOffset
        }
        return all
    }

    func markAllRead(connectorId: String? = nil, sourceId: String? = nil, ids: [String]? = nil, key: String, origin: ServerOrigin, access: String) async throws -> MarkReadResult {
        var payload: [String: Any] = [:]
        if let connectorId { payload["connectorId"] = connectorId }
        if let sourceId { payload["sourceId"] = sourceId }
        if let ids, !ids.isEmpty { payload["ids"] = Array(ids.prefix(200)) }
        var request = URLRequest(url: origin.endpoint("api/v1/items/mark-read"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        let reply = try await http.send(request, limit: 256 * 1024)
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(MarkReadResult.self)
    }

    func saveURL(_ address: String, title: String? = nil, key: String, origin: ServerOrigin, access: String) async throws -> SaveURLResult {
        var payload: [String: String] = ["url": address]
        if let title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["title"] = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
        }
        var request = URLRequest(url: origin.endpoint("api/v1/items/save-url"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        request.httpBody = try encoder.encode(payload)
        let reply = try await http.send(request, limit: 512 * 1024)
        guard (200..<300).contains(reply.status) else { throw problem(reply) }
        return try reply.decoded(SaveURLResult.self)
    }

    func thread(of id: String, refresh: Bool, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> ThreadView {
        var request = URLRequest(url: try address(of: id, "/thread", at: origin))
        request.httpMethod = refresh ? "POST" : "GET"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        if refresh {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
            request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
            request.httpBody = Data("{}".utf8)
        }
        let reply = try await http.send(request, limit: 2 * 1024 * 1024)
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(ThreadView.self)
    }

    /// Fetches a private library image with conditional ETag support (`304 Not Modified` returns nil data).
    func image(path: String, etag: String?, origin: ServerOrigin, access: String) async throws -> (data: Data?, etag: String?) {
        let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
        var request = URLRequest(url: origin.endpoint(trimmed))
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        if let etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let reply = try await http.send(request, limit: 12 * 1024 * 1024)
        if reply.status == 304 { return (nil, etag) }
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return (reply.body, reply.etag)
    }

    /// Safe path segment encoding for an opaque item or source ID.
    static func encodedSegment(_ id: String) -> String? {
        let plain = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        guard !id.isEmpty, id != ".", id != "..", id.utf8.count <= 512 else { return nil }
        return id.addingPercentEncoding(withAllowedCharacters: plain)
    }

    func podcastEpisode(_ id: String, origin: ServerOrigin, access: String) async throws -> PodcastEpisode {
        guard let name = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/podcasts/episodes/" + name) else { throw ReaderError.response }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 8 * 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(PodcastEpisode.self)
    }

    func podcastPlayLink(_ id: String, origin: ServerOrigin, access: String) async throws -> PodcastPlayLink {
        guard let name = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/podcasts/episodes/" + name + "/play") else { throw ReaderError.response }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 64 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(PodcastPlayLink.self)
    }

    func savePodcastProgress(
        _ id: String,
        position: Double,
        duration: Double,
        completed: Bool,
        at timestamp: Date = Date(),
        key: String,
        origin: ServerOrigin,
        access: String
    ) async throws {
        guard let name = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/podcasts/episodes/" + name + "/progress") else { throw ReaderError.response }
        struct Body: Encodable { let position: Double; let duration: Double; let completed: Bool; let at: String }
        var request = URLRequest(url: url)
        request.httpMethod = "PATCH"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let iso = ISO8601DateFormatter().string(from: timestamp)
        request.httpBody = try JSONEncoder().encode(Body(position: max(0, position), duration: max(0, duration), completed: completed, at: iso))
        let reply = try await http.send(request, limit: 256 * 1024)
        guard reply.status == 200 else { throw problem(reply) }
    }

    func podcastQueue(origin: ServerOrigin, access: String) async throws -> PodcastQueueResponse {
        var request = URLRequest(url: origin.endpoint("api/v1/podcasts/queue"))
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        if reply.status == 404 { throw ReaderError.queueUnavailable }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(PodcastQueueResponse.self)
    }

    /// What went wrong, from the answer's `code` and never from its sentence, which can be reworded at any time. A code
    /// this build doesn't know, or a server too old to send one, goes by its status.
    private func problem(_ reply: HTTPReply) -> ReaderError {
        struct Problem: Decodable { let code: String?; let error: String? }
        let said = try? JSONDecoder().decode(Problem.self, from: reply.body)
        switch said?.code {
        case "sign_in_required", "invalid_token": return .signedOut
        case "scope_missing": return .readOnly
        case "this_computer_only": return .macOnly
        case "not_found": return .gone
        case "busy": return .busy
        case "rate_limited", "provider_failed", "unavailable", "internal": return .later
        default: break
        }
        switch reply.status {
        case 401: return .signedOut
        case 404: return .gone
        case 400..<500: return .refused(String((said?.error ?? "").prefix(300)))
        default: return .later
        }
    }

    /// An ID is opaque, so nothing in it may read as part of the path.
    private func address(of id: String, _ rest: String = "", at origin: ServerOrigin) throws -> URL {
        let plain = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        guard !id.isEmpty, id != ".", id != "..", id.utf8.count <= 512, let name = id.addingPercentEncoding(withAllowedCharacters: plain),
              let url = URL(string: origin.id + "/api/v1/items/" + name + rest) else { throw ReaderError.response }
        return url
    }

    func text(of id: String, origin: ServerOrigin, access: String) async throws -> ItemText {
        var request = URLRequest(url: try address(of: id, "/text", at: origin))
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 1024 * 1024)
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(ItemText.self)
    }

    func changes(since cursor: String?, origin: ServerOrigin, access: String) async throws -> ChangeFeed {
        var url = origin.endpoint("api/v1/changes")
        if let cursor { url = url.appending(queryItems: [.init(name: "since", value: cursor)]) }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 4 * 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        if reply.status == 410 {
            return ChangeFeed(cursor: "", reset: true, more: false, items: [], gone: [])
        }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(ChangeFeed.self)
    }

    func item(_ id: String, origin: ServerOrigin, access: String) async throws -> LibraryItem {
        var request = URLRequest(url: try address(of: id, at: origin))
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(LibraryItem.self)
    }

    // MARK: - Agent API

    func agentStatus(origin: ServerOrigin, access: String) async throws -> AgentStatus {
        var request = URLRequest(url: origin.endpoint("api/v1/agent/status"))
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 256 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AgentStatus.self)
    }

    func agentModels(runtime: String? = nil, origin: ServerOrigin, access: String) async throws -> AgentModelsResponse {
        var url = origin.endpoint("api/v1/agent/models")
        if let runtime, !runtime.isEmpty {
            url = url.appending(queryItems: [.init(name: "runtime", value: runtime)])
        }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AgentModelsResponse.self)
    }

    func agentChats(archived: Bool = false, limit: Int = 50, origin: ServerOrigin, access: String) async throws -> AgentChatPage {
        let url = origin.endpoint("api/v1/agent/chats").appending(queryItems: [
            .init(name: "archived", value: archived ? "true" : "false"),
            .init(name: "limit", value: String(limit))
        ])
        var request = URLRequest(url: url)
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 2 * 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AgentChatPage.self)
    }

    func createAgentChat(title: String? = nil, runtime: String? = nil, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> AgentChat {
        struct Body: Encodable { let title: String?; let runtime: String? }
        var request = URLRequest(url: origin.endpoint("api/v1/agent/chats"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(Body(title: title, runtime: runtime))
        let reply = try await http.send(request, limit: 256 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 201 || reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AgentChat.self)
    }

    func readAgentChat(_ id: String, limit: Int = 100, origin: ServerOrigin, access: String) async throws -> AgentChatDetail {
        guard let seg = Self.encodedSegment(id),
              var url = URL(string: origin.id + "/api/v1/agent/chats/" + seg) else { throw ReaderError.response }
        url = url.appending(queryItems: [.init(name: "limit", value: String(limit))])
        var request = URLRequest(url: url)
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 8 * 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AgentChatDetail.self)
    }

    func updateAgentChat(_ id: String, title: String? = nil, archived: Bool? = nil, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> AgentChat {
        guard let seg = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/agent/chats/" + seg) else { throw ReaderError.response }
        struct Body: Encodable { let title: String?; let archived: Bool? }
        var request = URLRequest(url: url)
        request.httpMethod = "PATCH"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(Body(title: title, archived: archived))
        let reply = try await http.send(request, limit: 256 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AgentChat.self)
    }

    func deleteAgentChat(_ id: String, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws {
        guard let seg = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/agent/chats/" + seg) else { throw ReaderError.response }
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let reply = try await http.send(request, limit: 64 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
    }

    func streamAgentMessage(
        chatId: String?,
        question: String,
        scope: AgentRequestScope? = nil,
        runtime: String? = nil,
        model: AgentModelSelection = .unchanged,
        suggested: Bool = false,
        fresh: Bool = false,
        key: String = UUID().uuidString,
        origin: ServerOrigin,
        access: String,
        onEvent: @Sendable (AgentStreamEvent) async -> Void
    ) async throws {
        let url: URL
        if let chatId {
            guard let seg = Self.encodedSegment(chatId),
                  let named = URL(string: origin.id + "/api/v1/agent/chats/" + seg + "/messages") else { throw ReaderError.response }
            url = named
        } else {
            url = origin.endpoint("api/v1/agent/messages")
        }
        struct Body: Encodable {
            let question: String
            let scope: AgentRequestScope?
            let runtime: String?
            let model: AgentModelSelection
            let suggested: Bool?
            let fresh: Bool?

            enum CodingKeys: String, CodingKey {
                case question, scope, runtime, model, suggested, fresh
            }

            func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(question, forKey: .question)
                try c.encodeIfPresent(scope, forKey: .scope)
                try c.encodeIfPresent(runtime, forKey: .runtime)
                switch model {
                case .unchanged:
                    break
                case .defaultModel:
                    try c.encodeNil(forKey: .model)
                case .specific(let id):
                    try c.encode(id, forKey: .model)
                }
                try c.encodeIfPresent(suggested, forKey: .suggested)
                try c.encodeIfPresent(fresh, forKey: .fresh)
            }
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(Body(
            question: question,
            scope: scope,
            runtime: runtime,
            model: model,
            suggested: suggested ? true : nil,
            fresh: chatId == nil && fresh ? true : nil
        ))
        let reply = try await http.streamLines(request) { line in
            if let event = AgentStreamEvent.decode(line: line) {
                await onEvent(event)
            }
        }
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
    }

    func stopAgentChat(_ id: String, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> Bool {
        guard let seg = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/agent/chats/" + seg + "/stop") else { throw ReaderError.response }
        struct StopReply: Decodable { let stopped: Bool }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = Data("{}".utf8)
        let reply = try await http.send(request, limit: 64 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return (try? reply.decoded(StopReply.self).stopped) ?? false
    }

    func decideProposal(
        _ id: String,
        digest: String,
        decision: String,
        key: String = UUID().uuidString,
        origin: ServerOrigin,
        access: String
    ) async throws -> ProposalOutcome {
        guard let seg = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/agent/proposals/" + seg) else { throw ReaderError.response }
        struct Body: Encodable { let digest: String; let decision: String }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(Body(digest: digest, decision: decision))
        let reply = try await http.send(request, limit: 256 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(ProposalOutcome.self)
    }

    func undoAgentChange(_ id: String, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> Bool {
        struct Body: Encodable { let id: String }
        struct Reply: Decodable { let undone: Bool? }
        var request = URLRequest(url: origin.endpoint("api/v1/agent/undo"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(Body(id: id))
        let reply = try await http.send(request, limit: 64 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return (try? reply.decoded(Reply.self).undone) ?? true
    }

    func addSearchFeed(
        chatId: String,
        messageId: String,
        url feedURL: String,
        key: String = UUID().uuidString,
        origin: ServerOrigin,
        access: String
    ) async throws -> SearchFeedAddResult {
        guard let seg = Self.encodedSegment(chatId),
              let url = URL(string: origin.id + "/api/v1/agent/chats/" + seg + "/feeds") else { throw ReaderError.response }
        struct Body: Encodable { let messageId: String; let url: String }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        request.httpBody = try encoder.encode(Body(messageId: messageId, url: feedURL))
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(SearchFeedAddResult.self)
    }

    func planConnection(input: String, kind: String? = nil, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> ConnectionPlan {
        struct Body: Encodable { let input: String; let kind: String? }
        var request = URLRequest(url: origin.endpoint("api/v1/connections/plan"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        request.httpBody = try encoder.encode(Body(input: input, kind: kind))
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(ConnectionPlan.self)
    }

    func addSource(_ planned: PlannedSource, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> AddedSourceRef {
        var request = URLRequest(url: origin.endpoint("api/v1/sources"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        request.httpBody = try encoder.encode(planned)
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 201 || reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AddedSourceRef.self)
    }

    func directorySearch(query: String, kind: String, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> DirectorySearchResult {
        struct Body: Encodable { let query: String; let kind: String }
        var request = URLRequest(url: origin.endpoint("api/v1/directory/search"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(Body(query: query, kind: kind))
        let reply = try await http.send(request, limit: 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(DirectorySearchResult.self)
    }

    func directoryAdd(kind: String, feedUrl: String, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> DirectoryAddResult {
        struct Body: Encodable { let kind: String; let feedUrl: String }
        var request = URLRequest(url: origin.endpoint("api/v1/directory/add"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        request.httpBody = try encoder.encode(Body(kind: kind, feedUrl: feedUrl))
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(DirectoryAddResult.self)
    }

    func syncSource(_ sourceId: String, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws {
        struct Body: Encodable { let sourceId: String }
        var request = URLRequest(url: origin.endpoint("api/v1/sync"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(Body(sourceId: sourceId))
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
    }

    func catalog(origin: ServerOrigin, access: String) async throws -> CatalogResponse {
        var request = URLRequest(url: origin.endpoint("api/v1/catalog"))
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        let reply = try await http.send(request, limit: 1024 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(CatalogResponse.self)
    }

    func updateSource(_ id: String, enabled: Bool? = nil, folder: String?? = nil, key: String = UUID().uuidString, origin: ServerOrigin, access: String) async throws -> AddedSourceRef {
        guard let seg = Self.encodedSegment(id),
              let url = URL(string: origin.id + "/api/v1/sources/" + seg) else { throw ReaderError.response }
        var body: [String: Any] = [:]
        if let enabled { body["enabled"] = enabled }
        if let folder { body["folder"] = folder ?? NSNull() }
        var request = URLRequest(url: url)
        request.httpMethod = "PATCH"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let reply = try await http.send(request, limit: 256 * 1024)
        if reply.status == 401 { throw ReaderError.signedOut }
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(AddedSourceRef.self)
    }

    /// Sends one change. The key is the change's own, so sending it again gets the first answer and changes nothing twice.
    func change(_ id: String, _ change: ItemChange, key: String, at timestamp: Date? = nil, origin: ServerOrigin, access: String) async throws -> LibraryItem {
        var request = URLRequest(url: try address(of: id, at: origin))
        request.httpMethod = "PATCH"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = change.body(at: timestamp)
        let reply = try await http.send(request, limit: 512 * 1024)
        guard reply.status == 200 else { throw problem(reply) }
        return try reply.decoded(LibraryItem.self)
    }
}
