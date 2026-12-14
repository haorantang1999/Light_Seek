# Light_Seek

English | [简体中文](README.zh-CN.md)

A Windows desktop AI chat app that opens straight into a conversation. DeepSeek is the first model provider; other providers can be added through the provider config.

> This project is a derivative of [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT License).
> The chat UI, streaming logic, Markdown rendering, and session storage are kept intact. Only a Tauri desktop shell, branding, and a provider config file were added.

## Install and use

Double-click `Light_Seek.exe` (or the installer). No installation and no backend service are required.

1. On first launch, open Settings → Data and enter your DeepSeek API key.
2. Save it and start chatting. The API key and settings stay on your machine; conversations are stored in local IndexedDB.

## Features

- Multiple conversations with automatic titles, renaming, and deletion; edit prompts, regenerate replies, and switch between message branches.
- Streaming replies, deep thinking, smart search, link reading, and source citations; stop generation or continue eligible replies.
- Upload, paste, or drag and drop attachments; use voice input and read replies aloud.
- Markdown, syntax highlighting, KaTeX math, and Mermaid diagrams.
- Simplified Chinese and English, light and dark themes.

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

## Adding a provider

[`src/config/providers.ts`](./src/config/providers.ts) is the single source of the API origin and default model:

```ts
export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
  },
  // Append one entry, for example:
  // { id: 'openai', label: 'OpenAI-compatible', apiOrigin: 'https://...', defaultModel: '...', enabled: false },
]

export const DEFAULT_PROVIDER_ID = 'deepseek'
```

Run `pnpm tauri:build` again and the request origin and default model change accordingly. No chat component needs to be touched.
Settings → General → Model provider shows the active provider (read-only).

## Known limitations

- **API key stored in plain text**: the API key is currently kept in the WebView's localStorage without encryption.
  The settings dialog states that the key stays on your machine and is never uploaded. Encrypting it via the system credential manager is planned.
- **Requires WebView2 Runtime**: included with Windows 10/11. Launching the exe from an AI coding tool's terminal
  results in a blank window (the tool's sandbox DLL fails WebView2's signature check); double-click the exe instead.

## Data and storage

Your API key and settings are stored in local localStorage. Conversations and original attachments are stored in local IndexedDB. Sending messages, uploading attachments, and using speech features sends the relevant content to the configured API service.

History import and export in Settings use ZIP archives. After confirmation and successful validation, importing replaces all local conversations and attachments. Exports include conversations and locally available original images, but exclude API keys, settings, and original non-image attachments.

## License

[MIT](LICENSE). This project retains the upstream copyright notice `Copyright (c) 2026 DeepSeek`. The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.
