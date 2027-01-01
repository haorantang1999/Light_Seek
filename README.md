<div align="center">

<a href="https://github.com/haorantang1999/Light_Seek/releases/latest">
  <img src="docs/banner.svg" alt="Light_Seek — Lightweight Open-Source Windows Desktop AI Chat Client for DeepSeek, Qwen, MiniMax, Kimi, GLM, and OpenCode Go" width="100%" />
</a>

<h1>Light_Seek</h1>

<p><strong>Open-source, lightweight (~6 MB), local-first Windows desktop AI chat client built with Tauri 2 &amp; Rust.</strong><br/>
Chat with <strong>DeepSeek</strong>, <strong>Qwen</strong>, <strong>MiniMax</strong>, <strong>Kimi</strong>, <strong>GLM</strong>, and <strong>OpenCode Go (Beta)</strong> in one fast native window — with <strong>Swarm Mode v2 (Mixture-of-Agents)</strong>, <strong>Blind Test Arena</strong>, <strong>Margin Threads</strong>, <strong>Office/PDF attachments</strong>, and <strong>Windows Credential Manager</strong> encryption.</p>

<p>
  <a href="https://github.com/haorantang1999/Light_Seek/releases/latest"><img src="https://img.shields.io/github/v/release/haorantang1999/Light_Seek?style=flat-square&color=22d3ee&label=Release" alt="Latest Release" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/releases"><img src="https://img.shields.io/github/downloads/haorantang1999/Light_Seek/total?style=flat-square&color=10b981&label=Downloads" alt="Total Downloads" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/stargazers"><img src="https://img.shields.io/github/stars/haorantang1999/Light_Seek?style=flat-square&color=f59e0b" alt="GitHub Stars" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/releases/latest"><img src="https://img.shields.io/badge/Installer-~6%20MB-0ea5e9?style=flat-square" alt="Windows Installer ~6 MB" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/releases"><img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows 10/11" /></a>
  <a href="https://tauri.app/"><img src="https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="#screenshots--ui-showcase">Screenshots</a> ·
  <a href="#why-light_seek">Why Light_Seek</a> ·
  <a href="#supported-ai-providers--protocols">Providers</a> ·
  <a href="#feature-matrix">Features</a> ·
  <a href="#quick-start--download">Download</a> ·
  <a href="#security--privacy">Security</a> ·
  <a href="#faq">FAQ</a>
</p>

</div>

---

**No backend to deploy. No Docker. No browser tabs to juggle.** Bring your own API keys (BYOK), open Light_Seek, switch models mid-conversation, compare answers side by side, or run a multi-model swarm with built-in web search and anonymous cross-critique.

> Derived from [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT License). Retains the clean streaming chat UI and adds a hardened Tauri 2 desktop shell, multi-provider & multi-protocol adapters, Swarm Mode v2, Split-Pane Arena, Margin Threads, client-side Office/PDF parsing, and encrypted local API key storage.

## Screenshots & UI Showcase

### Multi-Provider AI Chat with Tables, Code & In-Composer Switching

![Light_Seek v0.2.0 main desktop AI chat interface showing DeepSeek, Qwen, MiniMax, Kimi, GLM, and OpenCode Go comparison table with syntax-highlighted TypeScript code block and line numbers](docs/screenshots/chat-en.png)

*Switch providers, models, thinking effort, web search, Swarm Mode, Blind Test Arena, and `/slash` Chat Lenses directly from the composer — zero page reloads.*

### Swarm Mode v2 — Mixture-of-Agents with Cross-Critique & Per-Provider Search

Send one prompt to **2–6 models across different providers** in parallel. Each member can use its own provider's **built-in web search** (`deepseek_web_search`, `web_search_20250305`, Qwen `enable_search`) with current date context. Optionally run **Round 2 anonymous cross-critique** (`Plan A / B / C`) before a manager model synthesizes agreements and disagreements — and promote any member's response into its own sibling branch with one click.

![Light_Seek Swarm Mode v2 expanded snapshot showing three cross-provider model responses, anonymous cross-critique, promote-to-branch buttons, and synthesized consensus](docs/screenshots/swarm-v2.png)

