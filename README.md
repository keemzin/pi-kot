# pi-kot

<img width="1920" height="909" alt="image" src="https://github.com/user-attachments/assets/521d380a-3e69-44a1-8541-4b07d6f4121e" />

> A browser-based UI wrapper for the [pi coding agent](https://pi.dev)

pi-kot wraps the `@earendil-works/pi-coding-agent` SDK in an HTTP bridge with a React-based web UI. It exposes the agent's capabilities through REST, SSE, and WebSocket, giving you a fully interactive chat-and-terminal environment in your browser — no desktop app required.

Changes and SDK upgrades are tracked in [CHANGELOG.md](./CHANGELOG.md).

---

## Motivation

pi-kot was created because I was looking for an agentic harness with minimal token usage and high customization — one that behaves the way I want and looks the way I want. I've used many, and I really like Hermes, but I'm in love with Pi.

Originally, I pushed Qwen3.6-35B-A3B to its absolute limit to build pi-kot on an RTX 3060 12GB VRAM running Qwen3 through llama.cpp with turboquant by [TheTom](https://github.com/TheTom/llama-cpp-turboquant), keeping context around 120k. That got about 19-25 tps — painfully slow — but it stayed stable: no failures, no tool-calling loops. About 90% of pi-kot was originally built with Qwen3.6-35B-A3B.

Now I've moved to **Polystrata Qwen4** — so far so good, and it makes maintaining and iterating on pi-kot much faster.

This project was built out of **love and curiosity**.

---

## Features

| Feature | Description |
| --- | --- |
| **💬 Chat** | Full agent conversation with streaming, markdown rendering, code blocks with syntax highlighting, diff views, and KaTeX math — no intermediate adapter, SDK types consumed directly |
| **💭 Lightweight Chat Mode** | Dedicated **Chats** sidebar section with zero coding-tool prefill (no `AGENTS.md`, skills, shell, or file tools), optional one-way **Web** toggle (`donsetch` / `pi-web-access`), Artifacts, and streamlined UI panels |
| **🗂️ Trail / Tool Grouping** | Consecutive tool calls collapse into a single **Trail** card. In-between agent reasoning appears as collapsible **Justification** steps with a chain-of-thought view that follows the agent live |
| **🌐 Internationalization** | Full multi-language support (**English** & **简体中文 / Simplified Chinese**), auto-detected from browser locale or configurable in Settings |
| **🖥️ Terminal** | Multi-tab xterm.js terminal with persistent PTY sessions, **touch gestures** (long-press+drag arrows, double-tap Tab, 3-finger paste), and a mobile quick-keys bar |
| **📁 File Explorer** | Browse, read, edit, and manage files in your project workspace with auto-refresh on agent edits, folder drag-and-drop uploads, drag-to-move, and ZIP downloads |
| **💻 Codemode** | Native JavaScript tool orchestration (`createCodemodeExtension`) with compact `api()` lookups, nested call rows, and sandboxed loops/batch reads |
| **🔧 MCP Support** | SDK-native `mcp.json` (`createMcpExtension` + `createToolSearchExtension`) with per-server **Exposure** modes (`Codemode`, `Deferred`, `Direct`, `Hidden`), description, timeout, and `/mcp` shortcut |
| **⌨️ Interactive Extension UI** | Hosts `ctx.ui.custom()` TUI extension screens right above the composer with ANSI colors, desktop keyboard capture, mobile thumb key bar, and safe `Esc` close |
| **💾 Persistent UI Prefs** | Theme, language, extension UI mode, sticky header, token usage toggle, image compression, trail view — saved **server-side** in `~/.pi/agent/ui-settings.json` (`~/.pi/agent-dev/ui-settings.json` in `PIKOT_MODE=dev`). Survives browser cache clears and device switches |
| **🧩 Orchestration** | Multi-agent workflows — supervise sub-agents, delegate tasks, inspect results |
| **🔐 Auth** | Password-based login, API key support, signed session tokens |
| **📱 Mobile-friendly** | PWA-ready, adaptive layout, touch gestures, mobile actions sheet, virtual keyboard support |
| **🔄 Session persistence** | Sessions survive restarts via JSONL on disk; full chat history stays visible across compaction with inline markers; 15s SSE heartbeats keep backgrounded tabs connected |
| **🎨 Unified Theme System** | Consistent light/dark theme tokens across panels, modals, inputs, and terminal chrome |
| **🔌 Remote Access** | Built-in tunnel helper UI for exposing local pi-kot traffic via supported providers, with install checks, diagnostics, and one-click start/stop |
| **🛰️ Remote SSH (Experimental)** | Connect to a remote host via system `ssh` (key/agent auth), browse and mount a remote folder as a workspace, load remote `AGENTS.md` / `CLAUDE.md`, run agent coding tools, File Explorer, Git panel, and a plain remote login shell over a single multiplexed connection |
| **📦 Extensions** | Discover and install pi extensions from the UI — some features only appear after installing the right extension |
| **🎨 Artifacts** | Agent-created HTML, SVG, Mermaid diagrams, and other files render inline in chat via double-sandboxed previews |
| **📎 Per-Turn Changes & Composer Bar** | Per-turn changes card with live `+N −M` deltas and `A`/`M` badges, plus a composer status bar with project switcher (new sessions), branch picker, and repo-wide pending changes popover |
| **✈️ Fly-to-Top Anchor** | Smooth prompt anchoring that flies your message to the top upon submit, keeping streaming responses comfortably in focus |

---

## Quick Start

> [!IMPORTANT]
> **`npx pi-kot` / npm publishing is obsolete.** Use the self-contained installer below — it bundles Node.js 22 and all production dependencies, so you don't need Node or npm installed.

### Install (one command)

**macOS / Linux:**

```bash
curl -fsSL https://github.com/keemzin/pi-kot/releases/latest/download/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://github.com/keemzin/pi-kot/releases/latest/download/install.ps1 | iex
```

Supported platforms: macOS (`arm64`, `x64`), Linux glibc (`x64`, `arm64`), and Windows (`x64`, `arm64`). Re-run the same command anytime to update (keeps your sessions, workspaces, and `~/.pi` config).

### Run

Wherever you run `pi-kot`, **that folder is automatically mounted as a project workspace** — no need to pass `--workspace`:

```bash
cd ~/my-project
pi-kot

# Open http://localhost:3333
```

With options:

```bash
pi-kot --password secret
pi-kot --port 4000 --host 127.0.0.1 --password secret
pi-kot --help
```

Available flags:

| Flag | Description | Default |
| --- | --- | --- |
| `--port <n>` | Port to listen on | `3333` |
| `--host <h>` | Host/interface to bind to | `0.0.0.0` |
| `--password <pw>` | Enable UI password auth | — |
| `--api-key <key>` | Static API key for scripts/CI | — |
| `--workspace <path>` | Override the default workspace root (optional — current folder auto-mounts automatically) | `~/.pi-kot/workspace/default` |
| `--log-level <level>` | Logging level | `info` |
| `--help, -h` | Show help | — |
| `--version, -v` | Show version | — |

All flags can also be set via environment variables: `PORT`, `HOST`, `UI_PASSWORD`, `API_KEY`, `WORKSPACE_PATH`, `LOG_LEVEL` (full reference in [Configuration](#configuration)).

### Uninstall

Removes the installed app and launcher while keeping user data (`~/.pi-kot` sessions/workspaces and `~/.pi`):

**macOS / Linux:**

```bash
curl -fsSL https://github.com/keemzin/pi-kot/releases/latest/download/install.sh | sh -s -- --uninstall
```

**Windows (PowerShell):**

```powershell
& ([scriptblock]::Create((irm https://github.com/keemzin/pi-kot/releases/latest/download/install.ps1))) -Uninstall
```

### Dev mode (from source)

```bash
npm run dev

# Backend on :3332, UI at http://localhost:5173 (Vite proxies /api → :3332)
```

### Production (from source)

```bash
npm run build
npm run start

# Open http://localhost:3333
```

### Docker

#### Quick Start (Prebuilt Image)

Run pi-kot immediately without cloning or building:

```bash
docker run -d \
  --name pi-kot \
  --restart unless-stopped \
  -p 3399:3000 \
  -p 5173:5173 \
  -p 3001:3001 \
  -p 8001:8000 \
  -p 8081:8080 \
  -p 5000:5000 \
  -v $(pwd)/workspace:/workspace \
  -v ~/.pi-kot-docker:/home/pi/.pi-kot \
  -v ~/.pi/agent:/home/pi/.pi/agent \
  -e UI_PASSWORD=vbn \
  -e ENABLE_SUDO=all \
  -e PUID=$(id -u) \
  -e PGID=$(id -g) \
  johnsdoes/pi-kot:1.2.3

# Open http://localhost:3399 (password: vbn)
```

> [!TIP]
> **Workspace & Persistence**: In Docker, the "Add / Open Project" file browser automatically opens `/workspace/` directly (where your host directory is mounted), ensuring newly created or cloned projects persist to your host machine.
>
> **Optional `/opt` mount**: `/opt` is pre-permissioned for user `pi`. If you install tools or SDKs into `/opt` and want them persisted across container removals, you can optionally add `-v ~/.pi-kot-docker/opt:/opt`.

> [!NOTE]
> **Batteries Included**: The prebuilt image comes with `hound-mcp[all]` ([Master-Fetch](https://github.com/dondai1234/master-fetch) for web scraping, deep crawling, keyless search, PDF parsing, OCR, and neural rerank) and Playwright Chromium pre-installed (~3GB total size).
>
> **Want a lean image?** If you don't need `hound-mcp` or Chromium (~1.3GB slim build), simply comment out the `hound-mcp` and `playwright` lines in `docker/Dockerfile` and rebuild locally using Docker Compose below.

#### Build & Run with Docker Compose

Run pi-kot in an isolated container with custom configuration:

```bash
cd docker
cp .env.example .env    # optional: configure port, dev server forwarding, password, or sudo
docker compose up -d --build

# Open http://localhost:3333 (or HOST_PORT configured in .env)
```

Dev servers run by the agent inside the container (Vite `:5173`, Next.js `:3001`, FastAPI `:8000` → host `:8001`, Web `:8080` → host `:8081`, Flask `:5000`) are automatically forwarded to host ports for instant preview. The agent is container-aware and automatically knows which ports to use.

See [docs/containers.md](./docs/containers.md) for full container documentation, dev port forwarding, sandbox mode, and permission settings.

---

## Trail — Grouped Tool Display & Chain-of-Thought

When the agent executes consecutive tool calls or intersperses text between actions, pi-kot structures them into a clean **Trail**:

- **Auto (Justify)**: Collapses reasoning steps into preview rows. The newest step automatically stays expanded while the agent is live so you can follow its train of thought in real-time.
- **Expand All**: Expands all tools, justifications, and thinking blocks.
- **Consecutive Tool Grouping**: Identical consecutive actions (like reading multiple files) are automatically bundled (e.g. `8 × Read`) to avoid visual noise while remaining interactive.

---

## 💭 Lightweight Chat Mode

For fast, everyday Q&A and web research without coding-harness overhead, pi-kot includes a dedicated **Chats** section right in the sidebar (below **All sessions**):

- **Minimal prefill**: Strips coding tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `codemode`), `AGENTS.md`, skills, prompt templates, and MCP servers so sessions stay lean and fast — especially on local models.
- **One-way Web toggle**: Click the globe button in the composer to enable web search/fetch extensions ([`donsetch`](https://pi.dev/packages/donsetch) recommended, or `pi-web-access`). If none is installed, pi-kot prompts you to install one. Once enabled, Web stays **ON** for that session to avoid mid-session KV cache resets and stale tool-call confusion — start a new chat with `+` for pure offline chat.
- **Streamlined UI**: Hides coding-only panels (`Files`, `Git`, `Processes`, `Terminal`, `System prompt`) on desktop and mobile while keeping **Artifacts**, the **Context Inspector** (with **Compact session**), and standard utilities.
- **Persistent sessions**: Chat history and Web state are stored in JSONL under `__chats__` via SDK custom entries and survive server restarts.

---

## 📋 Native Plan Mode & Review Panel

pi-kot includes a 100% native, lightweight Plan Mode built directly into the agent lifecycle — no third-party extensions required:

- **Zero Token Overhead When Inactive**: Inactive turns consume **0 extra tokens**.
- **Dynamic In-Process Guardrails**: When toggled on, an in-process interceptor restricts the agent to exploring the codebase and drafting markdown plans (e.g. `PLAN.md`). Modifying code files is safely blocked until user approval.
- **Side Panel Review**: The agent pauses and submits its plan via `submit_plan`. Review the proposal in a side panel with rendered markdown, edit directly, approve with implementation notes, or request revisions.
- **Seamless Approval Flow**: Approving automatically transitions out of plan mode, allowing the agent to proceed with code modifications without any extra manual steps.
- **Toggle Anywhere**: Enable or exit Plan Mode anytime via the clipboard icon in the chat input, the banner above the prompt box, or the `/plan` slash command.

---

## Slash Commands

Type `/` in the chat input to open the keyboard-driven command picker covering **System**, **Extension**, **Skill** (`/skill:name`), and **Prompt template** commands:

```
/plan
/compact
/compact keep auth and migration details
/mcp
/mcp reconnect hound
/vision config provider openai
/reload
/abort
```

- **Fuzzy search & filtering**: prefix matches rank first; filter by source chips (`All`, `System`, `Extension`, `Skill`, `Prompt`) on desktop.
- **CLI-style navigation**: `ArrowUp` / `ArrowDown` to move, `Tab` (or click) to insert with trailing space and keep focus for arguments, `Enter` to run exact matches or complete partial ones, `Escape` to close. The picker automatically closes once you type a space (argument mode).
- **Native SDK dispatch**: extension commands, `/skill:name`, and prompt templates go straight through `session.prompt(text, { source: "rpc" })` (no ghost user bubbles, no auto-titling for `/` commands). Bare `/mcp` opens the native `MCPPanel` GUI directly; `/mcp reconnect` / `login` / `logout` pass through to the SDK.

---

## 🌐 Internationalization (i18n)

pi-kot supports multiple languages out of the box:

- **English** (`en`)
- **简体中文** (`zh-CN` / Simplified Chinese)

Language is automatically detected from your browser settings and can be changed in **Settings → General → Language**.

---

## Terminal Touch Gestures

pi-kot's terminal supports mobile touch gestures inspired by Termius:

| Gesture | Action | Details |
| --- | --- | --- |
| **Long-press 150ms + drag** | Arrow keys (↑↓←→) | Continuous with 3 speed gears — drag further for faster |
| **Double-tap** | Tab key | Two quick taps within 300ms |
| **3-finger tap** | Paste | Reads from system clipboard |
| **2-finger scroll** | Scroll buffer | Up/down through terminal history |

---

## 📦 Recommended Extensions

Some features only appear **after** installing the corresponding extension. Head to **Settings → Extensions → Packages** (⚙ → Extensions → Packages) and install the 💎 **Recommended for pi-kot** extensions:

| Extension | Package | Unlocks |
| --- | --- | --- |
| **donsetch** 🧭 | `npm:donsetch` | Keyless web search, fetch (pages/PDFs as Markdown), bounded crawl, and screenshots — no API keys required |
| **pi-web-access** 🌐 | `npm:pi-web-access` | Web search, content extraction, API interaction tools for the agent |
| **pi-vision-tool** 👁️ | `npm:pi-vision-tool` | **Vision agent selection** — non-vision models can delegate `describe_image` to a vision-capable model; full vision settings exposed in Extensions → Packages and slash commands (`/vision config`, `/vision show`, etc.) |
| **pi-rewind** ⏪ | `npm:@ayulab/pi-rewind` | **Session revert** — checkpoint, rewind, and branch from any prior state |

> 💡 **Tip**: Some UI elements only appear **after** the extension is installed. For example:
>
> - **Vision model selector & slash commands** → appears only after `pi-vision-tool` is installed
> - **Rewind button** on chat messages → appears only after `pi-rewind` is installed
> *(Note: **Plan mode & review side panel** is built-in natively out-of-the-box — no extension install required!)*
> If something mentioned in this README doesn't show up, check **Settings → Extensions → Packages** first.

---

## Tunnel

pi-kot includes a built-in tunnel helper for exposing your local instance to the internet.

- **Provider**: currently supports **ngrok**
- **Modes**: **quick** tunnel mode
- **Intents**: ephemeral-public, persistent-public, private-network

### Using the Tunnel tab

1. Open **Settings** → **Remote Access**
2. The tab shows an installation check for the tunnel provider
3. If missing, it shows the install command and download link
4. Run **diagnostics** to verify binary, auth token, and network readiness
5. Click **Start Tunnel** to launch; the public URL is shown and can be copied
6. Click **Stop Tunnel** to tear it down when finished

### API routes

The server exposes tunnel controls under `/api/v1/tunnel`:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/tunnel/check` | Check whether ngrok is installed and return version/platform info |
| `GET` | `/api/v1/tunnel/doctor` | Run diagnostics for binary, auth token, and network checks |
| `GET` | `/api/v1/tunnel/status` | Return whether a tunnel is active, its public URL, mode, provider, and local port |
| `POST` | `/api/v1/tunnel/start` | Start an ngrok tunnel |
| `POST` | `/api/v1/tunnel/stop` | Stop an active tunnel |

---

## Configuration

All options can be set as environment variables **or** CLI flags (with `pi-kot`). Flags not listed below are in `pi-kot --help`.

### Network

| Variable | Flag | Default | Description |
| --- | --- | --- | --- |
| `PORT` | `--port` | `3333` | HTTP listen port |
| `HOST` | `--host` | `0.0.0.0` | Bind address (`127.0.0.1` for loopback-only) |
| `TRUST_PROXY` | — | `false` | Trust `X-Forwarded-*` headers when behind a reverse proxy |
| `CORS_ORIGIN` | — | `true` | CORS origin. `true` = reflect request origin; set a specific origin in production |

### Authentication

| Variable | Flag | Default | Description |
| --- | --- | --- | --- |
| `UI_PASSWORD` | `--password` | — | Enable password auth; browser shows a login form |
| `API_KEY` | `--api-key` | — | Static API key for scripts/CI; also accepted as password in the login form |

If both are unset, auth is **disabled** and the UI opens freely.

### Storage paths

| Variable | Flag | Default | Description |
| --- | --- | --- | --- |
| `WORKSPACE_PATH` | `--workspace` | `~/.pi-kot/workspace/default` | Default project workspace directory |
| `SESSION_DIR` | — | `~/.pi-kot/sessions` | Session data directory |
| `FORGE_DATA_DIR` | — | `~/.pi-kot` | Base config/data directory (MCP config, tool/skill overrides) |
| `PI_CONFIG_DIR` | — | `~/.pi/agent` | pi agent configuration directory (used by the SDK; `~/.pi/agent-dev` in dev mode) |

### Data files (under `FORGE_DATA_DIR` by default)

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_CONFIG_FILE` | `$FORGE_DATA_DIR/mcp.json` | Legacy MCP config path (auto-migrated once with `.bak` backup to SDK-standard `$PI_CONFIG_DIR/mcp.json`) |
| `MCP_STDIO_TRUST_FILE` | `$FORGE_DATA_DIR/mcp-stdio-trust.json` | Trusted stdio MCP servers |
| `TOOL_OVERRIDES_FILE` | `$FORGE_DATA_DIR/tool-overrides.json` | Per-project tool enable/disable overrides |
| `SKILL_OVERRIDES_FILE` | `$FORGE_DATA_DIR/skill-overrides.json` | Per-project skill enable/disable overrides |
| `SYSTEM_PROMPT_OVERRIDES_FILE` | `$FORGE_DATA_DIR/system-prompt-overrides.json` | Per-project system prompt overrides |

### Logging & Environment

| Variable | Flag | Default | Description |
| --- | --- | --- | --- |
| `LOG_LEVEL` | `--log-level` | `info` | Server log level: `info`, `debug`, `warn`, `error` |
| `PIKOT_MODE` | — | — | Set to `dev` to use `-dev`-suffixed data dirs (`~/.pi-kot-dev/`) so dev data doesn't mix with production |
| `NODE_ENV` | — | `production` | Set automatically by the server; `test` disables request logging |
| `MOUNT_CWD_PROJECT` | — | auto-set by CLI | When set, auto-creates a project for the given directory; the CLI shim sets it to the current working directory |

### Static client serving

| Variable | Default | Description |
| --- | --- | --- |
| `SERVE_CLIENT` | `true` | Serve the built Vite client from `CLIENT_DIST_PATH`; set `false` to run API-only (e.g. behind a separate reverse proxy serving the client) |
| `CLIENT_DIST_PATH` | `packages/client/dist` (in-repo) or `dist/client` (standalone bundle) | Path to the built client dist directory; auto-detected |

### Orchestration & UI

| Variable | Default | Description |
| --- | --- | --- |
| `ORCHESTRATION_ENABLED` | `true` | Enable supervisor/worker orchestration |
| `ORCHESTRATION_MAX_WORKERS` | `8` | Maximum concurrent workers per supervisor session |
| `MINIMAL_UI` | `false` | Hide optional UI panels (terminal, git, changes). Useful for locked-down deployments |

### Dev-mode only (Vite)

| Variable | Default | Description |
|---|---|---|
| `VITE_API_PORT` | `3332` | Backend port that the Vite dev proxy forwards `/api` requests to (the `dev` script sets this to `3332`) |

---

## File Explorer

Browse and manage files in your project workspace.

- **Open**: Click a file to read it; auto-refreshes when modified by the agent
- **Edit**: Modify content directly in the editor (CodeMirror)
- **New file/folder**: Right-click in the tree
- **Delete**: Right-click a file
- **Drag to move**: Drag files or folders onto another folder to move them in-app
- **Upload files/folders**: Drag from your OS, use the folder picker, or click the upload buttons
- **Download folder as ZIP**: Right-click a folder in the explorer and choose the download action
- **Clone project**: Use the clone dialog to pull a repo into the workspace, with optional custom destination path

---

## Git Panel

The Git panel shows the current repository's status — modified files, staged changes, commit history, and branch information.

- **View changes**: See diffs of modified files
- **Stage/unstage**: Stage files for commit
- **Commit**: Write and execute commits
- **Branch**: Switch branches
- **Commit history**: Browse commits and expand each one to see changed files
- **Inline commit diffs**: Click a file inside a commit to view its unified diff directly in the panel

---

## MCP Servers

pi-kot uses the Pi SDK's built-in `createMcpExtension` + `createToolSearchExtension` + `createCodemodeExtension` stack, sharing the exact same `mcp.json` (`mcpServers` shape) as the Pi CLI:

- Global config: `~/.pi/agent/mcp.json` (`~/.pi/agent-dev/mcp.json` in `PIKOT_MODE=dev`)
- Project config: `<project>/.pi/mcp.json` (stdio servers require project trust)

### Adding & configuring a server

1. Open **Settings → Extensions → MCP Servers** (or type `/mcp` in chat)
2. Click **+** to add a **Stdio** or **HTTP** server
3. Pick an **Exposure** mode:
   - **Codemode** *(default)*: lowest context cost — tool schemas stay out of the prompt and are discovered/called via JS scripts
   - **Deferred**: low context cost — loaded on demand via `tool_search`
   - **Direct**: always declared to the model (highest token cost)
   - **Hidden**: registered internally, unreachable by the model
4. Add an optional one-line **Description** (recommended for `Codemode` / `Deferred` servers) and **Timeout (s)**

### Managing tools

Expand any server row to switch its exposure in 1 click, probe/reconnect, edit/remove, or toggle individual tools globally and per project.

---

## Codemode (JS Tool Orchestration)

pi-kot embeds the Pi Coding Agent SDK `1.12.0` built-in **Codemode** engine (`createCodemodeExtension`). Instead of making sequential round trips to the LLM (burning thousands of tokens for intermediate file reads or web fetches), the model writes and executes a sandboxed JavaScript script that calls tools directly in parallel or in loops.

### Features
- **Lower Prompt Token Cost**: Raw intermediate data stays inside the sandbox runtime, and `codemode` / `deferred` MCP tool schemas remain out of the model's tool declarations.
- **Native MCP Fusion**: Scripts discover tools with `api()` / `searchTools()` and invoke them via `await tools.mcp__<server>__<tool>(...)`.
- **Interactive UI Card**: Shows a `💻 Codemode` card with execution code, duration, stdout logs, and expandable **nested call rows** (status, short tool name, args, and timing) read from SDK `details.calls`.

### Guide & Tip for Small / Local Models (9B and below)
Unlike bash commands that stream standard output automatically, JavaScript functions inside Codemode return data. Small models should be guided to explicitly print return values with `console.log()`:

```javascript
// ✅ Wrap return values in console.log() to see output
console.log(await tools.ls({ path: "." }));

// ✅ Read & parse files in one turn
const pkg = JSON.parse(await tools.read({ path: "package.json" }));
console.log(pkg.version);
```

---

## Orchestration

pi-kot supports multi-agent workflows — a supervisor session can spawn worker sub-agents to handle tasks in parallel.

- Click the **⚡ (Orchestration)** toggle in the toolbar to enable it
- Workers appear nested under their supervisor in the sidebar and show their own message stream
- Workers can be interrupted, killed, or detached individually

---

## Artifacts

pi-kot can render agent-created content inline in chat — HTML pages, SVG images, Mermaid diagrams, and more.

### How it works

1. The agent writes files to `.pi/artifacts/` in your project directory (subfolders supported)
2. Files are served via `/api/v1/artifacts/<path>`
3. The chat renderer detects HTML/SVG/JSON/Markdown content and shows a live preview

### Supported formats

| Format | Detection | Preview |
| --- | --- | --- |
| **HTML** | `<!DOCTYPE html>`, `<html>`, or ` ```html` | Sandboxed iframe |
| **SVG** | `<svg>` or ` ```svg` | Sandboxed iframe |
| **Mermaid** | ` ```mermaid` | Rendered diagram |
| **Markdown** | ` ```markdown`, ` ```md` | Rendered markdown |
| **JSON** | ` ```json` or valid JSON tool output | Syntax highlighted |
| **Text** | ` ```text`, ` ```plain`, ` ```txt` | Monospace pre (word-wrapped) |
| **Image** | `data:image/...` or ` ```image` | `<img>` tag |

---

## Settings

Access settings via the **⚙** icon in the header. Settings are organized into a searchable grouped rail on desktop (drill-down list on mobile):

| Group | Section | What you can configure |
| --- | --- | --- |
| **Personalize** | **Appearance** | Theme, accent color, custom message bubble colors, inline code styling |
| | **Chat** | Trail grouping & default view, thinking visibility, sticky user header, fly-to-top, token usage, turn changes, image compression, swipe sidebar |
| **Models & Agent** | **Providers** | API keys, custom providers, raw `models.json` editor |
| | **Agent** | Default provider/model, thinking level, model scope (bulk toggles), orchestrator model |
| **Extensions** | **Packages** | Install, update, and toggle pi extensions (plus recommended picks) |
| | **Skills** | Enable/disable agent skills globally and per project |
| | **MCP Servers** | Opens `MCPPanel` to manage SDK `mcp.json` servers and exposure modes |
| **System** | **Remote Access** | Tunnel provider install check, diagnostics, start/stop tunnel, copy public URL |
| | **General** | Language (English / 简体中文), **Extension Interface** (`Terminal (TUI)` default / `Dialogs (RPC)` fallback), server & SDK versions, update check, reload page |

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **UI** | React, TypeScript, Vite, xterm.js, CodeMirror, Zustand |
| **Server** | Fastify, `@fastify/websocket`, node-pty |
| **SDK** | `@earendil-works/pi-coding-agent` (currently `1.12.0`, `^1.9.0`) |
| **Auth** | Signed bearer tokens (HMAC-style SHA-256 with ephemeral secret) & API key |
| **State** | Zustand (client), JSONL session files (server) |
| **i18n** | Lightweight custom registry supporting English & 简体中文 |

---

## License

MIT
