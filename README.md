# fn internet

**A functional internet.** One private desktop app on your own computer for the websites, podcasts, YouTube channels, and social accounts you choose, with your own AI agent working beside you.

[Website](https://fninter.net) · [User Guides](https://fninter.net/docs/) · [Download Releases](https://github.com/chrisvanbuskirk/fn-internet/releases) · [OpenAPI](server-assets/openapi.json)

> **Early alpha, active solo development.** Interfaces, storage, packaging, and the HTTP/MCP contracts are still evolving. **Until a 1.0 contract freeze occurs, breaking changes to the API, MCP tools, and client conformance are possible.** External pull requests and issue reports are closed until the first stable release.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/websites-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/app/websites-light.webp">
    <img alt="fn internet showing a website section with articles on the left and a clean full article reader on the right" src="docs/images/app/websites-light.webp" width="100%">
  </picture>
</p>

---

## Why fn internet exists

Reading one article or listening to one podcast now means fighting through pop-ups, trackers, sponsor reads, autoplay queues, and algorithms built to keep you scrolling.

**fn internet** is not just another RSS reader or podcast player. It brings everything you actually chose (including sites you subscribe to and pay for) into one local SQLite library on your own machine, behind your own private Tailscale network, with no SaaS middleman and no tracking. Connect your own **Claude Code**, **Codex**, or **Grok Build** CLI to research across your library, search podcast transcripts, organize feeds, or design custom Home pages on your own terms, or run the app with no agent at all.

---

## Inside the app

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/today-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/today-light.webp">
        <img alt="Today view showing a finite daily selection across websites, podcasts, YouTube, and People" src="docs/images/app/today-light.webp" width="100%">
      </picture>
      <br>
      <strong>Today: a daily selection that ends.</strong> Up to 20 balanced items across your sources with a plain reason for each pick. It stays put through reloads and refreshes until you ask for a new selection.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/podcasts-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/podcasts-light.webp">
        <img alt="Podcasts view with offline download, queue, chapters, and transcript controls" src="docs/images/app/podcasts-light.webp" width="100%">
      </picture>
      <br>
      <strong>Podcasts that work for you.</strong> Local downloads, local transcription, full-transcript search, silence trimming, intro/outro skips, automatic and agent-assisted sponsor ad skipping, clip export, and a synced Up Next queue.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/people-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/people-light.webp">
        <img alt="People view unifying followed accounts across X, Bluesky, and Mastodon" src="docs/images/app/people-light.webp" width="100%">
      </picture>
      <br>
      <strong>People: social without the algorithm.</strong> Everyone you follow on X, Bluesky, and Mastodon in one chronological list. Pin favorites to the top, quiet anyone without unfollowing, and cap paid X reads with a hard daily budget.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/youtube-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/app/youtube-light.webp">
        <img alt="YouTube view showing subscribed channels newest first with clean playback" src="docs/images/app/youtube-light.webp" width="100%">
      </picture>
      <br>
      <strong>YouTube: your channels, nothing else.</strong> Subscribed channels newest first with chapters and clean playback. No recommended rabbit holes and nothing queued behind what you came to watch.
    </td>
  </tr>
</table>

<details>
  <summary><strong>Connections directory screenshot</strong></summary>
  <br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/connections-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/app/connections-light.webp">
    <img alt="Connections directory with categorized websites, podcasts, and YouTube channels ready to add with one click" src="docs/images/app/connections-light.webp" width="100%">
  </picture>
</details>

---

## Key features

- **Distinct sections, plain reader UI:** Dedicated spaces for **Websites** (RSS/Atom and signed-in subscription sites), **Podcasts**, **YouTube**, and unified **People** (X, Bluesky, and Mastodon, filterable by network), plus **Saved**, **Connections**, and an optional combined **Everything** archive. Includes a quick Light/Dark toggle in the sidebar and unified Settings and Connections sheets.
- **Full-window first-run setup wizard:** On a fresh library, a step-by-step wizard asks what you want to follow (Websites, Podcasts, YouTube, People), shows starter tiles, open Apple Podcasts search, drag-and-drop OPML files and Google Takeout `.zip` archives (with channel checkboxes before adding), Bluesky and Mastodon setup, an adaptive local AI helper step, and a live progress screen collecting only what you added. You can skip any step or reopen it later from **Settings -> General -> Setup guide**.
- **YouTube your way (without fighting Google OAuth):** Drop a Google Takeout `.zip` directly (no unzipping required; note that Google takes a few minutes to email the link and defaults to your base Google account rather than a Brand Account), add a free **YouTube Data API key** for channel search, `@handle` lookups, and reliable uploads with no Google verification warning or 7-day expiry, or optionally connect Google OAuth for automatic 24-hour subscription sync. See [Connect X, YouTube & agents](https://fninter.net/docs/account-setup#google--youtube-application) for details.
- **Everyday reading workflow:** Full-text library search (SQLite FTS5), **Mark all read**, **Save any URL** to read later without adding a feed, collapsible website **folders**, nested **OPML** import/export, a built-in Page pane, story backlinks (**Referenced in**) and cross-source shared-link clustering, clickable **YouTube chapters**, keyboard navigation (`J`/`K`, `M`, `S`, `O`, `⌘R`), and configurable retention limits.
- **Podcasts built for real listening:** Offline audio downloads, speed and position memory, chapters, local Whisper transcription, full-transcript search, silence trimming, intro/outro skips, automatic and agent-assisted sponsor ad skipping, audio clip export, agent-planned time-budgeted **Up Next** queues, and timestamped quote-to-note saving.
- **Customizable `Home` view & scoped automations (macOS):** Renders your daily selection in a locked, network-free frame with 10 built-in themes, optional scheduled theme changes, live note/folder/search widgets, live natural-language remixing via the on-board agent (with Undo), and scoped recurring automations that can write fresh briefings or append dated sections to a living dossier note.
- **On-board agent, notes, and personal audio briefings:** Invokes your locally installed **Claude Code**, **Codex**, or **Grok Build** CLI with `@` people and `#` source/folder/note mentions, persistent per-story chats across restarts, clickable citations, formatted Markdown tables with clickable source links, one-click Undo for explicit everyday changes, source auditing and tuning (Library Gardener), and private local MP3 audio briefings generated on explicit confirmation via OpenAI or ElevenLabs.
- **Private Tailnet API & Apple companion app:** Versioned `/api/v1` HTTP API with an OpenAPI 3.1 contract (`1.74.0`), automated compatibility and conformance tools (`npm run api:check`, `npm run api:compat`, `npm run conformance`), one-click private **Tailscale Serve** sharing (never public Funnel), OAuth 2.0 + PKCE device sign-in and QR pairing approved on the host, incremental `/changes` sync, and a universal SwiftUI reference app for **iPhone, iPad, and Mac Catalyst** in [`clients/iphone/`](clients/iphone/). *(Note: until a 1.0 freeze is declared, breaking changes to API/MCP conformance are still possible.)*
- **Signed in-app updates:** Release desktop builds check GitHub Releases quietly on startup and on request in **Settings -> About & Updates**, verify archives against an embedded Ed25519 public key before touching disk, and never install without your click on **Install and restart**.
- **CLI & MCP server:** Machine-readable JSON CLI (`dist/adapters/cli.js`) and a local stdio MCP server (`dist/adapters/mcp.js`) exposing 18 curated tools from the shared core.

---

## Latest release: v0.3.1

> **What's new in v0.3.1** · [Full release notes & downloads](https://github.com/chrisvanbuskirk/fn-internet/releases/tag/v0.3.1)
>
> - **Android Custom Tabs OAuth sign-in & desktop approval banner:** Allows top-level cross-site GET document navigations for `/oauth/authorize` and `/oauth/authorize/wait` so Android phones can sign in via Chrome Custom Tabs, and pins the desktop device-approval banner at the top of the window so incoming iPhone, iPad, and Android sign-in requests are immediately visible.
> - **Cohesive on-board agent & persistent story chats (0.3.0):** Ask about any story and pick up the same conversation across restarts. Type `@` for people or `#` for sources, folders, and notes; save any answer as a cited note or turn it into an automation; apply explicit everyday edits right away with one-click **Undo**; and jump straight into feeds from formatted Markdown audit tables.
> - **Scoped automations, Living Home & story graph (0.3.0):** Narrow automations to specific sections, folders, sources, or unread/saved windows, append dated updates to a living dossier note, embed briefings or folders in Home, and browse **Referenced in** backlinks and link clusters.
> - **Smart Podcast DJ, Library Gardener, YouTube chapters & audio briefings (0.3.0):** Build time-budgeted Up Next queues with Undo, save timestamped podcast quotes into notes, audit and tune stale or noisy sources, jump directly into YouTube video chapters, and turn any note into a saved private MP3 audio briefing with OpenAI or ElevenLabs.

---

## Install

### Download Desktop Installers

Download the latest release for your platform from [GitHub Releases](https://github.com/chrisvanbuskirk/fn-internet/releases/latest):

| Platform | Package | Notes |
| --- | --- | --- |
| **macOS (Apple Silicon & Intel)** | `.dmg` | Developer ID signed and notarized; in-place updates preserve Keychain access |
| **Windows (x64)** | NSIS `.exe` | Unsigned in early alpha; Windows SmartScreen may prompt on first run |
| **Linux (x64)** | `.AppImage`, `.deb`, `.rpm` | AppImage supports in-app signed updates; `.deb`/`.rpm` update via package reinstall |

Every release includes `SHA256SUMS.txt` and `THIRD_PARTY_NOTICES.md`. See [Using the desktop app](https://fninter.net/docs/desktop) for installation details.

### Build from Source

#### Prerequisites

- **Node.js 24+** (`>=24.0.0`)
- **Rust** and platform [Tauri prerequisites](https://tauri.app/start/prerequisites/) (only needed to build or run the desktop app)
- **Optional:**
  - [Tailscale](https://tailscale.com/) for private remote access over your tailnet
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), or Grok Build (installed and authenticated by you) for the on-board agent
  - Xcode (macOS) for the universal SwiftUI Apple client in [`clients/iphone/`](clients/iphone/)

#### 1. Clone and install

```bash
git clone https://github.com/chrisvanbuskirk/fn-internet.git
cd fn-internet
npm ci
```

#### 2. Run the desktop app (development)

```bash
npm run desktop:dev
```

This builds the bundled Node.js sidecar and starts the Tauri desktop app against an isolated development library in `.data/dev` (it never touches your personal library).

To build a release installer for your platform:

```bash
npm run desktop:build
```

On macOS with a local Apple Development certificate, `npm run desktop:signed` builds and verifies a signed `.app` bundle. See [Using the desktop app](https://fninter.net/docs/desktop) for platform packaging details.

#### 3. Try the synthetic demo server

If you want to explore the API or develop the UI without connecting real feeds or accounts:

```bash
npm run demo
```

The demo server starts on `http://127.0.0.1:4399` with a fully synthetic library and scripted agent, so nothing leaves your machine. To run the React UI dev server alongside it:

```bash
npm run ui:dev
```

#### 4. Run headless (server only)

A home server or headless Mac can run the HTTP API and built-in refresh scheduler without the desktop window:

```bash
npm run build
npm start -- --port 4317 --refresh-hours 7,12,19 --tailscale-origin https://your-host.your-tailnet.ts.net:8444
```

Expose it privately on your tailnet with Tailscale Serve (never Funnel):

```bash
tailscale serve --bg --https=8444 http://127.0.0.1:4317
```

On macOS, `scripts/install-macos.mjs` can install reproducible user `LaunchAgent` jobs (`com.fn-internet.web` and `com.fn-internet.refresh`). See the [Operations runbook](docs/operations.html) before deploying; do not run headless services alongside the desktop app against the same library and port.

---

## Apple Companion App (iPhone, iPad, and Mac Catalyst)

The open-source SwiftUI client lives in [`clients/iphone/`](clients/iphone/) (`FnInternet.xcodeproj`, default bundle ID `com.fninternet.reader`). It runs natively on iPhone, iPad (adaptive 3-column split view), and Mac Catalyst over your private Tailscale tailnet:

- **Offline-first reading & incremental sync:** `GET /api/v1/changes`, ETag-cached images, full-text search, source and folder filters, Save URL, and an iOS Share Extension.
- **Native YouTube & Podcast playback:** YouTube chapters and YouTube app handoff; background podcast audio with Lock Screen/AirPods controls, chapters, follow-along transcripts, offline downloads, sponsor skipping, and two-way offline-queued progress sync.
- **On-board Agent Chat:** Live NDJSON streaming, native SwiftUI Markdown and tables, clickable article and podcast-timestamp citations, confirmation cards, Undo, model picker, and one-tap `+` / **Add all** feed suggestions.
- **Sources & Directory browser:** Browse featured sources and pair quickly with upright VisionKit QR scanning or Mac Catalyst Quick pairing.

To build for a physical device, open `clients/iphone/FnInternet.xcodeproj` in Xcode, choose your own signing team and bundle ID, and run the **FnInternet** scheme. See [Phone & iPad (Tailscale)](https://fninter.net/docs/tailscale) for setup steps.

---

## CLI & MCP Server

### JSON CLI

Build once with `npm run build`, then invoke the CLI directly for clean JSON stdout:

```bash
node dist/adapters/cli.js --help
node dist/adapters/cli.js connectors list
node dist/adapters/cli.js sources add --connector rss --name "Example" --url https://example.com/feed.xml
node dist/adapters/cli.js sync
node dist/adapters/cli.js items list --unread true --limit 20
node dist/adapters/cli.js edition --limit 20 --per-source 2
```

Point the CLI at a specific library with `--data-dir` or `FN_INTERNET_DATA_DIR`:

```bash
export FN_INTERNET_DATA_DIR="$HOME/Library/Application Support/fn internet"
node dist/adapters/cli.js sources list
```

### MCP Server (stdio)

The local MCP server (`dist/adapters/mcp.js`) exposes **18 read, search, notes, feed-management, and chat tools** from `src/core/tools.ts` over stdio with no network listener. Build once (`npm run build`) and configure your MCP client using `node` directly (not `npm run`, since stdout carries MCP frames):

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

Account setup, credentials, schedules, retention rules, card approvals, and paid X collection stay in the desktop app and local CLI rather than over MCP. See [MCP server](docs/mcp.html) for the complete tool table and boundaries.

---

## Third-Party Accounts, Agent CLIs, and Responsibility

`fn internet` is independent open-source software. It is **not affiliated with, endorsed by, or sponsored by** Anthropic, OpenAI, xAI, X, Bluesky, Mastodon, Google/YouTube, Tailscale, Brave, Firecrawl, Perplexity, ElevenLabs, or any website or publisher you connect.

- **Bring your own agent CLIs and keys:** `fn internet` does not bundle, modify, proxy, or resell any AI model or agent binary. When you enable the on-board agent, `fn internet` invokes the unmodified **Claude Code**, **Codex**, or **Grok Build** CLI that you installed and authenticated yourself. You are solely responsible for reviewing and complying with each provider's Terms of Service, acceptable-use policies, plan restrictions (including using an API key rather than a consumer subscription where a provider restricts automated or unattended runs), rate limits, and billing.
- **Connected social accounts, APIs, and signed-in websites:** Connecting X, Bluesky, Mastodon, YouTube, search/reading APIs, or browser-authenticated websites runs locally from your machine using your own credentials and browser session. You are solely responsible for your collection schedules, spending caps, agent channel permissions, posted content, and compliance with every connected service's terms and policies.
- **Untrusted content and prompt injection:** Feeds, articles, transcripts, and social posts come from third parties and are treated as untrusted input. While `fn internet` enforces tool allowlists, per-section sharing controls, explicit confirmation cards, and a locked network-free Home frame to reduce risk, no technical control eliminates prompt-injection or model-error risk entirely. Always review confirmation cards and proposed actions before approving them.
- **Provided "as is":** As set out in the [MIT License](LICENSE), this software is provided **as is**, without warranty of any kind. The author and contributors are not responsible for account restrictions, suspensions, or terminations, third-party API or subscription charges, data loss, or other damages arising from use of the software or connected third-party services. Keep regular backups of your library and set provider spending limits.

---

## Architecture & Repository Layout

All application rules, ranking, storage, and security boundaries live in `src/core/`. The desktop UI, Tauri shell, HTTP API, CLI, MCP server, and Apple companion app are thin clients around that shared core.

| Path | Responsibility |
| --- | --- |
| `src/core/` | Shared service, SQLite schema/store, ranking/editions, schedules, retention, agent runtime and tool policy, credentials, devices, OAuth/PKCE login |
| `src/connectors/` | Feed and provider fetchers/normalizers (website RSS/Atom, podcast RSS, YouTube, X, Bluesky, Mastodon, signed-in sites) and isolated feed-reader worker |
| `src/adapters/` | HTTP API server (`web.ts`), JSON CLI (`cli.ts`), and stdio MCP server (`mcp.ts`) |
| `ui/` | Desktop React + TypeScript interface talking exclusively to the local HTTP API |
| `src-tauri/` | Rust Tauri desktop shell: bundled server lifecycle, menu bar/tray, Tailscale Serve and discovery, signed updater, isolated Browser pane, and locked Home frame |
| `clients/iphone/` | Universal SwiftUI client (iPhone, iPad, Mac Catalyst) and iOS Share Extension using `/api/v1` over Tailscale |
| `server-assets/` | Versioned OpenAPI specification ([`openapi.json`](server-assets/openapi.json)) and static policy notices |
| `docs/` | Self-contained HTML documentation guides (start at [`docs/index.html`](docs/index.html)) |
| `website/` | The site at [fninter.net](https://fninter.net): an Astro project that builds the homepage and publishes the user guides under `/docs/` |
| `scripts/` | Sidecar packager, demo server, API contract checker, macOS signing, release manifest/version checks, and LaunchAgent installer |
| `test/` | Synthetic fixture-based regression, schema upgrade, API contract, docs, and security tests |

---

## Data & Credential Storage

Your library (`fn-internet.sqlite`) and encrypted credentials live outside the repository:

| Platform | Default library location |
| --- | --- |
| **macOS** | `~/Library/Application Support/fn internet` |
| **Linux** | `${XDG_DATA_HOME:-~/.local/share}/fn-internet` |
| **Windows** | `%LOCALAPPDATA%\fn internet` |

Override the location with `FN_INTERNET_DATA_DIR` or `--data-dir`.

- **Secrets:** Provider keys, OAuth tokens, and device token hashes are stored under `<data-dir>/credentials/` (`0700` directory, `0600` files), encrypted at rest using a key stored in your OS credential store (Keychain / Credential Manager / Secret Service). There is no API endpoint or MCP tool that returns stored secrets.
- **Single-owner model:** There are no multi-user accounts. Every device you approve on your tailnet shares the same library and read/save state.

---

## Development & Testing

Run the full TypeScript typecheck, UI typecheck, and Node test suite (synthetic fixtures and temporary databases only, with no live network or model calls):

```bash
npm run check
npm run ui:build
```

Run the Rust desktop shell tests:

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

Check a running server against the OpenAPI contract (read-only `GET` requests):

```bash
npm run api:check
```

### Branch Workflow

- Start routine work from `origin/develop` on a short-lived branch (`feature/*`, `fix/*`, `docs/*`) and open a PR targeting `develop`.
- Promote integrated releases from `develop` to `main` via a separate promotion PR.
- Keep development work in an isolated checkout/worktree and data directory. Never switch a serving installation off `main`.
- Coding agents should read [AGENTS.md](AGENTS.md) before editing.

---

## Documentation

**10 user guides** are published at **[fninter.net/docs](https://fninter.net/docs/)**, beside [the homepage](https://fninter.net). All **37 self-contained, offline HTML guides** (including developer, API, architecture, operations, roadmap, and planning docs that stay repository-only) live in [`docs/`](docs/) with no external dependencies, and the site is built from those files (see [`website/`](website/)). Because GitHub renders `.html` files as source code, read the user guides at `fninter.net/docs/` or open any guide locally in a browser from a checkout:

```bash
open docs/index.html
```

*(On Linux or Windows, open `docs/index.html` in any browser.)*

| Guide | Topic |
| --- | --- |
| [Documentation index](https://fninter.net/docs/) | Starting points and first-run Setup guide |
| [Getting started](https://fninter.net/docs/overview) | What the app does, Today, People, Podcasts, and Home |
| [Using the desktop app](https://fninter.net/docs/desktop) | Interface, shortcuts, OPML import/export, podcast player, and local transcripts |
| [Phone & iPad (Tailscale)](https://fninter.net/docs/tailscale) | Simple step-by-step guide to reading privately on iPhone, iPad, or another Mac |
| [Connect X, YouTube & agents](https://fninter.net/docs/account-setup) | OAuth setup, agent CLIs, API keys, and costs |
| [Bluesky](https://fninter.net/docs/bluesky), [Mastodon](https://fninter.net/docs/mastodon), [Your X feed](https://fninter.net/docs/x-feed) | Social setup, budgets, ranking, and mentions |
| [Your accounts](https://fninter.net/docs/channels) | Letting the on-board agent read or post via X, Bluesky, and Mastodon |
| [YouTube Music](https://fninter.net/docs/youtube-music) | Why YouTube Music podcast access is not synced |
| [Architecture](docs/architecture.html) & [System map](docs/system-map.html) *(repository)* | Core boundaries, storage, diagrams, and trust model |
| [Private HTTP API](docs/api.html) & [MCP server](docs/mcp.html) *(repository)* | Every `/api/v1` route ([OpenAPI](server-assets/openapi.json)) and all 18 MCP tools |
| [Connectors](docs/connectors.html), [Agent workflows](docs/agent-workflows.html), [Prompt injection](docs/prompt-injection.html) *(repository)* | Connector specs, CLI workflows, and agent security boundaries |
| [Operations runbook](docs/operations.html) & [Development workflow](docs/development-workflow.html) *(repository)* | Headless macOS LaunchAgents, backups, secret storage, branches, and CI |
| [Roadmap](docs/roadmap.html) & [To-do](docs/todo.html) *(repository)* | Current priorities, v1 vs. v2 scope, and open decisions |

---

## License

[MIT](LICENSE) © 2026 Chris Van Buskirk. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party component terms (including `@anthropic-ai/claude-agent-sdk`, which is governed by Anthropic's Legal Agreements rather than MIT).
