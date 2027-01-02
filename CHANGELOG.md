# Changelog

All notable changes to pi-kot, with focus on SDK upgrades and behavior that affects users.

## [1.12.1] — 2027-01-02

### Fixes & Improvements

- **Plan Mode Shell Guardrails**: Gated mutating `bash`/`powershell` commands (`isMutatingShellCommand`) in Plan Mode inside `tool_call` (keeping read-only inspection and markdown redirects allowed with zero KV cache bust), adopted SDK `isToolCallEventType()`, and switched `/plan` to `pi.appendEntry()` + `ctx.ui.setStatus()`.
- **`ToolAnnotations.destructiveHint` Support**: Extended `permissionGuardExtension` to look up `pi.getAllTools()` metadata and confirm non-shell tools annotated with `destructiveHint: true` (when `readOnlyHint !== true`), and scoped deny/cancel messages to the current turn so later explicit user requests can retry.

## [1.12.0] — 2027-01-02

### Highlights & Features

- **Live Permission Guard Toggle (Chat Composer & Settings)**: Added a persisted `permissionGuardEnabled` preference (default `true`) synced live between **Settings → Agent → Safety & Permissions** and a circular `ShieldCheck` / `ShieldOff` button in the coding-session composer toolbar. Read dynamically inside `tool_call` via `getPermissionGuardEnabledSync()` so toggling takes effect immediately with zero session rebuild or KV cache invalidation.

### Fixes & Improvements

- **SDK-Aligned Permission Guard Hardening**: Updated `permissionGuardExtension` to use `isToolCallEventType("bash" | "powershell", event)`, guard `if (!ctx.hasUI)` (fail closed), pass `signal: ctx.signal` and `timeout: 120_000` (enabling immediate Stop cancellation and live countdown), and return `{ block: true, terminate: true, reason }` on deny/cancel/timeout.
- **Safer Destructive Command Patterns**: Scoped `rm`/`rmdir`/`shred`/`unlink`/`mkfs`/`dd` to command positions so `echo "rm ..."`, commit messages, `npm run format`, and `git log --format=...` no longer false-trigger; added coverage for `sudo rm`, chained/piped `xargs rm`, `git push -f`, `git checkout -- .`, `git restore .`, `drop table/schema`, and `chmod 777 -R`.

## [1.11.0] — 2027-01-02

### Highlights & Features

- **Outer-Chrome Desktop Shell & Inset Workspace Card**: Blended the desktop top header, `FileExplorer`, right panel rail, and docked `TerminalPanel` into the outer chrome (`--sidebar-bg`) around a rounded inset `.workspace-card` (`14px` radius), flattened explorer sub-headers, and lifted header icon contrast.
- **Live Running-Session Indicators**: Added `GET /api/v1/sessions/running` (`listRunningSessions()`) and 2s visibility-aware client polling to display live wave indicators and compact elapsed timers across project rows, session rows, and the header (with optimistic SSE updates on `snapshot`, `agent_start`, and `agent_end`).
- **Outer-Chrome Terminal with Smooth Transitions**: Added crisp opaque chrome-blended xterm theming (`allowTransparency: false` via `blendCssColorToHex()`), replaced invalid `--border-color` fallbacks with `--border`, and replaced `display: none` toggling with smooth `height` + `opacity` transitions (guarded against collapsing PTY reflows).

### Fixes & Improvements

- **Centered Settings Modal (Desktop)**: Restored the centered floating Settings dialog (`min(980px, 92vw)` × `min(760px, 84vh)`, `16px` radius, backdrop-click dismiss) with the close button tucked inside the content pane header, keeping mobile full-screen drill-down unchanged.
- **Mobile Closed-Terminal Layout Fix**: Gated `TerminalPanel` layout mode on `isMobile` (instead of `isMobile && open`) and initialized `isMobile` synchronously so closed mobile terminals never render as flex siblings inside `.app-layout` or crush `.main-area`.

## [1.10.0] — 2026-12-31

### Highlights & Features

