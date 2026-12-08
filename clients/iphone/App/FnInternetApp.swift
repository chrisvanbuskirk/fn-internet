import SwiftUI

@main
struct FnInternetApp: App {
    @State private var library = LibraryModel(cache: DiskLibraryCache())
    @State private var preferences = AppPreferences()
    @State private var player = PodcastPlayer()
    @State private var agent = AgentChatModel()
    @State private var showingSettings = false
    @State private var showingSaveURL = false
    @State private var showingAgent = false

    var body: some Scene {
        WindowGroup {
            ReaderView(
                library: library,
                preferences: preferences,
                player: player,
                agent: agent,
                showingSettings: $showingSettings,
                showingSaveURL: $showingSaveURL,
                showingAgent: $showingAgent
            )
            .onOpenURL { url in Task { await library.handleOpenURL(url) } }
            .task {
                player.attach(library: library)
                agent.attach(library: library)
            }
        }
        .commands {
            CommandGroup(replacing: .appSettings) {
                Button("Settings…") { showingSettings = true }
                    .keyboardShortcut(",", modifiers: .command)
            }
            CommandGroup(after: .newItem) {
                Button("Save Web Link…") { showingSaveURL = true }
                    .keyboardShortcut("l", modifiers: .command)
                    .disabled(!library.connected || !library.canChange)
                Button("Refresh") {
                    Task {
                        await library.read(library.collection, sourceId: library.selectedSourceId, query: library.activeQuery)
                        await library.syncChanges()
                    }
                }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(!library.connected || library.busy)
            }
            CommandMenu("Library") {
                Button("Ask Agent…") { showingAgent = true }
                    .keyboardShortcut("j", modifiers: .command)
                    .disabled(!library.connected)
                if player.hasActiveEpisode {
                    Button(player.isPlaying ? "Pause Podcast" : "Play Podcast") {
                        player.togglePlayPause()
                    }
                    .keyboardShortcut("p", modifiers: [.command, .shift])
                    Divider()
                }
                Button("Today") { Task { await library.read(.today) } }
                    .keyboardShortcut("1", modifiers: .command)
                    .disabled(!library.connected)
                Button("Websites") { Task { await library.read(.rss) } }
                    .keyboardShortcut("2", modifiers: .command)
                    .disabled(!library.connected)
                Button("YouTube") { Task { await library.read(.youtube) } }
                    .keyboardShortcut("3", modifiers: .command)
                    .disabled(!library.connected)
                Button("Podcasts") { Task { await library.read(.podcast) } }
                    .keyboardShortcut("4", modifiers: .command)
                    .disabled(!library.connected)
                Button("Saved") { Task { await library.read(.saved) } }
                    .keyboardShortcut("5", modifiers: .command)
                    .disabled(!library.connected)
                Button("Up Next") { Task { await library.read(.upNext) } }
                    .keyboardShortcut("6", modifiers: .command)
                    .disabled(!library.connected)
                Divider()
                Button(preferences.unreadOnly ? "Show All Items" : "Show Unread Only") {
                    preferences.unreadOnly.toggle()
                }
                .keyboardShortcut("u", modifiers: [.command, .shift])
                .disabled(!library.connected)
            }
        }
    }
}
