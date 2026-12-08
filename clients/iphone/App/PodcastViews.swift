import SwiftUI

struct PodcastEpisodeRow: View {
    let library: LibraryModel
    let player: PodcastPlayer
    let item: LibraryItem

    private var isCurrent: Bool { player.currentItem?.id == item.id }
    private var isDownloaded: Bool { player.localDownloadedIDs.contains(item.id) }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            ZStack(alignment: .bottomTrailing) {
                if let encoded = LibraryAPI.encodedSegment(item.id) {
                    LibraryImageView(library: library, path: "/api/v1/items/\(encoded)/image", contentMode: .fill, cornerRadius: 10)
                        .frame(width: 64, height: 64)
                        .clipped()
                } else {
                    RoundedRectangle(cornerRadius: 10)
                        .fill(Color.secondary.opacity(0.15))
                        .frame(width: 64, height: 64)
                        .overlay { Image(systemName: "headphones").foregroundStyle(.secondary) }
                }

                if isCurrent {
                    Image(systemName: player.isPlaying ? "waveform" : "pause.fill")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white)
                        .padding(5)
                        .background(Color.accentColor, in: Circle())
                        .padding(4)
                }
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    if item.read == false {
                        Circle().fill(Color.accentColor).frame(width: 7, height: 7)
                    }
                    Text(verbatim: item.sourceName)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if let date = item.displayDate {
                        Text("·").font(.caption).foregroundStyle(.tertiary)
                        Text(date, style: .relative)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    if isDownloaded {
                        Image(systemName: "arrow.down.circle.fill")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .accessibilityLabel("Downloaded")
                    }
                    if item.saved == true {
                        Image(systemName: "bookmark.fill")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                            .accessibilityLabel("Saved")
                    }
                }

                Text(verbatim: item.title)
                    .font(.headline)
                    .foregroundStyle(isCurrent ? Color.accentColor : (item.read == true ? .secondary : .primary))
                    .lineLimit(2)

                if let summary = item.summary, !summary.isEmpty {
                    Text(verbatim: summary)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                if isCurrent && player.duration > 0 {
                    ProgressView(value: player.progressFraction)
                        .tint(Color.accentColor)
                        .padding(.top, 2)
                }
            }

            Spacer(minLength: 4)

            Button {
                Task { await player.play(item: item) }
            } label: {
                Image(systemName: isCurrent && player.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                    .font(.title2)
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 34, height: 34)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(isCurrent && player.isPlaying ? "Pause \(item.title)" : "Play \(item.title)")
        }
        .padding(.vertical, 4)
    }
}

struct PodcastMiniPlayer: View {
    let library: LibraryModel
    @Bindable var player: PodcastPlayer

    var body: some View {
        if let item = player.currentItem {
            VStack(spacing: 0) {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Rectangle().fill(Color.secondary.opacity(0.2))
                        Rectangle()
                            .fill(Color.accentColor)
                            .frame(width: geo.size.width * player.progressFraction)
                    }
                }
                .frame(height: 2.5)

                HStack(spacing: 12) {
                    Button {
                        player.showingNowPlaying = true
                    } label: {
                        HStack(spacing: 10) {
                            if let encoded = LibraryAPI.encodedSegment(item.id) {
                                LibraryImageView(library: library, path: "/api/v1/items/\(encoded)/image", contentMode: .fill, cornerRadius: 8)
                                    .frame(width: 42, height: 42)
                                    .clipped()
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: item.title)
                                    .font(.subheadline.weight(.semibold))
                                    .lineLimit(1)
                                HStack(spacing: 6) {
                                    if let notice = player.skipNotice {
                                        Text(verbatim: notice)
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(Color.accentColor)
                                    } else if player.isLoading {
                                        Text("Loading audio…")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    } else {
                                        Text(verbatim: item.sourceName)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                }
                            }
                            Spacer(minLength: 4)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if player.activeAdBreak != nil {
                        Button("Skip ad") { player.skipCurrentAdBreak() }
                            .font(.caption.weight(.semibold))
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                    }

                    Button {
                        player.togglePlayPause()
                    } label: {
                        Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                            .font(.title3)
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.plain)
                    .disabled(player.isLoading)
                    .accessibilityLabel(player.isPlaying ? "Pause" : "Play")

                    Button {
                        player.skip(by: 30)
                    } label: {
                        Image(systemName: "goforward.30")
                            .font(.body)
                            .frame(width: 32, height: 34)
                    }
                    .buttonStyle(.plain)
                    .disabled(player.isLoading)
                    .accessibilityLabel("Skip forward 30 seconds")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
            }
            .background(.ultraThinMaterial)
            .overlay(alignment: .top) { Divider() }
        }
    }
}

struct NowPlayingSheet: View {
    let library: LibraryModel
    @Bindable var player: PodcastPlayer
    @Environment(\.dismiss) private var dismiss
    @State private var tab: NowPlayingTab = .chapters
    @State private var followPlayback = true
    @State private var scrubbing = false
    @State private var scrubTime: Double = 0