- **Lazy Draft Composer (`DraftComposer`)**: Replaced the empty `"Select or create a session"` screen with a centered composer sized to `--chat-max-width` (`960px`) that creates no session file or sidebar row until the first message is sent. Includes a workspace / **Chat** selector pill directly above the box (works identically on desktop and mobile), interactive **Model** and **Thinking** selectors (applied before sending the first prompt, with `pi-kot-thinking` persistence), optional **Web** toggle for Chat drafts, starter chips, and the shared **AmbientWallpaper** background & pattern picker (`Dither`, `ASCII`, `Halftone`, `Strands`, `Grain`, `Off`).
- **Draft Git Status & Branch Switcher**: Added git branch switching (`⎇ <branch>`) and uncommitted file change summary (`+additions −deletions` with file diff popover) above `DraftComposer` when a git repository is selected, skipping Chat mode and disconnected SSH workspaces.
- **Appearance Font Size Sliders**: Added persisted **Chat** (`12–22px`, default `16px`) and **Editor & Viewer** (`11–22px`, default `14px`) font size sliders under **Settings → Appearance → Font Sizes** with a single unified preview card; linked chat and rendered markdown code blocks to `--viewer-font-size`.

### Fixes & Improvements

- **Sidebar Polish**: Refined sidebar typography, added soft right-edge fade on truncated session titles (cleared on hover/focus), aligned `Chats` count spacing, moved the `+` button cleanly, and kept the yellow star always visible on favorited sessions.
- **Mobile Bubble & PWA Theme Sync**: Unified mobile sticky user bubbles with desktop styling, tightened collapsed 2-line bubble clipping, and added dynamic `syncThemeMeta()` updating `theme-color`, `color-scheme`, and `apple-mobile-web-app-status-bar-style` live across light and dark themes.

## [1.9.0] — 2026-12-30

### Highlights & Features

- **Lightweight Chat Mode**: Added a dedicated **Chats** sidebar scope (`__chats__`) with an always-visible `+` button to start low-overhead chat sessions that strip coding tools, `AGENTS.md`, skills, prompt templates, and MCP servers. Persists mode and Web state via SDK `appendCustomEntry("pikot-session-meta", ...)` and auto-resumes cold Chat sessions after restarts.
- **Optional One-Way Web Toggle**: Added a circular globe toggle in the Chat composer (`PATCH /api/v1/sessions/:id/web`) enabling web extension tools (`donsetch` recommended, or `pi-web-access`: `web_search`, `web_fetch`, `web_crawl`, `web_screenshot`, `fetch_content`, `websearch`, `webfetch`). Prompts to install if no web extension is found, and latches **ON** for the rest of the session (both client UI and server-side) to prevent mid-session KV cache resets and stale `<tool_call>` confusion.
- **Streamlined Chat Workspace Chrome**: Hidden coding-only panels (`Files`, `Git`, `Processes`, `Terminal`, `System prompt`) on desktop `RightPanelRail`, `MobileActionsSheet`, and the mobile header when in Chat mode while keeping **Artifacts**, **Context Inspector** (`Compact session`), and utilities. Automatically closes open coding panels when switching into a Chat session.

## [1.8.0] — 2026-12-30

### Highlights & Features

- **Installable PWA Support**: Added `manifest.webmanifest`, crisp `π` SVG/PNG icons (`192×192`, `512×512`, `180×180` Apple touch icon), mobile web app meta tags, and a minimal **network-only** service worker (`sw.js`, no caching of HTML/JS/CSS/API/SSE) with `no-cache` headers so UI updates apply instantly with zero manual cache management.
- **Tailscale Serve/Funnel Remote Access**: Added PiChamber-style **Ways to connect** in **Settings → Remote Access** (`packages/server/src/tailscale/service.ts`, `/api/v1/tunnel/tailscale/*`) with a direct Tailscale IP card, `Off` / `Private` / `Public` segmented control, Advanced HTTPS port selector (`443` / `8443` / `10000`), approval URL & retry flow, conflict protection, `UI_PASSWORD`/`API_KEY` auth gate on public Funnel mode, boot reconcile, and graceful shutdown cleanup. Tucked `ngrok` cleanly into a collapsible **ngrok (Alternative)** section.
- **Skill Export & Import**: Added `GET /api/v1/config/skills/export` and `POST /api/v1/config/skills/import` (`packages/server/src/skill-bundle.ts`) supporting portable `pi-kot-skills` JSON bundles (including safe UTF-8 companion files) and single `SKILL.md` files, with path-traversal guards, overwrite confirmation, and live tool rebuild.
- **Header Session Rename & Unified Settings Navigation**: Added desktop inline double-click rename + compact `…` session menu (`Rename`, `Copy session ID`, `Archive`), added mobile `Rename` and `Copy ID` tiles in `MobileActionsSheet`, moved **MCP Servers** into Settings as a native tab (removing the duplicate header sparkle icon and leftover desktop chevron), replaced the sidebar footer Sign out icon with a direct **Skills** shortcut, and added **`donsetch`** at the top of Recommended Extensions (replacing `pi-playwright`).
- **1:1 Interactive Mobile Swipe Drawer**: Rebuilt `useTouchSwipe.ts` to match PiChamber's feel — live finger-tracked `.sidebar` + backdrop drag with zero React re-renders per frame, `6px` single intent classification, velocity fling detection, `38%` settle threshold, and guards for controls, modals, and horizontal scrollers.

