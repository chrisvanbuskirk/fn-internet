<div align="center">

<h1>fn internet</h1>

<h3>A functional internet.</h3>

<p>
One private desktop app for the websites, podcasts, YouTube channels, and people you choose,<br>
with your own AI agent working beside you.
</p>

<p>
  <a href="https://github.com/chrisvanbuskirk/fn-internet/releases"><img alt="Public Beta v0.4.0-beta.6" src="https://img.shields.io/badge/Public_Beta-v0.4.0--beta.6-2563eb?style=flat-square"></a>
  <a href="#install"><img alt="macOS: Beta" src="https://img.shields.io/badge/macOS-Beta-16a34a?style=flat-square"></a>
  <a href="#install"><img alt="Windows and Linux: Preview" src="https://img.shields.io/badge/Windows_%26_Linux-Preview-d97706?style=flat-square"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-475569?style=flat-square"></a>
  <a href="#build-from-source"><img alt="Node.js 24 or newer" src="https://img.shields.io/badge/Node.js-24%2B-3c873a?style=flat-square"></a>
  <a href="server-assets/openapi.json"><img alt="OpenAPI contract 1.82.0" src="https://img.shields.io/badge/OpenAPI-1.82.0-0f766e?style=flat-square"></a>
</p>

<p>
  <a href="https://github.com/chrisvanbuskirk/fn-internet/releases"><strong>Download</strong></a> ·
  <a href="https://fninter.net">Website</a> ·
  <a href="https://fninter.net/docs/">User guides</a> ·
  <a href="#features">Features</a> ·
  <a href="#apple-companion-app">iPhone and iPad</a> ·
  <a href="#cli-and-mcp-server">CLI and MCP</a> ·
  <a href="https://github.com/chrisvanbuskirk/fn-internet/issues">Report a bug</a>
</p>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/websites-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/app/websites-light.webp">
  <img alt="fn internet showing a website section with articles on the left and a clean full article reader on the right" src="docs/images/app/websites-light.webp" width="100%">
</picture>

</div>

<br>

