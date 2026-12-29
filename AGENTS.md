# AGENTS.md (pi-kot)

## Guardrails

- **No server control:** Never start, stop, or restart any server/service. Tell the user when a restart is needed.
- **No auto-commit:** Never `git commit`, `git push`, or open a PR unless explicitly asked.
- **Workspace scope:** Stay inside the active workspace repository root and prefer absolute paths.
- **Qdrant:** Manual only — ignore unless the user explicitly asks to store/search Qdrant (`pi-kot-codebase`).

## Communication Style

- Keep responses short, technical, and direct.
- State your terminal or code action in one sentence, then execute it. No fluff.

## Architecture & SDK-First Principle

- **pi-kot** is an HTTP bridge and browser UI wrapper for the [pi coding agent](https://pi.dev), embedding `@earendil-works/pi-coding-agent` over REST, SSE, and WebSockets (not a rewrite of the agent loop).
- Canonical SDK docs: `https://pi.dev/docs/latest`. Prefer async SDK handlers (`createAgentSession()` and event streams).
- **Ask the SDK first:** Always read fields directly from SDK messages (`AssistantMessage.model`, `.provider`, `.usage`, etc.) and consume SDK events (`text_delta`, `message_end`, `tool_result`) instead of reconstructing state. Only add custom code when the SDK doesn't provide it.

## SDK-Direct Message Flow (no `normalize.ts`)

`packages/client/src/stores/session-store.ts` stores raw SDK `messages: unknown[]` and `streamingMessage` from SSE as-is. `packages/client/src/components/ChatView.tsx` switches directly on `msg.role` and `content[].type` (`text` → `ChatMarkdown`, `thinking` → `ThinkingBlock`, `toolCall` → paired via render-time `buildToolResultMap()`).

- `user` → `extractText` + `extractImages`
- `assistant` → `content[]` blocks, grouped into `ToolCallBatchCard` / `ToolGroupCard` (Trail)
- `bashExecution`, `branchSummary`, `custom` → dedicated renderers
- `toolResult` → skipped in loop, paired inline into `toolCall` by `toolCallId`
- Debug missing UI fields: check `connectSSE()` in `session-store.ts` → then the `msg.role` / `chunk.type` branch in `ChatView.tsx`.

## Key Client Systems

- **Artifacts (`ArtifactsPanel.tsx`, `ArtifactViewer.tsx`, `layout-store.ts`):** Scans chat messages in `ChatView.tsx` for `html`, `svg`, `markdown`/`md`, `json`, `text`/`plain`/`txt`, and `image` (`data:image/` or fenced blocks). Non-goal: files written via `write`/`edit` tools never become artifacts.
- **Tool Renderer Registry (`packages/client/src/lib/tool-registry.tsx`):** `toolRegistry.register(name, Component, { placement, match })` with placement `"break"` (default), `"inline"`, or `"pin"`. Registered tools render custom components (`ToolRendererProps`); unregistered tools fall back to `ToolCallBatchCard`. Currently registered in `ChatView.tsx` (e.g. `javascript_repl`, `submit_plan`).
- **Modular Components:** Complex UIs live under `components/<name>/` (e.g. `settings/{shared,AppearanceTab,ChatTab,ProvidersTab,AgentTab,ModelEditor,GeneralTab}.tsx`) with a thin shell panel.
- **UI Settings Persistence:** Typed `UiSettings` in `packages/server/src/ui-settings-store.ts` saved atomically to `<piConfigDir>/ui-settings.json` (`~/.pi/agent/ui-settings.json`, or `agent-dev` in `PIKOT_MODE=dev`) via `GET/PUT /api/v1/config/ui-settings` (`getUiSettings()`/`updateUiSettings()` in `api-client.ts`). To add a pref: update type, `DEFAULTS`, and `normalize()`.

## Extension Integration Pattern

- `ctx.ui.select()`, `confirm()`, `input()`, and `custom()` are already bridged via SSE (`extension-ui-bridge.ts`, `extension-custom-host.ts`). Only `ctx.ui.editor()` is still stubbed.
- `session.subscribe()` events are **observation-only**. To override an extension tool's behavior or provide web-native UI, replace it via `customTools` using the exact same tool `name` (SDK's `Map.set()` overwrites extension tools).
- For user-facing prompts/forms, use `registerPending()` in `packages/server/src/ask-user-question/registry.ts` (handles SSE `ask_user_question`, `POST /api/v1/sessions/:id/ask-user-question/answer`, abort signals, and Promise resolution; `AskUserQuestionPanel` renders it).
- **Wire new `customTools` into all 4 sites in `packages/server/src/session-store.ts`:** `createSession()`, `rebuildSessionTools()`, `resumeSessionByIdInternal()`, and `forkSession()`.
- To list a recommended extension in the UI, add it to `knownExtensions` in `packages/server/src/extension-manager.ts` and the `README.md` table.

## Testing (Vitest)

Tests live beside source as `*.test.ts`.

```bash
npm test                     # all workspaces (~2s)
npm -w packages/client test  # client only
npm -w packages/server test  # server only
```

Add regression tests for bug fixes and coverage for new features; refactors should pass unchanged.

## Remote SSH Workspace (Experimental)

- **Status:** Experimental — developed on `feature/remote-ssh-workspace`.
- **Transport (`packages/server/src/ssh/`):** Single-flight `ensureControlMaster()` per host (`ControlMaster=yes`, `ControlPersist=5m`, `BatchMode=yes`, `IdentitiesOnly=yes` when `keyPath` is set, stale socket cleanup) + FIFO semaphore (`MAX_CONCURRENT_CHANNELS_PER_HOST = 4`). `sshExec`, `sshExecStream`, and PTYs all run with `ControlMaster=no` over that single TCP socket.
- **Session & terminal:** Agent loop and JSONL history run locally on the pi-kot server. Coding tools (`read`, `write`, `edit`, `ls`, `find`, `grep`, `bash`) execute over SSH in `remote.remotePath`; local `process` tool is disabled. Remote terminals open a plain login shell (`cd <remotePath> && exec "${SHELL:-/bin/sh}" -l`, no `tmux`). Remote `<remotePath>/AGENTS.md` (or `CLAUDE.md` fallback) loads read-only via `agentsFilesOverride` alongside global `config.piConfigDir` files/skills.
- **Manual disconnect:** Persisted as `Project.remoteDisconnected`. Disconnected projects prompt before reconnecting in the UI, skip remote `AGENTS.md` reads, block prompts/files with `409 remote_disconnected`, and reject terminal WS with close code `4410`.
- **File Explorer & Git:** All File Explorer routes (Phase 2a + 2b: `complete`, `tree`, `read`, `watch`, `search`, `write`, `mkdir`, `rename`, `move`, `batch-move`, `delete`, `batch-delete`, `download`, `batch-download`, `upload`) work over SSH via `remote-fs.ts` (pruning `TREE_SKIP_DIRS`, including `.git-worktrees`). All Git routes (Phase 3, including hunk staging) execute over SSH via `AsyncLocalStorage` (`runWithGitRemote()` in `git-operations.ts` + `hunk-stager.ts`), returning `409 remote_disconnected` when disconnected.