### Fixes & Improvements

- **Styled User Quote Blocks**: Rendered contiguous `> ` lines inside user bubbles and sticky headers as adaptive translucent quote cards (`currentColor`-based for black/white/light/dark bubbles), fixed missing desktop **Show more** for truncated quotes, and sized collapsed quotes to fit the user's text width.
- **HTTP/Tailscale Clipboard Copy**: Added shared `copyTextToClipboard()` helper with synchronous `document.execCommand("copy")` fallback so copying works on plain `http://` LAN/Tailscale origins (`Copy session ID`, `Copy path`, tool code copy, selection popover copy).
- **Mobile Skills Toolbar Wrap**: Added `flexWrap: "wrap"` and width bounds in `SkillsTab.tsx` so toolbar controls never overflow horizontally on narrow mobile screens.

## [1.7.0] — 2026-12-30

### Highlights & Features

- **Syntax-Highlighted Expanded Tool Views**: Extracted a reusable `HighlightedCode` component (Flexoki light/dark Prism themes) to unwrap `codemode` / `javascript_repl` `code` as JavaScript, `bash` `command` as shell, and `write` `content` by file extension, pretty-print JSON outputs (including `codemode` `Output:` blocks), add per-section copy buttons and language badges, and raise the expanded code box height (`80px` → `280px`) with clean horizontal scrolling.
- **Mobile Prompt Navigator Bottom Sheet**: Added a compact bottom-right `current/total` pill (`<= 820px`) opening a portal bottom sheet with `↑`/`↓` prev/next stepping, `44px` thumb-friendly rows, and auto-scroll to the active prompt.
- **Fork Indicators & One-Tap Fork Button**: Added `(Fork)` naming, SDK-first `parentSessionId` tracking with a `GitFork` badge beside session timestamps, and an inline `Fork` button beside message actions (`Copy` / `Save as PNG`) while keeping user message actions subtly visible.
- **Scrollable Markdown Tables**: Made markdown tables horizontally touch-scrollable (`width: max-content; min-width: 100%`) with readable column widths (`96–320px` desktop, `110–190px` mobile).

### Fixes & Reliability

- **Mobile Selection Popover**: Positioned `Add to chat` **below** selected text on touch devices (`rect.bottom + 44px`) so Android/iOS native copy toolbars and drag handles no longer cover it, with smart fallbacks above the toolbar or docked above the composer.
- **Trail Accuracy & Stability**: Fixed stuck orange shimmer (`minShimmerActive` cleanup), moved `isSingleStandaloneTool` early return after hooks (prevents Rules of Hooks crash on streaming turns), switched per-tool durations to SDK timestamps / `codemode` nested durations (eliminating browser-clock mismatches), deduplicated `codemode` call previews, and attached interstitial `thinking` blocks to the following step's chunk.
- **Aborts, Stop Notices & Session Tree Scroll**: Added abort-source logging, deferred `rebuildSessionTools()` while streaming until `agent_end`, added persistent inline stop notices (`aborted`/`error`/`length`), and fixed `SessionTreePanel` scroll containment.

## [1.6.0] — 2026-12-29

### Highlights & Features

- **One-Time Password SSH Key Bootstrap (Experimental)**: Added **"No SSH key yet? Set one up with a one-time password"** in **Add Project → Remote (SSH)** (`POST /api/v1/projects/remote/bootstrap-key`, `packages/server/src/ssh/key-bootstrap.ts`). Generates or reuses a local `~/.ssh/id_ed25519_pikot_<user>_<host>` keypair via `ssh-keygen`, connects **once** in memory via `ssh2` to install the public key idempotently into `~/.ssh/authorized_keys` (`700`/`600`), redacts/discards the password immediately without saving or logging it, and optionally appends a `Host <alias>` block to `~/.ssh/config` only when checked.

