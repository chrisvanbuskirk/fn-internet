import SafariServices
import SwiftUI
import UIKit
import WebKit

struct YouTubeVideoRow: View {
    let library: LibraryModel
    let item: LibraryItem

    private var video: YouTubeVideo? { item.youtubeVideo }

    private var thumbnailPath: String? {
        guard item.imageUrl != nil, let encoded = LibraryAPI.encodedSegment(item.id) else { return nil }
        return "/api/v1/items/\(encoded)/image"
    }

    private var channelAvatarPath: String? {
        guard let sourceId = item.sourceId, let encoded = LibraryAPI.encodedSegment(sourceId) else { return nil }
        return "/api/v1/sources/\(encoded)/avatar"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack(alignment: .bottomTrailing) {
                Group {
                    if let path = thumbnailPath {
                        LibraryImageView(library: library, path: path, contentMode: .fill, cornerRadius: 12)
                    } else {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Color.secondary.opacity(0.14))
                            .overlay {
                                Image(systemName: "play.rectangle.fill")
                                    .font(.largeTitle)
                                    .foregroundStyle(.secondary)
                            }
                    }
                }
                .aspectRatio(16 / 9, contentMode: .fill)
                .clipped()

                HStack(spacing: 6) {
                    if video?.isShort == true {
                        Text("Shorts")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(.black.opacity(0.76), in: Capsule())
                            .foregroundStyle(.white)
                    }
                    Image(systemName: "play.fill")
                        .font(.caption2)
                        .padding(6)
                        .background(.black.opacity(0.76), in: Circle())
                        .foregroundStyle(.white)
                }
                .padding(8)
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .opacity(item.read == true ? 0.72 : 1)

            HStack(alignment: .top, spacing: 10) {
                AvatarImageView(library: library, path: channelAvatarPath, fallbackName: item.sourceName, size: 32)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: item.title)
                        .font(.headline)
                        .foregroundStyle(item.read == true ? .secondary : .primary)
                        .lineLimit(2)
                    HStack(spacing: 6) {
                        if item.read == false {
                            Circle().fill(Color.accentColor).frame(width: 7, height: 7)
                        }
                        Text(verbatim: item.author ?? item.sourceName)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        if let date = item.displayDate {
                            Text("·").font(.caption).foregroundStyle(.tertiary)
                            Text(date, style: .relative)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        if item.saved == true {
                            Image(systemName: "bookmark.fill")
                                .font(.caption2)
                                .foregroundStyle(.orange)
                        }
                    }
                }
            }
        }
        .padding(.vertical, 6)
    }
}

struct YouTubeDetailView: View {
    let library: LibraryModel
    let item: LibraryItem
    let video: YouTubeVideo
    let preferences: AppPreferences
    let onMarkWatched: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var playing = false
    @State private var startSeconds = 0
    @State private var playToken = UUID()
    @State private var safariTarget: SafariTarget?

    private var thumbnailPath: String? {
        guard item.imageUrl != nil, let encoded = LibraryAPI.encodedSegment(item.id) else { return nil }
        return "/api/v1/items/\(encoded)/image"
    }

    private var channelAvatarPath: String? {
        guard let sourceId = item.sourceId, let encoded = LibraryAPI.encodedSegment(sourceId) else { return nil }
        return "/api/v1/sources/\(encoded)/avatar"
    }

