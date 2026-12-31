# Third-Party Notices

`fn internet` itself is licensed under the [MIT License](LICENSE).

Prebuilt desktop installers and single-executable server builds bundle third-party dependencies that carry their own licenses and terms. In particular:

## `@anthropic-ai/claude-agent-sdk`

- **Copyright & License:** © Anthropic PBC. All rights reserved.
- **Governing Terms:** Use is subject to Anthropic's [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) agreements and [Commercial Terms of Service](https://www.anthropic.com/legal/commercial-terms) — **not** the MIT License.
- **How `fn internet` uses it:** `fn internet` bundles only the SDK's JavaScript controller and never bundles or modifies Anthropic's Claude Code binary. Users who enable Claude in `fn internet` install Anthropic's unmodified Claude Code binary themselves and authenticate directly with their own credentials (an Anthropic API key saved in Connections, or their own Claude Code sign-in for interactive use). Scheduled unattended Claude automations require an Anthropic API key.

## Other Bundled Runtime Components

- **Node.js** — MIT License (embedded in packaged single-executable server builds)
- **Tauri** — MIT / Apache-2.0 License (desktop shell)
- **`@modelcontextprotocol/server`** — MIT License
- **`@napi-rs/keyring`** — MIT / Apache-2.0 License (Linux builds statically link `libdbus`, licensed under AFL-2.1 or GPL-2.0-or-later)
- **whisper.cpp and ggml** — MIT License, © The ggml authors (compiled into the desktop shell for voice input, through **`whisper-rs`**, Unlicense)
- **`cpal`** — Apache-2.0 License (the desktop shell's microphone recording)
- **Whisper models** — MIT License, © OpenAI. Not bundled: downloaded on request from Hugging Face's `ggerganov/whisper.cpp` repository, at a pinned revision, and checked by size and SHA-256
- **React, Lucide, Zod, `parse5`, `css-tree`, `ipaddr.js`, `rss-parser`** — MIT / ISC Licenses

Full dependency versions are pinned in [`package.json`](package.json) and [`src-tauri/Cargo.toml`](src-tauri/Cargo.toml).
