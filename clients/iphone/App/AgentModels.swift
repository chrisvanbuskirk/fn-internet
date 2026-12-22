import Foundation

struct AgentRuntimeStatus: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    let provider: String
    let dataUrl: String?
    let ready: Bool
    let version: String?
    let method: String?
    let plan: String?
    let versionChecked: Bool?
    let problem: String?
}

struct AgentStatus: Codable, Hashable, Sendable {
    let available: Bool
    let busy: Bool
    let readable: [String]
    let runtimes: [AgentRuntimeStatus]

    var readyRuntimes: [AgentRuntimeStatus] { runtimes.filter(\.ready) }
}

struct AgentModel: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    let description: String?
    let isDefault: Bool
}

struct AgentModelsResponse: Codable, Hashable, Sendable {
    let runtime: String
    let available: Bool
    let items: [AgentModel]
}

struct AgentChat: Codable, Hashable, Identifiable, Sendable {
    let id: String
    var title: String
    var named: Bool
    var runtime: String?
    var model: String?
    var archived: Bool
    var messageCount: Int
    var automationId: String?
    let createdAt: String
    var updatedAt: String
}

struct AgentChatPage: Codable, Hashable, Sendable {
    let items: [AgentChat]
    let nextAfter: String?
}

struct AgentCitation: Codable, Hashable, Identifiable, Sendable {
    let id: String
    var seconds: Double?
    let title: String
    let sourceName: String
    var url: String?
    var available: Bool?

    var citationKey: String {
        if let seconds {
            let formatted = seconds.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(seconds)) : String(seconds)
            return "\(id)@\(formatted)"
        }
        return id
    }
}

struct AgentToolCall: Codable, Hashable, Sendable {
    let name: String
    let status: String
}

struct AgentProposal: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let chatId: String
    let messageId: String
    let digest: String
    let level: String
    let title: String
    let changes: [String]
    let hasWindowChange: Bool
    let afterReading: Bool
    var status: String
    var outcome: String?
    let createdAt: String
    let expiresAt: String
    var decidedAt: String?

    enum CodingKeys: String, CodingKey {
        case id, chatId, messageId, digest, level, title, changes, windowChange, afterReading, status, outcome, createdAt, expiresAt, decidedAt
    }

    init(
        id: String,
        chatId: String,
        messageId: String,
        digest: String,
        level: String,
        title: String,
        changes: [String],
        hasWindowChange: Bool = false,
        afterReading: Bool = false,
        status: String = "open",
        outcome: String? = nil,
        createdAt: String = "",
        expiresAt: String = "",
        decidedAt: String? = nil
    ) {
        self.id = id
        self.chatId = chatId
        self.messageId = messageId
        self.digest = digest
        self.level = level
        self.title = title
        self.changes = changes
        self.hasWindowChange = hasWindowChange
        self.afterReading = afterReading
        self.status = status
        self.outcome = outcome
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.decidedAt = decidedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        chatId = try c.decode(String.self, forKey: .chatId)
        messageId = try c.decode(String.self, forKey: .messageId)
        digest = try c.decode(String.self, forKey: .digest)
        level = try c.decode(String.self, forKey: .level)
        title = try c.decode(String.self, forKey: .title)
        changes = try c.decodeIfPresent([String].self, forKey: .changes) ?? []
        hasWindowChange = c.contains(.windowChange) && ((try? c.decodeNil(forKey: .windowChange)) == false)
        afterReading = try c.decodeIfPresent(Bool.self, forKey: .afterReading) ?? false
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "open"
        outcome = try c.decodeIfPresent(String.self, forKey: .outcome)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        expiresAt = try c.decodeIfPresent(String.self, forKey: .expiresAt) ?? ""
        decidedAt = try c.decodeIfPresent(String.self, forKey: .decidedAt)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(chatId, forKey: .chatId)
        try c.encode(messageId, forKey: .messageId)
        try c.encode(digest, forKey: .digest)
        try c.encode(level, forKey: .level)
        try c.encode(title, forKey: .title)
        try c.encode(changes, forKey: .changes)
        if hasWindowChange {
            try c.encode(true, forKey: .windowChange)
        } else {
            try c.encodeNil(forKey: .windowChange)
        }
        try c.encode(afterReading, forKey: .afterReading)
        try c.encode(status, forKey: .status)
        try c.encodeIfPresent(outcome, forKey: .outcome)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encode(expiresAt, forKey: .expiresAt)
        try c.encodeIfPresent(decidedAt, forKey: .decidedAt)
    }

    var isOpen: Bool { status == "open" || status == "working" }

    var levelLabel: String? {
        switch level {
        case "cost": "Can cost money"
        case "send": "Under your name"
        case "removes": "Removes stored items"
        case "outbound": "Reaches outside this computer"
        default: nil
        }
    }

    var applyButtonTitle: String {
        switch level {
        case "cost": "Yes, approve the cost"
        case "send": "Yes, send it"
        case "removes": "Yes, remove them"
        default: "Yes"
        }
    }
}