    private var chapters: [YouTubeVideo.ChapterMarker] {
        guard let summary = item.summary else { return [] }
        return YouTubeVideo.extractChapters(from: summary)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ZStack {
                if playing {
                    YouTubeEmbedWebView(embedURL: video.embedURL(startSeconds: startSeconds, autoplay: true), reloadToken: playToken)
                } else {
                    posterStage
                }
            }
            .aspectRatio(16 / 9, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .background(Color.black, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: item.title)
                    .font(.title3.bold())
                    .accessibilityAddTraits(.isHeader)

                HStack(spacing: 10) {
                    AvatarImageView(library: library, path: channelAvatarPath, fallbackName: item.sourceName, size: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: item.author ?? item.sourceName)
                            .font(.subheadline.weight(.medium))
                        if let date = item.displayDate {
                            Text(date, style: .date)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Link(destination: video.watchURL) {
                        Label("YouTube", systemImage: "arrow.up.right.square")
                            .font(.subheadline)
                    }
                    .buttonStyle(.bordered)
                }
            }

            if !chapters.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Chapters")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(chapters) { chapter in
                                Button {
                                    startPlayback(at: chapter.seconds)
                                } label: {
                                    HStack(spacing: 6) {
                                        Text(verbatim: chapter.timeLabel)
                                            .font(.caption.monospacedDigit().weight(.semibold))
                                            .foregroundStyle(Color.accentColor)
                                        Text(verbatim: chapter.title)
                                            .font(.caption)
                                            .lineLimit(1)
                                    }
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(Color.secondary.opacity(0.12), in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }

            if let summary = item.summary, !summary.isEmpty {
                Divider()
                Text(verbatim: summary)
                    .font(preferences.bodyFont)
                    .lineSpacing(preferences.textSize.lineSpacing)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }
        }
        #if !targetEnvironment(macCatalyst)
        .sheet(item: $safariTarget) { target in
            SafariSheetView(url: target.url)
                .ignoresSafeArea()
        }
        #endif
    }

    private var playButtonTitle: String {
        switch preferences.youtubePlayback {
        case .inline: "Play video"
        case .safari: "Watch in Safari"
        case .youtubeApp: "Watch in YouTube"
        }
    }

    private var posterStage: some View {
        Button {
            startPlayback(at: 0)
        } label: {
            ZStack {
                if let path = thumbnailPath {
                    LibraryImageView(library: library, path: path, contentMode: .fill, cornerRadius: 12)
                } else {
                    Color.black
                }
                Color.black.opacity(0.28)
                VStack(spacing: 8) {
                    Image(systemName: "play.circle.fill")
                        .font(.system(size: 60))
                        .foregroundStyle(.white)
                        .shadow(radius: 8)
                    Text(playButtonTitle)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 4)
                        .background(.black.opacity(0.6), in: Capsule())
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(playButtonTitle): \(item.title)")
    }

    private func startPlayback(at seconds: Int) {
        if preferences.autoMarkVideoWatched && item.read == false {
            onMarkWatched()
        }
        switch preferences.youtubePlayback {
        case .inline:
            startSeconds = seconds
            playToken = UUID()
            playing = true
        case .safari:
            let target = video.watchURL(startSeconds: seconds)
            #if targetEnvironment(macCatalyst)
            openURL(target)
            #else
            safariTarget = SafariTarget(url: target)
            #endif
        case .youtubeApp:
            openURL(video.watchURL(startSeconds: seconds))
        }
    }
}

private struct SafariTarget: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

#if !targetEnvironment(macCatalyst)
private struct SafariSheetView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let vc = SFSafariViewController(url: url)
        vc.dismissButtonStyle = .close
        return vc
    }
    func updateUIViewController(_ uiViewController: SFSafariViewController, context: Context) {}
}
#endif

/// Embedded privacy-enhanced YouTube player using a non-persistent WKWebView with a valid Referer origin.
struct YouTubeEmbedWebView: UIViewRepresentable {
    let embedURL: URL
    let reloadToken: UUID

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.scrollView.isScrollEnabled = false
        webView.isOpaque = false
        webView.backgroundColor = .black
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.lastToken != reloadToken else { return }
        context.coordinator.lastToken = reloadToken
        let escaped = embedURL.absoluteString
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "\"", with: "&quot;")
        let html = """
        <!doctype html>
        <html>
        <head>
        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
        <style>
          html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
          iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; }
        </style>
        </head>
        <body>
        <iframe src="\(escaped)" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
        </body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: URL(string: "https://www.youtube-nocookie.com"))
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var lastToken: UUID?

        private static let allowedHosts: Set<String> = [
            "www.youtube-nocookie.com", "youtube-nocookie.com",
            "www.youtube.com", "youtube.com", "m.youtube.com"
        ]

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if navigationAction.navigationType == .linkActivated {
                if let host = url.host?.lowercased(), Self.allowedHosts.contains(host),
                   let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" {
                    decisionHandler(.allow)
                    return
                }
                if let safe = LibraryItem.safeWebURL(url.absoluteString) {
                    UIApplication.shared.open(safe)
                }
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }
    }
}
