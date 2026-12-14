# Light_Seek

English | [简体中文](README.zh-CN.md)

A Windows desktop AI chat app that opens straight into a conversation. It supports five providers — DeepSeek, MiniMax, Kimi, Qwen and GLM — switchable right in the chat box.

> This project is a derivative of [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT License).
> The chat UI, streaming logic, Markdown rendering, and session storage are kept intact. A Tauri desktop shell, a multi-provider adapter layer, and a set of features were added.

## Install and use

Double-click `Light_Seek.exe` (or the installer). No installation and no backend service are required.

1. On first launch, open Settings → General and enter the API key for the current provider (one key per provider).
2. Switch providers with the "Model vendor" dropdown in the chat box, pick a model with the "Model" dropdown, and choose a thinking effort.
3. Save it and start chatting. The API key and settings stay on your machine; conversations are stored in local IndexedDB.

## Features

- **Five providers**: DeepSeek / MiniMax / Kimi / Qwen / GLM, switchable in the chat box; API keys are stored per provider.
- **Models**: Settings → "Fetch models" pulls the official model list and automatically filters out non-chat models (speech, image, embedding, and so on).
- **Thinking effort**: four levels — low / medium / high / max.
- **Attachments**: paste, drag and drop, or upload images, PDFs and text files. DeepSeek uses the Files API; other providers send attachments inline (images up to 5 MB, PDFs up to 10 MB, text up to 1 MB).
- **Swarm mode**: the same prompt goes to 2–6 models you pick (across providers), each giving a full answer shown in live cards, and a manager model synthesizes at the end.
- Multiple conversations with automatic titles, renaming, and deletion; edit prompts, regenerate replies, and switch between message branches.
- Streaming replies, deep thinking, smart search, link reading, and source citations; stop generation or continue eligible replies.
- One-click Markdown download (a single reply / the current branch / the whole conversation).
- Prompt enhancement; voice input and read-aloud (voice is DeepSeek only).
- Markdown, syntax highlighting, KaTeX math, and Mermaid diagrams; Simplified Chinese and English, light and dark themes, and 7 accent colors.

## Development and build

Requires Node.js 22.12+, pnpm, Rust 1.92+, and MSVC build tools on Windows.

```sh
pnpm install
pnpm tauri:dev     # Launch the desktop window (starts the rspack dev server on port 8090)
pnpm tauri:build   # Build the frontend into dist/, then produce the exe and installers
```

| Command            | Description                       |
| ------------------ | --------------------------------- |
| `pnpm dev`         | Start the frontend dev server only |
| `pnpm build`       | Build the frontend into `dist/`   |
| `pnpm tauri:dev`   | Launch the desktop window (dev)   |
| `pnpm tauri:build` | Build the exe and installers      |
| `pnpm type`        | Run TypeScript type checks        |
| `pnpm lint`        | Lint with oxlint                  |
| `pnpm format`      | Format with oxfmt                 |

Artifacts:

- Executable: `src-tauri/target/release/Light_Seek.exe`
- Installers: `src-tauri/target/release/bundle/`

Build details, pitfalls, and verification methods are documented in [`HANDOVER.md`](./HANDOVER.md).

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
- **Some models reject some parameters**: e.g. `deepseek-v4-pro` does not support server tools and title generation, and third-party models on Qwen's channel reject `thinking_budget`. These are now trimmed per model; new errors require adding a flag in `providers.ts`.
- **Swarm members only see the prompt**: no conversation context; member answers are not written to the session and cannot be reviewed after the cards close.
- **Voice is DeepSeek only**: it relies on DeepSeek's proprietary ASR/TTS endpoints.
- **Requires WebView2 Runtime**: included with Windows 10/11.

## Data and storage

Your API key and settings are stored in local localStorage. Conversations and original attachments are stored in local IndexedDB. Sending messages, uploading attachments, and using speech features sends the relevant content to the configured API service.

History import and export in Settings use ZIP archives. After confirmation and successful validation, importing replaces all local conversations and attachments. Exports include conversations and locally available original images, but exclude API keys, settings, and original non-image attachments.

Swarm member answers live only in the cards during a run; they are not written to the session and never appear in exports.

## License

[MIT](LICENSE). This project retains the upstream copyright notice `Copyright (c) 2026 DeepSeek`. The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.
