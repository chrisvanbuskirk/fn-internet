import Foundation
#if !targetEnvironment(macCatalyst)
import MarketplaceKit
#endif
import Testing
@testable import FnInternet

struct AppBuildInfoTests {
    @Test func versionAndBuildComeFromTheInstalledApp() throws {
        let info = AppBuildInfo()
        let version = try #require(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
        let build = try #require(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
        #expect(info.version == version)
        #expect(info.build == build)
        #expect(info.bundleID == Bundle.main.bundleIdentifier)
    }

    #if !targetEnvironment(macCatalyst)
    @Test func installSourceUsesTheDistributorReportedByIOS() {
        #expect(AppBuildInfo.sourceName(for: .testFlight) == "TestFlight")
        #expect(AppBuildInfo.sourceName(for: .appStore) == "App Store")
        #expect(AppBuildInfo.sourceName(for: .marketplace("com.example.market")) == "Alternative app marketplace")
        #expect(AppBuildInfo.sourceName(for: .web) == "Developer website")
        #expect(AppBuildInfo.sourceName(for: .other) == "Other")
        #expect(AppBuildInfo.sourceName(for: nil) == "Unavailable")
    }
    #endif
}