struct SearchFeed: Codable, Hashable, Identifiable, Sendable {
    let title: String
    let url: String
    var id: String { url }

    var host: String {
        guard let h = URL(string: url)?.host else { return url }
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }
}

struct SuggestedShow: Codable, Hashable, Identifiable, Sendable {
    let name: String
    let kind: String
    var address: String?
    var directoryId: String?

    enum CodingKeys: String, CodingKey {
        case name, kind, address
        case directoryId = "id"
    }

    var id: String { "\(kind)|\(address ?? name)" }

    var kindLabel: String {
        switch kind {
        case "podcast": "Podcast"
        case "youtube": "YouTube channel"
        case "website": "Website"
        case "bluesky": "Bluesky"
        default: kind.capitalized
        }
    }

    var kindIcon: String {
        switch kind {
        case "podcast": "headphones"
        case "youtube": "play.rectangle"
        case "bluesky": "cloud"
        default: "dot.radiowaves.up.forward"
        }
    }

    var whereLabel: String? {
        guard let address, !address.isEmpty else { return nil }
        return kind == "bluesky" ? "@\(address)" : address
    }
}

enum JSONValue: Codable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let b = try? container.decode(Bool.self) { self = .bool(b) }
        else if let n = try? container.decode(Double.self) { self = .number(n) }
        else if let s = try? container.decode(String.self) { self = .string(s) }
        else if let a = try? container.decode([JSONValue].self) { self = .array(a) }
        else if let o = try? container.decode([String: JSONValue].self) { self = .object(o) }
        else { throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value") }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .array(let a): try container.encode(a)
        case .object(let o): try container.encode(o)
        case .null: try container.encodeNil()
        }
    }
}

struct ConnectionRequirement: Codable, Hashable, Sendable {
    let required: Bool
    let configured: Bool
}

struct ConnectionChoice: Codable, Hashable, Identifiable, Sendable {
    let label: String
    let input: String
    let kind: String
    var id: String { "\(kind)|\(input)" }
}

struct PlannedSource: Codable, Hashable, Sendable {
    let connectorId: String
    let name: String
    let config: [String: JSONValue]
}

struct ConnectionPlan: Codable, Hashable, Sendable {
    let status: String
    let message: String
    let source: PlannedSource?
    let requirements: [ConnectionRequirement]
    let choices: [ConnectionChoice]?

    var hasMissingRequirement: Bool {
        requirements.contains { $0.required && !$0.configured }
    }
}

struct DirectorySearchItem: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    let author: String?
    let genre: String?
    let feedUrl: String?
    let connectorId: String
    let added: Bool
    let sourceId: String?
}

struct DirectorySearchResult: Codable, Hashable, Sendable {
    let provider: String
    let kind: String
    let noun: String
    let items: [DirectorySearchItem]
}

