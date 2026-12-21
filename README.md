# Light_Seek

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?logo=windows&logoColor=white)](https://github.com/haorantang1999/Light_Seek/releases)
[![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=111)](https://react.dev/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![AI Chat](https://img.shields.io/badge/AI%20Chat-Multi--Provider-5B5BD6)](https://github.com/haorantang1999/Light_Seek)
[![Swarm Mode](https://img.shields.io/badge/Swarm-Mixture--of--Agents-FF7A45)](https://github.com/haorantang1999/Light_Seek)

English | [简体中文](README.zh-CN.md)

**Open it. Chat. Pick any model.** Light_Seek is a lightweight Windows desktop AI chat app that brings DeepSeek, MiniMax, Kimi, Qwen, GLM, and OpenCode Go (Beta) into one window. No backend to deploy, no browser tabs to juggle — just deep, fast, local-first conversation.

> A derivative of [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT License), kept the mature chat UI and streaming pipeline, and added a Tauri desktop shell, a multi-provider adapter layer, swarm mode, and full-provider attachments.

## Screenshots

![Light_Seek main window: multi-model chat, Markdown tables, and in-chat provider switching](docs/screenshots/chat.png)

*Conversation comes first: providers, models, thinking, effort, and smart search are all one click away inside the composer.*

### Swarm Mode

One prompt goes to several models (across providers) simultaneously. Each answer streams into its own live card, and a manager model synthesizes them into a final answer that preserves agreements and disagreements.

| Configure the swarm | Members answer, manager synthesizes |
| --- | --- |
| ![Swarm roster dialog](docs/screenshots/swarm-roster.png) | ![Swarm member cards](docs/screenshots/swarm-cards.png) |

![Swarm summary result](docs/screenshots/swarm-summary.png)

*Not a naive concatenation: the manager compares the answers critically, keeps dissenting views, and gives an actionable conclusion.*

## Why Light_Seek: go deep on chat, not wide into agents

AI apps are quickly turning into sprawling workbenches. Tool calls, task planning, multi-agent orchestration, and automation keep piling into the same window; the chat box becomes a launchpad for tasks, and the experience of simply talking gets pushed aside. Yet what people still use every day is a quiet, effortless window that understands chatting itself.

Light_Seek takes the opposite direction: **it is not an agent platform and does not take over your tasks. It focuses on making the act of chatting excellent.**

- **Conversation is the product**: no elaborate workflows, task boards, or permission systems. Open the window, pick a model, send a message, and spend your time on the conversation.
- **Multiple models exist to serve conversation**: five providers — DeepSeek / MiniMax / Kimi / Qwen / GLM — with models and thinking effort switchable from the composer. Change who you are talking to mid-topic instead of being locked to one model.
- **Swarm Mode enhances chat; it is not agent orchestration**: the same message goes to several models for full independent answers, then a manager model synthesizes consensus and disagreement. There are no tool chains or task handoffs between members; every part serves the quality of this one turn of conversation.
- **The chat details are thorough**: deep thinking, four effort levels, smart search, link reading, source citations, conversation branches, edit-and-resend, continue generation, draft retention, prompt enhancement, voice input and read-aloud.
- **Attachments for every provider**: drop images, PDFs, and text files into the composer. DeepSeek uses the Files API; other providers receive inline content (base64 for images/PDF, extracted text for text files).
- **Effortless management and output**: multiple sessions, auto titles, rename and delete; Markdown, syntax highlighting, KaTeX math, and Mermaid diagrams; copy, read aloud, and one-click Markdown download (single reply / current branch / whole conversation).
- **A local-first, hardened desktop app**: native Tauri 2 window with global hotkey Quick-Ask (`Alt+Space`), full-branch local search (`Ctrl+K`), Windows Credential Manager encryption for API keys, tightened CSP and provider-only HTTP allowlist, and ZIP v4 history import/export (backwards compatible with v1–v3 and DeepSeek exports).
- **Pleasant to look at**: Simplified Chinese and English, light and dark themes, 7 accent colors, responsive layout for narrow windows and mobile.

## Quick start

1. Download the latest installer (`Light_Seek_0.2.0_x64-setup.exe`) or the portable `Light_Seek.exe` from [Releases](https://github.com/haorantang1999/Light_Seek/releases/latest).
2. On first launch, open Settings → General and enter the API key for each provider you want to use (stored encrypted in Windows Credential Manager on desktop, never leaving your machine except to the chosen provider).
3. Choose a provider and model in the composer and start chatting.
4. Try Swarm Mode: toggle "Swarm mode" in the composer (or prefix with `/swarm`), send a prompt, choose members and a manager model in the lineup dialog, and click Start.

> Windows 10/11 and Microsoft Edge WebView2 Runtime are required (usually already installed).

## Feature matrix

| Feature | Description |
| --- | --- |
| Multi-provider chat | DeepSeek, MiniMax, Kimi, Qwen, GLM, and OpenCode Go (Beta, 4 protocols / 32 chat models) — switch inside the composer |
| Swarm Mode v2 | One prompt to 2–6 cross-provider models, optional Round 2 anonymous cross-critique (`Plan A/B/C`), persisted snapshots, and one-click promote member to sibling branch |
| Split-Pane Arena | Send one prompt with full conversation history to 2–3 models side by side, with optional blind mask and pick-winner branch locking |
| Deep reading & follow-up | Highlight-to-ask isolated Margin Threads (with Merge-to-Main), Multi-Snippet Quote Tray (up to 8 quotes), Branch Diff viewer, and long-reply Floating TOC |
| Native desktop & search | Global hotkey Quick-Ask window (`Alt+Space`) with handoff to main window, `Ctrl+K` full-branch local search (auto-activates hidden branches), `/slash` Chat Lenses |
| Read-only micro-renderer | Zero-same-origin `<iframe>` sandbox for HTML/SVG previews, inline SVG toggle & PNG/SVG export, GFM table Copy TSV / UTF-8 BOM CSV / Markdown, code line quoting & clean `diff` copy |
| Attachments & URL reading | Images (5 MB), PDFs (10 MB, client-side `pdfjs-dist` text extraction when needed), text (1 MB); Rust-hardened public URL prefetch with SSRF & DNS re-validation |
| Security & backups | Windows Credential Manager (`keyring`) with automatic migration and fixed-length mask, strict Tauri CSP, provider-only HTTP allowlist, ZIP v4 archives (v1–v3 compatible) & Markdown `<details>` export |

## Development and build

Requires Node.js 22.12+, pnpm, Rust 1.92+, and MSVC build tools on Windows.

```sh
pnpm install
pnpm tauri:dev     # Launch the desktop window (starts the rspack dev server on port 8090)
pnpm tauri:build   # Build the frontend into dist/, then produce the exe and installers
```

| Command            | Description                          |
| ------------------ | ------------------------------------ |
| `pnpm dev`         | Start the frontend dev server only   |
| `pnpm build`       | Build the frontend into `dist/`      |
| `pnpm tauri:dev`   | Launch the desktop window (dev)      |
| `pnpm tauri:build` | Build the exe and installers         |
| `pnpm type`        | Run TypeScript type checks           |
| `pnpm lint`        | Lint with oxlint                     |
| `pnpm format`      | Format with oxfmt                    |

Artifacts:

- Executable: `src-tauri/target/release/Light_Seek.exe`
- Installers: `src-tauri/target/release/bundle/`

Build details, pitfalls, and verification methods are documented in [`HANDOVER.md`](./HANDOVER.md); see [`DOCS.md`](./DOCS.md) for the docs map.

## Adding a provider

[`src/config/providers.ts`](./src/config/providers.ts) is the single source of the API origin, default model, and provider capabilities:

```ts
export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash' },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', serverTools: false },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 32768,
    files: true,              // whether the Files API exists; otherwise attachments are inlined
    thinkingToggle: true,     // whether the thinking toggle is supported
    deepseekExtensions: true, // whether DeepSeek extension fields are supported
    modelsUrl: 'https://api.deepseek.com/models',
  },
  // Append one entry
]
```

Run `pnpm tauri:build` again and the request origin and default model change accordingly. No chat component needs to be touched.
Model-level capabilities are expressed with flags on `ModelConfig`: `vision: false` means images/PDFs are not supported, `serverTools: false` means DeepSeek server tools and title generation are not supported.

## Known limitations

- **Browser dev mode key storage**: on desktop builds, API keys are encrypted via Windows Credential Manager (`keyring`); only plain browser dev mode falls back to `localStorage`.
- **Voice is DeepSeek only**: relies on DeepSeek's proprietary ASR/TTS endpoints.
- **Forced-thinking models cannot disable thinking**: models such as MiniMax M4 and Kimi K3 stream reasoning first.
- **OpenCode Go is experimental BYOK**: certain contributor/zero-quota models may require enabling workspace privacy options in the OpenCode console.
- **Requires WebView2 Runtime**: included with Windows 10/11.

## Data and privacy

On desktop, your API keys are stored encrypted in the Windows Credential Manager (never exported or logged; legacy `localStorage` keys are migrated automatically and wiped only after readback verification succeeds). Non-sensitive UI settings live in `localStorage`, while conversations, margin threads, search indexes, and original attachments stay in local IndexedDB (`DB_VERSION = 12`).

History import and export in Settings use ZIP v4 archives (fully compatible with v1–v3). Importing uses staging + single-transaction replacement; exports include conversations, swarm snapshots, margin threads, and locally available original images, and strictly exclude API keys and settings.

## Keywords / Topics

`windows` · `desktop-app` · `tauri` · `rust` · `react` · `typescript` · `ai-chat` · `llm` · `chatbot` · `multi-provider` · `deepseek` · `qwen` · `minimax` · `kimi` · `glm` · `swarm` · `mixture-of-agents` · `markdown` · `katex` · `mermaid` · `local-first` · `openai-compatible`

## License

[MIT](LICENSE). This project retains the upstream copyright notice `Copyright (c) 2026 DeepSeek`. The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.
