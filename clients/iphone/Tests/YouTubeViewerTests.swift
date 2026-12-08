import Foundation
import Testing
@testable import FnInternet

struct YouTubeViewerTests {
    @Test func parsesAllStandardYouTubeURLFormatsAndRejectsSpoofs() throws {
        let watch = try #require(YouTubeVideo(urlString: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s"))
        #expect(watch.id == "dQw4w9WgXcQ" && !watch.isShort)
        #expect(watch.embedURL(startSeconds: 90).absoluteString.contains("youtube-nocookie.com/embed/dQw4w9WgXcQ"))
        #expect(watch.embedURL(startSeconds: 90).absoluteString.contains("start=90"))

        let shortLink = try #require(YouTubeVideo(urlString: "https://youtu.be/AbCdEfGhI_-"))
        #expect(shortLink.id == "AbCdEfGhI_-" && !shortLink.isShort)

        let shorts = try #require(YouTubeVideo(urlString: "https://www.youtube.com/shorts/12345678901"))
        #expect(shorts.id == "12345678901" && shorts.isShort)
        #expect(shorts.watchURL.absoluteString == "https://www.youtube.com/shorts/12345678901")

        let live = try #require(YouTubeVideo(urlString: "https://m.youtube.com/live/abcdefghijk"))
        #expect(live.id == "abcdefghijk" && !live.isShort)

        let embed = try #require(YouTubeVideo(urlString: "https://www.youtube-nocookie.com/embed/ZYXWVUTSRQP"))
        #expect(embed.id == "ZYXWVUTSRQP")

        for invalid in [
            "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
            "https://example.org/watch?v=dQw4w9WgXcQ",
            "https://www.youtube.com/watch?v=tooshort",
            "https://www.youtube.com/watch?v=waytoolongvideoid",
            "https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ",
            "javascript:alert(1)"
        ] {
            #expect(YouTubeVideo(urlString: invalid) == nil)
        }
    }

    @Test func extractsSortedUniqueChaptersFromVideoDescription() {
        let description = """
        Thanks for watching!
        0:00 Intro
        - 2:15 - Architecture overview
        1:05:30 Live Q&A
        2:15 Duplicate timestamp ignored
        Not a chapter 99:99 bad seconds
        """
        let chapters = YouTubeVideo.extractChapters(from: description)
        #expect(chapters.map(\.seconds) == [0, 135, 3930])
        #expect(chapters.map(\.title) == ["Intro", "Architecture overview", "Live Q&A"])
    }
}
