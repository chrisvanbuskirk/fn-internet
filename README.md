# fn internet

> **Early alpha — active solo development.** Interfaces, storage, and packaging are still evolving. External pull requests and issue reports are not open yet until the first stable release.

**fn internet** is a local-first content and agent application: the websites, podcasts, YouTube channels, and social accounts you choose, in one desktop app with a built-in personal server and an on-board agent powered by your own **Claude Code**, **Codex**, or **Grok Build**.

Everything lives in a single SQLite library on your computer—no SaaS middleman, no remote trackers, and no opaque engagement algorithm. Keep the app running on a home Mac or headless host to read, listen, and chat with your library from your iPhone, iPad, or another Mac over your private Tailscale tailnet.

---

## Features

- **Distinct sections, plain reader UI** — Dedicated spaces for **Websites** (RSS/Atom), **Podcasts** (RSS), **YouTube**, and a unified **People** section for everyone you follow on **X**, **Bluesky**, and **Mastodon** (narrowed by network when you want), plus **Saved**, **Connections**, and an optional combined **Everything** archive.
- **Finite daily selection (`Today`)** — A bounded daily edition (up to 20 items, balanced across active sections by kind with plain-word ranking reasons) that stays stable across reloads and refreshes until you ask for a **New selection**.
- **Customizable `Home` view (macOS)** — Renders your daily selection in a locked, network-free frame with 10 built-in themes, optional scheduled theme changes, and live natural-language remixing via the on-board agent (with Undo).
- **Everyday reading workflow** — Full-text library search (SQLite FTS5), **Mark all read**, **Save any URL** to read later without adding a feed, collapsible website **folders**, nested **OPML** import/export, a built-in Browser view / Page pane, keyboard navigation (`J`/`K`, `M`, `S`, `O`, `⌘R`), and configurable retention limits.
- **Social without the noise** — **People** unifies everyone you follow across X, Bluesky, and Mastodon with local favorites and pauses; Mastodon **Mentions** stay separate from your library; paid X collection uses a persistent daily budget cap you control.
- **Podcasts** — Local audio downloads, persistent player with speed and position memory, chapters, transcripts, local Whisper transcription, audio clip export, synced **Up Next** queue, and automatic or manual sponsor skipping.
- **On-board agent with confirmation cards** — Invokes your own locally installed Claude Code, Codex, or Grok Build CLI to answer questions across your library, search transcripts and notes, and propose changes. Every state-changing or cost-bearing action waits on an explicit confirmation card, and per-section sharing controls decide what the agent may read.
- **Private Tailnet API & Universal Apple Client** — Versioned `/api/v1` HTTP API with an OpenAPI 3.1 contract (`1.68.0`), one-click private **Tailscale Serve** sharing (never public Funnel), OAuth 2.0 + PKCE device sign-in and QR pairing approved on the host, tailnet discovery for iOS, macOS, and Android peers, incremental `/changes` sync, and a universal SwiftUI app for **iPhone, iPad, and Mac Catalyst** in [`clients/iphone/`](clients/iphone/).
- **Desktop packaging & signed updater (upcoming releases)** — Release workflows are wired up for macOS (signed and notarized Apple Silicon & Intel `.dmg`), Windows (`.exe`), and Linux (`.deb`, `.rpm`, `.AppImage`) with `SHA256SUMS.txt` and Ed25519-signed in-app updates that only install when you click **Install and restart**. Prebuilt installers are not published yet; build from source for now.
- **CLI & MCP server** — Machine-readable JSON CLI (`dist/adapters/cli.js`) and a local stdio MCP server (`dist/adapters/mcp.js`) exposing 18 curated tools from the shared core.

---

## Install

There are no published installers yet—for now, build and run fn internet from source.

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