## [1.5.0] — 2026-12-29

### Highlights & Features

- **PiChamber Typography & Desktop Layout**: Swapped body font stack to SF Pro Text with lifted sidebar/badge readability, widened desktop chat/composer/interaction containers to `60rem` (`960px`), and polished the Trail hierarchy (sans labels, calmer step weights, aligned dashed spine, stripped trailing colons), flatter model metadata line, and softened accent inline code.
- **Flexoki Chat Code Blocks**: Replaced Prism `vsLight`/`vsDark` with custom Flexoki light/dark themes on a flat unified surface with `line-height: 1.65` and non-selectable tabular line numbers.
- **Compact Mobile Layout**: Collapsed sticky user headers to 1 line on mobile, hid the composer status bar, added a single-row collapsible `[+] [Send a message...] [↑]` composer, tightened mobile code blocks (hiding line numbers), and moved `Tree`, `Prompt`, `Terminal`, and `Processes` into the `…` bottom sheet.
- **Sidebar & SSH Polish**: Portaled project `···` menus to `document.body` so they no longer clip or bleed over `+ Add folder`, tightened session grouping with thin scrollbars, and added `SSH` / `SSH off` badges on remote sessions in **All sessions**.
- **60fps Panel Resizing**: Disabled width transitions during drag in `FileExplorer` and switched both `FileExplorer` and `FileViewerPanel` to `requestAnimationFrame` DOM updates with commit-on-mouseup and unmount cleanup.

### Fixes & Improvements

- **CodeMirror Dark Mode Contrast**: Removed `{ fallback: true }` so `themeHighlight` overrides `basicSetup`'s light `defaultHighlightStyle`, expanded Lezer tag coverage, and added dark/light `--cm-*` palettes in `themes.css`.
- **Light-Theme Contrast & Theme Unification**: Fixed `--accent-text` on light/light-warm themes to mix with black instead of white, calmed active Git panel rows and headers to neutral surfaces with larger `13px`/`12.5px` typography, removed duplicate base theme blocks, and unified `.pi-diff-block`, `.markdown-alert-*` (fixing `light-warm`), and `LIGHT_RE` onto the 2-mode dark/light split.
- **Theme-Switch Flicker & Message Bubble Presets**: Removed `animation: none !important` from `:root.theme-switching *` so changing theme/accent no longer restarts panel entry animations. Added **White** / **Black** bubble presets, synchronous ref sync, debounced saves, and `removeProperty()` on reset in `apply-ui-settings.ts`.
- **Slash Command Menu Stacking**: Added `position: relative; z-index: 40` on `.ti-area` so the slash menu and `@`-autocomplete render above welcome/chat overlays.
- **Mobile Git Diff Overlay**: Updated `openFileViewer()` and `openDiffViewer()` to auto-close the mobile explorer/Git overlay drawer on `<= 600px`.

## [1.4.2] — 2026-12-29

### Fixes & Improvements

- **Windows Single-Socket SSH Multiplexing (`ssh2` pool)**: Added a persistent single-flight `ssh2` connection pool (`ssh2-pool.ts`) on `win32` so all coding tools, remote `AGENTS.md`, File Explorer, and Git Panel share **1** TCP/SSH handshake (5-minute idle auto-close, immediate close on **Disconnect SSH**, `~/.ssh/config` alias resolution, Windows OpenSSH agent pipe fallback). Restored 4-channel concurrency cap; macOS and Linux keep native OpenSSH `ControlMaster` unchanged.

## [1.4.1] — 2026-12-29

### Fixes

