import Foundation
import Observation
import SwiftUI

enum ReaderTextSize: String, CaseIterable, Identifiable {
    case small, medium, large, extraLarge
    var id: Self { self }
    var label: String {
        switch self {
        case .small: "Small"
        case .medium: "Medium"
        case .large: "Large"
        case .extraLarge: "Extra Large"
        }
    }
    var pointSize: CGFloat {
        switch self {
        case .small: 15
        case .medium: 17
        case .large: 19
        case .extraLarge: 22
        }
    }
    var lineSpacing: CGFloat {
        switch self {
        case .small: 4
        case .medium: 6
        case .large: 7
        case .extraLarge: 8
        }
    }
}

enum ReaderFontStyle: String, CaseIterable, Identifiable {
    case system, serif
    var id: Self { self }
    var label: String {
        switch self {
        case .system: "System"
        case .serif: "Serif"
        }
    }
    var design: Font.Design {
        switch self {
        case .system: .default
        case .serif: .serif
        }
    }
}

enum YouTubePlaybackMode: String, CaseIterable, Identifiable {
    case inline, safari, youtubeApp
    var id: Self { self }
    var label: String {
        switch self {
        case .inline: "Inline player"
        case .safari: "In-app Safari (signed in)"
        case .youtubeApp: "YouTube app"
        }
    }
}

@MainActor @Observable
final class AppPreferences {
    private let defaults: UserDefaults

    var textSize: ReaderTextSize {
        didSet { defaults.set(textSize.rawValue, forKey: Keys.textSize) }
    }
    var fontStyle: ReaderFontStyle {
        didSet { defaults.set(fontStyle.rawValue, forKey: Keys.fontStyle) }
    }
    var unreadOnly: Bool {
        didSet { defaults.set(unreadOnly, forKey: Keys.unreadOnly) }
    }
    var autoMarkVideoWatched: Bool {
        didSet { defaults.set(autoMarkVideoWatched, forKey: Keys.autoMarkVideoWatched) }
    }
    var youtubePlayback: YouTubePlaybackMode {
        didSet { defaults.set(youtubePlayback.rawValue, forKey: Keys.youtubePlayback) }
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        textSize = defaults.string(forKey: Keys.textSize).flatMap(ReaderTextSize.init(rawValue:)) ?? .medium
        fontStyle = defaults.string(forKey: Keys.fontStyle).flatMap(ReaderFontStyle.init(rawValue:)) ?? .system
        unreadOnly = defaults.bool(forKey: Keys.unreadOnly)
        if defaults.object(forKey: Keys.autoMarkVideoWatched) == nil {
            autoMarkVideoWatched = true
        } else {
            autoMarkVideoWatched = defaults.bool(forKey: Keys.autoMarkVideoWatched)
        }
        youtubePlayback = defaults.string(forKey: Keys.youtubePlayback).flatMap(YouTubePlaybackMode.init(rawValue:)) ?? .youtubeApp
    }

    var bodyFont: Font { .system(size: textSize.pointSize, design: fontStyle.design) }

    private enum Keys {
        static let textSize = "fninternet.reader.textSize"
        static let fontStyle = "fninternet.reader.fontStyle"
        static let unreadOnly = "fninternet.reader.unreadOnly"
        static let autoMarkVideoWatched = "fninternet.youtube.autoMarkWatched"
        static let youtubePlayback = "fninternet.youtube.playbackMode"
    }
}
