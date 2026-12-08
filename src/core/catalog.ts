/** A starting directory of public feeds. Nothing here is collected until someone adds it. */
export interface CatalogEntry {
  id: string;
  section: string;
  connectorId: 'rss' | 'podcast' | 'youtube';
  name: string;
  description: string;
  config: Record<string, string>;
  /** Publisher artwork, loaded through the bounded image proxy. Clients fall back without it. */
  iconUrl?: string;
}

export const CATALOG_SECTIONS: { id: string; title: string }[] = [
  { id: 'news', title: 'News' },
  { id: 'technology', title: 'Technology' },
  { id: 'science', title: 'Science' },
  { id: 'business', title: 'Business' },
  { id: 'culture', title: 'Culture' },
  { id: 'podcasts', title: 'Podcasts' },
  { id: 'youtube', title: 'YouTube' },
];

export const CATALOG: CatalogEntry[] = [
  { id: "the-new-york-times", section: "news", connectorId: "rss", name: "The New York Times", description: "Top stories from the Times", config: { url: "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml" } },
  { id: "bbc-news", section: "news", connectorId: "rss", name: "BBC News", description: "World and UK news", config: { url: "https://feeds.bbci.co.uk/news/rss.xml" }, iconUrl: "https://static.files.bbci.co.uk/bbcdotcom/web/20261027-121803-88dfe2b2c8-web-3.26.0-4/apple-touch-icon.png" },
  { id: "npr", section: "news", connectorId: "rss", name: "NPR", description: "News from National Public Radio", config: { url: "https://feeds.npr.org/1001/rss.xml" }, iconUrl: "https://media.npr.org/chrome/favicon/favicon-180x180.png" },
  { id: "the-guardian", section: "news", connectorId: "rss", name: "The Guardian", description: "International news and opinion", config: { url: "https://www.theguardian.com/international/rss" }, iconUrl: "https://assets.guim.co.uk/static/frontend/icons/homescreen/apple-touch-icon-512.png" },
  { id: "al-jazeera", section: "news", connectorId: "rss", name: "Al Jazeera", description: "World news", config: { url: "https://www.aljazeera.com/xml/rss/all.xml" }, iconUrl: "https://www.aljazeera.com/apple-touch-icon.png" },
  { id: "the-atlantic", section: "news", connectorId: "rss", name: "The Atlantic", description: "Reporting and long reads", config: { url: "https://www.theatlantic.com/feed/all/" } },
  { id: "axios", section: "news", connectorId: "rss", name: "Axios", description: "Short takes on the news", config: { url: "https://api.axios.com/feed/" }, iconUrl: "https://www.axios.com/apple-touch-icon.png" },
  { id: "the-verge", section: "technology", connectorId: "rss", name: "The Verge", description: "Technology and culture", config: { url: "https://www.theverge.com/rss/index.xml" }, iconUrl: "https://www.theverge.com/static-assets/icons/apple-touch-icon.png" },
  { id: "ars-technica", section: "technology", connectorId: "rss", name: "Ars Technica", description: "In-depth technology news", config: { url: "https://feeds.arstechnica.com/arstechnica/index" }, iconUrl: "https://cdn.arstechnica.net/wp-content/uploads/2016/10/cropped-ars-logo-512_480-300x300.png" },
  { id: "hacker-news", section: "technology", connectorId: "rss", name: "Hacker News", description: "Links from the front page", config: { url: "https://news.ycombinator.com/rss" }, iconUrl: "https://news.ycombinator.com/apple-touch-icon.png" },
  { id: "techcrunch", section: "technology", connectorId: "rss", name: "TechCrunch", description: "Startups and the tech industry", config: { url: "https://techcrunch.com/feed/" }, iconUrl: "https://techcrunch.com/wp-content/uploads/2015/02/cropped-cropped-favicon-gradient.png?w=180" },
  { id: "wired", section: "technology", connectorId: "rss", name: "Wired", description: "Technology, science, and culture", config: { url: "https://www.wired.com/feed/rss" }, iconUrl: "https://www.wired.com/apple-touch-icon.png" },
  { id: "daring-fireball", section: "technology", connectorId: "rss", name: "Daring Fireball", description: "John Gruber on Apple and technology", config: { url: "https://daringfireball.net/feeds/main" }, iconUrl: "https://daringfireball.net/graphics/apple-touch-icon.png" },
  { id: "stratechery", section: "technology", connectorId: "rss", name: "Stratechery", description: "Ben Thompson on technology strategy", config: { url: "https://stratechery.com/feed/" }, iconUrl: "https://i0.wp.com/stratechery.com/wp-content/uploads/2018/03/cropped-android-chrome-512x512-1.png?fit=180%2C180&" },
  { id: "mit-technology-review", section: "technology", connectorId: "rss", name: "MIT Technology Review", description: "Emerging technology", config: { url: "https://www.technologyreview.com/feed/" } },
  { id: "nature", section: "science", connectorId: "rss", name: "Nature", description: "Research and science news", config: { url: "https://www.nature.com/nature.rss" } },
  { id: "quanta-magazine", section: "science", connectorId: "rss", name: "Quanta Magazine", description: "Math, physics, biology, and computer science", config: { url: "https://www.quantamagazine.org/feed/" }, iconUrl: "https://www.quantamagazine.org/wp-content/themes/quanta2024/frontend/images/apple-touch-icon.png" },
  { id: "scientific-american", section: "science", connectorId: "rss", name: "Scientific American", description: "Science news and explainers", config: { url: "https://www.scientificamerican.com/platform/syndication/rss/" } },
  { id: "financial-times", section: "business", connectorId: "rss", name: "Financial Times", description: "Business and global economy", config: { url: "https://www.ft.com/rss/home" } },
  { id: "the-economist", section: "business", connectorId: "rss", name: "The Economist", description: "Latest from The Economist", config: { url: "https://www.economist.com/latest/rss.xml" } },
  { id: "bloomberg", section: "business", connectorId: "rss", name: "Bloomberg", description: "Markets news", config: { url: "https://feeds.bloomberg.com/markets/news.rss" }, iconUrl: "https://www.bloomberg.com/apple-touch-icon.png" },
  { id: "the-new-yorker", section: "culture", connectorId: "rss", name: "The New Yorker", description: "Essays, reporting, and culture", config: { url: "https://www.newyorker.com/feed/everything" }, iconUrl: "https://www.newyorker.com/apple-touch-icon.png" },
  { id: "pitchfork", section: "culture", connectorId: "rss", name: "Pitchfork", description: "Music news", config: { url: "https://pitchfork.com/rss/news/" }, iconUrl: "https://pitchfork.com/apple-touch-icon.png" },
  { id: "eater", section: "culture", connectorId: "rss", name: "Eater", description: "Food and restaurants", config: { url: "https://www.eater.com/rss/index.xml" }, iconUrl: "https://www.eater.com/static-assets/icons/apple-touch-icon.png" },
  { id: "kottke", section: "culture", connectorId: "rss", name: "Kottke", description: "Jason Kottke’s long-running blog", config: { url: "https://feeds.kottke.org/main" }, iconUrl: "https://kottke.org/images/2024/icons/256x256.png" },
  { id: "espn", section: "culture", connectorId: "rss", name: "ESPN", description: "Top sports news", config: { url: "https://www.espn.com/espn/rss/news" }, iconUrl: "https://a.espncdn.com/wireless/mw5/r1/images/bookmark-icons-v2/espn-icon-180x180.png" },
  { id: "this-american-life", section: "podcasts", connectorId: "podcast", name: "This American Life", description: "Weekly stories on one theme", config: { url: "https://www.thisamericanlife.org/podcast/rss.xml" }, iconUrl: "https://www.thisamericanlife.org/sites/all/themes/thislife/img/tal-logo-3000x3000.png" },
  { id: "radiolab", section: "podcasts", connectorId: "podcast", name: "Radiolab", description: "Investigations of science and ideas", config: { url: "https://feeds.simplecast.com/EmVW7VGp" }, iconUrl: "https://image.simplecastcdn.com/images/2c9187d6-9dff-4257-bc55-469cf13afd48/60a2cfed-b8ca-460b-abb8-8ab0afb3fa8c/3000x3000/radiolab-showsquare-3000x3000.jpg?aid=rss_feed" },
  { id: "99-invisible", section: "podcasts", connectorId: "podcast", name: "99% Invisible", description: "Design and architecture", config: { url: "https://feeds.simplecast.com/BqbsxVfO" }, iconUrl: "https://image.simplecastcdn.com/images/8436e3c1-2479-4466-ac48-fa58259960bb/a6d5b177-ab5d-430d-b3f2-b393a09d8101/3000x3000/sxm-cover-99percentinvisible-r2025-3000x3000-final.jpg?aid=rss_feed" },
  { id: "planet-money", section: "podcasts", connectorId: "podcast", name: "Planet Money", description: "The economy, explained", config: { url: "https://feeds.npr.org/510289/podcast.xml" }, iconUrl: "https://media.npr.org/assets/img/2022/10/24/pm_new_tile_2022_sq-e543deddd0a46a98be481b46e6a72efa6b52236f.jpg?s=1400&c=66&f=jpg" },
  { id: "hard-fork", section: "podcasts", connectorId: "podcast", name: "Hard Fork", description: "The week in technology", config: { url: "https://feeds.simplecast.com/l2i9YnTd" }, iconUrl: "https://image.simplecastcdn.com/images/4105a47a-42e5-4ccc-887a-832af7989986/23965394-f5e4-4fdb-b150-639f4910353e/3000x3000/nyt-hf-album-art-3000-2.jpg?aid=rss_feed" },
  { id: "up-first", section: "podcasts", connectorId: "podcast", name: "Up First", description: "The news in ten minutes", config: { url: "https://feeds.npr.org/510318/podcast.xml" } },
  { id: "fresh-air", section: "podcasts", connectorId: "podcast", name: "Fresh Air", description: "Interviews from NPR", config: { url: "https://feeds.npr.org/381444908/podcast.xml" }, iconUrl: "https://media.npr.org/assets/img/2022/09/23/fresh-air_tile_npr-network-01_sq-9b42f217746df08ce5a26c500024dd979ff94178.jpg?s=1400&c=66&f=jpg" },
  { id: "lex-fridman-podcast", section: "podcasts", connectorId: "podcast", name: "Lex Fridman Podcast", description: "Long conversations", config: { url: "https://lexfridman.com/feed/podcast/" }, iconUrl: "https://lexfridman.com/wordpress/wp-content/uploads/powerpress/lex_fridman_podcast_cover_3000.jpg" },
  { id: "veritasium", section: "youtube", connectorId: "youtube", name: "Veritasium", description: "Science and engineering", config: { channelId: "UCHnyfMqiRRG1u-2MsSQLbXA" }, iconUrl: "https://yt3.googleusercontent.com/7vCbvtCqtjQ3YLgsJt7Y952MQV1sBvhllSCSxHP8_sVZdcPCBrITfhkN2RdyCuwPnsByq-1GoA=s900-c-k-c0x00ffffff-no-rj" },
  { id: "kurzgesagt", section: "youtube", connectorId: "youtube", name: "Kurzgesagt", description: "Animated science explainers", config: { channelId: "UCsXVk37bltHxD1rDPwtNM8Q" }, iconUrl: "https://yt3.googleusercontent.com/ytc/AIdro_n1Ribd7LwdP_qKtqWL3ZDfIgv9M1d6g78VwpHGXVR2Ir4=s900-c-k-c0x00ffffff-no-rj" },
  { id: "marques-brownlee", section: "youtube", connectorId: "youtube", name: "Marques Brownlee", description: "Technology reviews", config: { channelId: "UCBJycsmduvYEL83R_U4JriQ" }, iconUrl: "https://yt3.googleusercontent.com/qu4TmIaYUlS41-dJ9gZ7DUR3nilvmB5_11i6OKSdvNnBNiyOusZP1bMN6ICnuxtjFBb6ioKgRQ=s900-c-k-c0x00ffffff-no-rj" },
  { id: "vox", section: "youtube", connectorId: "youtube", name: "Vox", description: "Explainers on news and culture", config: { channelId: "UCLXo7UDZvByw2ixzpQCufnA" }, iconUrl: "https://yt3.googleusercontent.com/iak9xjDjDoQHn9UNWSvkobPuxAzK1ApefjPH7HGObwo71AbaiEqdafMjmUJCgOoBFWNKPS2t2eI=s900-c-k-c0x00ffffff-no-rj" },
  { id: "3blue1brown", section: "youtube", connectorId: "youtube", name: "3Blue1Brown", description: "Visual math", config: { channelId: "UCYO_jab_esuFRV4b17AJtAw" }, iconUrl: "https://yt3.googleusercontent.com/ytc/AIdro_nFzZFPLxPZRHcE3SSwzdrbuWqfoWYwLAu0_2iO6blQYAU=s900-c-k-c0x00ffffff-no-rj" },
  { id: "fireship", section: "youtube", connectorId: "youtube", name: "Fireship", description: "Fast software news", config: { channelId: "UCsBjURrPoezykLs9EqgamOA" }, iconUrl: "https://yt3.googleusercontent.com/3fPNbkf_xPyCleq77ZhcxyeorY97NtMHVNUbaAON_RBDH9ydL4hJkjxC8x_4mpuopkB8oI7Ct6Y=s900-c-k-c0x00ffffff-no-rj" },
  { id: "computerphile", section: "youtube", connectorId: "youtube", name: "Computerphile", description: "Computer science", config: { channelId: "UC9-y-6csu5WGm29I7JiwpnA" }, iconUrl: "https://yt3.googleusercontent.com/ebHMyRfch3u2UTZN1WQJDp9J5U7o38T_WnGkd2QhAIQwBgvozdaOCOnfDMtngtoHWutJvLl4i0c=s900-c-k-c0x00ffffff-no-rj" },
  { id: "tom-scott", section: "youtube", connectorId: "youtube", name: "Tom Scott", description: "Places and ideas", config: { channelId: "UCBa659QWEk1AI4Tg--mrJ2A" }, iconUrl: "https://yt3.googleusercontent.com/WxHs0Jf1Jp_4ZU84wxnRL0owNHkzaLUEiD-GIfgCrVjZ0JhgriPTdPfGrkf-U7zwIs5zQl9ccg=s900-c-k-c0x00ffffff-no-rj" },
  { id: "smartereveryday", section: "youtube", connectorId: "youtube", name: "SmarterEveryDay", description: "Science, curiously", config: { channelId: "UC6107grRI4m0o2-emgoDnAA" }, iconUrl: "https://yt3.googleusercontent.com/ytc/AIdro_l59Ewmp0DHZBRWbY9dVqjd2_mWwvrn8ad0bJfmdbMRYcA=s900-c-k-c0x00ffffff-no-rj" },
  { id: "mark-rober", section: "youtube", connectorId: "youtube", name: "Mark Rober", description: "Engineering projects", config: { channelId: "UCY1kMZp36IQSyNx_9h4mpCg" }, iconUrl: "https://yt3.googleusercontent.com/ytc/AIdro_ksXY2REjZ6gYKSgnWT5jC_zT9mX900vyFtVinR8KbHww=s900-c-k-c0x00ffffff-no-rj" },
  { id: "ted", section: "youtube", connectorId: "youtube", name: "TED", description: "Talks", config: { channelId: "UCAuUUnT6oDeKwE6v1NGQxug" }, iconUrl: "https://yt3.googleusercontent.com/ytc/AIdro_koIFcCOrvh0KThLNOiazAIDu6hcs8bjkGNwe1f6A_OYm8=s900-c-k-c0x00ffffff-no-rj" },
  { id: "nilered", section: "youtube", connectorId: "youtube", name: "NileRed", description: "Chemistry experiments", config: { channelId: "UCFhXFikryT4aFcLkLw2LBLA" }, iconUrl: "https://yt3.googleusercontent.com/Dv2Ma7-KpJt-SXQXv7fIEA7qkRNGEDvGPH0e33nEkgy35fI0fz48EAd-U7x3C2rPl4K-TX11=s900-c-k-c0x00ffffff-no-rj" },
];

/** Apple's podcast genres, from its genre listing on November 3, 2026. Kept here because that listing is 155 KB, and showing them should ask no one. */
export const PODCAST_GENRES = {
  Arts: '1301', Business: '1321', Comedy: '1303', Education: '1304', Fiction: '1483', Government: '1511', 'Health & Fitness': '1512',
  History: '1487', 'Kids & Family': '1305', Leisure: '1502', Music: '1310', News: '1489', 'Religion & Spirituality': '1314', Science: '1533',
  'Society & Culture': '1324', Sports: '1545', 'TV & Film': '1309', Technology: '1318', 'True Crime': '1488',
} as const;
