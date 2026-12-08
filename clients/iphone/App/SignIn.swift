import CryptoKit
import Foundation
import Security

struct SignIn {
    static let client = "fn-internet-ios"
    static let callback = "fninternet://oauth/callback"
    static let qrGrantType = "urn:fn-internet:qr-pair"
    static var defaultDeviceName: String {
        #if targetEnvironment(macCatalyst)
        "fn internet on Mac"
        #else
        "fn internet on iPhone"
        #endif
    }
    static let read = "library.read"
    static let write = "library.write"
    static let agent = "agent"
    static let agentApprove = "agent.approve"
    /// Asked for together. The person approving on the Mac can allow fewer scopes, down to reading alone.
    static let scopes = [read, write, agent, agentApprove]

    let origin: ServerOrigin
    let scopes: [String]
    let state: String
    let verifier: String
    init(origin: ServerOrigin, scopes: [String] = SignIn.scopes) throws {
        self.origin = origin
        self.scopes = scopes
        state = try Self.random()
        verifier = try Self.random()
    }

    private static func random() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw ReaderError.signIn }
        return base64URL(Data(bytes))
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    var authorizationURL: URL {
        let challenge = Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        return origin.endpoint("oauth/authorize").appending(queryItems: [
            .init(name: "response_type", value: "code"), .init(name: "client_id", value: Self.client),
            .init(name: "redirect_uri", value: Self.callback), .init(name: "scope", value: scopes.joined(separator: " ")),
            .init(name: "device_name", value: Self.defaultDeviceName), .init(name: "state", value: state),
            .init(name: "code_challenge_method", value: "S256"), .init(name: "code_challenge", value: challenge)
        ])
    }

    func code(from callback: URL) throws -> String {
        guard var parts = URLComponents(url: callback, resolvingAgainstBaseURL: false), parts.fragment == nil else { throw ReaderError.signIn }
        let query = parts.queryItems ?? []
        parts.query = nil
        guard parts.string == Self.callback, Set(query.map(\.name)).count == query.count,
              query.first(where: { $0.name == "state" })?.value == state else { throw ReaderError.signIn }
        if query.contains(where: { $0.name == "error" }) { throw ReaderError.declined }
        guard let code = query.first(where: { $0.name == "code" })?.value, !code.isEmpty, code.utf8.count <= 1024 else { throw ReaderError.signIn }
        return code
    }
}

/// A single-use pairing invite scanned from a QR code or opened via `fninternet://pair?origin=...&ticket=...`.
struct PairInvite: Equatable, Sendable {
    let origin: ServerOrigin
    let ticket: String

    init?(url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "fninternet",
              parts.host?.lowercased() == "pair",
              parts.path.isEmpty,
              parts.fragment == nil,
              parts.user == nil,
              parts.password == nil,
              parts.port == nil else { return nil }
        let query = parts.queryItems ?? []
        guard Set(query.map(\.name)).count == query.count,
              let rawOrigin = query.first(where: { $0.name == "origin" })?.value,
              let origin = ServerOrigin(rawOrigin),
              let ticket = query.first(where: { $0.name == "ticket" })?.value,
              !ticket.isEmpty, ticket.utf8.count <= 1024,
              ticket.unicodeScalars.allSatisfy({ Self.ticketChars.contains($0) }) else { return nil }
        self.origin = origin
        self.ticket = ticket
    }

    init?(string: String) {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed) else { return nil }
        self.init(url: url)
    }

    private static let ticketChars = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
}

struct DeviceTokens: Decodable {
    let access_token: String
    let refresh_token: String
    let expires_in: Int
    let scope: String
    let token_type: String
}

struct Grant: Codable, Equatable {
    let origin: String
    let access: String
    let refresh: String
    let expires: Date
    /// What the Mac allowed this device, which can be less than it asked for.
    let scopes: [String]
    var canChange: Bool { scopes.contains(SignIn.write) }
    var canUseAgent: Bool { scopes.contains(SignIn.agent) }
    var canApproveAgent: Bool { scopes.contains(SignIn.agentApprove) }

    /// The Mac never allows more than was asked, so a token that says it does isn't one to keep. `asked` is what this
    /// sign-in asked for. A swap of tokens asks for nothing, so it's held to the most the reader ever asks. Reading is
    /// the least the reader can use.
    init(origin: ServerOrigin, tokens: DeviceTokens, asked: [String] = SignIn.scopes) throws {
        let allowed = tokens.scope.split(separator: " ").map(String.init)
        guard allowed.contains(SignIn.read), Set(allowed).count == allowed.count,
              Set(allowed).isSubset(of: Set(asked).intersection(SignIn.scopes)),
              tokens.token_type.lowercased() == "bearer",
              tokens.expires_in > 0, tokens.expires_in <= 86400,
              [tokens.access_token, tokens.refresh_token].allSatisfy({ !$0.isEmpty && $0.utf8.count <= 2048 && $0.utf8.allSatisfy { (33...126).contains($0) } })
        else { throw ReaderError.signIn }
        self.origin = origin.id
        access = tokens.access_token
        refresh = tokens.refresh_token
        expires = Date().addingTimeInterval(TimeInterval(tokens.expires_in))
        scopes = SignIn.scopes.filter(allowed.contains)
    }

    /// A grant saved before the reader could make changes has no scopes written down, and could only read.
    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        origin = try values.decode(String.self, forKey: .origin)
        access = try values.decode(String.self, forKey: .access)
        refresh = try values.decode(String.self, forKey: .refresh)
        expires = try values.decode(Date.self, forKey: .expires)
        scopes = SignIn.scopes.filter((try values.decodeIfPresent([String].self, forKey: .scopes) ?? [SignIn.read]).contains)
    }

    private init(_ grant: Grant, scopes: [String]) {
        origin = grant.origin
        access = grant.access
        refresh = grant.refresh
        expires = grant.expires
        self.scopes = scopes
    }

    /// The same grant once the server has said this device can't make changes.
    var readingOnly: Grant { Grant(self, scopes: [SignIn.read]) }
}