struct AddedSourceRef: Codable, Hashable, Sendable {
    let id: String
    let name: String
    let connectorId: String
}

struct CatalogEntryItem: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let section: String
    let connectorId: String
    let name: String
    let description: String
    let config: [String: JSONValue]
    var hasIcon: Bool = false
    var added: Bool = false
}

struct CatalogSection: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let title: String
    let items: [CatalogEntryItem]
}

struct CatalogResponse: Codable, Hashable, Sendable {
    let sections: [CatalogSection]
}

struct DirectoryAddResult: Codable, Hashable, Sendable {
    let status: String
    let existing: Bool?
    let source: AddedSourceRef?
    let message: String?
}

struct SearchFeedAddResult: Codable, Hashable, Sendable {
    let status: String
    let existing: Bool?
    let source: AddedSourceRef?
    let itemsCollected: Int?
    let message: String?
}

enum ShowMatcher {
    enum MatchOutcome: Equatable {
        case add(DirectorySearchItem)
        case choose([DirectorySearchItem])
    }

    static func sameName(_ a: String, _ b: String) -> Bool {
        normalize(a) == normalize(b)
    }

    private static func normalize(_ value: String) -> String {
        let folded = value.precomposedStringWithCompatibilityMapping.lowercased()
        var out = ""
        var prevSpace = true
        for scalar in folded.unicodeScalars {
            if CharacterSet.alphanumerics.contains(scalar) {
                out.unicodeScalars.append(scalar)
                prevSpace = false
            } else if !prevSpace {
                out.append(" ")
                prevSpace = true
            }
        }
        return out.trimmingCharacters(in: .whitespaces)
    }

    static func match(name: String, in found: [DirectorySearchItem], id: String? = nil) -> MatchOutcome {
        let usable = found.filter { $0.feedUrl != nil || $0.added }
        let exact = usable.filter { sameName($0.name, name) }
        if let id, let byId = exact.first(where: { $0.id == id }) {
            return .add(byId)
        }
        if exact.count == 1, let only = exact.first {
            return .add(only)
        }
        let candidates = exact.isEmpty ? usable : exact
        return .choose(Array(candidates.prefix(4)))
    }

    static func suggestionNote(kinds: [String]) -> String {
        let order: [(String, String)] = [
            ("website", "a website reads the address shown to find its feed"),
            ("podcast", "a podcast looks its name up at Apple"),
            ("youtube", "a channel looks its name up at YouTube"),
            ("bluesky", "a Bluesky person reads the profile shown from Bluesky")
        ]
        let parts = order.compactMap { kinds.contains($0.0) ? $0.1 : nil }
        guard !parts.isEmpty else { return "" }
        if parts.count == 1 { return "Adding \(parts[0])." }
        let head = parts.dropLast().joined(separator: ", ")
        return "Adding \(head), and \(parts.last!)."
    }
}

struct AgentUndoAction: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let text: String
    var undone: Bool = false
    var problem: String? = nil

    enum CodingKeys: String, CodingKey { case id, text }
}