- **Windows Remote SSH Compatibility**: Skipped `ControlMaster` / `ControlPersist` / `ControlPath` options on `win32` (Windows' built-in OpenSSH lacks mux sockets and fails with `getsockname failed: Not a socket`). Expanded `~\` in `keyPath` and capped Windows per-host SSH concurrency at `2` to stay gentle on `sshd`. macOS and Linux keep full single-socket `ControlMaster` multiplexing unchanged.

## [1.4.0] — 2026-12-29

### Highlights & Features

- **Remote SSH File Explorer (Experimental — Phase 2a + 2b)**: Browse remote directory trees, `@` autocomplete, read text and inline binary previews (images/audio/PDF), atomic save, ripgrep/grep content search, `mkdir`, rename, move, batch move, delete, batch delete, file/folder upload, and file/folder/batch ZIP downloads over SSH via `remote-fs.ts` (pruning `TREE_SKIP_DIRS`, including `.git-worktrees`).
- **Remote SSH Git Panel & Hunk Staging (Experimental — Phase 3)**: Full Git panel support (status, diffs, stage/unstage, hunk staging, discard, commit, branches, remotes, fetch/pull/push, worktrees, init) over SSH via `AsyncLocalStorage` (`runWithGitRemote()` in `git-operations.ts` + `hunk-stager.ts`), with right-rail changed-count polling enabled when connected and paused when disconnected.
- **Remote `AGENTS.md` / `CLAUDE.md` Loading**: Reads `<remotePath>/AGENTS.md` (with `CLAUDE.md` fallback) over SSH into the SDK's native `agentsFilesOverride` while keeping global `config.piConfigDir` instructions and never leaking local workspace rules.

### Fixes & Reliability

- **Single-Flight SSH Multiplexing**: Serialized `ControlMaster` bootstrap with stale socket cleanup, bounded concurrent channels per host (`MAX_CONCURRENT_CHANNELS_PER_HOST = 4`), added `IdentitiesOnly=yes` when `keyPath` is set, and routed all `sshExec`, `sshExecStream`, and terminal PTY calls through `ControlMaster=no` over a single TCP handshake.
- **Root-Relative Remote Paths**: Fixed creating files/folders at the remote project root (`"/"` / `"/name"`) via `resolveRemoteProjectPath()` while preserving traversal guards.
- **Responsive Diff Editor Toolbar**: Added container queries so narrow diff panes collapse secondary labels cleanly instead of crushing filenames or clipping the `Working` / `Staged` badge, and dropped the duplicate commit hash from the toolbar.

## [1.3.0] — 2026-12-29

### Highlights & Features

- **Self-Contained GitHub Releases Installer**: Added `scripts/install.sh`, `scripts/install.ps1`, and `.github/workflows/release.yml` to build per-platform bundles (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`) with bundled Node.js 22 and single-arch production dependencies, installable via one command (`curl | sh` or `irm | iex`). Switched Docker publish workflow to manual-only (`workflow_dispatch`) and trimmed source maps, type declarations, and test files from publish builds.
- **Windows Runtime Compatibility**: Added Windows shell defaults (`powershell.exe` in terminal, `cmd.exe` + `taskkill /T` in process manager) and fixed drive-root directory walk guards in version lookup.
- **pi Coding Agent SDK Upgrade (`^1.9.0` / `1.12.0`)**: Upgraded `@earendil-works/pi-*` packages, removed the legacy `patch-branch-summary` postinstall patch in favor of native SDK behavior, and passed `sessionDir` to `SessionManager.open`.
- **SDK MCP Migration & Codemode**: Migrated MCP management to the SDK extension with codemode/direct/deferred/hidden UI modes and nested codemode tool calls.
- **`ctx.ui.custom()` Browser Host**: Added web UI hosting for custom extension TUIs, plus native SDK slash command dispatch with a unified catalog and keyboard picker.
- **Docked Terminal & Right Panel Rail**: Added a resizable docked terminal with Nerd Fonts and native PTY/WS fixes, right panel rail with live radial context ring, and grouped Settings panel redesign.
- **Chat, Artifacts & Compaction Improvements**: Kept full chat history across compaction with inline markers and live streaming continuations, added formatted markdown artifacts (in-app and standalone pop-out tabs), double-sandboxed artifact previews, floating quote/copy selection popover, per-turn diff/changes card, composer status bar, configurable per-turn duration timer, and rebuilt Session Explorer.
- **Remote SSH Workspace (Experimental)**: Added remote SSH workspace support with remote folder browsing, plain login shell terminal, and manual disconnect/reconnect flow with persisted state.

### Bug Fixes & Security

- Hardened security across server and client (double-sandboxed artifacts, per-session extension UI bridge scoping, shell injection guards, command serialization, and scoped tool discovery).
- Improved SSE reliability with heartbeats across tab/app switches, immediate `/plan` and extension slash command dispatch while streaming, and snapshot broadcasts after `ctx.navigateTree()`.
- Fixed mobile terminal overflow, mobile keyboard gap, mobile context popover overflow, theme flash on Appearance settings, and cross-project session switching.

## [1.2.3] — 2026-12-01

### Highlights & Features

- **Context Inspector Popover**: Redesigned the Context Inspector from a blocking modal into a non-blocking, anchored header dropdown popover beneath the context usage pill. Features a compact, zero-scroll layout with symmetric 2-column token and activity metrics, integrated gauge and cost summary, and live compaction trigger.
- **Clean Standalone Single Tool Cards**: Refactored standalone single tool executions to render as clean, polished inline cards with dedicated icon headers, avoiding awkward detached status banners.
- **Cross-Platform UI Context & Artifact Discovery**: Resolved Windows file URL resolution for server runtime contexts (`web-ui.md`). Expanded artifact scanning so that both `.pi/artifacts/` and root `.artifacts/` / `.artifact/` are automatically served and presented in the Artifacts Panel.
- **Steer Pipeline Improvements**: Fixed frontend SSE handling for SDK `queue_update` events, ensuring queued steering messages correctly render in the chat feed. Added automatic prompt turn fallback when steering messages arrive after an agent run has finished streaming.

## [1.2.2] — 2026-11-30

### Bug Fixes

- **Agent Continuation on Permission Denial**: Removed hard turn termination (`terminate: true`) so that when a user denies permission, the agent receives the denial explanation and naturally communicates back to the user instead of abruptly cutting off the conversation turn.

## [1.2.1] — 2026-11-30

### Highlights & Features

- **Built-in Dangerous Command Permission Guard**: Bundled `permissionGuardExtension` directly into the server session lifecycle. Automatically intercepts destructive shell operations (`rm`, `rmdir`, `git reset --hard`, `git push --force`, `dd`, `mkfs`) across all sessions and prompts user via inline chat card (`ChatInlineInteraction`).
- **Turn Termination on Deny**: Native integration with upstream SDK's `ToolCallEventResult.terminate` so that denying a permission prompt immediately stops the agent turn without repeated retry loops.

## [1.2.0] — 2026-11-30

### Highlights & Features

- **pi Coding Agent SDK 1.7.0 Upgrade**: Upgraded `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, and `@earendil-works/pi-agent-core` to `^1.7.0`, bringing full compatibility with the latest upstream agent loop, enhanced tool streaming, and session events.
- **Inline Chat Permissions & Confirmations**: Replaced intrusive fullscreen modal overlays for extension tool permissions with a native, inline chat interaction card (`ChatInlineInteraction`). Features direct Allow (`Enter` / `Y`) and Deny (`Esc` / `N`) keyboard actions, auto-dismiss countdown timer, and instant UI responsiveness.
- **Multi-Arch Docker CI & Deployment**: Added automated GitHub Actions build and push workflow for `linux/amd64` and `linux/arm64` container images on release tags. Split base container image and added dynamic PUID/PGID support for seamless container workspace permissions.
- **Subdirectory Artifact Path Resolution**: Fixed artifact viewing and preview path resolution for files located inside nested workspace subdirectories.

## [1.1.0] — 2026-10-14

### Highlights & Features

- **Quick-Pick Command Palette (`Cmd+O` / `Ctrl+O`)**: Redesigned the Add/Open Project flow into a top-pinned, floating command palette with smart Git repo detection, real-time filesystem directory browsing, clickable breadcrumb navigation, and inline folder creation (`mkdir`).
- **Slide-in Settings Drawer**: Evolved the Settings dialog from a centered popup box into a modern right-side slide-in sheet on desktop, keeping active chat sessions and the code editor in view while configuring options.
- **Backdrop Dismissal Protection**: Disabled accidental outside clicks across all dialogs and modals (`Modal`, `SlidePanel`, `AddProjectDialog`, `AddProviderDialog`, `RewindModal`, `ExtensionUIInteractionModal`, `GlobalConfirmDialog`), preventing loss of user work during interactions.
- **Enhanced Code Blocks & Shell Highlighting**: Integrated Prism syntax grammars for `bash`, `sh`, `zsh`, and `shell` scripts. Added a dedicated code block header bar displaying language tags, artifact preview trigger, and copy actions with clean full-width code scrolling.
- **Customizable Inline Code Chips**: Refined inline monospace chips to soft, neutral styling with an optional "Accent-colored inline code" toggle in *Settings → Appearance* that persists server-side.
- **Compact User Prompt Bubbles**: Restored compact 2-line clamping for user messages with instant `▼ Show more` expansion, keeping the conversation stream clean during long prompts and script pastes.
- **Chat Layout Polish**: Increased bottom scroll padding to 40px to eliminate input bar overlap, and elevated the floating prompt input container with backdrop blur and accent focus glow.

## [1.0.0] — 2026-10-12

### 🎉 Major Release: 1.0.0 Stable & SDK 1.1.0 Upgrade

#### Highlights & Features

- **pi Coding Agent SDK 1.1.0 Upgrade**: Upgraded `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, and `@earendil-works/pi-agent-core` to `^1.1.0`.
- **Full-Width Editor Diff Tabs**: Working tree, staged changes, and commit diffs now open directly in the main editor area as dedicated tabs (`git-diff://`) instead of cramped sidebar accordions.
- **Dedicated Diff Action Toolbar**: Added `DiffEditorView` with directory breadcrumbs, status pills (`WORKING TREE`, `STAGED`, `COMMIT`), `+add / −del` statistics, and segmented Unified ↔ Split view switcher.
- **Quick Diff Controls**: One-click "Open File" to switch into live code editor, Stage/Unstage toggle, Discard changes with 2-click confirmation safety, and Copy Path with instant feedback.
- **Modernized Turn Diffs & Syntax Highlighting**: Tokenized Prism syntax highlighting with intraline character-level diff detection across chat turns and file cards.
- **Modern UI Dialogs & Floating Toasts**: Replaced native browser popups (`confirm`, `alert`) with themed accessible modal dialogs and non-blocking floating notifications.
- **Chat & Orchestration Polish**: Streamlined chat input bar with rich orchestration popovers, notification event cards, and refined tool grouping.

## [0.1.41] — 2026-10-12

### Highlights & Features

- **Batch ZIP Download**: Added multi-item selection and one-click "Download as ZIP" in the file explorer, streaming files and directories directly without intermediate disk spikes.
- **Responsive Toolbar Tabs**: Replaced global media queries with container queries on the file explorer panel, collapsing inactive tab labels to icons under compact widths (<500px) and locking action button flex-shrink so sync, upload, and create buttons are never clipped.
- **Docker & Containerization**: Added multi-stage Debian Bookworm container deployment in `docker/` bundling Node 22, Python 3.12, Git, Ripgrep, and native build toolchains with configurable sudo policies and defensive path fallbacks.

## [0.1.40] — 2026-09-28

### Highlights & Features

- **UI & Mobile Modernization**: Redesigned settings panel tabs, streamlined providers view, and optimized mobile chat toolbar to ensure action controls and send buttons remain fully accessible on narrow viewports.
- **Background Process Manager**: Added background process manager tool with dedicated process monitoring UI.
- **Session Explorer**: Modernized session list with Lucide icons, relative timestamps, and refined active session indicators.
- **Git Panel & Diff Viewer**: Polished Git panel file rows, staging actions, and diff toolbar.
- **File Management**: Added multi-file selection, batch delete, and drag-and-drop batch move in the file explorer; redesigned file editor toolbar.
- **Archive Retention**: Automated 30-day archive retention purge and permanent deletion support.
- **Session Favorites**: Server-persisted starred sessions across devices and resolved sidebar pagination edge cases.
- **Streaming Performance**: Decoupled artifact parsing from streaming token processing for smoother chat output and chronological `!command` execution order.

## [0.1.39] — 2026-09-25

### SDK Upgrade: pi-coding-agent → 0.87.1

pi-kot now runs on `@earendil-works/pi-coding-agent@^0.87.1` (+ `pi-ai@^0.87.1` + `pi-agent-core@^0.87.1`).

#### Changed
- Bumped `@earendil-works` SDK dependencies across root, server, and client packages to `^0.87.1`.
- Updated split-flap board defaults to `PI-KOT 0.1.39` / `PI-SDK 0.87.1`.
- Hardened `@` reference chip parsing to ignore PowerShell/Java/Python syntax like `@(` or `@{`.
- Supported deep nested folder artifact previews under `.pi/artifacts/**`.

#### What users get (inherited from SDK 0.87.1)
- New frontier model support: Claude Opus 5.5 (1M context + adaptive thinking), GPT-6 Sol and Luna, Grok 4.7 default for xAI, Meta Muse Spark.
- Prompt cache warming support during long tool calls.
- Stricter schema handling and faster startup with Node compile cache.

## [0.1.25] — 2026-08-02

### SDK Upgrade: pi-coding-agent → 0.83.0

pi-kot now runs on `@earendil-works/pi-coding-agent@0.83.0` (+ `pi-ai@0.83.0` + `pi-agent-core@0.83.0`), the latest release (2026-07-29).

> **Correction uncovered during upgrade:** the server workspace previously pinned `^0.80.10` for `pi-coding-agent` / `pi-ai` / `pi-agent-core`, so the *server* was actually running on **0.80.10** while the root declared 0.82.1. All `@earendil-works/*` packages are now deduped to a single **0.83.0** copy across the tree — no more stale nested installs.

#### Changed

- **Dependencies** — bumped `@earendil-works/pi-coding-agent` to `^0.83.0` in both `package.json` (root) and `packages/server/package.json`; aligned `pi-ai` and `pi-agent-core` to `^0.83.0` in the server workspace.
- **Code migration** — `packages/server/src/routes/control.ts`: replaced removed `modelRuntime.reloadConfig()` with `modelRuntime.refresh()` in the set-model flow (0.83.0 removed `reloadConfig`; `refresh()` reloads `ModelConfig`, rebuilds providers, and re-checks auth — network catalog refresh stays off by default).

#### What users get (inherited from SDK 0.83.0)

- **Provider errors surface correctly** — unmapped terminal stop reasons (Google, Anthropic, Bedrock, Mistral, OpenAI) now show as provider errors instead of silently "succeeding".
- **`"pending"` stop reason** on partial streaming messages — handled as an opaque string by pi-kot; only finalized on `message_end`, so no UI impact.
- **Better model/auth freshness** — OAuth tokens refresh when <5 min validity remains instead of at expiration.
- **New providers/models available** — Claude Opus 5 via GitHub Copilot (1M context), OpenRouter/Kimi Code sign-in flows, `ctx.scopedModels` for extensions.
- **SDK fixes inherited** — session replacement mid-response no longer leaves dangling tool calls; llama.cpp streamed responses report token usage correctly.

#### ⚠️ What to be aware of

- **TypeBox breaking change (extension authors)** — 0.83.0 removed deprecated TypeBox aliases (`Type.Base`, `Type.Awaited`, `Type.Promise`, `Type.AsyncIterator`, `Type.Iterator`, `Type.Options`, `Value.Mutate`). pi-kot's own code uses none of them, but any **custom extension** using the removed APIs must migrate.
- **Behavioral change** — unknown terminal stop reasons now produce an error message instead of a silent success. If you see an error bubble where a reply used to appear, it's this change surfacing a real provider issue (usually a bad/expired key).
- **Set-model flow** — now goes through `refresh()`; if you added an API key after session creation, verify the key is picked up before setting a model (the migration path we tested).
- **Network** — `refresh()` defaults to no network catalog refresh (`modelNetworkEnabled` false), so no new outbound calls are introduced by the migration.

#### ✅ Test checklist (post-upgrade)

1. **Normal message** — streaming text renders, no console errors.
2. **Tool-call turn** — ask for a bash command / file write; tool card + result pair correctly.
3. **Set model** — Settings → pick a model → send a message (exercises the `refresh()` migration).
4. **API key added after session start** — add a key via Settings, set model, message works without server restart.
5. **Bad API key** — message shows the provider error, does not hang.
6. **Resume + fork a session** — no dangling tool calls, branch summary still works (patched `branch-summarization.js` intact).
7. **Thinking/reasoning model** (if configured) — thinking blocks render.

---

### Verified

- `npm install` clean; all `@earendil-works/*` deduped to 0.83.0 (no nested copies).
- Server `tsgo` build ✅ · Client Vite build ✅ · Client tests **36/36** ✅
- `patch-branch-summary.mjs` applies cleanly to 0.83.0 dist.
- SDK entrypoint loads under ESM (`createAgentSession`, `ModelRuntime`, …).
