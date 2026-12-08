import Foundation
#if !targetEnvironment(macCatalyst)
import MarketplaceKit
#endif

struct AppBuildInfo {
    let version: String
    let build: String
    let bundleID: String

    init(bundle: Bundle = .main) {
        version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "Unavailable"
        build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "Unavailable"
        bundleID = bundle.bundleIdentifier ?? "Unavailable"
    }

    #if DEBUG
    static let configuration = "Debug"
    #else
    static let configuration = "Release"
    #endif

    static func installationSource() async -> String {
        #if targetEnvironment(macCatalyst)
        "Mac Catalyst"
        #elseif targetEnvironment(simulator)
        "Simulator"
        #else
        sourceName(for: try? await AppDistributor.current)
        #endif
    }

    #if !targetEnvironment(macCatalyst)
    static func sourceName(for distributor: AppDistributor?) -> String {
        guard let distributor else { return "Unavailable" }
        return switch distributor {
        case .testFlight: "TestFlight"
        case .appStore: "App Store"
        case .marketplace: "Alternative app marketplace"
        case .web: "Developer website"
        case .other: "Other"
        @unknown default: "Unknown"
        }
    }
    #endif
}