> [!IMPORTANT]
> **fn internet is in Public Beta (v0.4.0-beta.6).** macOS is the Beta platform. Windows and Linux builds are a Preview.
>
> - **Bug reports are open.** Please file them in [GitHub Issues](https://github.com/chrisvanbuskirk/fn-internet/issues). External pull requests remain closed during solo maintenance before 1.0.
> - **The contracts are not frozen yet.** Until a 1.0 contract freeze, breaking changes to the API, MCP tools, and client conformance are possible.

## Why fn internet exists

Reading one article or listening to one podcast now means fighting through pop-ups, trackers, sponsor reads, autoplay queues, and algorithms built to keep you scrolling.

**fn internet** brings what you actually chose into one place that belongs to you.

| | |
| --- | --- |
| **Yours** | One local SQLite library on your own computer. No hosted service in the middle and no tracking. |
| **Finite** | A daily selection that ends, with a plain reason for each pick. |
| **Private** | Your other devices connect over your own Tailscale network, never the public internet. |
| **Agent optional** | Bring your own **Claude Code**, **Codex**, or **Grok Build** CLI, connect a self-hosted **Local or Tailscale** OpenAI-compatible model server, or use the app with no agent at all. |

## Inside the app

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/today-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/today-light.webp">
        <img alt="Today view showing a finite daily selection across websites, podcasts, YouTube, and People" src="docs/images/app/today-light.webp" width="100%">
      </picture>
      <h3>Today</h3>
      <strong>A daily selection that ends.</strong> Up to 20 balanced items across your sources. It stays put through reloads and refreshes until you ask for a new one.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/podcasts-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/podcasts-light.webp">
        <img alt="Podcasts view with offline download, queue, chapters, and transcript controls" src="docs/images/app/podcasts-light.webp" width="100%">
      </picture>
      <h3>Podcasts</h3>
      <strong>Built for real listening.</strong> Offline downloads, local transcription, transcript search, silence trimming, sponsor skipping, clips, and a synced Up Next queue.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/people-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/people-light.webp">
        <img alt="People view unifying followed accounts across X, Bluesky, and Mastodon" src="docs/images/app/people-light.webp" width="100%">
      </picture>
      <h3>People</h3>
      <strong>Social without the algorithm.</strong> X, Bluesky, and Mastodon in one chronological list. Pin favorites, quiet anyone without unfollowing, and cap paid X post reads with a daily budget.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/youtube-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/youtube-light.webp">
        <img alt="YouTube view showing subscribed channels newest first with clean playback" src="docs/images/app/youtube-light.webp" width="100%">
      </picture>
      <h3>YouTube</h3>
      <strong>Your channels, nothing else.</strong> Newest first, with chapters and clean playback. No recommendations and nothing queued behind what you came to watch.
    </td>
  </tr>
</table>

<details>
<summary><strong>See the Connections directory</strong></summary>
<br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/connections-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/app/connections-light.webp">
  <img alt="Connections directory with categorized websites, podcasts, and YouTube channels ready to add with one click" src="docs/images/app/connections-light.webp" width="100%">
</picture>
</details>

## What's new in v0.4.0-beta.6

| | |
| --- | --- |
| **Local and Tailscale models with web search** | Connect self-hosted OpenAI-compatible model servers (LM Studio, Ollama, llama.cpp, vLLM, or MLX) over DNS-pinned loopback or private Tailscale HTTPS, pick a default web search provider (Brave, Perplexity, Firecrawl, Claude Code, or Codex) with one-click confirmation cards and automatic summaries, and optionally opt out of confirmation prompts for explicit web searches or opening pages in the built-in browser. |
| **OpenAI Realtime speech, ElevenLabs models, and mobile cloud Read Aloud** | Upgraded OpenAI Read Aloud and note audio briefings to OpenAI Realtime (`gpt-realtime-2.1-mini`), defaulted ElevenLabs to 0.5x-credit Flash v2.5 with live account model and voice loading, added a host-only toggle to skip direct cloud audio confirmations, and enabled server-encoded cloud Read Aloud streaming to approved iPhone, iPad, and Android devices over Tailscale. |
| **Live library search in `⌘K` and smoother reading and chat** | Search library items and chats live right from `⌘K` alongside instant search-as-you-type in Everything, People, and Transcripts, ask the agent to open sites in the built-in browser, and switch agent models directly inside article chats with automatic scroll-to-bottom on new turns. |
| **Full articles, native voices, and earlier Beta highlights** | Builds on automatic and on-demand full articles for public feeds, native macOS Enhanced and Premium Read Aloud voices, zoomable image galleries with sandboxed agent image review, custom X daily budgets, Create automations with chat, Podcast Recently Played recall, right-click menus, and automatic backups from earlier `v0.4.0` betas. |

[All releases and downloads](https://github.com/chrisvanbuskirk/fn-internet/releases)

<details>
<summary><strong>Highlights from v0.3</strong></summary>

- **Android sign-in support and approval banner (0.3.1):** Android phones can sign in through Chrome Custom Tabs, and incoming device requests appear at the top of the desktop window.
- **Persistent story chats (0.3.0):** Pick up the same conversation about a story across restarts, mention people with `@` and sources, folders, or notes with `#`, and undo everyday edits with one click.
- **Scoped automations and story links (0.3.0):** Limit automations to chosen sections, folders, or sources, append dated updates to a living dossier note, and browse **Referenced in** backlinks.
- **Podcast queues, source tuning, and audio briefings (0.3.0):** Plan time-budgeted queues, audit noisy or stale sources, jump to YouTube chapters, and turn a note into a private audio briefing.

</details>

## Features

| Area | What you get |
| --- | --- |
| **Reader** | Separate sections for Websites, Podcasts, YouTube, and People, plus Saved and an optional combined Everything archive |
| **Search and organize** | Full-text search, folders, OPML import and export, Save any URL, Mark all read, and keyboard navigation |
| **Home** (macOS) | Your daily selection in a locked, network-free frame with 10 themes, schedules, and agent remixing with Undo |
| **On-board agent** | Research with citations, `@` and `#` mentions, notes, confirmation cards, and scoped automations |
| **Private access** | One-click Tailscale Serve sharing, with every device approved on the host |
| **Your data** | Automatic backups, export, retention limits, and encrypted provider keys |

<details>
<summary><strong>Setup and importing</strong></summary>

- **Setup wizard:** On a fresh library, choose Websites, Podcasts, YouTube, or People and see only the steps you need. Skip any step, or reopen it later from **Settings → General → Setup guide**.
- **Bring what you have:** Add starter tiles, search Apple Podcasts, or drop in OPML files and Google Takeout `.zip` archives, with channel checkboxes before anything is added.
- **Social and agent setup:** Connect Bluesky and Mastodon, get help with your local agent CLI, then watch live progress as the app collects only what you added.
- **YouTube without Google OAuth:** Import a Takeout `.zip` without unzipping it, or add a free **YouTube Data API key** for channel search, `@handle` lookups, and reliable uploads. A key has no Google verification warning or 7-day expiry.
- **YouTube with Google OAuth:** Optionally connect your account for automatic subscription checks every 24 hours.

Google can take a few minutes to email a Takeout link, and it defaults to your base Google account rather than a Brand Account. See [Connect X, YouTube & agents](https://fninter.net/docs/account-setup#google--youtube-application).

</details>

<details>
<summary><strong>Everyday reading</strong></summary>

- Full-text library search built on SQLite FTS5
- **Mark all read**, right-click **Mark items above read**, estimated reading times, one-click **Copy link**, and **Save any URL** (including pasting links right into `⌘K`) without adding a feed
- Collapsible website folders and nested OPML import and export
- A built-in page pane for opening originals beside your list
- **Referenced in** backlinks and shared-link clusters across sources
- Clickable YouTube chapters
- Command Palette (`⌘K`), keyboard shortcuts cheat sheet (`?`), and reading keys (`J`/`K`, `M`, `S`, `O`, `V`, `C`, `A`, `Space`, `⌘R`)
- Configurable retention limits, keeping everything by default
- Automatic and on-demand plain-HTTP full-article fetching for public website feeds (automatically skipping paywalled or blocked sites)

</details>

<details>
<summary><strong>Podcasts</strong></summary>

- Offline downloads, with speed and position memory
- Chapters, a sleep timer, silence trimming, and intro and outro skips
- Local Whisper transcription and full-transcript search
- Optional automatic sponsor skipping, plus agent-suggested ad breaks you review
- Audio clip export and timestamped quotes saved to notes
- Agent-planned, time-budgeted **Up Next** queues

</details>

<details>
<summary><strong>Agent, notes, Home, and automations</strong></summary>

- **Your CLI or local model:** Run the **Claude Code**, **Codex**, or **Grok Build** CLI you installed and signed in to, or connect a self-hosted Local or Tailscale OpenAI-compatible model server (LM Studio, Ollama, llama.cpp, vLLM, MLX) over DNS-pinned loopback or private HTTPS networking.
- **Chats that last:** Each story keeps its own chat across restarts, with clickable citations and Markdown tables that link to your sources.
- **Clear control:** Everyday changes you explicitly ask for can apply with one-click Undo. Others wait on a confirmation card.
- **Library Gardener:** Ask the agent to audit stale or noisy sources and tune weights, folders, or pauses.
- **Home:** Choose from 10 themes, schedule changes through the day, embed notes, folders, or searches, or describe the page you want. Home is available on macOS.
- **Automations:** Write recurring briefings, update Home, or append dated sections to a living dossier note.
- **Audio briefings:** Turn a note into a private WAV (OpenAI Realtime) or MP3 (ElevenLabs) audio briefing, always after explicit confirmation.

</details>

<details>
<summary><strong>Private API, devices, and updates</strong></summary>

- Versioned `/api/v1` HTTP API with an OpenAPI 3.1 contract, version `1.82.0`
- Private **Tailscale Serve** sharing, never public Funnel
- OAuth 2.0 with PKCE device sign-in and QR pairing, approved on the host
- Incremental sync for clients through `/changes`
- Contract tools: `npm run api:check`, `npm run api:compat`, and `npm run conformance`
- Signed in-app updates, verified against an embedded Ed25519 public key and installed only when you click **Install and restart**

</details>

## Install

Download a build from [GitHub Releases](https://github.com/chrisvanbuskirk/fn-internet/releases).

| Platform | Status | Package | Good to know |
| --- | --- | --- | --- |
| **macOS** (Apple Silicon and Intel) | **Beta** | `.dmg` | Developer ID signed and notarized. In-place updates preserve Keychain access. |
| **Windows** (x64) | Preview | NSIS `.exe` | Unsigned, so SmartScreen may warn on first run. |
| **Linux** (x64) | Preview | `.AppImage`, `.deb`, `.rpm` | AppImage supports signed in-app updates. Reinstall the package to update `.deb` or `.rpm`. |

Every release includes `SHA256SUMS.txt` and `THIRD_PARTY_NOTICES.md`. See [Using the desktop app](https://fninter.net/docs/desktop) for more.

### Build from source

You need **Node.js 24+**. To build or run the desktop app, you also need **Rust** and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your platform.

```bash
git clone https://github.com/chrisvanbuskirk/fn-internet.git
cd fn-internet
npm ci
npm run desktop:dev
```

This starts the app with an isolated development library in `.data/dev`. It never touches your personal library.

<details>
<summary><strong>Optional tools</strong></summary>

- [Tailscale](https://tailscale.com/) for private access from your other devices
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), or Grok Build for the on-board agent, installed and authenticated by you, or a self-hosted Local or Tailscale OpenAI-compatible model server (LM Studio, Ollama, llama.cpp, vLLM, MLX)
- Xcode on macOS for the Apple client in [`clients/iphone/`](clients/iphone/)

</details>

<details>
<summary><strong>Build an installer</strong></summary>

```bash
npm run desktop:build
```

On macOS with a local Apple Development certificate, `npm run desktop:signed` builds and verifies a signed `.app` bundle for your own Macs.

</details>

<details>
<summary><strong>Try the synthetic demo</strong></summary>

Explore the API or work on the interface without connecting real feeds or accounts:

```bash
npm run demo
```

The demo runs at `http://127.0.0.1:4399` with a synthetic library and scripted agent. In a second terminal, start the interface:

```bash
npm run ui:dev
```

</details>

<details>
<summary><strong>Run a headless server</strong></summary>

A home server or headless Mac can run the HTTP API and refresh scheduler without the desktop window:

```bash
npm run build
npm start -- --port 4317 --refresh-hours 7,12,19 --tailscale-origin https://your-host.your-tailnet.ts.net:8444
```

Share it privately with Tailscale Serve, never Funnel:

```bash
tailscale serve --bg --https=8444 http://127.0.0.1:4317
```

On macOS, `scripts/install-macos.mjs` can install user `LaunchAgent` jobs named `com.fn-internet.web` and `com.fn-internet.refresh`. Read the [Operations runbook](docs/operations.html) first, and do not run headless services alongside the desktop app on the same library and port.

</details>

## Apple companion app

An open-source SwiftUI reference client for **iPhone, iPad, and Mac Catalyst** lives in [`clients/iphone/`](clients/iphone/). It connects to your library over your private Tailscale network.

| | |
| --- | --- |
| **Read offline** | Incremental sync, cached images, search, filters, Save URL, and an iOS Share Extension |
| **Listen anywhere** | Background audio, Lock Screen and AirPods controls, transcripts, offline downloads, sponsor skipping, and progress sync |
| **Ask your agent** | Live streaming answers, citations, confirmation cards, Undo, a model picker, and one-tap feed suggestions |
| **Browse and pair** | Featured sources, YouTube chapters and app handoff, QR scanning, and Quick pairing on Mac Catalyst |

To build it for a device, open `clients/iphone/FnInternet.xcodeproj` in Xcode, choose your own signing team and bundle ID, and run the **FnInternet** scheme. See [Phone & iPad (Tailscale)](https://fninter.net/docs/tailscale) for connection steps.

## CLI and MCP server

Both use the same core as the desktop app. Run `npm run build` once before using either.

### JSON CLI

```bash
node dist/adapters/cli.js --help
node dist/adapters/cli.js sources add --connector rss --name "Example" --url https://example.com/feed.xml
node dist/adapters/cli.js sync
node dist/adapters/cli.js items list --unread true --limit 20
```

<details>
<summary><strong>More commands and choosing a library</strong></summary>

```bash
node dist/adapters/cli.js connectors list
node dist/adapters/cli.js edition --limit 20 --per-source 2
node dist/adapters/cli.js backup create
```

Choose a library with `--data-dir` or `FN_INTERNET_DATA_DIR`:

```bash
export FN_INTERNET_DATA_DIR="$HOME/Library/Application Support/fn internet"
node dist/adapters/cli.js sources list
```

</details>

### MCP server

The local stdio server exposes **18 tools** for reading, search, notes, feed management, and chat. It opens no network listener.

```json
{
  "mcpServers": {
    "fn-internet": {
      "command": "node",
      "args": ["/absolute/path/to/fn-internet/dist/adapters/mcp.js"],
      "env": {
        "FN_INTERNET_DATA_DIR": "/absolute/path/to/fn-internet-data"
      }
    }
  }
}
```

Run it with `node` directly rather than `npm run`, because stdout carries MCP frames. Account setup, credentials, schedules, retention rules, card approvals, and paid X collection stay in the desktop app and local CLI. See the [MCP server guide](docs/mcp.html) for every tool and its limits.

## Your data

Your library (`fn-internet.sqlite`) and credentials live outside the repository:

| Platform | Default location |
| --- | --- |
| **macOS** | `~/Library/Application Support/fn internet` |
| **Linux** | `${XDG_DATA_HOME:-~/.local/share}/fn-internet` |
| **Windows** | `%LOCALAPPDATA%\fn internet` |

- **Secrets:** In a new library, provider keys and OAuth tokens are encrypted at rest with a key held in your OS credential store: Keychain, Credential Manager, or Secret Service. No API endpoint or MCP tool returns stored secrets.
- **Backups:** Each one is a private snapshot of the whole library, including chats and notes. It leaves out provider keys, sign-ins, and downloaded podcast audio. The file itself is not encrypted, so store it somewhere private.
- **Automatic backups:** A new library is copied every week while the app is open. Change that, or turn it on for an older library, in **Settings → Refresh & Storage → Backups**.
- **One owner:** There are no multi-user accounts. Every device you approve shares the same library and read and saved state.

<details>
<summary><strong>Restore a backup</strong></summary>

In the app, choose **Restore…** beside a backup in **Settings → Refresh & Storage**. The library you have is set aside whole in the same list, so you can go back to it. If the app can't open your library, the same choice is on the screen that says so.

From the command line, a restore goes into a new folder, so your current library and the backup stay as they were:

```bash
node dist/adapters/cli.js backup restore --in BACKUP_FILE --to NEW_FOLDER
```

You will need to add keys and sign in to accounts again. See the [Operations runbook](docs/operations.html) for the full procedure.

</details>

## Third-Party Accounts, Agent CLIs, and Responsibility

`fn internet` is independent open-source software. It is **not affiliated with, endorsed by, or sponsored by** Anthropic, OpenAI, xAI, X, Bluesky, Mastodon, Google/YouTube, Tailscale, Brave, Firecrawl, Perplexity, ElevenLabs, or any website or publisher you connect.

- **Bring your own agent CLIs, local model servers, and keys:** `fn internet` does not bundle, modify, proxy, or resell any AI model or agent binary. When you enable the on-board agent, `fn internet` invokes the unmodified **Claude Code**, **Codex**, or **Grok Build** CLI that you installed and authenticated yourself, or talks to the self-hosted Local or Tailscale OpenAI-compatible model server you configured. You are solely responsible for reviewing and complying with each provider's Terms of Service, acceptable-use policies, plan restrictions (including using an API key rather than a consumer subscription where a provider restricts automated or unattended runs), rate limits, and billing.
- **Connected social accounts and APIs:** Connecting X, Bluesky, Mastodon, YouTube, or search and speech APIs runs locally from your machine using your own credentials. You are solely responsible for your collection schedules, spending caps, agent channel permissions, posted content, and compliance with every connected service's terms and policies.
- **Untrusted content and prompt injection:** Feeds, articles, transcripts, and social posts come from third parties and are treated as untrusted input. While `fn internet` enforces tool allowlists, per-section sharing controls, explicit confirmation cards, and a locked network-free Home frame to reduce risk, no technical control eliminates prompt-injection or model-error risk entirely. Always review confirmation cards and proposed actions before approving them.
- **Provided "as is":** As set out in the [MIT License](LICENSE), this software is provided **as is**, without warranty of any kind. The author and contributors are not responsible for account restrictions, suspensions, or terminations, third-party API or subscription charges, data loss, or other damages arising from use of the software or connected third-party services. Keep regular backups of your library and set provider spending limits.

## Architecture

All application rules, ranking, storage, and security boundaries live in `src/core/`. Everything else is a thin layer around that shared core.

```mermaid
flowchart LR
  sources["Websites, podcasts,<br>YouTube, and People"] --> core["Shared core<br>src/core"]
  core <--> library[("Local SQLite library")]
  core <--> agent["Your agent CLI<br>(optional)"]
  desktop["Desktop app"] <--> api["Local HTTP API"]
  devices["iPhone, iPad,<br>and other clients"] <-->|"Tailscale Serve"| api
  api <--> core
  tools["JSON CLI and<br>MCP server"] <--> core
```

<details>
<summary><strong>Repository layout</strong></summary>

| Path | Responsibility |
| --- | --- |
| `src/core/` | Shared service, SQLite schema and store, ranking, schedules, retention, backups, agent runtime and tool policy, credentials, and device sign-in |
| `src/connectors/` | Fetchers and normalizers for each source, and the isolated feed-reader worker |
| `src/adapters/` | HTTP API server (`web.ts`), JSON CLI (`cli.ts`), and stdio MCP server (`mcp.ts`) |
| `ui/` | Desktop React and TypeScript interface, using only the local HTTP API |
| `src-tauri/` | Rust Tauri shell: server lifecycle, menu bar and tray, Tailscale Serve, signed updater, page pane, and Home frame |
| `clients/iphone/` | SwiftUI client for iPhone, iPad, and Mac Catalyst, with an iOS Share Extension |
| `server-assets/` | [OpenAPI specification](server-assets/openapi.json) and static policy notices |
| `docs/` | Self-contained HTML guides |
| `website/` | The Astro site at [fninter.net](https://fninter.net), including the published user guides |
| `scripts/` | Packaging, demo server, contract checks, macOS signing, release checks, and the LaunchAgent installer |
| `test/` | Synthetic regression, schema upgrade, API contract, docs, and security tests |

</details>

## Documentation

Read the **10 user guides** (11 pages with the index) at **[fninter.net/docs](https://fninter.net/docs/)**.

| Start here | Accounts and sources |
| --- | --- |
| [Getting started](https://fninter.net/docs/overview) | [Connect X, YouTube & agents](https://fninter.net/docs/account-setup) |
| [Using the desktop app](https://fninter.net/docs/desktop) | [Your X feed](https://fninter.net/docs/x-feed), [Bluesky](https://fninter.net/docs/bluesky), and [Mastodon](https://fninter.net/docs/mastodon) |
| [Read aloud & audio](https://fninter.net/docs/audio) | [Your accounts](https://fninter.net/docs/channels) and [YouTube Music](https://fninter.net/docs/youtube-music) |
| [Phone & iPad (Tailscale)](https://fninter.net/docs/tailscale) | |

<details>
<summary><strong>Developer and project guides</strong></summary>

All **38 guides** work offline from a checkout. GitHub shows `.html` files as source code, so open [`docs/index.html`](docs/index.html) locally in any browser. On macOS:

```bash
open docs/index.html
```

| Topic | Guides |
| --- | --- |
| **Design** | [Architecture](docs/architecture.html), [System map](docs/system-map.html) |
| **Interfaces** | [Private HTTP API](docs/api.html), [MCP server](docs/mcp.html), [Connectors](docs/connectors.html) |
| **Agent** | [Agent workflows](docs/agent-workflows.html), [Prompt injection](docs/prompt-injection.html) |
| **Running and building** | [Operations runbook](docs/operations.html), [Development workflow](docs/development-workflow.html) |
| **Direction** | [Roadmap](docs/roadmap.html), [To-do](docs/todo.html) |

</details>

## Feedback and development

**Found a bug?** [Open an issue](https://github.com/chrisvanbuskirk/fn-internet/issues) with your app version, operating system, and the steps to reproduce it. Leave out keys, tokens, library files, and private feed addresses.

External pull requests remain closed during solo maintenance before 1.0. You are welcome to fork the project under the MIT License.

<details>
<summary><strong>Run the checks</strong></summary>

Tests use synthetic fixtures and temporary databases, with no live network or model calls:

```bash
npm run check
```

For the Rust desktop shell, build the files it needs first:

```bash
npm run ui:build
npm run sidecar
cargo test --manifest-path src-tauri/Cargo.toml
```

Check a running server against the OpenAPI contract with read-only `GET` requests:

```bash
npm run api:check
```

</details>

<details>
<summary><strong>Maintainer branch workflow</strong></summary>

- Start work from `origin/develop` on a short-lived branch and open a PR into `develop`.
- Promote releases from `develop` to `main` through a separate PR.
- Use an isolated checkout and data directory for development. Never switch a serving installation off `main`.
- Coding agents should read [AGENTS.md](AGENTS.md) before editing.

</details>

## License

[MIT](LICENSE) © 2026 Chris Van Buskirk. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party component terms, including `@anthropic-ai/claude-agent-sdk`, which is governed by Anthropic's Legal Agreements rather than MIT.