    private enum NowPlayingTab: String, CaseIterable, Identifiable {
        case chapters = "Chapters"
        case transcript = "Transcript"
        case upNext = "Up Next"
        var id: Self { self }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 14) {
                if let item = player.currentItem {
                    header(for: item)
                    scrubber
                    transportControls
                    if let error = player.errorMessage {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .padding(.horizontal)
                    }
                    Picker("Section", selection: $tab) {
                        ForEach(NowPlayingTab.allCases) { t in
                            Text(t.rawValue).tag(t)
                        }
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal)

                    Group {
                        switch tab {
                        case .chapters: chaptersList
                        case .transcript: transcriptList
                        case .upNext: upNextList
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ContentUnavailableView("Nothing playing", systemImage: "headphones")
                }
            }
            .padding(.top, 8)
            .navigationTitle("Now Playing")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                if player.hasActiveEpisode {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Stop", role: .destructive) {
                            player.stop()
                            dismiss()
                        }
                    }
                }
            }
        }
        #if targetEnvironment(macCatalyst)
        .frame(minWidth: 520, minHeight: 640)
        #endif
    }

    private func header(for item: LibraryItem) -> some View {
        HStack(spacing: 14) {
            if let encoded = LibraryAPI.encodedSegment(item.id) {
                LibraryImageView(library: library, path: "/api/v1/items/\(encoded)/image", contentMode: .fill, cornerRadius: 12)
                    .frame(width: 72, height: 72)
                    .clipped()
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: item.title)
                    .font(.headline)
                    .lineLimit(2)
                Text(verbatim: item.sourceName)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if let notice = player.skipNotice {
                    Text(verbatim: notice)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal)
    }

    private var scrubber: some View {
        let upperBound = max(1, player.duration, player.currentTime)
        let displayedTime = min(upperBound, max(0, scrubbing ? scrubTime : player.currentTime))
        return VStack(spacing: 4) {
            Slider(
                value: Binding(
                    get: { displayedTime },
                    set: { scrubTime = $0 }
                ),
                in: 0...upperBound,
                onEditingChanged: { editing in
                    scrubbing = editing
                    if !editing {
                        let target = scrubTime
                        Task { await player.seek(to: target) }
                    }
                }
            )
            HStack {
                Text(PodcastTime.format(displayedTime))
                Spacer()
                if player.activeAdBreak != nil {
                    Button("Skip possible ad") { player.skipCurrentAdBreak() }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.borderedProminent)
                        .controlSize(.mini)
                    Spacer()
                }
                Text("-" + PodcastTime.format(max(0, player.duration - displayedTime)))
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal)
    }

    private var transportControls: some View {
        VStack(spacing: 10) {
            HStack(spacing: 28) {
                Menu {
                    ForEach(PodcastPlayer.speedOptions, id: \.self) { rate in
                        Button {
                            player.setSpeed(rate)
                        } label: {
                            if abs(player.speed - rate) < 0.01 {
                                Label(speedLabel(rate), systemImage: "checkmark")
                            } else {
                                Text(speedLabel(rate))
                            }
                        }
                    }
                } label: {
                    Text(speedLabel(player.speed))
                        .font(.subheadline.monospacedDigit().weight(.semibold))
                        .frame(minWidth: 44)
                }

                Button { player.skip(by: -15) } label: {
                    Image(systemName: "gobackward.15").font(.title2)
                }
                .buttonStyle(.plain)

                Button { player.togglePlayPause() } label: {
                    Image(systemName: player.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                        .font(.system(size: 52))
                }
                .buttonStyle(.plain)
                .disabled(player.isLoading)

                Button { player.skip(by: 30) } label: {
                    Image(systemName: "goforward.30").font(.title2)
                }
                .buttonStyle(.plain)

                Toggle(isOn: $player.skipSponsors) {
                    Text("Skip ads").font(.caption)
                }
                .toggleStyle(.button)
                .controlSize(.small)
                .accessibilityLabel("Automatically skip ads")
            }
        }
        .padding(.horizontal)
    }

    @ViewBuilder
    private var chaptersList: some View {
        let chapters = player.episode?.chapters ?? []
        if chapters.isEmpty {
            ContentUnavailableView("No chapters", systemImage: "list.bullet", description: Text("This episode has no chapter markers yet."))
        } else {
            List(chapters) { chapter in
                let isCurrent = chapter.startTime <= player.currentTime && (chapter.endTime ?? .infinity) > player.currentTime
                Button {
                    Task { await player.seek(to: chapter.startTime) }
                } label: {
                    HStack {
                        Text(PodcastTime.format(chapter.startTime))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(isCurrent ? Color.accentColor : .secondary)
                            .frame(width: 54, alignment: .leading)
                        Text(verbatim: chapter.title)
                            .font(isCurrent ? .subheadline.weight(.semibold) : .subheadline)
                            .foregroundStyle(isCurrent ? Color.accentColor : .primary)
                        Spacer()
                    }
                }
                .buttonStyle(.plain)
            }
            .listStyle(.plain)
        }
    }

    @ViewBuilder
    private var transcriptList: some View {
        if let transcript = player.episode?.transcript, !transcript.segments.isEmpty {
            let activeIndex = transcript.activeIndex(at: player.currentTime)
            VStack(spacing: 0) {
                HStack {
                    Toggle("Follow playback", isOn: $followPlayback)
                        .toggleStyle(.button)
                        .controlSize(.small)
                    Spacer()
                    Text("\(transcript.segments.count) passages")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal)
                .padding(.bottom, 6)

                ScrollViewReader { proxy in
                    List(Array(transcript.segments.enumerated()), id: \.offset) { idx, seg in
                        let isActive = idx == activeIndex
                        Button {
                            if let start = seg.start {
                                Task { await player.seek(to: start) }
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    if let start = seg.start {
                                        Text(PodcastTime.format(start))
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(isActive ? Color.accentColor : .secondary)
                                    }
                                    if let speaker = transcript.speakerLabel(for: seg.speaker) {
                                        Text(verbatim: speaker)
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(isActive ? Color.accentColor : .secondary)
                                    }
                                }
                                Text(verbatim: seg.text)
                                    .font(.subheadline)
                                    .foregroundStyle(isActive ? .primary : .secondary)
                            }
                            .padding(.vertical, 2)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(isActive ? Color.accentColor.opacity(0.1) : Color.clear)
                        .id(idx)
                    }
                    .listStyle(.plain)
                    .onChange(of: activeIndex) { _, next in
                        guard followPlayback, let next else { return }
                        withAnimation(.easeInOut(duration: 0.25)) {
                            proxy.scrollTo(next, anchor: .center)
                        }
                    }
                }
            }
        } else {
            ContentUnavailableView("No transcript", systemImage: "text.quote", description: Text("Transcribe this episode on your Mac to follow along here."))
        }
    }

    @ViewBuilder
    private var upNextList: some View {
        if player.queue.isEmpty {
            ContentUnavailableView("Up Next is empty", systemImage: "text.line.first.and.arrowtriangle.forward")
        } else {
            List(player.queue) { entry in
                let isCurrent = entry.id == player.currentItem?.id
                Button {
                    Task { await player.playQueueEntry(entry) }
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: entry.title)
                                .font(.subheadline.weight(isCurrent ? .semibold : .regular))
                                .foregroundStyle(isCurrent ? Color.accentColor : .primary)
                                .lineLimit(2)
                            Text(verbatim: entry.sourceName)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        if isCurrent {
                            Image(systemName: player.isPlaying ? "waveform" : "pause.fill")
                                .foregroundStyle(Color.accentColor)
                        } else if entry.downloaded {
                            Image(systemName: "arrow.down.circle.fill")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .buttonStyle(.plain)
            }
            .listStyle(.plain)
        }
    }

    private func speedLabel(_ rate: Double) -> String {
        rate.truncatingRemainder(dividingBy: 1) == 0 ? "\(Int(rate))×" : String(format: "%.2g×", rate)
    }
}

struct PodcastDetailView: View {
    let library: LibraryModel
    let player: PodcastPlayer
    let item: LibraryItem
    let preferences: AppPreferences

    @State private var episode: PodcastEpisode?
    @State private var loading = false

    private var isCurrent: Bool { player.currentItem?.id == item.id }
    private var isDownloadedLocally: Bool { player.localDownloadedIDs.contains(item.id) }
    private var isDownloadingLocally: Bool { player.downloadingIDs.contains(item.id) }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 14) {
                if let encoded = LibraryAPI.encodedSegment(item.id) {
                    LibraryImageView(library: library, path: "/api/v1/items/\(encoded)/image", contentMode: .fill, cornerRadius: 12)
                        .frame(width: 96, height: 96)
                        .clipped()
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: item.sourceName)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.secondary)
                    Text(verbatim: item.title)
                        .font(.title3.bold())
                        .accessibilityAddTraits(.isHeader)
                    HStack(spacing: 8) {
                        if let date = item.displayDate {
                            Text(date, style: .date)
                        }
                        let displayDuration = max(episode?.duration ?? 0, episode?.details?.durationSeconds ?? 0)
                        if displayDuration > 0 {
                            Text("·")
                            Text(PodcastTime.format(displayDuration))
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
            }

            HStack(spacing: 12) {
                Button {
                    Task { await player.play(item: item) }
                } label: {
                    Label(playButtonLabel, systemImage: isCurrent && player.isPlaying ? "pause.fill" : "play.fill")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(isCurrent && player.isLoading)

                if isCurrent {
                    Button {
                        player.showingNowPlaying = true
                    } label: {
                        Image(systemName: "waveform")
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .accessibilityLabel("Open Now Playing")
                }

                Button {
                    Task {
                        if isDownloadedLocally {
                            await player.removeOfflineDownload(itemId: item.id)
                        } else {
                            await player.downloadOffline(item: item)
                        }
                    }
                } label: {
                    if isDownloadingLocally {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: isDownloadedLocally ? "checkmark.circle.fill" : "arrow.down.circle")
                    }
                }
                .buttonStyle(.bordered)
                .controlSize(.large)
                .disabled(isDownloadingLocally)
                .accessibilityLabel(isDownloadedLocally ? "Remove offline audio" : "Download for offline playback")
            }

            if let episode, !episode.adBreaks.isEmpty {
                Label("\(episode.adBreaks.count) ad \(episode.adBreaks.count == 1 ? "break" : "breaks") detected", systemImage: "forward.end.alt")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let chapters = episode?.chapters, !chapters.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Chapters").font(.headline)
                    ForEach(chapters.prefix(12)) { chapter in
                        Button {
                            Task { await player.play(item: item, startAt: chapter.startTime) }
                        } label: {
                            HStack {
                                Text(PodcastTime.format(chapter.startTime))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(Color.accentColor)
                                    .frame(width: 52, alignment: .leading)
                                Text(verbatim: chapter.title)
                                    .font(.subheadline)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer()
                            }
                            .padding(.vertical, 3)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            if let transcript = episode?.transcript, !transcript.segments.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Transcript").font(.headline)
                        Spacer()
                        if isCurrent {
                            Button("Follow in player") { player.showingNowPlaying = true }
                                .font(.caption)
                        }
                    }
                    ForEach(Array(transcript.segments.prefix(8).enumerated()), id: \.offset) { _, seg in
                        Button {
                            Task { await player.play(item: item, startAt: seg.start ?? 0) }
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    if let start = seg.start {
                                        Text(PodcastTime.format(start))
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(Color.accentColor)
                                    }
                                    if let speaker = transcript.speakerLabel(for: seg.speaker) {
                                        Text(verbatim: speaker)
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Text(verbatim: seg.text)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(3)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 2)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            if let summary = item.summary, !summary.isEmpty {
                Divider()
                Text("Show notes").font(.headline)
                Text(verbatim: summary)
                    .font(preferences.bodyFont)
                    .lineSpacing(preferences.textSize.lineSpacing)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }

            if let original = item.original {
                Link(destination: original) { Label("Open episode page", systemImage: "safari") }
            }
        }
        .task(id: item.id) {
            await player.checkOfflineStatus(for: item.id)
            guard !loading else { return }
            loading = true
            defer { loading = false }
            episode = try? await library.podcastEpisode(id: item.id)
        }
    }

    private var playButtonLabel: String {
        if isCurrent && player.isLoading { return "Loading…" }
        if isCurrent && player.isPlaying { return "Pause" }
        if isCurrent { return "Resume" }
        if let pos = episode?.position, pos > 5, episode?.completed == false {
            return "Resume at \(PodcastTime.format(pos))"
        }
        return "Play episode"
    }
}
