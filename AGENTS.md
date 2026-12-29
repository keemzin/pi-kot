# AGENTS.md (pi-kot context)

## 🚫 No Server Control / No Auto-Commit

- **Actions like restart, stop, or start are user-only.** Never attempt to restart, stop, or start any server or service yourself.
- **If the project needs a server restart**, clearly tell the user to do it. Do not try to execute restart commands.
- **No automatic commits.** Never `git commit`, `git push`, or create a PR unless the user explicitly tells you to.

## 🚫 Working Directory & Path Guards (CRITICAL)

- **Project Root**: Stay inside the active workspace repository root (never wander outside it).
- **No `cd` Loops**: Never issue a naked `cd` command. Never execute consecutive `cd` steps.
- **Chained Commands**: Combine directory changes and actions into a single string using `&&` (e.g., `cd packages/client && npm run build`).
- **Absolute Paths**: Always prefer absolute paths inside the workspace root for `read`, `write`, `edit`, and `bash` tools to prevent state loss.
- **Subagent Exploration**: For deep codebase exploration, directory analysis, or file auditing, immediately spawn a specialized subagent to keep the main path clean and avoid context bloat.
- **Circuit Breaker**: If any path change fails or commands repeat sequentially, STOP instantly and print: `[AGENT_LOOP_DETECTED] Interrupted for user guidance.`

## 🛠️ Project Definition & Architecture

