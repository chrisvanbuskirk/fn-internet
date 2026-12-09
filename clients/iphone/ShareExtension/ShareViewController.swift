import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum SharedURLParser {
    /// Extracts the first public `http://` or `https://` URL from a string (such as shared text or Safari page URL).
    static func extractWebURL(from text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let direct = safeWebURL(trimmed) { return direct }
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
        let range = NSRange(location: 0, length: (trimmed as NSString).length)
        for match in detector.matches(in: trimmed, options: [], range: range) {
            if let url = match.url, let safe = safeWebURL(url.absoluteString) {
                return safe
            }
        }
        return nil
    }

    static func safeWebURL(_ raw: String) -> URL? {
        guard let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(),
              (scheme == "https" || scheme == "http"),
              url.host?.isEmpty == false,
              url.user == nil,
              url.password == nil else { return nil }
        return url
    }
}

private struct ShareSaveClient {
    let http: any HTTPClient
    let store: any GrantStore

    init(http: any HTTPClient = PrivateHTTP(), store: any GrantStore = PhoneKeychain()) {
        self.http = http
        self.store = store
    }

    func save(url rawURL: URL, title: String?) async throws -> (serverName: String, alreadySaved: Bool) {
        guard var grant = try store.load(), let origin = ServerOrigin(grant.origin) else {
            throw ShareError.notSignedIn
        }
        guard grant.canChange else {
            throw ShareError.readOnly
        }
        let key = UUID().uuidString
        do {
            let existing = try await sendSave(rawURL: rawURL, title: title, key: key, origin: origin, access: grant.access)
            return (origin.name, existing)
        } catch ShareError.unauthorized {
            grant = try await refreshGrant(grant, origin: origin)
            let existing = try await sendSave(rawURL: rawURL, title: title, key: key, origin: origin, access: grant.access)
            return (origin.name, existing)
        }
    }

    private func sendSave(rawURL: URL, title: String?, key: String, origin: ServerOrigin, access: String) async throws -> Bool {
        struct Body: Encodable { let url: String; let title: String? }
        struct Reply: Decodable { let existing: Bool? }
        var request = URLRequest(url: origin.endpoint("api/v1/items/save-url"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Fn-Internet")
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        let cleanTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        request.httpBody = try encoder.encode(Body(url: rawURL.absoluteString, title: (cleanTitle?.isEmpty == false) ? cleanTitle : nil))
        let reply = try await http.send(request, limit: 512 * 1024)
        if reply.status == 401 { throw ShareError.unauthorized }
        if reply.status == 403 { throw ShareError.readOnly }
        guard reply.status == 200 || reply.status == 201 else { throw ShareError.failed }
        return (try? JSONDecoder().decode(Reply.self, from: reply.body).existing) ?? false
    }

    private func refreshGrant(_ old: Grant, origin: ServerOrigin) async throws -> Grant {
        var request = URLRequest(url: origin.endpoint("oauth/token"))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var parts = URLComponents()
        parts.queryItems = [
            .init(name: "grant_type", value: "refresh_token"),
            .init(name: "refresh_token", value: old.refresh),
            .init(name: "client_id", value: SignIn.client)
        ]
        request.httpBody = Data((parts.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B").utf8)
        let reply: HTTPReply
        do {
            reply = try await http.send(request, limit: 32768)
        } catch {
            // If the response dropped after server-side refresh rotation, retry once within REFRESH_GRACE_MS.
            reply = try await http.send(request, limit: 32768)
        }
        struct Problem: Decodable { let error: String }
        if reply.status == 401 || (reply.status == 400 && (try? JSONDecoder().decode(Problem.self, from: reply.body))?.error == "invalid_grant") {
            throw ShareError.notSignedIn
        }
        guard reply.status == 200, let tokens = try? JSONDecoder().decode(DeviceTokens.self, from: reply.body) else {
            throw ShareError.failed
        }
        let fresh = try Grant(origin: origin, tokens: tokens)
        try store.save(fresh)
        return fresh
    }
}

private enum ShareError: LocalizedError {
    case noURL
    case notSignedIn
    case readOnly
    case unauthorized
    case failed

    var errorDescription: String? {
        switch self {
        case .noURL: "No public web link was found to save."
        case .notSignedIn: "Open fn internet and connect to your library first."
        case .readOnly: "This device has read-only access. Enable changes in fn internet Settings."
        case .unauthorized: "Your sign-in expired. Open fn internet to reconnect."
        case .failed: "Could not reach your library. Make sure Tailscale is connected and your Mac is awake."
        }
    }
}

@MainActor
private struct ShareSheetView: View {
    let context: NSExtensionContext?
    let http: any HTTPClient
    let onFinish: () -> Void

    @State private var phase: Phase = .extracting
    @State private var sharedURL: URL?
    @State private var sharedTitle: String?

    private enum Phase: Equatable {
        case extracting
        case saving
        case saved(serverName: String, alreadySaved: Bool)
        case failed(String)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                switch phase {
                case .extracting, .saving:
                    ProgressView()
                        .controlSize(.large)
                    Text(phase == .extracting ? "Reading link…" : "Saving to fn internet…")
                        .font(.headline)
                case .saved(let serverName, let alreadySaved):
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 44))
                        .foregroundStyle(.green)
                    Text(alreadySaved ? "Already in Saved" : "Saved to \(serverName)")
                        .font(.headline)
                case .failed(let message):
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 40))
                        .foregroundStyle(.orange)
                    Text("Could not save link")
                        .font(.headline)
                    Text(message)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                if let url = sharedURL {
                    VStack(spacing: 4) {
                        if let title = sharedTitle, !title.isEmpty {
                            Text(verbatim: title)
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(2)
                                .multilineTextAlignment(.center)
                        }
                        Text(verbatim: url.host ?? url.absoluteString)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity)
                    .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                }

                if case .failed = phase, sharedURL != nil {
                    Button("Try again") {
                        Task { await performSave() }
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
            .padding(24)
            .navigationTitle("fn internet")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { onFinish() }
                }
            }
        }
        .task {
            await loadAndSave()
        }
    }

