import SwiftUI

struct SocialPostRow: View {
    let library: LibraryModel
    let item: LibraryItem
    var expanded: Bool = false
    @State private var revealedWarning = false

    private var post: PostDetails? { item.post }

    private var authorName: String {
        post?.author?.name ?? item.author ?? item.sourceName
    }

    private var authorHandle: String? {
        post?.author?.handle
    }

    private var avatarPath: String? {
        guard let encoded = LibraryAPI.encodedSegment(item.id) else { return nil }
        if post?.author?.avatar != nil {
            return "/api/v1/items/\(encoded)/images/avatar"
        }
        if let sourceId = item.sourceId, let encSource = LibraryAPI.encodedSegment(sourceId) {
            return "/api/v1/sources/\(encSource)/avatar"
        }
        return nil
    }

    private var bodyText: String {
        if let text = post?.text, !text.isEmpty { return text }
        if let summary = item.summary, !summary.isEmpty { return summary }
        return item.title
    }

    private var mediaSlots: [(index: Int, media: PostMedia, path: String)] {
        guard let post, let encoded = LibraryAPI.encodedSegment(item.id) else { return [] }
        return post.media.prefix(4).enumerated().compactMap { idx, entry in
            guard entry.kind == "image" || entry.preview != nil else { return nil }
            return (idx, entry, "/api/v1/items/\(encoded)/images/media-\(idx)")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let reposter = post?.repostedBy {
                Label("Reposted by \(reposter.name)", systemImage: "arrow.2.squarepath")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if let replyTo = post?.replyTo {
                Label("Replying to \(replyTo.handle)", systemImage: "arrowshape.turn.up.left")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            HStack(alignment: .top, spacing: 10) {
                AvatarImageView(library: library, path: avatarPath, fallbackName: authorName, size: expanded ? 40 : 34)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        if item.read == false && !expanded {
                            Circle().fill(Color.accentColor).frame(width: 7, height: 7)
                        }
                        Text(verbatim: authorName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(item.read == true && !expanded ? .secondary : .primary)
                            .lineLimit(1)
                        if item.saved == true {
                            Image(systemName: "bookmark.fill")
                                .font(.caption2)
                                .foregroundStyle(.orange)
                        }
                        Spacer(minLength: 4)
                        if let date = item.displayDate {
                            Text(date, style: .relative)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let handle = authorHandle, !handle.isEmpty {
                        Text(verbatim: handle)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            }

            if let warning = post?.warning, !warning.isEmpty, !revealedWarning {
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: "Content notice: \(warning)")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                    Button("Show post") { revealedWarning = true }
                        .font(.caption)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else {
                Text(verbatim: bodyText)
                    .font(expanded ? .body : .subheadline)
                    .foregroundStyle(item.read == true && !expanded ? .secondary : .primary)
                    .lineLimit(expanded ? nil : 6)

                if !mediaSlots.isEmpty {
                    mediaGrid
                }

                if let quote = post?.quote {
                    quoteBox(quote)
                }

                if let card = post?.card {
                    cardBox(card)
                }
            }

            if let counts = post?.counts {
                HStack(spacing: 14) {
                    if let replies = counts.replies, replies > 0 {
                        Label("\(replies)", systemImage: "bubble.right")
                    }
                    if let reposts = counts.reposts, reposts > 0 {
                        Label("\(reposts)", systemImage: "arrow.2.squarepath")
                    }
                    if let likes = counts.likes, likes > 0 {
                        Label("\(likes)", systemImage: "heart")
                    }
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder
    private var mediaGrid: some View {
        let slots = mediaSlots
        if slots.count == 1, let first = slots.first {
            LibraryImageView(library: library, path: first.path, contentMode: .fill, cornerRadius: 10)
                .frame(maxWidth: .infinity)
                .frame(height: expanded ? 260 : 180)
                .clipped()
                .accessibilityLabel(first.media.alt ?? "Post image")
        } else {
            let columns = [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)]
            LazyVGrid(columns: columns, spacing: 6) {
                ForEach(slots, id: \.index) { slot in
                    LibraryImageView(library: library, path: slot.path, contentMode: .fill, cornerRadius: 8)
                        .frame(height: expanded ? 160 : 110)
                        .clipped()
                        .accessibilityLabel(slot.media.alt ?? "Post image")
                }
            }
        }
    }

    private func quoteBox(_ quote: PostQuote) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Text(verbatim: quote.author.name).font(.caption.weight(.semibold))
                Text(verbatim: quote.author.handle).font(.caption).foregroundStyle(.secondary)
            }
            Text(verbatim: quote.text)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(expanded ? nil : 4)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Color.secondary.opacity(0.2), lineWidth: 1)
        )
    }

    @ViewBuilder
    private func cardBox(_ card: PostCard) -> some View {
        let content = VStack(alignment: .leading, spacing: 4) {
            if let site = card.site, !site.isEmpty {
                Text(verbatim: site).font(.caption2).foregroundStyle(.secondary)
            }
            Text(verbatim: card.title).font(.caption.weight(.semibold)).lineLimit(2)
            if let desc = card.description, !desc.isEmpty {
                Text(verbatim: desc).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

        if expanded, let url = card.safeURL {
            Link(destination: url) { content }
                .buttonStyle(.plain)
        } else {
            content
        }
    }
}

struct SocialThreadSection: View {
    let library: LibraryModel
    let item: LibraryItem
    @State private var thread: ThreadView?
    @State private var loading = false
    @State private var errorText: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Divider()
            HStack {
                Text("Conversation")
                    .font(.headline)
                Spacer()
                if loading {
                    ProgressView().controlSize(.small)
                } else {
                    Button(thread?.status == "loaded" ? "Refresh replies" : "Load conversation") {
                        Task { await load(refresh: true) }
                    }
                    .font(.subheadline)
                    .disabled(!library.canChange)
                }
            }

            if let errorText {
                Text(errorText).font(.footnote).foregroundStyle(.secondary)
            }

            if let thread {
                if thread.status == "unsupported" {
                    Text(thread.reason ?? "Conversations aren’t available for this network.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else if thread.status == "loaded" {
                    if !thread.ancestors.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Earlier in thread").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                            ForEach(thread.ancestors) { node in
                                threadNodeView(node, depth: 0)
                            }
                        }
                    }
                    if thread.replies.isEmpty && thread.ancestors.isEmpty {
                        Text("No replies loaded yet.").font(.footnote).foregroundStyle(.secondary)
                    } else if !thread.replies.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Replies").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                            ForEach(thread.replies) { node in
                                threadNodeView(node, depth: 0)
                            }
                        }
                    }
                    ForEach(thread.notes, id: \.self) { note in
                        Text(verbatim: note).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .task(id: item.id) {
            // Check if the server already has this thread in memory without forcing a provider fetch.
            await load(refresh: false)
        }
    }

    private func load(refresh: Bool) async {
        guard !loading else { return }
        loading = true
        errorText = nil
        defer { loading = false }
        do {
            thread = try await library.thread(for: item, refresh: refresh)
        } catch {
            if refresh {
                errorText = (error as? ReaderError)?.errorDescription ?? "Could not load conversation."
            }
        }
    }

    private func threadNodeView(_ node: ThreadNode, depth: Int) -> AnyView {
        AnyView(
            VStack(alignment: .leading, spacing: 6) {
                if node.isPost, let post = node.post {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(verbatim: post.author?.name ?? "Unknown").font(.caption.weight(.semibold))
                            if let handle = post.author?.handle {
                                Text(verbatim: handle).font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                        Text(verbatim: post.text).font(.subheadline)
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                } else {
                    Text(node.kind == "removed" ? "Post removed" : "Post unavailable")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.secondary.opacity(0.06), in: Capsule())
                }
                if !node.replies.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(node.replies) { reply in
                            threadNodeView(reply, depth: depth + 1)
                        }
                    }
                    .padding(.leading, depth < 3 ? 14 : 0)
                }
            }
        )
    }
}