On macOS with a local Apple Development certificate, `npm run desktop:signed` builds and verifies a signed `.app` bundle. See [The desktop app](https://fninter.net/docs/desktop.html) for platform packaging details.

#### 3. Try the synthetic demo server

If you want to explore the API or develop the UI without connecting real feeds or accounts:

```bash
npm run demo
```

The demo server starts on `http://127.0.0.1:4399` with a fully synthetic library and scripted agent—nothing leaves your machine. To run the React UI dev server alongside it:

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

On macOS, `scripts/install-macos.mjs` can install reproducible user `LaunchAgent` jobs (`com.fn-internet.web` and `com.fn-internet.refresh`). See the [Operations runbook](https://fninter.net/docs/operations.html) before deploying; do not run headless services alongside the desktop app against the same library and port.

### Upcoming Prebuilt Desktop Installers

Prebuilt desktop installers are not published on [GitHub Releases](https://github.com/chrisvanbuskirk/fn-internet/releases) yet, but the release pipeline (`v*` tags) is wired up to build and verify them:

| Platform | Package | Notes |
| --- | --- | --- |
| **macOS (Apple Silicon & Intel)** | `.dmg` | Developer ID signed and notarized; in-place updates preserve Keychain access |
| **Windows (x64)** | NSIS `.exe` | Unsigned in early releases; Windows SmartScreen may prompt on first run |
| **Linux (x64)** | `.deb`, `.rpm`, `.AppImage` | AppImage supports in-app signed updates; `.deb`/`.rpm` update via package reinstall |

Tagged releases will include `SHA256SUMS.txt` and `THIRD_PARTY_NOTICES.md`. Release desktop builds check GitHub Releases quietly on startup and on request in **Settings → About & Updates**, verify update archives against an embedded Ed25519 public key before touching disk, and never install without your click on **Install and restart**.

---

## Apple Companion App (iPhone, iPad, and Mac Catalyst)

The open-source SwiftUI client lives in [`clients/iphone/`](clients/iphone/) (`FnInternet.xcodeproj`, default bundle ID `com.fninternet.reader`). It runs natively on iPhone, iPad (adaptive 3-column split view), and Mac Catalyst over your private Tailscale tailnet:

- **Offline-first reading & incremental sync** (`GET /api/v1/changes`, ETag-cached images, full-text search, source & folder filters, Save URL, and an iOS Share Extension)
- **Native YouTube & Podcast playback** (YouTube chapters + YouTube app handoff; background podcast audio with Lock Screen/AirPods controls, chapters, follow-along transcripts, offline downloads, sponsor skipping, and two-way offline-queued progress sync)
- **On-board Agent Chat** (live NDJSON streaming, native SwiftUI Markdown & tables, clickable article and podcast-timestamp citations, confirmation cards, Undo, model picker, and one-tap `+` / **Add all** feed suggestions)
- **Sources & Directory browser** plus upright VisionKit QR pairing and Mac Catalyst Quick pairing

To build for a physical device, open `clients/iphone/FnInternet.xcodeproj` in Xcode, choose your own signing team and bundle ID, and run the **FnInternet** scheme.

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

Account setup, credentials, schedules, retention rules, card approvals, and paid X collection stay in the desktop app and local CLI rather than over MCP. See [MCP server](https://fninter.net/docs/mcp.html) for the complete tool table and boundaries.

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
| `src/core/` | Shared service, SQLite schema/store, ranking/editions, schedules, retention, agent runtime & tool policy, credentials, devices, OAuth/PKCE login |
| `src/connectors/` | Feed and provider fetchers/normalizers (website RSS/Atom, podcast RSS, YouTube, X, Bluesky, Mastodon, signed-in sites) and isolated feed-reader worker |
| `src/adapters/` | HTTP API server (`web.ts`), JSON CLI (`cli.ts`), and stdio MCP server (`mcp.ts`) |
| `ui/` | Desktop React + TypeScript interface talking exclusively to the local HTTP API |
| `src-tauri/` | Rust Tauri desktop shell: bundled server lifecycle, menu bar/tray, Tailscale Serve & discovery, signed updater, isolated Browser pane, and locked Home frame |
| `clients/iphone/` | Universal SwiftUI client (iPhone, iPad, Mac Catalyst) + iOS Share Extension using `/api/v1` over Tailscale |
| `server-assets/` | Versioned OpenAPI specification ([`openapi.json`](server-assets/openapi.json)) and static policy notices |
| `docs/` | Self-contained HTML documentation guides (start at [`docs/index.html`](docs/index.html)) |
| `website/` | The site at [fninter.net](https://fninter.net): an Astro project that builds one page about the app and publishes the guides under `/docs/` |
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

Run the full TypeScript typecheck, UI typecheck, and Node test suite (synthetic fixtures and temporary databases only—no live network or model calls):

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
- Keep development work in an isolated checkout/worktree and data directory—never switch a serving installation off `main`.
- Coding agents should read [AGENTS.md](AGENTS.md) before editing.

---

## Documentation

**18 user and developer guides** are published at **[fninter.net/docs](https://fninter.net/docs/)**, beside [the page about the app](https://fninter.net). All **36 self-contained, offline HTML guides**—including working plans, the roadmap, project status, and the to-do list that stay repository-only—live in [`docs/`](docs/) with no external dependencies, and the site is built from those files (see [`website/`](website/)). Because GitHub renders `.html` files as source code, read the published guides at `fninter.net/docs/` or open any guide locally in a browser from a checkout:

```bash
open docs/index.html
```

*(On Linux or Windows, open `docs/index.html` in any browser.)*

| Guide | Topic |
| --- | --- |
| [Documentation index](https://fninter.net/docs/) | Full project map and first-run setup guide |
| [Overview](https://fninter.net/docs/overview.html) | Product scope, feature walkthrough, and common commands |
| [The desktop app](https://fninter.net/docs/desktop.html) | Tauri shell, bundled server, Home frame, Browser view, OPML, updater, and builds |
| [Architecture](https://fninter.net/docs/architecture.html) | Shared core boundaries, storage, ranking, and trust model |
| [System map](https://fninter.net/docs/system-map.html) | Diagrams of running processes, tailnet networking, and trust boundaries |
| [Private HTTP API](https://fninter.net/docs/api.html) | Every `/api/v1` route, scopes, sync cursors, and Apple client notes ([OpenAPI](server-assets/openapi.json)) |
| [MCP server](https://fninter.net/docs/mcp.html) | Connecting MCP clients, all 18 offered tools, and why the rest stay local |
| [Connectors](https://fninter.net/docs/connectors.html) & [YouTube Music](https://fninter.net/docs/youtube-music.html) | Website, Podcast, YouTube, X, Bluesky, Mastodon, and signed-in site capabilities |
| [Account setup](https://fninter.net/docs/account-setup.html) | X and YouTube OAuth setup, callback URLs, scopes, and costs |
| [Bluesky](https://fninter.net/docs/bluesky.html), [Mastodon](https://fninter.net/docs/mastodon.html), [Your X feed](https://fninter.net/docs/x-feed.html) | Social connector setup, budgets, ranking, and mentions |
| [Your accounts](https://fninter.net/docs/channels.html) | Letting the on-board agent read or post via X, Bluesky, and Mastodon |
| [Agent workflows](https://fninter.net/docs/agent-workflows.html) | On-board agent, CLI workflows, automations, and library research |
| [Prompt injection](https://fninter.net/docs/prompt-injection.html) | Untrusted content boundaries and agent safety rules |
| [Operations runbook](https://fninter.net/docs/operations.html) | macOS LaunchAgents, Tailscale Serve, backups, secret storage, and recovery |
| [Development workflow](https://fninter.net/docs/development-workflow.html) | Branches, PRs, CI runners, and editing the guides |
| [Roadmap](docs/roadmap.html) & [To-do](docs/todo.html) *(repository-only)* | Current priorities, v1 vs. v2 scope, and open decisions |

---

## License

[MIT](LICENSE) © 2026 Chris Van Buskirk. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party component terms (including `@anthropic-ai/claude-agent-sdk`, which is governed by Anthropic's Legal Agreements rather than MIT).