| Configure your multi-model swarm | Live streaming member cards |
| :---: | :---: |
| ![Swarm roster modal to pick 2 to 6 cross-provider models and a manager model](docs/screenshots/swarm-roster.png) | ![Swarm live streaming cards displaying parallel answers from DeepSeek, Qwen, and MiniMax](docs/screenshots/swarm-cards.png) |

### Deep Reading, Branch Diff, Full-Branch Search & Sandbox Preview

| Side-by-Side Branch Diff (`deepseek-flash` vs `qwen4-max`) | `Ctrl+K` Full-Branch Local Search |
| :---: | :---: |
| ![Side-by-side LCS line and word diff modal comparing two AI model responses](docs/screenshots/branch-diff.png) | ![Ctrl+K command palette searching across all sessions and hidden conversation branches with provider filters](docs/screenshots/search-palette.png) |
| **KaTeX Math & Inline SVG / Read-Only Sandbox** | **Native Dark Mode** |
| ![KaTeX math equation and inline SVG diagram preview with SVG and PNG export in Light_Seek](docs/screenshots/katex-sandbox.png) | ![Light_Seek dark theme desktop chat interface with Markdown tables and highlighted code](docs/screenshots/chat-dark.png) |

## Why Light_Seek

Most modern AI apps are turning into heavy, ~150–250 MB Electron agent workbenches packed with task boards, plugin stores, and background daemons. **Light_Seek goes deep on chat itself** — fast, quiet, secure, and effortless to use every single day.

| Aspect | Light_Seek (Tauri 2) | Browser Web Tabs | Heavy Electron / Agent Suites |
| --- | --- | --- | --- |
| **Windows Installer Size** | **~6 MB** (uses native WebView2) | N/A | 100–250 MB+ |
| **Multi-Model Switching** | 8 providers & 4 protocols in-composer | Separate tab per site | Often buried in settings |
| **Multi-Model Synthesis** | **Swarm Mode v2** + **Blind Test Arena** | Manual copy-paste | Rarely included or agent-heavy |
| **API Key Storage** | **Windows Credential Manager (`keyring`)** | Cloud account / cookies | Frequently plaintext JSON / DB |
| **Office & PDF Attachments** | Native Files API + zero-dep `.docx`/`.pptx`/`.xlsx` & PDF text extraction | Varies wildly per provider | Often requires local RAG / Python |
| **Conversation Tree & Diff** | Full branches, **Branch Diff**, **Margin Threads**, `Ctrl+K` hidden-branch search | Usually linear only | Partial |
| **Backend / Cloud Required** | **None (100% local-first, BYOK)** | Cloud-hosted | Often optional server / telemetry |

## Supported AI Providers & Protocols

Configure all keys in **Settings → General**. Every capability is driven by a single source of truth ([`src/config/providers.ts`](src/config/providers.ts)):

| Provider | Preset / Dynamic Models | Protocol / Channel | Built-in Web Search | Attachments & Special Capabilities |
| --- | --- | --- | --- | --- |
| **DeepSeek** | `deepseek-flash`, `deepseek-v4-pro` | Anthropic-compatible (Rust HTTP) | `deepseek_web_search` (Flash) | Files API, URL reading, ASR/TTS voice, DeepSeek thinking toggle |
| **Qwen** (Alibaba DashScope) | `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash` | OpenAI-compatible (browser or optional Rust HTTP) | `enable_search: true` | Vision, `thinking_budget` control, client-side PDF/Office extraction |
| **MiniMax** | `MiniMax-M4`, `MiniMax-M3.1-Flash`, `MiniMax-M3` | Anthropic-compatible (Rust HTTP) | `web_search_20250305` | Vision, forced thinking (`M4`/`M3.1`), toggle thinking (`M3`) |
| **Kimi** (Moonshot AI) | `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3` | Anthropic-compatible (Rust HTTP) | — | Vision, long-context reasoning (always-on thinking) |
| **GLM** (Zhipu AI) | `glm-5.4`, `glm-5.3`, `glm-5.2` | Anthropic-compatible (Rust HTTP) | — | Native PDF (`glm-5.4`), `reasoning_effort`, forced/toggle thinking |
| **OpenCode Go (Beta)** | **32 dynamic chat models** (auto-synced from `/v1/models`) | 4 protocols via Rust HTTP: Anthropic Messages, OpenAI Chat, **OpenAI Responses**, **Google Gemini** | — | Experimental BYOK, adaptive/budget thinking, `/v1/usage` key verification |
| **Cheaper Inference** | `claude-haiku-4.5`, `gpt-5.4-mini` | OpenAI Chat (Rust HTTP) | — | Text, local document extraction |
| **FreeAI** | `auto/chat:free`, `auto/coding:free`, `auto/reasoning:free` | OpenAI Chat (Rust HTTP) | — | Text, local document extraction |