struct AgentMessage: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let chatId: String
    let seq: Int
    let role: String
    var text: String
    var citations: [AgentCitation]
    var tools: [AgentToolCall]
    var runtime: String?
    var model: String?
    var complete: Bool
    var readUntrusted: Bool
    var error: String?
    let createdAt: String
    var proposals: [AgentProposal]
    var feeds: [SearchFeed]
    var shows: [SuggestedShow]
    var undos: [AgentUndoAction]

    enum CodingKeys: String, CodingKey {
        case id, chatId, seq, role, text, citations, tools, runtime, model, complete, readUntrusted, error, createdAt, proposals, feeds, shows
    }

    init(
        id: String,
        chatId: String,
        seq: Int = 0,
        role: String,
        text: String,
        citations: [AgentCitation] = [],
        tools: [AgentToolCall] = [],
        runtime: String? = nil,
        model: String? = nil,
        complete: Bool = true,
        readUntrusted: Bool = false,
        error: String? = nil,
        createdAt: String = "",
        proposals: [AgentProposal] = [],
        feeds: [SearchFeed] = [],
        shows: [SuggestedShow] = [],
        undos: [AgentUndoAction] = []
    ) {
        self.id = id
        self.chatId = chatId
        self.seq = seq
        self.role = role
        self.text = text
        self.citations = citations
        self.tools = tools
        self.runtime = runtime
        self.model = model
        self.complete = complete
        self.readUntrusted = readUntrusted
        self.error = error
        self.createdAt = createdAt
        self.proposals = proposals
        self.feeds = feeds
        self.shows = shows
        self.undos = undos
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        chatId = try c.decode(String.self, forKey: .chatId)
        seq = try c.decodeIfPresent(Int.self, forKey: .seq) ?? 0
        role = try c.decode(String.self, forKey: .role)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        citations = try c.decodeIfPresent([AgentCitation].self, forKey: .citations) ?? []
        tools = try c.decodeIfPresent([AgentToolCall].self, forKey: .tools) ?? []
        runtime = try c.decodeIfPresent(String.self, forKey: .runtime)
        model = try c.decodeIfPresent(String.self, forKey: .model)
        complete = try c.decodeIfPresent(Bool.self, forKey: .complete) ?? true
        readUntrusted = try c.decodeIfPresent(Bool.self, forKey: .readUntrusted) ?? false
        error = try c.decodeIfPresent(String.self, forKey: .error)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        proposals = try c.decodeIfPresent([AgentProposal].self, forKey: .proposals) ?? []
        feeds = try c.decodeIfPresent([SearchFeed].self, forKey: .feeds) ?? []
        shows = try c.decodeIfPresent([SuggestedShow].self, forKey: .shows) ?? []
        undos = []
    }
}

struct AgentMessagePage: Codable, Hashable, Sendable {
    let items: [AgentMessage]
}

struct AgentChatDetail: Codable, Hashable, Sendable {
    let chat: AgentChat
    let messages: AgentMessagePage
}

struct ProposalOutcome: Codable, Hashable, Sendable {
    let status: String
    let title: String?
    let detail: String?
    let message: String?
}

enum AgentRequestScope: Encodable, Equatable, Sendable {
    case item(String)

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .item(let id):
            try c.encode("item", forKey: .kind)
            try c.encode(id, forKey: .itemId)
        }
    }

    private enum CodingKeys: String, CodingKey { case kind, itemId }
}

enum AgentModelSelection: Equatable, Sendable {
    case unchanged
    case defaultModel
    case specific(String)
}

enum AgentStreamEvent: Equatable, Sendable {
    case started(chatId: String, messageId: String, runtime: String, model: String?)
    case repeated(chatId: String?, messageId: String?)
    case text(String)
    case tool(name: String, status: String)
    case replies([String])
    case feeds([SearchFeed])
    case shows([SuggestedShow])
    case undo(AgentUndoAction)
    case proposal(AgentProposal)
    case citations([AgentCitation])
    case error(code: String, message: String)
    case done
    case ignored