    private func loadAndSave() async {
        let extracted = await extractSharedItem()
        guard let url = extracted.url else {
            phase = .failed(ShareError.noURL.localizedDescription)
            return
        }
        sharedURL = url
        sharedTitle = extracted.title
        await performSave()
    }

    private func performSave() async {
        guard let url = sharedURL, phase != .saving else { return }
        phase = .saving
        do {
            let result = try await ShareSaveClient(http: http).save(url: url, title: sharedTitle)
            phase = .saved(serverName: result.serverName, alreadySaved: result.alreadySaved)
            try? await Task.sleep(for: .milliseconds(900))
            guard !Task.isCancelled else { return }
            onFinish()
        } catch {
            phase = .failed((error as? LocalizedError)?.errorDescription ?? ShareError.failed.localizedDescription)
        }
    }

    private func extractSharedItem() async -> (url: URL?, title: String?) {
        guard let items = context?.inputItems as? [NSExtensionItem] else { return (nil, nil) }
        var foundTitle: String?
        for item in items {
            if foundTitle == nil, let t = item.attributedTitle?.string ?? item.attributedContentText?.string {
                let clean = t.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty && !clean.hasPrefix("http") { foundTitle = clean }
            }
            for provider in item.attachments ?? [] {
                let box = SendableProvider(value: provider)
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let url = await Self.loadURL(from: box) {
                        return (url, foundTitle)
                    }
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    if let url = await Self.loadTextURL(from: box) {
                        return (url, foundTitle)
                    }
                }
            }
        }
        return (nil, foundTitle)
    }

    private struct SendableProvider: @unchecked Sendable { let value: NSItemProvider }

    private nonisolated static func loadURL(from box: SendableProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            box.value.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                if let url = item as? URL, let safe = SharedURLParser.safeWebURL(url.absoluteString) {
                    continuation.resume(returning: safe)
                } else if let str = item as? String, let safe = SharedURLParser.extractWebURL(from: str) {
                    continuation.resume(returning: safe)
                } else if let data = item as? Data, let str = String(data: data, encoding: .utf8),
                          let safe = SharedURLParser.extractWebURL(from: str) {
                    continuation.resume(returning: safe)
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    private nonisolated static func loadTextURL(from box: SendableProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            box.value.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                if let str = item as? String, let safe = SharedURLParser.extractWebURL(from: str) {
                    continuation.resume(returning: safe)
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }
}

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let http = PrivateHTTP()
    private var completed = false

    override func viewDidLoad() {
        super.viewDidLoad()
        let root = ShareSheetView(context: extensionContext, http: http) { [weak self] in
            self?.finishExtension()
        }
        let host = UIHostingController(rootView: root)
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        host.didMove(toParent: self)
    }

    private func finishExtension() {
        guard !completed else { return }
        completed = true
        http.invalidate()
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
}
