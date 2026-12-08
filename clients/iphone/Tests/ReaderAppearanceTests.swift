import SwiftUI
import XCTest
@testable import FnInternet

@MainActor
final class ReaderAppearanceTests: XCTestCase {
    func testReaderInLightAndDarkAtTwoPhoneSizes() async throws {
        let store = MemoryStore()
        store.stored = try grant("fixture-access", "fixture-refresh")
        let http = FixtureHTTP([response(200, """
        {"items":[
          {"id":"1","sourceName":"Field Notes","title":"Counting the shorebirds at low tide","summary":"A weekly census follows the birds along the eastern shore."},
          {"id":"2","sourceName":"The Listening Room","title":"How the strings are made","summary":"A conversation with the instrument makers."},
          {"id":"3","sourceName":"Night Sky Journal","title":"Finding Saturn this week"}
        ]}
        """)])
        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()
        XCTAssertEqual(library.items.count, 3)
        try await capture("Reader") { ReaderView(library: library) }
    }

    func testAnArticleWithItsTextInLightAndDarkAtTwoPhoneSizes() async throws {
        let store = MemoryStore()
        store.stored = try grant("fixture-access", "fixture-refresh", scope: "library.read library.write")
        let text = response(200, """
        {"itemId":"1","origin":"feed","whole":false,"truncated":true,"keptAt":"2026-11-28T10:00:00.000Z","text":"The count begins an hour before low water, when the flats are widest and the birds are spread thin along the edge of the tide.\\nNothing here is markup: <b>bold</b>, **stars**, and [a link](https://example.org) are only the words a stranger wrote.\\nBy the time the tide turns the tally is done, and the notebook goes back in the coat."}
        """)
        let http = FixtureHTTP([response(200, """
        {"items":[{"id":"1","sourceName":"Field Notes","title":"Counting the shorebirds at low tide","author":"A synthetic author","summary":"A weekly census follows the birds along the eastern shore.","url":"https://example.org/shorebirds","read":false,"saved":true,"hasText":true,"textTruncated":true}]}
        """), response(200, #"{"name":"fn-internet","apiVersion":"v1","tailscaleOrigin":"https://studio.example.ts.net:8444","capabilities":["sign-in","item-text","item-text.whole"]}"#), text, text, text, text])
        let library = LibraryModel(api: .init(http: http), store: store)
        await library.restore()
        let item = try XCTUnwrap(library.items.first)
        // Each of the four drawings opens the article once. It's drawn once its text has been asked for, however long
        // that takes, so the count doesn't depend on how fast this Mac is.
        try await capture("Article", until: { drawn in
            await http.requests.filter { $0.url?.path == "/api/v1/items/1/text" }.count > drawn
        }) { NavigationStack { ItemView(library: library, item: item) } }
        let sent = await http.requests
        XCTAssertEqual(sent.filter { $0.url?.path == "/api/v1/items/1/text" }.count, 4)
        XCTAssertEqual(sent.filter { $0.httpMethod != "GET" }.count, 0)
    }

    /// Draws a view in light and dark at a small and a large phone, and keeps each picture with the test's results.
    /// `until` is asked with how many have been drawn, and each drawing waits for it, up to ten seconds.
    private func capture(_ name: String, until ready: (Int) async -> Bool = { _ in true }, @ViewBuilder _ content: () -> some View) async throws {
        var drawn = 0
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let container = UIViewController()
        window.rootViewController = container
        window.isHidden = false
        defer { window.isHidden = true }
        for (width, height) in [(375,667), (430,932)] {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let view = UIHostingController(rootView: content().preferredColorScheme(style == .dark ? .dark : .light))
                view.overrideUserInterfaceStyle = style
                container.addChild(view)
                container.view.addSubview(view.view)
                view.view.frame = CGRect(x: 0, y: 0, width: width, height: height)
                view.didMove(toParent: container)
                view.view.layoutIfNeeded()
                let deadline = Date().addingTimeInterval(10)
                while !(await ready(drawn)) {
                    guard Date() < deadline else { return XCTFail("\(name) wasn't ready to draw") }
                    try await Task.sleep(for: .milliseconds(20))
                }
                drawn += 1
                // Only the picture depends on this: time for what arrived to be laid out.
                try await Task.sleep(for: .milliseconds(400))
                let image = UIGraphicsImageRenderer(size: view.view.bounds.size).image { _ in
                    XCTAssertTrue(view.view.drawHierarchy(in: view.view.bounds, afterScreenUpdates: true))
                }
                let attachment = XCTAttachment(image: image)
                attachment.name = "\(name)-\(width)-\(style == .dark ? "dark" : "light")"
                attachment.lifetime = .keepAlways
                add(attachment)
                view.willMove(toParent: nil)
                view.view.removeFromSuperview()
                view.removeFromParent()
            }
        }
    }
}
