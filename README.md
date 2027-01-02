<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="">

<h1>fn internet</h1>

<p><strong>A functional internet.</strong></p>

<p>
The websites, podcasts, YouTube channels, and people you choose,<br>
in one private app on your own computer, with your own AI agent beside them.
</p>

<p>
  <a href="https://github.com/chrisvanbuskirk/fn-internet/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/chrisvanbuskirk/fn-internet?include_prereleases&sort=semver&display_name=tag&label=release&style=flat-square&color=2563eb"></a>
  <a href="#install"><img alt="macOS, Windows, and Linux" src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-475569?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-475569?style=flat-square"></a>
</p>

<p>
  <a href="https://github.com/chrisvanbuskirk/fn-internet/releases/latest"><strong>Download</strong></a> ·
  <a href="https://fninter.net">Website</a> ·
  <a href="https://fninter.net/docs/">Guides</a> ·
  <a href="https://github.com/chrisvanbuskirk/fn-internet/releases">Release notes</a> ·
  <a href="https://github.com/chrisvanbuskirk/fn-internet/issues">Report a bug</a>
</p>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/websites-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/app/websites-light.webp">
  <img alt="fn internet with a website open: the sidebar of sections, a list of articles, and one article in a clean reader" src="docs/images/app/websites-light.webp" width="100%">
</picture>

</div>

