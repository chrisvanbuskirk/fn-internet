import AuthenticationServices
import SwiftUI

struct SettingsView: View {
    let library: LibraryModel
    @Bindable var preferences: AppPreferences
    var dismissable: Bool = true
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var webSession
    @State private var confirmSignOut = false
    @State private var confirmClearCache = false
    @State private var installSource: String?
    private let info = AppBuildInfo()

    var body: some View {
        NavigationStack {
            Form {
                connectionSection
                if library.connected {
                    syncSection
                }
                readingSection
                aboutSection
            }
            .formStyle(.grouped)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if dismissable {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
            }
            .task { installSource = await AppBuildInfo.installationSource() }
        }
        #if targetEnvironment(macCatalyst)
        .frame(minWidth: 460, minHeight: 520)
        #endif
    }

    private var connectionSection: some View {
        Section("Connection") {
            if library.connected {
                LabeledContent("Library") {
                    Text(verbatim: library.serverName ?? "Connected")
                }
                if let origin = library.originAddress {
                    LabeledContent("Address") {
                        Text(verbatim: origin)
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                }
                LabeledContent("Status") {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(library.offline ? Color.orange : Color.green)
                            .frame(width: 8, height: 8)
                        Text(library.offline ? "Offline (cached)" : "Online")
                    }
                }
                LabeledContent("Permissions", value: library.permissionSummary)
                if !library.canChange {
                    Button("Sign in again to make changes") {
                        Task { await library.allowChanges(browser: signInBrowser) }
                    }
                    .disabled(library.busy)
                } else if !library.canUseAgent || !library.canApproveAgent {
                    Button("Refresh permissions from Mac") {
                        Task { await library.refreshPermissions() }
                    }
                    .disabled(library.busy)
                    Button("Sign in again for Agent access") {
                        Task { await library.requestMorePermissions(browser: signInBrowser) }
                    }
                    .disabled(library.busy)
                }
                Button("Sign out", role: .destructive) { confirmSignOut = true }
                    .disabled(library.busy)
                    .confirmationDialog("Sign out of this library?", isPresented: $confirmSignOut) {
                        Button("Sign out", role: .destructive) {
                            Task {
                                await library.signOut()
                                if dismissable { dismiss() }
                            }
                        }
                    }
            } else {
                Text("Not connected to a library.")
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var syncSection: some View {
        Section("Sync & Storage") {
            LabeledContent("Last synced") {
                if let synced = library.lastSyncedAt {
                    Text(synced, style: .relative) + Text(" ago")
                } else {
                    Text("Not yet")
                        .foregroundStyle(.secondary)
                }
            }
            if library.pendingChangeCount > 0 {
                LabeledContent("Pending offline changes", value: "\(library.pendingChangeCount)")
            }
            Button {
                Task {
                    await library.flushPendingChanges()
                    await library.syncChanges()
                }
            } label: {
                if library.syncing {
                    HStack(spacing: 8) {
                        ProgressView()
                        Text("Syncing…")
                    }
                } else {
                    Text("Sync now")
                }
            }
            .disabled(library.syncing || library.busy)

            LabeledContent("Offline cache") {
                Text(ByteCountFormatter.string(fromByteCount: library.cacheBytes, countStyle: .file))
                    .foregroundStyle(.secondary)
            }
            Button("Clear cached articles", role: .destructive) { confirmClearCache = true }
                .disabled(library.cacheBytes == 0)
                .confirmationDialog("Clear locally cached lists and articles?", isPresented: $confirmClearCache) {
                    Button("Clear cache", role: .destructive) { library.clearCachedArticles() }
                }
        }
    }

    private var readingSection: some View {
        Section("Reading") {
            Picker("Text size", selection: $preferences.textSize) {
                ForEach(ReaderTextSize.allCases) { size in
                    Text(size.label).tag(size)
                }
            }
            Picker("Typeface", selection: $preferences.fontStyle) {
                ForEach(ReaderFontStyle.allCases) { style in
                    Text(style.label).tag(style)
                }
            }
            Toggle("Show unread only by default", isOn: $preferences.unreadOnly)
            Picker("YouTube playback", selection: $preferences.youtubePlayback) {
                ForEach(YouTubePlaybackMode.allCases) { mode in
                    Text(mode.label).tag(mode)
                }
            }
            Toggle("Mark YouTube videos watched on play", isOn: $preferences.autoMarkVideoWatched)
        }
    }

    private var aboutSection: some View {
        Section("About fn internet") {
            LabeledContent("Version", value: info.version)
            LabeledContent("Build", value: info.build)
            LabeledContent("Install source", value: installSource ?? "Checking…")
            LabeledContent("Configuration", value: AppBuildInfo.configuration)
            LabeledContent("Bundle ID", value: info.bundleID)
        }
    }

    private func signInBrowser(_ url: URL) async throws -> URL {
        do {
            return try await webSession.authenticate(using: url, callback: .customScheme("fninternet"), preferredBrowserSession: .ephemeral, additionalHeaderFields: [:])
        } catch { throw ReaderError.declined }
    }
}