    static func decode(line: String) -> AgentStreamEvent? {
        guard let data = line.data(using: .utf8) else { return nil }
        struct Envelope: Decodable {
            let type: String
            let chatId: String?
            let messageId: String?
            let runtime: String?
            let model: String?
            let text: String?
            let name: String?
            let status: String?
            let replies: [String]?
            let feeds: [SearchFeed]?
            let shows: [SuggestedShow]?
            let undo: AgentUndoAction?
            let proposal: AgentProposal?
            let items: [AgentCitation]?
            let code: String?
            let message: String?
        }
        guard let env = try? JSONDecoder().decode(Envelope.self, from: data) else { return nil }
        switch env.type {
        case "started":
            guard let chatId = env.chatId, let messageId = env.messageId, let runtime = env.runtime else { return .ignored }
            return .started(chatId: chatId, messageId: messageId, runtime: runtime, model: env.model)
        case "repeated":
            return .repeated(chatId: env.chatId, messageId: env.messageId)
        case "text":
            return .text(env.text ?? "")
        case "tool":
            guard let name = env.name, let status = env.status else { return .ignored }
            return .tool(name: name, status: status)
        case "replies":
            return .replies(env.replies ?? [])
        case "feeds":
            return .feeds(env.feeds ?? [])
        case "shows":
            return .shows(env.shows ?? [])
        case "undo":
            guard let undo = env.undo else { return .ignored }
            return .undo(undo)
        case "proposal":
            guard let proposal = env.proposal else { return .ignored }
            return .proposal(proposal)
        case "citations":
            return .citations(env.items ?? [])
        case "error":
            return .error(code: env.code ?? "runtime_failed", message: env.message ?? "The agent stopped unexpectedly.")
        case "done":
            return .done
        default:
            return .ignored
        }
    }
}

enum CitationPart: Equatable, Sendable {
    case text(String)
    case reference(id: String, seconds: Double?, raw: String)

    var lookupKey: String? {
        guard case .reference(let id, let seconds, _) = self else { return nil }
        if let seconds {
            let formatted = seconds.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(seconds)) : String(seconds)
            return "\(id)@\(formatted)"
        }
        return id
    }
}

enum CitationParser {
    private static let tokenRegex = try! NSRegularExpression(
        pattern: #"\bitem:[A-Za-z0-9-]+(?:@[\w+/@-]*(?:[.:][\w+/@-]+)*)?"#
    )
    private static let refRegex = try! NSRegularExpression(
        pattern: #"^item:([A-Za-z0-9-]{1,200})(?:@(\d{1,6}(?:\.\d{1,17})?))?$"#
    )

    /// Mirrors `src/core/citations.ts`: extracts `item:<id>` and `item:<id>@<seconds>` references,
    /// leaving malformed tokens as plain text.
    static func parse(_ text: String) -> [CitationPart] {
        let ns = text as NSString
        let matches = tokenRegex.matches(in: text, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return [.text(text)] }
        var parts: [CitationPart] = []
        var cursor = 0
        for match in matches {
            let range = match.range
            if range.location > cursor {
                parts.append(.text(ns.substring(with: NSRange(location: cursor, length: range.location - cursor))))
            }
            let raw = ns.substring(with: range)
            let rawNS = raw as NSString
            if let valid = refRegex.firstMatch(in: raw, range: NSRange(location: 0, length: rawNS.length)) {
                let id = rawNS.substring(with: valid.range(at: 1))
                let seconds: Double?
                if valid.range(at: 2).location != NSNotFound {
                    seconds = Double(rawNS.substring(with: valid.range(at: 2)))
                } else {
                    seconds = nil
                }
                parts.append(.reference(id: id, seconds: seconds, raw: raw))
            } else {
                parts.append(.text(raw))
            }
            cursor = range.location + range.length
        }
        if cursor < ns.length {
            parts.append(.text(ns.substring(from: cursor)))
        }
        return parts
    }

    static func workingLabel(for tool: String?) -> String {
        guard let tool else { return "Working" }
        if tool == "home_publish" || tool == "home_patch" || tool == "home_undo" { return "Changing the page" }
        if tool.hasPrefix("home_") { return "Working on the page" }
        if tool == "page_read" || tool == "item_article" || tool == "firecrawl_read" { return "Reading a page" }
        if tool == "web_search" { return "Searching the web" }
        if tool == "podcast_search" { return "Searching podcasts" }
        if tool == "youtube_search" { return "Searching YouTube" }
        let readsLibrary: Set<String> = [
            "items_list", "item_read", "today_read", "edition", "sources_list",
            "catalog_search", "chat_list", "chat_read", "chat_search", "notes_list",
            "note_read", "library_status", "library_research"
        ]
        if readsLibrary.contains(tool) { return "Reading your library" }
        return "Working"
    }
}