For Cheaper Inference or FreeAI, select the provider in Settings and enter its own API key. Verification requests up to one output token and may incur a [Cheaper Inference charge](https://www.cheaperinference.com/docs). FreeAI Auto can route each request to a different model. [Some providers may train on submitted content](https://www.freeai.com/privacy), including extracted document text.

> **Full-provider Office & document support**: Drop `.docx`, `.pptx`, `.xlsx`, `.pdf`, images (up to 5 MB), or text files (up to 1 MB) onto the composer. DeepSeek uses its Files API (and automatically falls back to client-side OOXML extraction for text-only `deepseek-v4-pro` when rich-layout files contain images). Every other provider receives inline base64 images/PDFs or client-side extracted text via zero-dependency `fflate` / `pdfjs-dist`.

## Feature Matrix

| Category | Capabilities |
| --- | --- |
| **Swarm Mode v2 (MoA)** | Dispatch one prompt to 2–6 cross-provider models in parallel; per-member built-in web search + current date context; optional Round 2 anonymous cross-critique (`Plan A/B/C`); persisted `swarmSnapshot`; one-click **Promote to Branch** |
| **Split-Pane Blind Arena** | Send one prompt with full multi-turn history to 2–3 models side by side; optional blind masking (`Candidate A/B/C`); pick-winner branch locking while preserving losing answers as sibling branches |
| **Deep Reading & Follow-Up** | Highlight-to-ask isolated **Margin Threads** (zero main-thread pollution, one-click **Merge to Main**), **Multi-Snippet Quote Tray** (up to 8 snippets across replies), **Branch Diff** modal (LCS line + word diff), floating **TOC / Minimap** |
| **Native Desktop Productivity** | Global hotkey **Quick-Ask** floating window (`Alt+Space`) with handoff to main chat, **`Ctrl+K` full-branch local search** (auto-activates hidden branches), `/slash` **Chat Lenses** (`/concise`, `/devil`, `/review`, `/bilingual` + custom) |
| **Rich Markdown & Sandbox** | Syntax highlighting, **KaTeX math**, **Mermaid diagrams**, inline SVG preview + SVG/PNG export, zero-`allow-same-origin` `<iframe>` **HTML/SVG read-only sandbox**, GFM table **TSV / UTF-8 BOM CSV / Markdown** copy, code line-number quoting & clean `diff` copy |
| **Attachments & URL Reading** | Images (5 MB), PDFs (10 MB, `pdfjs-dist` extraction fallback), Office `.docx`/`.pptx`/`.xlsx` (32 MB, zero-dep OOXML), text (1 MB); Rust-hardened public URL prefetch with SSRF & DNS re-validation |
| **Backups & Customization** | ZIP **v4** import/export (backwards compatible with v1–v3 & DeepSeek exports), Markdown download with optional `<details>` for swarm/margin threads, English & Simplified Chinese, Light/Dark themes, **7 accent colors** |

## Quick Start & Download

1. Download the latest Windows release from **[Releases](https://github.com/haorantang1999/Light_Seek/releases/latest)**:
   - Installer (recommended): `Light_Seek_0.2.0_x64-setup.exe` (~6 MB)
   - MSI package: `Light_Seek_0.2.0_x64_en-US.msi` (~7.4 MB)
   - Portable executable: `Light_Seek.exe` (~16.7 MB, no installation needed)
2. Open **Settings → General** and enter your API key(s) for any provider you use. Keys are stored encrypted in the **Windows Credential Manager**.
3. Pick a provider and model right inside the composer and start chatting.
4. Try **Swarm Mode**: toggle the Swarm icon (or prefix `/swarm`), pick 2–6 models + a manager model, toggle web search or cross-critique if desired, and hit **Start**.
5. Try **Quick-Ask**: press `Alt+Space` anywhere on Windows to summon the floating mini chat window (customizable in Settings).

> **System requirements**: Windows 10/11 and Microsoft Edge WebView2 Runtime (pre-installed on modern Windows).

## Security & Privacy

Light_Seek is **100% local-first** with zero telemetry and zero intermediary servers. Your requests go directly from your machine to the official provider endpoint you choose.

- **Encrypted API Key Storage**: Desktop builds store API keys in the **Windows Credential Manager** via Rust `keyring` (service `com.lightseek.desktop`), with automatic verified migration from legacy `localStorage` plaintext keys and fixed-length masking (`••••••••••••`) in the UI.
- **Hardened Tauri 2 Shell**: Strict non-null Content Security Policy (CSP), provider-only HTTP allowlist (`capabilities/default.json`) covering only the 8 official API origins, and explicit `dragDropEnabled: false` for native WebView2 drag-and-drop.
- **SSRF-Safe URL Prefetch**: Public URL reading runs inside Rust (`fetch_public_url`) with static SSRF checks, DNS resolution pinning (`resolve_to_addrs`), per-hop redirect re-validation, and strict 8s / 512 KB limits.
- **Isolated Preview Sandbox**: HTML/SVG previews run inside `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` — **never** `allow-same-origin` — with zero external network access by default.
- **Local Data & Safe Backups**: Conversations, margin threads, search indexes, and original attachments live in local IndexedDB (`DB_VERSION = 12`). ZIP v4 exports **never** include API keys or account settings.

## FAQ

<details>
<summary><strong>Is Light_Seek free, and do I need to host a backend or Docker container?</strong></summary>
<p>Yes, Light_Seek is completely free and open-source (MIT License). There is no backend, database server, or Docker container to deploy — just download the ~6 MB Windows installer, plug in your own API keys (BYOK), and chat directly with official model APIs.</p>
</details>

<details>
<summary><strong>Can I compare DeepSeek, Qwen, MiniMax, Kimi, and GLM responses side by side?</strong></summary>
<p>Yes! Light_Seek offers two multi-model modes: <strong>Split-Pane Blind Arena</strong> (compare 2–3 models side by side with full multi-turn history and optional blind labels) and <strong>Swarm Mode v2</strong> (send one prompt to 2–6 models, run optional Round 2 anonymous cross-critique, and synthesize a unified conclusion with consensus and disagreements).</p>
</details>

<details>
<summary><strong>Does Swarm Mode support web search for each model?</strong></summary>
<p>Yes. When web search is enabled in the Swarm roster dialog (synced with the composer toggle), each member automatically enables its own provider's native web search tool (DeepSeek Flash <code>deepseek_web_search</code>, MiniMax <code>web_search_20250305</code>, Qwen <code>enable_search</code>) and receives the current date context. Models without native search skip it gracefully.</p>
</details>

<details>
<summary><strong>Can I attach Word (.docx), PowerPoint (.pptx), Excel (.xlsx), and PDF files?</strong></summary>
<p>Yes. Light_Seek includes a zero-dependency client-side OOXML extractor for <code>.docx</code>, <code>.pptx</code>, and <code>.xlsx</code> files plus <code>pdfjs-dist</code> fallback text extraction for PDFs. DeepSeek uses its Files API when supported and automatically falls back to inline extracted text for text-only models like <code>deepseek-v4-pro</code>.</p>
</details>

<details>
<summary><strong>How does Light_Seek protect my API keys on Windows?</strong></summary>
<p>On the desktop app, API keys are encrypted in the OS-level Windows Credential Manager via Rust <code>keyring</code>. They are never written to logs, never included in ZIP/Markdown exports, and displayed only as fixed-length masks in Settings.</p>
</details>

<details>
<summary><strong>How is Light_Seek different from multi-agent frameworks or heavy AI workbenches?</strong></summary>
<p>Light_Seek intentionally stays focused on <strong>deep, pure chat</strong> — no complex task orchestration, autonomous file-writing loops, or plugin bloat. Every feature (Margin Threads, Quote Tray, Branch Diff, Swarm v2, Blind Arena, Quick-Ask, <code>Ctrl+K</code> Search) exists to make thinking and reading inside conversations faster and clearer.</p>
</details>

## Development & Build from Source

Requires **Node.js 22.12+**, **pnpm**, **Rust 1.92+**, and **MSVC build tools** on Windows.

```sh
pnpm install
pnpm tauri:dev     # Launch desktop app with live reload (rspack dev server on :8090)
pnpm tauri:build   # Build frontend dist/ and package exe / NSIS / MSI installers
```

| Command | Description |
| --- | --- |
| `pnpm dev` | Start frontend dev server only |
| `pnpm build` | Build production frontend into `dist/` |
| `pnpm type` | TypeScript type check (`tsc`) |
| `pnpm lint` | Lint with `oxlint` |
| `pnpm test` | Run unit tests (90 tests across 36 suites) |
| `pnpm format` | Format with `oxfmt` |
| `pnpm tauri:dev` | Launch Tauri desktop window (dev) |
| `pnpm tauri:build` | Build Windows `.exe`, NSIS, and `.msi` installers |

Additional verification: `cargo test` in `src-tauri/` (2 Rust SSRF tests) and `verify/attachment-policy.check.mjs` (510 states, 11,985 transitions exhaustive check).

Build details and architecture notes are documented in [`HANDOVER.md`](HANDOVER.md); see [`DOCS.md`](DOCS.md) for the complete docs map and [`CHANGES.md`](CHANGES.md) for the changelog.

## Adding a New Provider

[`src/config/providers.ts`](src/config/providers.ts) is the single source of truth for API origins, default models, and model capabilities:

```ts
export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash', vision: true },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', vision: false, serverTools: false },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 32768,
    files: true,
    thinkingToggle: true,
    deepseekExtensions: true,
    modelsUrl: 'https://api.deepseek.com/models',
    search: 'deepseek',
  },
  // Append a new provider entry — no chat UI changes required
]
```

## Known Limitations

- **Voice input/read-aloud is DeepSeek only**: depends on DeepSeek's proprietary ASR/TTS endpoints.
- **Forced-thinking models cannot disable thinking**: e.g., `MiniMax-M4`, `MiniMax-M3.1-Flash`, `kimi-k3*`, `glm-5.4`, `glm-5.3`.
- **OpenCode Go is experimental BYOK**: certain zero-quota/contributor models may require enabling workspace privacy options in the OpenCode console.
- **Browser dev mode key storage**: only plain web dev mode falls back to `localStorage`; desktop builds always use Windows Credential Manager (`keyring`).
- **Windows-focused**: macOS/Linux builds are not currently packaged (contributions welcome!).

## Contributing & Support

If Light_Seek saves you time or simplifies your multi-model workflow, please consider giving the repository a **Star** — it helps more developers discover a fast, private, lightweight alternative to bloated AI clients.

Bug reports, feature ideas, and pull requests are welcome via [GitHub Issues](https://github.com/haorantang1999/Light_Seek/issues).

## Topics / Keywords

`windows-ai-chat` · `deepseek-desktop-client` · `tauri-2` · `rust` · `react-18` · `typescript` · `multi-model-ai-chat` · `byok` · `local-first` · `mixture-of-agents` · `swarm-mode` · `llm-arena` · `deepseek` · `qwen` · `minimax` · `kimi` · `glm` · `opencode-go` · `openai-compatible` · `anthropic-compatible` · `docx-pdf-ai` · `markdown-katex-mermaid`

## License

[MIT](LICENSE) — retains upstream notice `Copyright (c) 2026 DeepSeek`. The build copies `LICENSE` into `dist/LICENSE`; include it when redistributing. Third-party dependencies are subject to their respective licenses.
