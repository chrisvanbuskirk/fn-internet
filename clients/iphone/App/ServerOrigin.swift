import Foundation

/// Only an exact HTTPS MagicDNS origin may receive a sign-in code or device token.
struct ServerOrigin: Hashable, Identifiable, Sendable {
    let url: URL
    var id: String { url.absoluteString }
    var name: String { String(url.host()!.split(separator: ".")[0]) }

    init?(_ text: String) {
        let label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        let pattern = "^https://\(label)\\.\(label)\\.ts\\.net(?::[0-9]{1,5})?$"
        guard text.utf8.count <= 165,
              text.range(of: pattern, options: .regularExpression) == text.startIndex..<text.endIndex,
              var parts = URLComponents(string: text),
              (1...65535).contains(parts.port ?? 443) else { return nil }
        if parts.port == 443 { parts.port = nil }
        guard let url = parts.url else { return nil }
        self.url = url
    }

    /// Accepts either a full `https://host.tailnet.ts.net[:port]` URL or a bare MagicDNS host (with optional trailing slash).
    static func parseUserInput(_ raw: String) -> ServerOrigin? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        guard !text.isEmpty else { return nil }
        if !text.contains("://") { text = "https://" + text }
        return ServerOrigin(text.lowercased())
    }

    func endpoint(_ path: String) -> URL { url.appending(path: path) }
}

enum ReaderError: LocalizedError, Equatable {
    case identity, signIn, declined, signedOut, storage, unavailable, response, revokedLocally, queueUnavailable
    /// What a change can run into, from the server's error `code`.
    case readOnly, macOnly, gone, busy, later
    /// Refused for a reason this build has no words for, with the server's own sentence.
    case refused(String)
    var errorDescription: String? {
        switch self {
        case .identity: "This server could not be verified as your fn internet library."
        case .signIn: "Sign-in could not finish. Try connecting again."
        case .declined: "This sign-in was declined or expired. Connect to try again."
        case .signedOut: "Access ended. Connect again to ask your Mac for permission."
        case .storage: "The iPhone Keychain is unavailable. Unlock your iPhone and try again."
        case .queueUnavailable: "Update fn internet on the library computer to see Up Next."
        case .unavailable: "Your library is unreachable. Check Tailscale and try again."
        case .response: "The library returned an unexpected response."
        case .revokedLocally: "Access could not be saved. Check Other devices in Settings on your Mac before trying again."
        case .readOnly: "This iPhone can read your library but isn’t allowed to change it. Use Connection to sign in again for changes."
        case .macOnly: "Only the computer running fn internet can do this."
        case .gone: "This item is no longer in your library."
        case .busy, .later: "Your library couldn’t do that just now. Try again in a moment."
        case .refused(let sentence): sentence.isEmpty ? "Your library refused this change." : sentence
        }
    }
}