> [!NOTE]
> **fn internet is in public beta.** The macOS app is the beta, and Windows and Linux builds are previews. Until 1.0, the HTTP API and MCP tools can still change. Bug reports are welcome in [Issues](https://github.com/chrisvanbuskirk/fn-internet/issues). Outside pull requests stay closed while one person maintains the project.

## Why fn internet

Reading one article or listening to one episode now means getting past pop-ups, trackers, sponsor reads, autoplay, and feeds built to keep you scrolling. fn internet brings only what you chose into one place that belongs to you.

| | |
| --- | --- |
| **Yours** | One library file on your own computer. No account to create, no service in the middle, and no tracking. |
| **Finite** | Today is a short selection that ends, with a plain reason for each pick. |
| **Private** | Your phone and iPad reach your library over your own Tailscale network, never the public internet. |
| **Agent optional** | Use the Claude Code, Codex, or Grok Build CLI you already have, a model server you run yourself, or no agent at all. |

## A look inside

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/today-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/today-light.webp">
        <img alt="Today: a short selection grouped by source, with one article open" src="docs/images/app/today-light.webp" width="100%">
      </picture>
      <h3>Today</h3>
      Up to 20 items from all your sections, each with the reason it was picked. Each refresh picks it again, so new items take the place of the ones you've read, and it never grows past 20, so you can finish and close the app.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/podcasts-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/podcasts-light.webp">
        <img alt="Podcasts: recent episodes, with one episode's download, Up Next, and transcript controls" src="docs/images/app/podcasts-light.webp" width="100%">
      </picture>
      <h3>Podcasts</h3>
      Offline downloads, transcripts made on your own computer, search across every word, shorter silences, sponsor skipping, clips, and Up Next.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/people-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/people-light.webp">
        <img alt="People: everyone followed in one list, newest first, with one account's posts open" src="docs/images/app/people-light.webp" width="100%">
      </picture>
      <h3>People</h3>
      X, Bluesky, and Mastodon in one list, newest first. Put favorites first, quiet anyone without unfollowing, and cap what X costs you each day.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/youtube-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/youtube-light.webp">
        <img alt="YouTube: new videos from subscribed channels, newest first, with one video open" src="docs/images/app/youtube-light.webp" width="100%">
      </picture>
      <h3>YouTube</h3>
      Only the channels you subscribe to, newest first, with chapters. No recommendations and nothing queued behind what you came to watch.
    </td>
  </tr>
</table>

## What it does

| | |
| --- | --- |
| **Reading** | A section for each kind of source: Websites, Podcasts, YouTube, and People, plus Saved and an Everything archive. Full articles for feeds that only send a summary, reading mode for web pages, folders, full-text search, Read Aloud, and keyboard shortcuts throughout. |
| **Adding sources** | A setup guide on first run, a directory you browse by category, Apple Podcasts search, any pasted link, OPML files, and Google Takeout for YouTube. |
| **Home** (macOS) | Today's selection as a page of its own, as a front page, a newspaper, cards, and more. Choose a theme, or ask the agent for a new look, with Undo. |
| **The agent** | Ask across articles, transcripts, notes, and posts, with citations, typed or spoken (your voice becomes text on your own computer). Ask what you can change, and the setting appears under the answer. Everyday edits you ask for happen at once with Undo, and anything that spends, sends, or removes waits for your Yes on a card. Notes, automations, and audio briefings too. |
| **Your devices** | One click shares the library on your tailnet. Each phone, iPad, or computer is approved on the host, and you choose what it may do. On a Mac or Windows, the server can keep running after you quit the app, so refreshes still run and your phone still reaches the library. |
| **Your data** | Weekly backups for a new library, Restore from the app, retention rules, OPML export, and saved keys encrypted with your system's credential store. |

The [guides](https://fninter.net/docs/) explain each part, starting with [Getting started](https://fninter.net/docs/overview) and [Using the desktop app](https://fninter.net/docs/desktop).

## Install

Download the newest build from **[Releases](https://github.com/chrisvanbuskirk/fn-internet/releases/latest)**, or from [fninter.net](https://fninter.net/#download).

| Platform | Status | Download | Good to know |
| --- | --- | --- | --- |
| **macOS** 12 or newer | Beta | `.dmg` for Apple silicon or Intel | Signed and notarized. Updates install from inside the app. |
| **Windows** 10 or 11, 64-bit | Preview | `.exe` installer | Not signed yet, so SmartScreen may ask you to confirm. |
| **Linux** x86_64 | Preview | `.AppImage`, `.deb`, `.rpm` | The AppImage takes in-app updates. Reinstall a `.deb` or `.rpm` to update. |

Every release includes `SHA256SUMS.txt`, and every update is checked against the app's signing key before it installs. You choose when with **Install and restart**.

### Build from source

You need Node.js 24 or newer, Rust, the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system, and CMake, which builds whisper.cpp into the app for voice input (`brew install cmake` on a Mac; on Debian or Ubuntu also `libclang-dev` and `libasound2-dev`).

```bash
git clone https://github.com/chrisvanbuskirk/fn-internet.git
cd fn-internet
npm ci
npm run desktop:dev
```

This opens the app with its own development library in `.data/dev`, so it never touches your real one. `npm run desktop:build` makes an installer for the system you're on.

<details>
<summary><strong>Optional tools</strong></summary>
<br>

- [Tailscale](https://tailscale.com/), to reach your library from your other devices
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), or Grok Build, installed and signed in by you, or an OpenAI-compatible model server you run yourself, such as LM Studio, Ollama, llama.cpp, vLLM, or MLX
- FFmpeg and whisper-cli, for podcast transcripts made on your computer
- Xcode, for the Apple client in [`clients/iphone/`](clients/iphone/)

</details>

## iPhone and iPad

An open-source SwiftUI client for **iPhone, iPad, and Mac Catalyst** lives in [`clients/iphone/`](clients/iphone/). Leave the app running on a Mac at home, and read, listen, and ask the agent from anywhere on your tailnet: offline reading, background audio with Lock Screen controls, transcripts, a Share Extension, and progress that syncs back.

To build it, open `clients/iphone/FnInternet.xcodeproj` in Xcode, choose your own signing team and bundle ID, and run the **FnInternet** scheme. [Phone & iPad (Tailscale)](https://fninter.net/docs/tailscale) walks through connecting it.

## Your data

Your library, `fn-internet.sqlite`, and its saved keys live in one folder outside the app:

| System | Library folder |
| --- | --- |
| **macOS** | `~/Library/Application Support/fn internet` |
| **Linux** | `${XDG_DATA_HOME:-~/.local/share}/fn-internet` |
| **Windows** | `%LOCALAPPDATA%\fn internet` |

- **Saved keys.** A new library encrypts API keys and sign-ins with a key held in Keychain, Credential Manager, or Secret Service. Nothing in the API or MCP server hands a saved key back.
- **Backups.** A new library is backed up every week and keeps the last seven copies. Change that, back up now, or copy each backup to a second folder in **Settings → Refresh & Storage**. A backup holds the whole library, chats and notes included, but not saved keys, sign-ins, or downloaded audio. It isn't encrypted, so keep it somewhere private.
- **Restore.** Choose **Restore…** beside any backup. Your current library is set aside first, so you can go back to it. If a library won't open, the start screen offers its newest backups.
- **One owner.** There are no user accounts. Every device you approve shares the same library, with the same read and saved state.

The [operations guide](docs/operations.html) covers restoring from the command line, moving to another computer, and recovery.

## For developers

Everything runs through one TypeScript core in `src/core/`. The desktop app, the HTTP API, the JSON CLI, and the MCP server are thin layers around it.

```mermaid
flowchart LR
  sources["Websites, podcasts,<br>YouTube, and People"] --> core["Shared core<br>src/core"]
  core <--> library[("Local SQLite library")]
  core <--> agent["Your agent CLI or<br>model server (optional)"]
  desktop["Desktop app"] <--> api["Local HTTP API"]
  devices["iPhone, iPad,<br>and other clients"] <-->|"Tailscale Serve"| api
  api <--> core
  tools["JSON CLI and<br>MCP server"] <--> core
```

<details>
<summary><strong>JSON CLI</strong></summary>
<br>

Run `npm run build` once. Every command prints JSON.

```bash
node dist/adapters/cli.js --help
node dist/adapters/cli.js sources add --connector rss --name "Example" --url https://example.com/feed.xml
node dist/adapters/cli.js sync
node dist/adapters/cli.js items list --unread true --limit 20
node dist/adapters/cli.js backup create
```

Choose a library with `--data-dir` or `FN_INTERNET_DATA_DIR`. Use the same folder for the app, the CLI, and the MCP server when they should share one.

</details>

<details>
<summary><strong>MCP server</strong></summary>
<br>

A local stdio server for reading, search, notes, sources, and chats. It opens no network port.

```json
{
  "mcpServers": {
    "fn-internet": {
      "command": "node",
      "args": ["/absolute/path/to/fn-internet/dist/adapters/mcp.js"],
      "env": { "FN_INTERNET_DATA_DIR": "/absolute/path/to/your/library" }
    }
  }
}
```

Start it with `node`, not `npm run`, because its output carries the protocol. Accounts, keys, schedules, card approvals, and paid X collection stay in the app and the local CLI. The [MCP guide](docs/mcp.html) lists every tool and what it refuses.

</details>

<details>
<summary><strong>HTTP API for other clients</strong></summary>
<br>

Native clients use the versioned `/api/v1` routes, described by the [OpenAPI contract](server-assets/openapi.json). Devices sign in with OAuth 2.0 and PKCE or a QR code, approved on the host, and keep up with `/changes`. `/api/v1` only grows: routes and fields aren't renamed or removed. See the [API guide](docs/api.html).

```bash
npm run api:check      # every read in the contract, against a running server
npm run api:compat     # breaking changes against the frozen v1 baseline
npm run conformance -- --serve
```

</details>

<details>
<summary><strong>Demo library, checks, and a headless server</strong></summary>
<br>

Work on the interface in a browser with a synthetic library and a scripted agent, with no real feeds or accounts:

```bash
npm run demo      # synthetic server on http://127.0.0.1:4399
npm run ui:dev    # the interface, in a second terminal
```

Run the checks. Tests use synthetic fixtures and temporary libraries, with no network or model calls:

```bash
npm run check
npm run ui:build && npm run sidecar
cargo test --manifest-path src-tauri/Cargo.toml
```

A home server can run the API and the refresh schedule without a window. Share it with Tailscale Serve, never Funnel, and never run it beside the app on the same library:

```bash
npm run build
npm start -- --port 4317 --refresh-hours 7,12,19 --tailscale-origin https://your-host.your-tailnet.ts.net:8444
tailscale serve --bg --https=8444 http://127.0.0.1:4317
```

The [operations guide](docs/operations.html) covers the macOS login jobs, logs, and recovery.

</details>

<details>
<summary><strong>Repository layout</strong></summary>
<br>

| Path | What's there |
| --- | --- |
| `src/core/` | The service, SQLite schema and store, ranking, schedules, retention, backups, the agent's runtimes and tool policy, credentials, and device sign-in |
| `src/connectors/` | Fetching and normalizing each kind of source, and the isolated feed reader |
| `src/adapters/` | The HTTP server, JSON CLI, and stdio MCP server |
| `ui/` | The desktop interface, in React and TypeScript, using only the local HTTP API |
| `src-tauri/` | The Rust shell: server lifecycle, tray, Tailscale Serve, signed updates, the page pane, and Home's frame |
| `clients/iphone/` | The SwiftUI client for iPhone, iPad, and Mac Catalyst |
| `server-assets/` | The [OpenAPI contract](server-assets/openapi.json) and policy pages |
| `docs/` | The guides, as self-contained HTML |
| `website/` | The site at [fninter.net](https://fninter.net), which publishes the user guides |
| `scripts/` | Packaging, the demo server, contract checks, Mac signing, and the LaunchAgent installer |
| `test/` | Regression, schema upgrade, API contract, guide, and security tests |

</details>

Coding agents start with [AGENTS.md](AGENTS.md). Work goes on a short branch from `develop` with a pull request into `develop`, and a release is promoted from `develop` to `main`.

## Documentation

The user guides are at **[fninter.net/docs](https://fninter.net/docs/)**: getting started, the desktop app, read aloud, phones and iPads, and connecting X, YouTube, Bluesky, Mastodon, and an agent.

The developer guides, plans, and records stay in this repository and work offline. GitHub shows `.html` files as source, so open [`docs/index.html`](docs/index.html) in a browser (`open docs/index.html` on a Mac). Start with [Architecture](docs/architecture.html), the [System map](docs/system-map.html), the [API](docs/api.html), and [Prompt injection](docs/prompt-injection.html).

## Third-party services and responsibility

fn internet is independent open-source software. It is **not affiliated with, endorsed by, or sponsored by** Anthropic, OpenAI, xAI, X, Bluesky, Mastodon, Google or YouTube, Tailscale, Brave, Firecrawl, Perplexity, ElevenLabs, or any site or publisher you connect.

<details>
<summary><strong>Read before connecting accounts or an agent</strong></summary>
<br>

- **Your own agent, model server, and keys.** fn internet doesn't bundle, modify, proxy, or resell any model or agent. It runs the unmodified Claude Code, Codex, or Grok Build CLI you installed and signed in to, or talks to the model server you set up. You are responsible for each provider's terms, plan limits (some providers want an API key rather than a subscription for unattended runs), rate limits, and charges.
- **Connected accounts and APIs.** X, Bluesky, Mastodon, YouTube, and search and speech services are reached from your computer with your own credentials. You are responsible for your schedules, spending limits, what you let the agent do with an account, what it posts, and each service's terms.
- **Untrusted content.** Feeds, articles, transcripts, and posts come from other people and are treated as untrusted. Tool limits, per-section sharing, confirmation cards, and Home's locked frame reduce the risk of prompt injection and model mistakes, but nothing removes it. Read a card before you approve it.
- **As is.** Under the [MIT License](LICENSE), the software comes without warranty. The authors aren't responsible for account restrictions or suspensions, third-party charges, data loss, or other damage from using it or the services it connects to. Keep backups, and set spending limits with your providers.

</details>

## License

[MIT](LICENSE) © 2026 Chris Van Buskirk. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists third-party terms, including `@anthropic-ai/claude-agent-sdk`, which is governed by Anthropic's Legal Agreements rather than MIT.
