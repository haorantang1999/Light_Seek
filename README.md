# Light_Seek

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?logo=windows&logoColor=white)](https://github.com/haorantang1999/Light_Seek/releases)
[![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=111)](https://react.dev/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![AI Chat](https://img.shields.io/badge/AI%20Chat-Multi--Provider-5B5BD6)](https://github.com/haorantang1999/Light_Seek)
[![Swarm Mode](https://img.shields.io/badge/Swarm-Mixture--of--Agents-FF7A45)](https://github.com/haorantang1999/Light_Seek)

English | [简体中文](README.zh-CN.md)

**Open it. Chat. Pick any model.** Light_Seek is a lightweight Windows desktop AI chat app that brings DeepSeek, MiniMax, Kimi, Qwen, and GLM into one window. No backend to deploy, no browser tabs to juggle — just conversation.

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

## Why Light_Seek

- **A chat experience that feels ready on launch**: native Tauri 2 desktop app, fast startup, low footprint. Streaming replies, deep thinking, four effort levels, smart search, link reading, source citations, stop, and continue generation.
- **One window, five providers**: DeepSeek / MiniMax / Kimi / Qwen / GLM, switchable from the composer; "Fetch models" pulls the official model list automatically.
- **Signature Swarm Mode**: 2–6 members answer in parallel, across providers; live floating cards show progress; a manager model synthesizes the final response. When one model is not enough, let the models hold a meeting.
- **Attachments for every provider**: drop images, PDFs, and text files into the composer. DeepSeek uses the Files API; other providers receive inline content (base64 for images/PDF, extracted text for text files).
- **Conversation management**: multiple sessions, auto titles, rename and delete; edit prompts, regenerate, switch message branches, and keep drafts.
- **Rich output**: Markdown, syntax highlighting, KaTeX math, and Mermaid diagrams; copy, read aloud, and one-click Markdown download (single reply / current branch / whole conversation).
- **Prompt enhancement and voice**: rewrite prompts in one click; DeepSeek-only speech input and read-aloud.
- **Local-first**: sessions and attachment originals stay in local IndexedDB; settings and API keys stay in local localStorage; history ZIP import/export is supported (including DeepSeek history exports).
- **Pleasant to look at**: Simplified Chinese and English, light and dark themes, 7 accent colors, responsive layout for narrow windows and mobile.

## Quick start

1. Download the latest installer (`Light_Seek_0.1.4_x64-setup.exe`) or the portable `Light_Seek.exe` from [Releases](https://github.com/haorantang1999/Light_Seek/releases/latest).
2. On first launch, open Settings → General and enter the API key for each provider you want to use (one key per provider, stored only on your machine).
3. Choose a provider and model in the composer and start chatting.
4. Try Swarm Mode: toggle "Swarm mode" in the composer (or prefix with `/swarm`), send a prompt, choose members and a manager model in the lineup dialog, and click Start.

> Windows 10/11 and Microsoft Edge WebView2 Runtime are required (usually already installed).

## Feature matrix

| Feature | Description |
| --- | --- |
| Multi-provider chat | DeepSeek, MiniMax, Kimi, Qwen, GLM — switch inside the composer |
| Swarm mode | One prompt to 2–6 chosen models (cross-provider), live cards, manager synthesis |
| Thinking & search | Thinking toggle, effort levels (low / medium / high / max), smart search, citations |
| Attachments | Images up to 5 MB, PDFs up to 10 MB, text up to 1 MB; all providers supported |
| Conversation tools | Multiple sessions, auto titles, edit, regenerate, branch switching, continue generation |
| Export | Copy, read aloud, Markdown download (single / branch / session) |
| Personalization | Chinese & English, light/dark themes, 7 accent colors, prompt enhancement, voice |
| Model discovery | One-click fetch with automatic filtering of non-chat models (speech, image, embedding, ...) |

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

- **API key stored in plain text**: kept in the WebView's localStorage without encryption. The settings dialog states that the key stays on your machine. Encrypting it via the system credential manager is planned.
- **Model vision capability is not annotated**: the `vision` flag is unset for all preset models (treated as supported), so non-multimodal models fail server-side instead of being blocked locally.
- **Inline attachments are not verified per provider**: whether each provider accepts base64 images/PDFs still needs a real key; inline PDFs are dropped on Qwen's OpenAI channel.
- **Some models reject some parameters**: e.g. `deepseek-v4-pro` does not support server tools and title generation, and third-party models on Qwen's channel reject `thinking_budget`. These are trimmed per model; new errors require adding a flag in `providers.ts`.
- **Swarm members only see the prompt**: no conversation context. Member answers stay in the run's card panel; the panel closes after a successful synthesis and is kept on failure or manual stop so you can review and copy members, but answers are not written to the session or included in exports.
- **Forced-thinking models cannot disable thinking**: models such as MiniMax M4 stream reasoning first; cards show "Thinking" and the reasoning content.
- **Voice is DeepSeek only**: relies on DeepSeek's proprietary ASR/TTS endpoints.
- **Requires WebView2 Runtime**: included with Windows 10/11.

## Data and privacy

Your API key and settings are stored in local localStorage. Conversations and original attachments are stored in local IndexedDB. Sending messages, uploading attachments, and using speech features sends the relevant content to the configured API service.

History import and export in Settings use ZIP archives. After confirmation and successful validation, importing replaces all local conversations and attachments. Exports include conversations and locally available original images, but exclude API keys, settings, and original non-image attachments.

Swarm member answers live only in the cards during a run; they are not written to the session and never appear in exports.

## Keywords / Topics

`windows` · `desktop-app` · `tauri` · `rust` · `react` · `typescript` · `ai-chat` · `llm` · `chatbot` · `multi-provider` · `deepseek` · `qwen` · `minimax` · `kimi` · `glm` · `swarm` · `mixture-of-agents` · `markdown` · `katex` · `mermaid` · `local-first` · `openai-compatible`

## License

[MIT](LICENSE). This project retains the upstream copyright notice `Copyright (c) 2026 DeepSeek`. The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.