- **pi-kot** is an HTTP bridge and browser UI wrapper for the [pi coding agent](https://pi.dev).
- It embeds the `@earendil-works/pi-coding-agent` SDK and exposes capabilities via REST, Server-Sent Events (SSE), and WebSockets.
- It is **NOT** a rewrite of the agent loop; it is a web frontend.
- **SDK Rules**: Canonical documentation lives at `https://pi.dev/docs/latest`. Prioritize asynchronous SDK handlers like `createAgentSession()` and async event streams.

## 🥇 SDK-First Principle (CRITICAL)

- **Ask the SDK first, always**. The SDK carries everything — model/provider per message, usage tokens, stop reasons, streaming events. Before writing any custom logic, check what the SDK types/events already provide.
- Only add custom code when the SDK doesn't have what you need. The web UI is a thin presentation layer over SDK data.
- **If the SDK provides a field** (`AssistantMessage.model`, `AssistantMessage.provider`, `AssistantMessage.usage`, etc.) — read it from the message object, don't derive it from client state.
- **If the SDK emits an event** (`text_delta`, `message_end`, `tool_result`) — consume it directly instead of re-fetching or reconstructing.
- Default: SDK. Fallback: your own code. This keeps pi-kot lean and automatically gains features when the SDK updates.

## ✅ SDK-Direct Message Architecture (no normalize.ts)

normalize.ts has been **removed**. The SDK types are the single source of truth.

### Architecture

```
SDK AssistantMessage.content[] ──> ChatView switches on chunk.type directly
      (TextContent | ThinkingContent | ToolCall)[]
```

No adapter, no `UIMessage.parts[]`, no intermediate format. The three content block types from `@earendil-works/pi-ai` are consumed directly:

```typescript
content = (TextContent | ThinkingContent | ToolCall)[]

TextContent    = { type: "text";     text: string }
ThinkingContent = { type: "thinking"; thinking: string }
ToolCall       = { type: "toolCall";  id: string; name: string; arguments: {} }
```

### Key files

| File | Role |
|------|------|
| `packages/client/src/stores/session-store.ts` | Holds raw `messages: unknown[]` and `streamingMessage: Record<string, unknown> \| undefined`. SSE events stored as-is — no normalization. |
| `packages/client/src/components/ChatView.tsx` | Reads SDK types directly, switches on `msg.role` + `chunk.type`. |

### ChatView rendering flow

```
for msg in messages[]:
  msg.role === "user"              → extractText(content) + extractImages(content)
  msg.role === "assistant"         → for chunk in content[]:
                                      chunk.type === "text"     → ChatMarkdown
                                      chunk.type === "thinking" → ThinkingBlock
                                      chunk.type === "toolCall" → ToolCallEntry (+ paired result)
  msg.role === "bashExecution"     → BashExecBubble
  msg.role === "branchSummary"     → Branch Summary block
  msg.role === "custom"            → custom message renderer
  msg.role === "toolResult"        → skipped (paired inline into tool calls at render time)
```

### Tool result pairing (render-time, not store-time)

```typescript
// ChatView.tsx — built from messages[] via buildToolResultMap()
const toolResults = new Map<string, Record<string, unknown>>();
for (const m of messages) {
  if (!m || typeof m !== "object") continue;
  const msg = m as Record<string, unknown>;
  if (msg.role === "toolResult" && typeof msg.toolCallId === "string") {
    toolResults.set(msg.toolCallId, msg);
  }
}
```

### Streaming (no normalizePartialMessage)

Streaming messages are stored as raw SDK `AssistantMessage` objects. `ChatView.renderStreamingContent()` reads `content[]` directly — same switch on `chunk.type`.

### Tool grouping

Tools accumulate across assistant messages in one turn via `toolEntries[]` inside `renderAssistantParts`. They flush into `ToolCallBatchCard` (or `ToolGroupCard` when Trail grouping is enabled) when prose appears or at end of turn. Trailing thinking blocks before a tool call are extracted and bundled into the tool batch — operating on SDK `content[]` directly.

### Debugging SDK field not appearing in UI

Since there's no normalize.ts, debugging is straight to the source:

```
SDK event
  ↓
Does session-store store the field?  (check SSE handler in connectSSE)
  ↓
Does ChatView read it?  (find the msg.role switch case)
```

### When the SDK updates

| SDK change | What to touch |
| --- | --- |
| New content block type (`ReasoningContent`) | Add `else if (blockType === "reasoning")` in `renderAssistantParts` + `renderStreamingContent` in `ChatView.tsx` |
| New custom message role | Add `else if (msg.role === "newRole")` in the turn-grouping loop in `ChatView.tsx` |
| Field rename on `AssistantMessage` | Update the field access where ChatView reads it |
| Event protocol changes | Update `connectSSE()` in `session-store.ts` — no other file needed |

## 🎨 Artifacts Panel — Multi-Format Support

**`packages/client/src/components/ArtifactsPanel.tsx`** — Artifacts panel that renders tool outputs and fenced code blocks from the chat as rich previews.

### Supported formats

| Format | Source | Renderer |
| -------- | -------- | ---------- |
| `html` | ` ```html`, tool output starting with `<!DOCTYPE html>` or `<html>` | Sandboxed iframe |
| `svg` | ` ```svg`, tool output starting with `<svg>` | Sandboxed iframe (wrapped in HTML doc) |
| `markdown` | ` ```markdown`, ` ```md` | `ChatMarkdown` (react-markdown + GFM + KaTeX) |
| `json` | ` ```json`, tool output starting with `{` or `[` (valid JSON) | Syntax-highlighted with prism |
| `text` | ` ```text`, ` ```plain`, ` ```txt` | Monospace pre (word-wrapped) |
| `image` | ` ```image`, tool output starting with `data:image/` | `<img>` tag with max-width containment |

### Detection logic (`ChatView.tsx`)

**Tool outputs**: Heuristic detection based on content prefix:

- `<!DOCTYPE html>` / `<html>` → `html`
- `<svg>...</svg>` → `svg`
- `data:image/...` → `image`
- `{` / `[` that parses as JSON → `json`

**Assistant text**: Fenced code blocks are detected by language tag:

```
```html ... ```       → html
```svg ... ```        → svg
```json ... ```       → json
```markdown / ```md   → markdown
```text / ```plain    → text
```image ... ```      → image
```

### Key files

| File | Role |
| ------ | ------ |
| `packages/client/src/stores/layout-store.ts` | `ArtifactItem` type + `pushArtifact()` action |
| `packages/client/src/components/ChatView.tsx` | Scans `messages` for artifacts in a `useEffect([messages, pushArtifact, sessionId])` |
| `packages/client/src/components/ArtifactsPanel.tsx` | Lists session and saved artifacts |
| `packages/client/src/components/ArtifactViewer.tsx` | Renders artifact previews by type (sandboxed iframes, markdown, Prism) |

### Non-goal

Artifacts only capture content that passes **through the chat** (tool outputs, assistant text). Files written to disk via `write`/`edit` tools never become artifacts — they produce text output that renders in `ToolCallBatchCard`.

## 🧩 Tool Renderer Registry (`toolRegistry.tsx`)

**`packages/client/src/lib/tool-registry.tsx`** — A registry that maps tool names to custom React renderer components, replacing hardcoded `if/else` chains in `ChatView.tsx`.

### Architecture

```
tool-call part  ──>  toolRegistry.get(toolName)  ──>  found? → CustomRenderer
                                                    └─> not found? → ToolCallBatchCard (default)
```

### Key files

| File | Role |
|------|------|
| `packages/client/src/lib/tool-registry.tsx` | Defines `ToolRegistry` class + singleton `toolRegistry` export |
| `packages/client/src/components/ChatView.tsx` | Calls `toolRegistry.get(part.toolName)` and renders custom components |

### API

```typescript
import { toolRegistry } from "../lib/tool-registry";

// Register a custom renderer for any tool (optional 3rd arg: { placement, match })
toolRegistry.register(
  "javascript_repl",
  ({ part, messageId }) => (
    <ReplSandbox
      code={(part.args?.code as string) ?? ""}
      title={(part.args?.title as string) ?? ""}
      isRunning={part.state === "running"}
    />
  ),
  { placement: "break" }, // "break" | "inline" | "pin"
);
```

### Behavior

- **If a tool is registered**: `ChatView` calls `toolRegistry.get(toolName, part)` (respects optional `match` ownership predicate) and renders it according to `placement`: `"break"` (default, splits Trail into a standalone block), `"inline"` (inside the Trail spine), or `"pin"` (compact Trail milestone + pinned interactive card below).
- **If a tool is NOT registered**: Falls through to `ToolCallBatchCard` / `ToolGroupCard` (default tool card). **No behavior changes** — all existing tools work exactly as before.
- **Registration can happen anywhere**: Currently `javascript_repl` and `submit_plan` are registered at module load in `ChatView.tsx`; new renderers can live in a separate module or load dynamically from an extension bundle.

### When adding a new custom renderer

1. Create a React component that accepts `ToolRendererProps` (`{ part: ToolCallPart, messageId: string, inTrail?: boolean }`).
2. Register it with `toolRegistry.register("tool_name", MyComponent, { placement, match })`.
3. Import/register it during app boot (no `switch`/`if-else` changes needed in `ChatView.tsx`).

### Extension auto-loading (future)

This registry enables a future pipeline where server extensions ship a `clientScript` bundle that registers renderers on load:

```
Extension installed  →  Server serves client bundle  →  App loads bundle  →  toolRegistry.register() fires  →  ChatView renders custom UI
```

## 📎 Qdrant — Manual Only

- **Do NOT use Qdrant automatically.** Only `qdrat__qdrant-store` or `qdrat__qdrant-find` when the user explicitly asks for it.
- **Still valid**: If the user says "store this in Qdrant" or "search Qdrant for...", use it. Otherwise ignore.
- **Collection**: `pi-kot-codebase` if used.

## 🧪 Testing Workflow (Vitest)

Tests live alongside source files as `*.test.ts`. The test runner is Vitest.

### Running tests

```bash
npm test                          # all workspaces
npm -w packages/client test       # client only
npm -w packages/server test       # server only
npx vitest                        # watch mode — re-runs on save
```

### When to update tests

| Situation | Action |
| ----------- | -------- |
| **Bug fix** | Add the test that would have caught the bug (regression guard) |
| **New feature** | Add tests covering the new paths and edge cases |
| **Refactor** (no behavior change) | Tests should pass unchanged. If they don't, you accidentally changed behavior |

### Agent can handle tests

Just ask: *"update the tests for this change"* or *"add tests for this new function"*. The agent writes them, runs them, and fixes any failures.

### Example

```bash
# After changing a function:
npm test          # ~2s total (client ~0.5s, server ~1.5s)
# All green → tests verified (do not auto-commit)
# Red → fix before asking/committing
```

---

## 📁 Modular Components Pattern

Settings panels and other complex components live in `components/<name>/` with one file per tab/section. This keeps files small (<200 lines), makes each tab independently editable, and lets agents target specific files without reading unrelated code.

```
components/
  SettingsPanel.tsx          ← shell (tabs + nav only)
  settings/
    shared.tsx               ← shared sub-components
    AppearanceTab.tsx
    ChatTab.tsx
    ProvidersTab.tsx
    AgentTab.tsx
    ModelEditor.tsx
    GeneralTab.tsx
```

New tabs just drop in as new files — no need to modify the shell beyond adding the import and tab entry.

### Server-Side UI Settings Persistence

UI preferences (theme, toggles) persist on the server:

- **`packages/server/src/ui-settings-store.ts`** — typed schema (`UiSettings`), atomic writes (`writeFile` + `rename`), cached reads, patch with normalization
- **`GET/PUT /api/v1/config/ui-settings`** — Fastify routes for read/patch
- **`api-client.ts`** — `getUiSettings()` / `updateUiSettings()`
- Settings saved to `<piConfigDir>/ui-settings.json` (defaults to `~/.pi/agent/ui-settings.json`, or `~/.pi/agent-dev/ui-settings.json` in `PIKOT_MODE=dev`); falls back to localStorage when server is unreachable
- Adding a new persisted preference: add property to `UiSettings` type + default in `DEFAULTS` + handler in `normalize()` — no route changes needed

---

## 💬 Communication Style

- Keep responses short, technical, and direct.
- State your terminal or code action in exactly one sentence, then execute it. No fluff.

## 🔌 Extension Integration Pattern (SDK + SSE)

Standard `ctx.ui.select()`, `ctx.ui.confirm()`, `ctx.ui.input()`, and `ctx.ui.custom()` are already bridged to the browser over SSE in `packages/server/src/extension-ui-bridge.ts` (and `extension-custom-host.ts` for `ctx.ui.custom()`). Only `ctx.ui.editor()` is still unimplemented/stubbed.

When an extension needs a **custom web-native tool UX** (like structured multi-question forms or plan review) or calls `ctx.ui.editor()`, replace the tool via `customTools`:

### Step 1: Identify the boundary

Read the extension's `registerTool({ execute: ... })` and `pi.on(...)` handlers. Check whether it relies on `ctx.ui.editor()` or needs custom browser UI beyond `select`/`confirm`/`input`/`custom`.

### Step 2: Replace the tool definition

Create a file under `packages/server/src/ask-user-question/` (or a new module if unrelated to questions) that exports a `createXxxTool(sessionId): ToolDefinition` function. Use the exact same tool `name` as the extension's tool so the SDK's `Map.set()` overwrite in the tool registry (extension tools loaded first, customTools second) takes effect.

```typescript
// packages/server/src/ask-user-question/plan-mode-question-tool.ts
import { registerPending } from "./registry.js";

export function createPlanModeQuestionTool(sessionId: string): ToolDefinition {
  return {
    name: "plan_mode_question",       // same name as extension's tool
    // ... same schema, promptSnippet, promptGuidelines
    async execute(_toolCallId, params, signal) {
      // Don't use ctx.ui — use registerPending() instead
      const { result } = registerPending({ sessionId, questions, signal });
      return await result;
    },
  };
}
```

### Step 3: The ask-user-question pipeline (for user-facing tools)

`registerPending()` in `packages/server/src/ask-user-question/registry.ts` handles everything:

- **In-memory registry**: stores pending questions per session
- **SSE events**: fires `ask_user_question` events → fanned out to web UI SSE clients in `packages/server/src/index.ts` (and forwarded from worker → supervisor via `initOrchestrationAskUserQuestionBridge()` in `orchestration/init.ts`)
- **REST endpoint**: `POST /api/v1/sessions/:id/ask-user-question/answer` (`requestId` in JSON body) — the web UI calls this to submit answers
- **Promise resolution**: the tool's `execute()` awaits the result, blocking the LLM until the user answers
- **Abort support**: pass `signal` from the tool's execute to handle agent abort cleanly

No frontend changes are needed — the existing `AskUserQuestionPanel` component handles rendering and interaction.

### Step 4: Wire into all 4 session-creation sites

`packages/server/src/session-store.ts` has 4 functions where `customTools` are built:

1. **New session** — `createSession()`
2. **Rebuild session** — `rebuildSessionTools()`
3. **Resume session** — `resumeSessionByIdInternal()`
4. **Fork session** — `forkSession()`

Add the new tool function to ALL 4 `customTools` arrays. If a session was created before your change, it won't include the new tool until the session is rebuilt (or a new session is started after restarting the server).

### Step 5: Add to recommended extensions

Update 2 files to show the extension in the web UI:

- `README.md` — add row to the extensions table + mention in tip section
- `packages/server/src/extension-manager.ts` — add entry to the `knownExtensions` array (category, verified, enablesFeatures, icon)

### SSE observation only (don't use as interception)

`session.subscribe()` events (`tool_execution_start`, `tool_execution_end`, `tool_result`) are **observable only** — they fire after the tool has already executed. You cannot change a tool's return value from these events. Tool replacement via `customTools` is the only way to change behavior.

## 🧪 Remote SSH Workspace (Experimental)

- **Status:** Experimental — isolated on `feature/remote-ssh-workspace`.
- **Architecture:** The agent loop and JSONL session history still run locally on the pi-kot server; coding tools (`read`, `write`, `edit`, `ls`, `find`, `grep`, `bash`) execute over multiplexed system `ssh` (`BatchMode=yes`, `ControlPersist=5m`), and remote terminals open a plain login shell (`cd <remotePath> && exec "${SHELL:-/bin/sh}" -l`, no `tmux`).
- **Known limits / guards:** File Explorer and Git routes return `501` for `project.remote` (avoiding macOS `/home` `autofs` hangs), local `process` tool is disabled, and remote `<remotePath>/AGENTS.md` (or `CLAUDE.md` fallback) is loaded read-only over SSH when connected (`project.remoteDisconnected` skips SSH). Skills/extensions load from the pi-kot server's `config.piConfigDir`.
