import {
  type AgentSessionEvent,
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { compactionContinuationExtension } from "./compaction-continuation.js";
import { planModeExtension } from "./plan-mode-extension.js";
import { permissionGuardExtension } from "./permission-guard-extension.js";
import { mkdir, rename, unlink, readdir, stat, utimes } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { createAskUserQuestionTool } from "./ask-user-question/tool.js";
import { createPlanModeQuestionTool } from "./ask-user-question/plan-mode-question-tool.js";
import { createSubmitPlanTool } from "./ask-user-question/submit-plan-tool.js";
import { join, basename, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { isOrchestrationEnabled } from "./orchestration/config.js";
import { getProjectSystemPromptAddendum } from "./system-prompt-overrides.js";
import { registerArtifactCwd } from "./routes/artifacts.js";
import { createProcessTool } from "./processes/tool.js";
import { processManager } from "./processes/manager.js";
import { getProject } from "./workspace-store.js";
import { formatRemoteDisplayPath, type SshRemoteConfig } from "./ssh/config.js";
import { createRemoteCodingToolDefinitions } from "./ssh/remote-tools.js";
import { readRemoteAgentsFiles, type RemoteAgentsFile } from "./ssh/transport.js";

/**
 * Build a DefaultResourceLoader with pi-kot's always-on extensions and
 * the project's system prompt addendum (if any).
 * Pass the result as `resourceLoader` to createAgentSession().
 *
 * Must call reload() before passing to the SDK so the loader is
 * in an operational state (the SDK skips resourceLoader.reload()
 * when a pre-built resourceLoader is provided).
 */
export const CHATS_PROJECT_ID = "__chats__";
export type SessionMode = "agent" | "chat";
const SESSION_META_TYPE = "pikot-session-meta";

/** Extension tools allowed when a Chat session has its Web toggle enabled. */
export const CHAT_WEB_TOOL_NAMES = new Set<string>([
  "web_search",
  "web_fetch",
  "web_crawl",
  "web_screenshot",
  "fetch_content",
  "websearch",
  "webfetch",
]);

const CHAT_SYSTEM_PROMPT_PLAIN = "You are a helpful, concise assistant.";
const CHAT_SYSTEM_PROMPT_WEB =
  "You are a helpful, concise assistant. You have web tools to search and fetch current information when needed. You do not have access to local files or shell commands.";

export function readSessionChatMeta(
  sessionManager: SessionManager,
  projectId?: string,
): { mode: SessionMode; webEnabled: boolean } {
  const entries = sessionManager.getEntries();
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as { type?: string; customType?: string; data?: unknown };
    if (e.type === "custom" && e.customType === SESSION_META_TYPE && e.data && typeof e.data === "object") {
      const d = e.data as { mode?: unknown; webEnabled?: unknown };
      const mode: SessionMode =
        d.mode === "chat" || projectId === CHATS_PROJECT_ID ? "chat" : "agent";
      return { mode, webEnabled: mode === "chat" && d.webEnabled === true };
    }
  }
  return {
    mode: projectId === CHATS_PROJECT_ID ? "chat" : "agent",
    webEnabled: false,
  };
}

/**
 * Lightweight DefaultResourceLoader for Chat sessions — strips coding system prompt,
 * AGENTS.md, skills, prompt templates, and coding extensions for minimal prefill.
 */
export async function buildChatResourceLoader(
  cwd: string,
  webEnabled: boolean,
): Promise<DefaultResourceLoader> {
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: config.piConfigDir,
    systemPrompt: webEnabled ? CHAT_SYSTEM_PROMPT_WEB : CHAT_SYSTEM_PROMPT_PLAIN,
    noExtensions: !webEnabled,
    noSkills: true,
    noPromptTemplates: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
  });
  await loader.reload();
  return loader;
}

async function buildChatWebExcludedTools(cwd: string): Promise<string[]> {
  const extResources = await discoverExtensionResources(cwd);
  const excluded = new Set<string>();
  for (const t of extResources.tools) {
    if (!CHAT_WEB_TOOL_NAMES.has(t.name)) {
      excluded.add(t.name);
    }
  }
  return Array.from(excluded);
}

// Web UI context file — tells the agent it's running in a browser
const webUiContextFile = fileURLToPath(
  new URL("./contexts/web-ui.md", import.meta.url),
);
const containerContextFile = fileURLToPath(
  new URL("./contexts/container.md", import.meta.url),
);

export async function buildResourceLoader(
  cwd: string,
  projectId?: string,
  remote?: SshRemoteConfig,
): Promise<DefaultResourceLoader> {
  const appendSystemPrompt: string[] = [];
  if (remote) {
    appendSystemPrompt.push(
      `# Remote SSH Workspace\n\n` +
        `This entire session operates on the remote host over SSH at \`${formatRemoteDisplayPath(remote)}\`.\n` +
        `- Working directory: \`${remote.remotePath}\` (remote POSIX path — there is NO local macOS/host workspace attached).\n` +
        `- All coding tools (\`read\`, \`write\`, \`edit\`, \`ls\`, \`find\`, \`grep\`, \`bash\`) execute directly on the remote host inside \`${remote.remotePath}\`.\n` +
        `- The local \`process\` background-job tool is disabled for remote SSH sessions.`,
    );
  }
  if (projectId !== undefined) {
    const addendum = await getProjectSystemPromptAddendum(projectId);
    if (addendum.length > 0) {
      appendSystemPrompt.push(addendum);
    }
  }
  // Inject web UI context so the agent knows it's running in a browser
  if (existsSync(webUiContextFile)) {
    const webUiContext = readFileSync(webUiContextFile, "utf-8");
    if (webUiContext.length > 0) {
      appendSystemPrompt.push(webUiContext);
    }
  }
  // Inject container context if running inside Docker
  const isContainer =
    process.env.PI_KOT_CONTAINER === "true" ||
    process.env.CONTAINER === "docker" ||
    existsSync("/.dockerenv");
  if (isContainer && existsSync(containerContextFile)) {
    const containerContext = readFileSync(containerContextFile, "utf-8");
    if (containerContext.length > 0) {
      appendSystemPrompt.push(containerContext);
    }
  }

  const skillOverrides = await readSkillOverrides();
  let remoteAgentsFiles: RemoteAgentsFile[] = [];
  if (remote) {
    const project = projectId !== undefined ? await getProject(projectId) : undefined;
    if (!project?.remoteDisconnected) {
      remoteAgentsFiles = await readRemoteAgentsFiles(remote);
    }
  }
  const resolvedAgentDir = resolve(config.piConfigDir);

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: config.piConfigDir,
    extensionFactories: [
      compactionContinuationExtension,
      planModeExtension,
      createCodemodeExtension(),
      createToolSearchExtension(),
      createMcpExtension({
        openUrl: () => {},
        logPath: resolve(config.piConfigDir, "mcp.log"),
        loadConfig: (ctx) => loadMcpConfigForSession(ctx.cwd, projectId),
        updateConfig: (entry, patch) => patchMcpServerConfigSync(entry, patch),
      }),
      permissionGuardExtension,
    ],
    appendSystemPrompt,
    skillsOverride: (base) => ({
      skills: base.skills.filter((s) => isSkillEffective(skillOverrides, projectId, s.name)),
      diagnostics: base.diagnostics,
    }),
    ...(remote
      ? {
          agentsFilesOverride: (base) => ({
            // Keep global server-side AGENTS.md (under piConfigDir) + remote repo's AGENTS.md;
            // never leak the local workspace's AGENTS.md into a remote session.
            agentsFiles: [
              ...base.agentsFiles.filter((f) => {
                const p = resolve(f.path);
                return p === resolvedAgentDir || p.startsWith(`${resolvedAgentDir}${sep}`);
              }),
              ...remoteAgentsFiles,
            ],
          }),
        }
      : {}),
  });
  await loader.reload();
  return loader;
}
import { isSupervisor } from "./orchestration/store.js";
import { createOrchestrationTools } from "./orchestration/tools.js";
import { bridgeWorkerAgentEvent } from "./orchestration/event-bridge.js";
import { discoverExtensionResources } from "./extension-scanner.js";
import { notifySupervisorDisposed, notifySupervisorIdle } from "./orchestration/inbox.js";
import { loadMcpConfigForSession, patchMcpServerConfigSync } from "./mcp/sdk-config.js";
import { readToolOverrides, isToolEffective } from "./tool-policy.js";
import { readSkillOverrides, isSkillEffective } from "./skill-policy.js";
import {
  cancelPendingRequestsForSession,
  clearSessionStatuses,
  createBridgeUIContext,
} from "./extension-ui-bridge.js";
import { cancelCustomSurfacesForSession } from "./extension-custom-host.js";
import { getExtensionUiModeSync } from "./ui-settings-store.js";

/**
 * Build the ExtensionBindings for a session with real command context
 * actions (navigateTree, fork, etc.) so extension commands like
 * pi-rewind's `/rewind` can navigate the conversation tree.
 *
 * Without this, `ctx.navigateTree()` is a no-op that returns
 * `{ cancelled: false }` without actually navigating.
 */
export function buildBindings(
  session: {
    sessionId?: string;
    navigateTree: (
      targetId: string,
      options?: { summarize?: boolean; customInstructions?: string; label?: string },
    ) => Promise<{ cancelled: boolean }>;
  },
  uiContext?: import("@earendil-works/pi-coding-agent").ExtensionUIContext,
): Record<string, unknown> {
  return {
    uiContext,
    mode: getExtensionUiModeSync(),
    commandContextActions: {
      waitForIdle: async () => {},
      newSession: async () => ({ cancelled: false }),
      fork: async () => ({ cancelled: false }),
      switchSession: async () => ({ cancelled: false }),
      reload: async () => {},
      navigateTree: async (
        targetId: string,
        options?: { summarize?: boolean; customInstructions?: string; label?: string },
      ) => {
        const result = await session.navigateTree(targetId, options);
        if (!result.cancelled && session.sessionId) {
          const live = registry.get(session.sessionId);
          if (live && live.clients.size > 0) {
            try {
              const { buildSnapshot } = await import("./event-stream.js");
              const snapshot = buildSnapshot(live);
              for (const client of live.clients) {
                try {
                  client.send(snapshot);
                } catch {
                  live.clients.delete(client);
                }
              }
            } catch {
              // best-effort snapshot broadcast
            }
          }
        }
        return result;
      },
    },
  };
}

/**
 * Minimal SSE client contract — the concrete implementation lives in
 * event-stream.ts.
 */
export interface SSEClient {
  readonly id: string;
  send(event: AgentSessionEvent | { type: string; [k: string]: unknown }): void;
  close(): void;
}

/**
 * A live session in the in-memory registry. Wraps an SDK AgentSession
 * plus metadata and connected SSE clients.
 */
export interface LiveSession {
  session: import("@earendil-works/pi-coding-agent").AgentSession;
  sessionId: string;
  projectId: string;
  workspacePath: string;
  /** The SDK SessionManager for this session (exposed for rename, fork, etc.). */
  sessionManager: import("@earendil-works/pi-coding-agent").SessionManager;
  clients: Set<SSEClient>;
  createdAt: Date;
  lastActivityAt: Date;
  /** Index of the first message of the latest agent turn (for turn-diff). */
  lastAgentStartIndex: number | undefined;
  /** Timestamp when the current streaming agent turn started. */
  runningSince?: Date;
  /** Internal — call to detach the registry's own subscription on dispose. */
  unsubscribe: () => void;
  /** The session name set via appendSessionInfo, if any. */
  name: string | undefined;
  /** Session mode: full coding agent vs lightweight Chat session. */
  mode?: SessionMode;
  /** For Chat sessions: whether web search/fetch tools are enabled. */
  webEnabled?: boolean;
  /** In-memory plan mode toggle state. */
  planModeActive?: boolean;
  /** Deferred tool rebuild requested while the session was actively streaming. */
  pendingToolRebuild?: boolean;
  /** Abort handle for the currently executing !cmd / !!cmd stream. */
  currentExecAbort: (() => void) | undefined;
}

function handleSessionEvent(live: LiveSession, event: AgentSessionEvent): void {
  live.lastActivityAt = new Date();
  if (event.type === "agent_start") {
    live.lastAgentStartIndex = live.session.messages.length;
    live.runningSince = new Date();
  }
  if (event.type === "agent_start" || event.type === "agent_end") {
    void bridgeWorkerAgentEvent(
      { sessionId: live.sessionId, session: live.session },
      event as import("@earendil-works/pi-coding-agent").AgentSessionEvent,
    );
  }
  if (event.type === "agent_end") {
    live.runningSince = undefined;
    const msgs = (event as { messages?: Array<Record<string, unknown>> }).messages;
    const last = Array.isArray(msgs) && msgs.length > 0 ? msgs[msgs.length - 1] : undefined;
    const stopReason = last?.stopReason;
    if (last?.role === "assistant" && (stopReason === "aborted" || stopReason === "error" || stopReason === "length")) {
      console.warn(
        `[session] agent_end session=${live.sessionId} stopReason=${String(stopReason)} provider=${String(last.provider ?? "")} model=${String(last.model ?? "")} error=${String(last.errorMessage ?? "")}`,
      );
    }
    void notifySupervisorIdle(live.sessionId);
    if (live.pendingToolRebuild && !live.session.isStreaming) {
      live.pendingToolRebuild = false;
      setImmediate(() => {
        void rebuildSessionTools(live.sessionId, { force: true }).catch((err) => {
          console.warn(`[session] deferred rebuildSessionTools failed for ${live.sessionId}:`, err);
        });
      });
    }
  }
  for (const client of live.clients) {
    try {
      client.send(event);
    } catch {
      live.clients.delete(client);
    }
  }
}

const registry = new Map<string, LiveSession>();

function sessionDirFor(projectId: string): string {
  return join(config.sessionDir, projectId);
}

async function ensureSessionDir(projectId: string): Promise<string> {
  const dir = sessionDirFor(projectId);
  await mkdir(dir, { recursive: true });
  return dir;
}

/**
 * Discover session JSONL files on disk for a project.
 * Returns basic metadata without loading the full session state.
 */
export interface DiscoveredSession {
  sessionId: string;
  path: string;
  createdAt: Date;
  modifiedAt: Date;
  messageCount: number;
  /** Session name from the SDK's session_info, if any. */
  name?: string;
  /** Parent session UUID extracted from SDK's parentSessionPath header, if forked. */
  parentSessionId?: string;
  mode?: SessionMode;
  webEnabled?: boolean;
}

function extractParentSessionId(parentPath?: string): string | undefined {
  if (!parentPath) return undefined;
  const base = basename(parentPath, ".jsonl");
  const idx = base.indexOf("_");
  const id = idx !== -1 ? base.slice(idx + 1) : base;
  return id || undefined;
}

export async function discoverSessionsOnDisk(
  projectId: string,
  workspacePath: string,
): Promise<DiscoveredSession[]> {
  const dir = sessionDirFor(projectId);

  try {
    const infos = await SessionManager.list(workspacePath, dir);
    return infos.map((info) => ({
      sessionId: info.id,
      path: info.path,
      createdAt: info.created,
      modifiedAt: info.modified,
      messageCount: info.messageCount,
      name: info.name,
      parentSessionId: extractParentSessionId(info.parentSessionPath),
      ...(projectId === CHATS_PROJECT_ID ? { mode: "chat" as const } : {}),
    }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/**
 * List all known sessions (live + disk) for a project.
 * Returns UnifiedSession view sorted by recency.
 */
export interface UnifiedSession {
  sessionId: string;
  projectId: string;
  isLive: boolean;
  name: string | undefined;
  createdAt: Date;
  lastActivityAt: Date;
  messageCount: number;
  parentSessionId?: string;
  mode?: SessionMode;
  webEnabled?: boolean;
  archivedAt?: Date;
  expiresInDays?: number;
}

export async function listSessionsForProject(
  projectId: string,
  workspacePath: string,
): Promise<UnifiedSession[]> {
  const live = listSessions(projectId);
  const liveById = new Map<string, UnifiedSession>(
    live.map((l) => [
      l.sessionId,
      {
        sessionId: l.sessionId,
        projectId: l.projectId,
        isLive: true,
        name: l.name ?? (l.session as { sessionName?: string }).sessionName,
        createdAt: l.createdAt,
        lastActivityAt: l.lastActivityAt,
        messageCount: l.session.messages.length,
        parentSessionId: extractParentSessionId(l.sessionManager.getHeader()?.parentSession),
        mode: l.mode ?? (projectId === CHATS_PROJECT_ID ? "chat" : "agent"),
        webEnabled: l.webEnabled ?? false,
      },
    ]),
  );

  const disk = await discoverSessionsOnDisk(projectId, workspacePath);
  for (const d of disk) {
    const merged = liveById.get(d.sessionId);
    if (merged !== undefined) {
      merged.messageCount = d.messageCount;
      if (!merged.parentSessionId && d.parentSessionId) {
        merged.parentSessionId = d.parentSessionId;
      }
      continue;
    }
    liveById.set(d.sessionId, {
      sessionId: d.sessionId,
      projectId,
      isLive: false,
      name: d.name,
      createdAt: d.createdAt,
      lastActivityAt: d.modifiedAt,
      messageCount: d.messageCount,
      parentSessionId: d.parentSessionId,
      mode: d.mode ?? (projectId === CHATS_PROJECT_ID ? "chat" : "agent"),
      webEnabled: d.webEnabled ?? false,
    });
  }

  return Array.from(liveById.values()).sort(
    (a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
  );
}

function resolveSafeWorkspacePath(targetPath: string): string {
  if (existsSync(targetPath)) return targetPath;
  if (existsSync(config.workspacePath)) return config.workspacePath;
  return process.cwd();
}

async function resolveSessionBackend(projectId: string, rawWorkspacePath: string) {
  const project = await getProject(projectId);
  const remote = project?.remote;
  if (remote) {
    return {
      remote,
      workspacePath: remote.remotePath,
      localCwd: existsSync(config.workspacePath) ? config.workspacePath : process.cwd(),
      remoteTools: createRemoteCodingToolDefinitions(remote),
    };
  }
  const workspacePath = resolveSafeWorkspacePath(rawWorkspacePath);
  return {
    remote: undefined,
    workspacePath,
    localCwd: workspacePath,
    remoteTools: [] as ToolDefinition[],
  };
}

/**
 * Create a new session. Uses disk-backed SessionManager for persistence.
 */
export async function createSession(
  projectId: string,
  rawWorkspacePath: string,
  opts?: { mode?: SessionMode; webEnabled?: boolean },
): Promise<LiveSession> {
  const mode: SessionMode =
    opts?.mode === "chat" || projectId === CHATS_PROJECT_ID ? "chat" : "agent";
  const webEnabled = mode === "chat" && opts?.webEnabled === true;
  const effectiveProjectId = mode === "chat" ? CHATS_PROJECT_ID : projectId;
  const backend =
    mode === "chat"
      ? {
          remote: undefined,
          workspacePath: resolveSafeWorkspacePath(config.workspacePath),
          localCwd: resolveSafeWorkspacePath(config.workspacePath),
          remoteTools: [] as ToolDefinition[],
        }
      : await resolveSessionBackend(effectiveProjectId, rawWorkspacePath);
  const workspacePath = backend.workspacePath;
  const dir = await ensureSessionDir(effectiveProjectId);
  const sessionManager = SessionManager.create(workspacePath, dir);
  const sessionId = sessionManager.getSessionId();
  if (mode === "chat") {
    try {
      sessionManager.appendCustomEntry(SESSION_META_TYPE, { mode: "chat", webEnabled });
    } catch {
      // best-effort
    }
  }

  let customTools: ToolDefinition[] = [];
  let resourceLoader: DefaultResourceLoader;
  let excludeTools: string[] = [];

  if (mode === "chat") {
    resourceLoader = await buildChatResourceLoader(backend.localCwd, webEnabled);
    excludeTools = webEnabled ? await buildChatWebExcludedTools(backend.localCwd) : [];
  } else {
    const orchestrationTools = await resolveOrchestrationTools(sessionId);
    customTools = [
      ...backend.remoteTools,
      createAskUserQuestionTool(sessionId),
      createPlanModeQuestionTool(sessionId),
      createSubmitPlanTool(sessionId),
      ...(backend.remote ? [] : [createProcessTool(sessionId, backend.localCwd)]),
      ...orchestrationTools,
    ];
    // Register this CWD so artifact route can find files here
    if (!backend.remote) registerArtifactCwd(workspacePath);
    resourceLoader = await buildResourceLoader(backend.localCwd, effectiveProjectId, backend.remote);
    excludeTools = await buildExcludedTools(
      customTools,
      effectiveProjectId,
      backend.localCwd,
    );
  }

  const { session } = await createAgentSession({
    cwd: backend.remote ? backend.remote.remotePath : backend.localCwd,
    sessionManager,
    agentDir: config.piConfigDir,
    ...(mode === "chat" || backend.remote
      ? {
          noTools: "builtin" as const,
          settingsManager: SettingsManager.create(backend.localCwd, config.piConfigDir),
        }
      : {}),
    customTools,
    resourceLoader,
    ...(excludeTools.length > 0 ? { excludeTools } : {}),
  });

  // Trigger session_start event and wire real command context actions
  // (navigateTree, etc.) and uiContext so extension dialogs (ctx.ui.confirm/select)
  // bridge to the web GUI.
  const clients = new Set<SSEClient>();
  const uiContext = createBridgeUIContext(clients, session.sessionId);
  await session.bindExtensions(buildBindings(session, uiContext)).catch(() => {
    // best-effort
  });

  const now = new Date();
  const live: LiveSession = {
    session,
    sessionId: session.sessionId,
    projectId: effectiveProjectId,
    workspacePath,
    sessionManager,
    clients,
    createdAt: now,
    lastActivityAt: now,
    lastAgentStartIndex: undefined,
    unsubscribe: () => undefined,
    name: sessionManager.getSessionName(),
    mode,
    webEnabled,
    currentExecAbort: undefined,
  };

  // Wire the registry's event subscription
  live.unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    handleSessionEvent(live, event);
  });

  registry.set(live.sessionId, live);
  return live;
}

/** Get a live session by id. Returns undefined if not in the registry. */
export function getSession(sessionId: string): LiveSession | undefined {
  return registry.get(sessionId);
}

/** List live sessions, optionally filtered by projectId. */
export function listSessions(projectId?: string): LiveSession[] {
  const all = Array.from(registry.values());
  return projectId === undefined ? all : all.filter((s) => s.projectId === projectId);
}

export interface RunningSessionInfo {
  sessionId: string;
  projectId: string;
  runningSince: string;
}

/** List live sessions that are currently streaming an agent turn. */
export function listRunningSessions(): RunningSessionInfo[] {
  const running: RunningSessionInfo[] = [];
  for (const live of registry.values()) {
    if (live.session.isStreaming) {
      running.push({
        sessionId: live.sessionId,
        projectId: live.projectId,
        runningSince: (live.runningSince ?? live.lastActivityAt).toISOString(),
      });
    }
  }
  return running;
}

/** Number of active sessions. */
export function sessionCount(): number {
  return registry.size;
}

/** Register a session in the registry (used by session resume). */
export function registerSession(live: LiveSession): void {
  registry.set(live.sessionId, live);
}

/* ── Archive / Unarchive & 30-Day Retention ── */

export const ARCHIVE_RETENTION_DAYS = 30;
export const ARCHIVE_RETENTION_MS = ARCHIVE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

function archivedDirFor(projectId: string): string {
  return join(config.sessionDir, projectId, "_archived");
}

/**
 * Permanently purge archived session files older than 30 days that have not been restored.
 * Can be run across all projects or scoped to a specific projectId.
 */
export async function purgeExpiredArchivedSessions(projectId?: string): Promise<number> {
  let deletedCount = 0;
  const now = Date.now();

  try {
    let archiveDirs: string[] = [];
    if (projectId) {
      archiveDirs = [archivedDirFor(projectId)];
    } else {
      const pids = await readdir(config.sessionDir).catch(() => []);
      archiveDirs = pids.map((pid) => archivedDirFor(pid));
    }

    for (const archiveDir of archiveDirs) {
      let files: string[] = [];
      try {
        files = await readdir(archiveDir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;
        const filePath = join(archiveDir, file);
        try {
          const s = await stat(filePath);
          if (now - s.mtimeMs > ARCHIVE_RETENTION_MS) {
            await unlink(filePath);
            deletedCount++;
            console.log(
              `[archive-purge] Permanently deleted expired session file: ${file} ` +
              `(${Math.round((now - s.mtimeMs) / (24 * 3600 * 1000))}d old, retention=${ARCHIVE_RETENTION_DAYS}d)`,
            );
          }
        } catch {
          // ignore transient stat/unlink errors
        }
      }
    }
  } catch (err) {
    console.warn(`[archive-purge] Error during archive purge:`, err);
  }

  return deletedCount;
}

/**
 * Permanently delete an archived session file immediately without waiting for 30-day auto-purge.
 */
export async function deleteArchivedSession(sessionId: string, projectId: string): Promise<boolean> {
  const archiveDir = archivedDirFor(projectId);
  try {
    const files = await readdir(archiveDir);
    const match = files.find((f) => f.endsWith(".jsonl") && f.includes(sessionId));
    if (!match) return false;
    await unlink(join(archiveDir, match));
    return true;
  } catch {
    return false;
  }
}

/**
 * Archive a session: move JSONL to _archived/ subfolder, remove from live registry.
 * Touches mtime so 30-day auto-purge countdown begins from archive time.
 * Works for both live and disk-only sessions.
 * Returns true if archived, false if not found on disk or in registry.
 */
export async function archiveSession(sessionId: string, projectId?: string): Promise<boolean> {
  // Always check registry first — live session takes precedence
  const live = registry.get(sessionId);
  const resolvedProjectId = live?.projectId ?? projectId;
  if (resolvedProjectId === undefined) return false;
  const pid = resolvedProjectId;

  const srcDir = join(config.sessionDir, pid);
  let fileMoved = false;

  // Find and move the JSONL file
  try {
    const files = await readdir(srcDir);
    const match = files.find((f) => f.endsWith(".jsonl") && f.includes(sessionId));
    if (match) {
      const archiveDir = archivedDirFor(pid);
      await mkdir(archiveDir, { recursive: true });
      const destPath = join(archiveDir, match);
      await rename(join(srcDir, match), destPath);
      // Touch mtime so the 30-day expiry counts from when it was archived
      const now = new Date();
      await utimes(destPath, now, now).catch(() => {});
      fileMoved = true;
    }
  } catch {
    // best-effort file move
  }

  // Remove from live registry if present
  if (live !== undefined) {
    try { await live.session.abort(); } catch {}
    try { live.unsubscribe(); } catch {}
    for (const client of live.clients) {
      try { client.close(); } catch {}
    }
    live.clients.clear();
    try { live.session.dispose(); } catch {}
    registry.delete(sessionId);
  }

  // Trigger background purge of any expired sessions
  void purgeExpiredArchivedSessions(pid).catch(() => {});

  return fileMoved || live !== undefined;
}

/**
 * Unarchive a session: move JSONL back from _archived/ to main dir.
 * Does NOT warm it back into the live registry — that happens on SSE connect.
 * Returns true if restored, false if no archive file found.
 */
export async function unarchiveSession(sessionId: string, projectId: string): Promise<boolean> {
  const archiveDir = archivedDirFor(projectId);
  try {
    const files = await readdir(archiveDir);
    const match = files.find((f) => f.endsWith(".jsonl") && f.includes(sessionId));
    if (!match) return false;
    const srcDir = join(config.sessionDir, projectId);
    await rename(join(archiveDir, match), join(srcDir, match));
    return true;
  } catch {
    return false;
  }
}

/**
 * List archived sessions for a project. Automatically purges sessions older than 30 days first.
 */
export async function listArchivedSessions(
  projectId: string,
  workspacePath: string,
): Promise<UnifiedSession[]> {
  // First, purge any sessions older than 30 days that have not been restored
  await purgeExpiredArchivedSessions(projectId);

  const archiveDir = archivedDirFor(projectId);
  try {
    await stat(archiveDir);
  } catch {
    return []; // archive dir doesn't exist
  }

  try {
    const files = await readdir(archiveDir);
    const jsonls = files.filter((f) => f.endsWith(".jsonl"));
    const results: UnifiedSession[] = [];
    const now = Date.now();

    for (const file of jsonls) {
      try {
        const sessionPath = join(archiveDir, file);
        const sm = SessionManager.open(sessionPath);
        // Derive sessionId from the filename (UUID after timestamp prefix)
        const base = basename(file, ".jsonl");
        const underscoreIdx = base.indexOf("_");
        const sessionId = underscoreIdx !== -1 ? base.slice(underscoreIdx + 1) : base;
        const ctx = sm.buildSessionContext();
        const info = SessionManager.list(workspacePath, archiveDir);
        const match = (await info).find((i) => i.id === sessionId);

        let archivedAt: Date | undefined;
        let expiresInDays: number | undefined;
        try {
          const s = await stat(sessionPath);
          archivedAt = s.mtime;
          const remainingMs = Math.max(0, ARCHIVE_RETENTION_MS - (now - s.mtimeMs));
          expiresInDays = Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
        } catch {}

        results.push({
          sessionId,
          projectId,
          isLive: false,
          name: match?.name ?? sm.getSessionName(),
          createdAt: match?.created ?? new Date(0),
          lastActivityAt: match?.modified ?? new Date(0),
          messageCount: ctx.messages.length,
          archivedAt,
          expiresInDays,
        });
      } catch {
        // skip corrupt files
      }
    }

    return results.sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
  } catch {
    return [];
  }
}

/**
 * Rename a live session. Persists via SessionManager.appendSessionInfo.
 * Returns true if renamed, false if session not live.
 */
export function renameSession(sessionId: string, name: string): boolean {
  const live = registry.get(sessionId);
  if (live === undefined) return false;
  const trimmed = name.trim();
  if (trimmed.length === 0) return false;
  live.sessionManager.appendSessionInfo(trimmed);
  live.name = trimmed;
  return true;
}

/**
 * Auto-name a session from the first user prompt text.
 * Called when the first prompt is sent. Truncates to 60 chars.
 */
export function autoNameSession(sessionId: string, promptText: string): void {
  const live = registry.get(sessionId);
  if (live === undefined) return;
  // Only auto-name if no name is already set
  if (live.name !== undefined) return;
  const name = promptText.trim().slice(0, 60).replace(/\n/g, " ");
  if (name.length === 0) return;
  live.sessionManager.appendSessionInfo(name);
  live.name = name;
}

export interface SetSessionWebResult {
  ok: boolean;
  webEnabled: boolean;
  webToolsAvailable: boolean;
  webTools: string[];
}

/**
 * Toggle Web tools (donsetch / pi-web-access) for a live Chat session.
 * Falls back to `webEnabled: false` with `webToolsAvailable: false` when
 * no web tool extension is installed so the UI can prompt the user.
 */
export async function setSessionWebEnabled(
  sessionId: string,
  webEnabled: boolean,
): Promise<SetSessionWebResult | null> {
  let live = registry.get(sessionId);
  if (live === undefined) {
    try {
      live = await resumeSessionById(sessionId);
    } catch {
      return null;
    }
  }
  if (live.mode !== "chat" && live.projectId !== CHATS_PROJECT_ID) return null;
  // One-way latch: once Web is ON for a Chat session, keep it ON to avoid
  // mid-session KV cache resets and stale tool-call history confusion.
  if (!webEnabled && live.webEnabled) {
    const webTools = live.session
      .getAllTools()
      .map((t) => t.name)
      .filter((name) => CHAT_WEB_TOOL_NAMES.has(name));
    return {
      ok: true,
      webEnabled: true,
      webToolsAvailable: webTools.length > 0,
      webTools,
    };
  }
  live.mode = "chat";
  live.webEnabled = webEnabled;
  try {
    live.sessionManager.appendCustomEntry(SESSION_META_TYPE, {
      mode: "chat",
      webEnabled,
    });
  } catch {
    // best-effort
  }
  await rebuildSessionTools(sessionId);

  if (!webEnabled) {
    return { ok: true, webEnabled: false, webToolsAvailable: true, webTools: [] };
  }

  const webTools = live.session
    .getAllTools()
    .map((t) => t.name)
    .filter((name) => CHAT_WEB_TOOL_NAMES.has(name));

  if (webTools.length === 0) {
    // Revert back to pure zero-tool Chat mode
    live.webEnabled = false;
    try {
      live.sessionManager.appendCustomEntry(SESSION_META_TYPE, {
        mode: "chat",
        webEnabled: false,
      });
    } catch {
      // best-effort
    }
    await rebuildSessionTools(sessionId);
    return { ok: true, webEnabled: false, webToolsAvailable: false, webTools: [] };
  }

  return { ok: true, webEnabled: true, webToolsAvailable: true, webTools };
}

/**
 * Resolve orchestration tools for a session, if supervisor mode is active.
 * Returns empty array when orchestration is disabled or the session isn't
 * a registered supervisor.
 */
async function resolveOrchestrationTools(
  sessionId: string,
): Promise<import("@earendil-works/pi-coding-agent").ToolDefinition[]> {
  if (!isOrchestrationEnabled()) return [];
  try {
    if (!(await isSupervisor(sessionId))) return [];
    return createOrchestrationTools(sessionId);
  } catch {
    return [];
  }
}

/** Builtin tool names known to the SDK. */
const BUILTIN_TOOL_NAMES = ["read", "bash", "edit", "write", "grep", "find", "ls", "codemode"];

/**
 * Build the tools allowlist for createAgentSession, respecting tool
 * overrides (global disabled set + per-project tri-state) across
 * builtin, MCP/custom, and extension-contributed tools.
 */
export const BUILTIN_CUSTOM_TOOL_NAMES = new Set<string>([
  "ask_user_question",
  "plan_mode_question",
  "submit_plan",
  "process",
  "orchestrate_spawn_worker",
  "orchestrate_list_workers",
  "orchestrate_read_worker",
  "orchestrate_send_to_worker",
  "orchestrate_interrupt_worker",
  "orchestrate_kill_worker",
  "orchestrate_detach_worker",
  "orchestrate_read_inbox",
]);

async function buildExcludedTools(
  customTools: readonly ToolDefinition[],
  projectId: string | undefined,
  cwd: string,
): Promise<string[]> {
  const overrides = await readToolOverrides();
  const extResources = await discoverExtensionResources(cwd);
  const excluded = new Set<string>();

  for (const name of BUILTIN_TOOL_NAMES) {
    if (!isToolEffective(overrides, projectId, "builtin", name)) {
      excluded.add(name);
    }
  }
  for (const t of customTools) {
    const family =
      BUILTIN_CUSTOM_TOOL_NAMES.has(t.name) || BUILTIN_TOOL_NAMES.includes(t.name)
        ? "builtin"
        : "mcp";
    if (!isToolEffective(overrides, projectId, family, t.name)) {
      excluded.add(t.name);
    }
  }
  for (const t of extResources.tools) {
    if (!isToolEffective(overrides, projectId, "extension", t.name)) {
      excluded.add(t.name);
    }
  }
  // Global and per-project MCP tool disables apply to SDK-registered mcp__* tools.
  for (const name of overrides.mcp) {
    if (!isToolEffective(overrides, projectId, "mcp", name)) {
      excluded.add(name);
    }
  }
  if (projectId !== undefined) {
    const proj = overrides.projects[projectId];
    if (proj !== undefined) {
      for (const name of proj.mcp.disable) {
        if (!isToolEffective(overrides, projectId, "mcp", name)) {
          excluded.add(name);
        }
      }
    }
  }
  return Array.from(excluded);
}

/**
 * Rebuild a live session's AgentSession with updated custom tools.
 * Preserves the SessionManager (messages intact), SSE clients stay
 * attached, and the old session is disposed cleanly.
 */
export async function rebuildSessionTools(
  sessionId: string,
  opts?: { force?: boolean },
): Promise<void> {
  const live = registry.get(sessionId);
  if (live === undefined) return;

  if (!opts?.force && live.session.isStreaming) {
    live.pendingToolRebuild = true;
    console.info(
      `[session] deferring rebuildSessionTools session=${sessionId} until agent_end (isStreaming=true)`,
    );
    return;
  }
  console.info(
    `[session] rebuildSessionTools session=${sessionId} (isStreaming=${String(live.session.isStreaming)}, force=${String(Boolean(opts?.force))})`,
  );

  const isChat = live.mode === "chat" || live.projectId === CHATS_PROJECT_ID;
  const webEnabled = isChat && Boolean(live.webEnabled);
  const backend = isChat
    ? {
        remote: undefined,
        workspacePath: resolveSafeWorkspacePath(config.workspacePath),
        localCwd: resolveSafeWorkspacePath(config.workspacePath),
        remoteTools: [] as ToolDefinition[],
      }
    : await resolveSessionBackend(live.projectId, live.workspacePath);
  live.workspacePath = backend.workspacePath;

  let customTools: ToolDefinition[] = [];
  if (!isChat) {
    const orchestrationTools = await resolveOrchestrationTools(sessionId);
    customTools = [
      ...backend.remoteTools,
      createAskUserQuestionTool(sessionId),
      createPlanModeQuestionTool(sessionId),
      createSubmitPlanTool(sessionId),
      ...(backend.remote ? [] : [createProcessTool(sessionId, backend.localCwd)]),
      ...orchestrationTools,
    ];
  }

  // Unsubscribe old subscription, abort any in-flight turn, close active custom UI surfaces
  cancelCustomSurfacesForSession(live.sessionId);
  try {
    live.currentExecAbort?.();
  } catch {
    // ignore
  }
  live.currentExecAbort = undefined;

  try {
    live.unsubscribe();
  } catch { /* ignore */ }
  try {
    await live.session.abort();
  } catch { /* ignore */ }

  // Create new AgentSession with same SessionManager but updated tools
  const resourceLoader = isChat
    ? await buildChatResourceLoader(backend.localCwd, webEnabled)
    : await buildResourceLoader(backend.localCwd, live.projectId, backend.remote);
  const excludeTools = isChat
    ? webEnabled
      ? await buildChatWebExcludedTools(backend.localCwd)
      : []
    : await buildExcludedTools(
        customTools,
        live.projectId,
        backend.localCwd,
      );
  const { session } = await createAgentSession({
    cwd: backend.remote ? backend.remote.remotePath : backend.localCwd,
    sessionManager: live.sessionManager,
    agentDir: config.piConfigDir,
    ...(isChat || backend.remote
      ? {
          noTools: "builtin" as const,
          settingsManager: SettingsManager.create(backend.localCwd, config.piConfigDir),
        }
      : {}),
    customTools,
    resourceLoader,
    ...(excludeTools.length > 0 ? { excludeTools } : {}),
  });

  // Wire real command context actions (navigateTree, etc.) and uiContext so
  // extension commands like /rewind can navigate the conversation.
  const uiContext = createBridgeUIContext(live.clients, session.sessionId);
  await session.bindExtensions(buildBindings(session, uiContext)).catch(() => {
    // best-effort
  });

  // Dispose old session
  try {
    live.session.dispose();
  } catch { /* ignore */ }

  // Swap in new session
  live.session = session;

  // Re-subscribe
  live.unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    handleSessionEvent(live, event);
  });

  // Notify SSE clients about the rebuild
  for (const client of live.clients) {
    try {
      client.send({
        type: "custom_tools_changed",
        sessionId: live.sessionId,
        toolCount: customTools.length,
      } as unknown as { type: string; [k: string]: unknown });
    } catch {
      live.clients.delete(client);
    }
  }
}

/** Dispose a live session — abort, unsubscribe, close clients, remove from registry. */
export async function disposeSession(sessionId: string): Promise<boolean> {
  const live = registry.get(sessionId);
  if (live === undefined) return false;

  console.info(
    `[session] disposeSession session=${sessionId} (isStreaming=${String(live.session.isStreaming)})`,
  );

  try {
    await live.session.abort();
  } catch {
    // best-effort
  }

  try {
    live.currentExecAbort?.();
  } catch {
    // ignore
  }
  live.currentExecAbort = undefined;

  try {
    live.unsubscribe();
  } catch {
    // ignore
  }

  for (const client of live.clients) {
    try {
      client.close();
    } catch {
      // ignore
    }
  }
  live.clients.clear();

  try {
    live.session.dispose();
  } catch {
    // ignore
  }

  registry.delete(live.sessionId);
  clearSessionStatuses(live.sessionId);
  cancelPendingRequestsForSession(live.sessionId);
  cancelCustomSurfacesForSession(live.sessionId);
  // Clean up orchestration dedupe state for this session
  notifySupervisorDisposed(live.sessionId);
  await processManager.disposeSession(live.sessionId);

  return true;
}

/** Dispose all sessions (called on server shutdown). */
export async function disposeAllSessions(): Promise<void> {
  const ids = Array.from(registry.keys());
  await Promise.all(ids.map((id) => disposeSession(id)));
}

/**
 * Find a session's location on disk. Returns projectId and workspacePath
 * by scanning all project session dirs.
 */
export async function findSessionLocation(
  sessionId: string,
): Promise<{ projectId: string; workspacePath: string } | undefined> {
  // Check the built-in lightweight Chats directory first (not listed in projects.json)
  try {
    const chatsDir = join(config.sessionDir, CHATS_PROJECT_ID);
    const files = await readdir(chatsDir);
    if (files.some((f) => f.includes(sessionId))) {
      return {
        projectId: CHATS_PROJECT_ID,
        workspacePath: resolveSafeWorkspacePath(config.workspacePath),
      };
    }
  } catch {
    // __chats__ dir doesn't exist yet
  }

  // Check all project directories
  const { readProjects } = await import("./workspace-store.js");
  try {
    const projects = await readProjects();
    for (const project of projects) {
      const dir = join(config.sessionDir, project.id);
      try {
        const files = await readdir(dir);
        if (files.some((f) => f.includes(sessionId))) {
          return {
            projectId: project.id,
            workspacePath: project.remote
              ? project.remote.remotePath
              : resolveSafeWorkspacePath(project.path),
          };
        }
      } catch {
        // dir doesn't exist, skip
      }
    }
  } catch {
    // can't read projects
  }
  return undefined;
}

const inFlightResumes = new Map<string, Promise<LiveSession>>();

/**
 * Resume a cold session from disk. Opens the JSONL, creates an AgentSession,
 * registers it in the registry, and returns the LiveSession.
 * Concurrent calls for the same sessionId share a single in-flight resume.
 */
export async function resumeSessionById(
  sessionId: string,
): Promise<LiveSession> {
  const existing = registry.get(sessionId);
  if (existing !== undefined) return existing;

  const pending = inFlightResumes.get(sessionId);
  if (pending !== undefined) return pending;

  const task = resumeSessionByIdInternal(sessionId).finally(() => {
    inFlightResumes.delete(sessionId);
  });
  inFlightResumes.set(sessionId, task);
  return task;
}

async function resumeSessionByIdInternal(
  sessionId: string,
): Promise<LiveSession> {
  const loc = await findSessionLocation(sessionId);
  if (loc === undefined) {
    throw new Error(`session_not_found: ${sessionId}`);
  }

  const dir = join(config.sessionDir, loc.projectId);
  const files = await readdir(dir);
  const match = files.find(
    (f) => f.endsWith(`_${sessionId}.jsonl`) || f === `${sessionId}.jsonl`,
  ) ?? files.find((f) => f.endsWith(".jsonl") && f.includes(sessionId));
  if (match === undefined) {
    throw new Error(`session_not_found: ${sessionId}`);
  }
  const backend = await resolveSessionBackend(loc.projectId, loc.workspacePath);
  if (!backend.remote) registerArtifactCwd(backend.workspacePath);

  const sessionPath = join(dir, match);
  const sessionManager = SessionManager.open(sessionPath, dir);
  const meta = readSessionChatMeta(sessionManager, loc.projectId);
  const isChat = meta.mode === "chat";
  const webEnabled = isChat && meta.webEnabled;

  let customTools: ToolDefinition[] = [];
  if (!isChat) {
    const orchestrationTools = await resolveOrchestrationTools(sessionId);
    customTools = [
      ...backend.remoteTools,
      createAskUserQuestionTool(sessionId),
      createPlanModeQuestionTool(sessionId),
      createSubmitPlanTool(sessionId),
      ...(backend.remote ? [] : [createProcessTool(sessionId, backend.localCwd)]),
      ...orchestrationTools,
    ];
  }

  const resourceLoader = isChat
    ? await buildChatResourceLoader(backend.localCwd, webEnabled)
    : await buildResourceLoader(backend.localCwd, loc.projectId, backend.remote);
  const excludeTools = isChat
    ? webEnabled
      ? await buildChatWebExcludedTools(backend.localCwd)
      : []
    : await buildExcludedTools(
        customTools,
        loc.projectId,
        backend.localCwd,
      );
  const { session } = await createAgentSession({
    cwd: backend.remote ? backend.remote.remotePath : backend.localCwd,
    sessionManager,
    agentDir: config.piConfigDir,
    ...(isChat || backend.remote
      ? {
          noTools: "builtin" as const,
          settingsManager: SettingsManager.create(backend.localCwd, config.piConfigDir),
        }
      : {}),
    customTools,
    resourceLoader,
    ...(excludeTools.length > 0 ? { excludeTools } : {}),
  });

  // Wire real command context actions (navigateTree, etc.) and uiContext so
  // extension commands like /rewind can navigate the conversation.
  const clients = new Set<SSEClient>();
  const uiContext = createBridgeUIContext(clients, sessionId);
  await session.bindExtensions(buildBindings(session, uiContext)).catch(() => {
    // best-effort
  });

  const now = new Date();
  const live: LiveSession = {
    session,
    sessionId,
    projectId: loc.projectId,
    workspacePath: backend.workspacePath,
    sessionManager,
    clients,
    createdAt: now,
    lastActivityAt: now,
    lastAgentStartIndex: undefined,
    unsubscribe: () => undefined,
    name: sessionManager.getSessionName(),
    mode: meta.mode,
    webEnabled,
    currentExecAbort: undefined,
  };

  live.unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    handleSessionEvent(live, event);
  });

  registry.set(live.sessionId, live);
  return live;
}

/**
 * Fork a session at a given entry. Creates a new JSONL file containing
 * the path-to-leaf from root to the given entry, registers the new
 * session, and returns it.
 *
 * We use a throwaway SessionManager for `createBranchedSession` to avoid
 * mutating the source session's SessionManager (the SDK changes the
 * internal file reference on the SM it's called on). This keeps the
 * source session's AgentSession messages and tree state intact.
 */
export async function forkSession(
  sessionId: string,
  entryId: string,
): Promise<LiveSession> {
  const sourceLive = registry.get(sessionId);
  if (sourceLive === undefined) {
    // Try to resume cold first, then fork
    const resumed = await resumeSessionById(sessionId);
    return forkSession(resumed.sessionId, entryId);
  }

  const backend = await resolveSessionBackend(sourceLive.projectId, sourceLive.workspacePath);
  sourceLive.workspacePath = backend.workspacePath;

  // Capture the source file path
  const sourceSessionFile = sourceLive.sessionManager.getSessionFile();
  if (sourceSessionFile === undefined) {
    throw new Error("fork_failed: source session has no file (in-memory only)");
  }
  const sourceDir = join(config.sessionDir, sourceLive.projectId);

  // Use a TEMPORARY SessionManager to create the branch instead of mutating
  // the source session's SessionManager. The SDK's createBranchedSession()
  // changes the SessionManager's internal file reference to the new fork,
  // which corrupts sourceLive.session.messages (the AgentSession holds its
  // own internal reference to the original SM). By using a throwaway SM,
  // the source's AgentSession is never affected.
  const branchSM = SessionManager.open(sourceSessionFile, sourceDir, sourceLive.workspacePath);
  const newPath = branchSM.createBranchedSession(entryId);
  if (newPath === undefined) {
    throw new Error("fork_failed: createBranchedSession returned undefined");
  }
  // branchSM is discarded — source session's SessionManager is untouched

  // Open the new fork as a SessionManager
  const dir = join(config.sessionDir, sourceLive.projectId);
  const forkedSM = SessionManager.open(newPath, dir, sourceLive.workspacePath);
  const forkedId = forkedSM.getSessionId();
  // Match PiChamber-style "(Fork)" naming so forked copies are immediately obvious in the sidebar & header.
  const sourceName = (
    sourceLive.name ??
    sourceLive.sessionManager.getSessionName() ??
    `Session ${sourceLive.sessionId.slice(0, 8)}`
  ).trim();
  const forkName = sourceName.endsWith("(Fork)") ? sourceName : `${sourceName} (Fork)`;
  try {
    forkedSM.appendSessionInfo(forkName);
  } catch {
    // best-effort
  }
  const sourceIsChat = sourceLive.mode === "chat" || sourceLive.projectId === CHATS_PROJECT_ID;
  const sourceWebEnabled = sourceIsChat && Boolean(sourceLive.webEnabled);
  if (sourceIsChat) {
    try {
      forkedSM.appendCustomEntry(SESSION_META_TYPE, { mode: "chat", webEnabled: sourceWebEnabled });
    } catch {
      // best-effort
    }
  }
  let customTools: ToolDefinition[] = [];
  if (!sourceIsChat) {
    const orchestrationTools = await resolveOrchestrationTools(forkedId);
    customTools = [
      ...backend.remoteTools,
      createAskUserQuestionTool(forkedId),
      createPlanModeQuestionTool(forkedId),
      createSubmitPlanTool(forkedId),
      ...(backend.remote ? [] : [createProcessTool(forkedId, backend.localCwd)]),
      ...orchestrationTools,
    ];
  }

  const resourceLoader = sourceIsChat
    ? await buildChatResourceLoader(backend.localCwd, sourceWebEnabled)
    : await buildResourceLoader(backend.localCwd, sourceLive.projectId, backend.remote);
  const excludeTools = sourceIsChat
    ? sourceWebEnabled
      ? await buildChatWebExcludedTools(backend.localCwd)
      : []
    : await buildExcludedTools(
        customTools,
        sourceLive.projectId,
        backend.localCwd,
      );
  const { session } = await createAgentSession({
    cwd: backend.remote ? backend.remote.remotePath : backend.localCwd,
    sessionManager: forkedSM,
    agentDir: config.piConfigDir,
    ...(sourceIsChat || backend.remote
      ? {
          noTools: "builtin" as const,
          settingsManager: SettingsManager.create(backend.localCwd, config.piConfigDir),
        }
      : {}),
    customTools,
    resourceLoader,
    ...(excludeTools.length > 0 ? { excludeTools } : {}),
  });
  if (!backend.remote && !sourceIsChat) registerArtifactCwd(backend.workspacePath);

  // Wire real command context actions (navigateTree, etc.) and uiContext so
  // extension commands like /rewind can navigate the conversation.
  const clients = new Set<SSEClient>();
  const uiContext = createBridgeUIContext(clients, session.sessionId);
  await session.bindExtensions(buildBindings(session, uiContext)).catch(() => {
    // best-effort
  });

  const now = new Date();
  const forkedLive: LiveSession = {
    session,
    sessionId: session.sessionId,
    projectId: sourceLive.projectId,
    workspacePath: sourceLive.workspacePath,
    sessionManager: forkedSM,
    clients,
    createdAt: now,
    lastActivityAt: now,
    lastAgentStartIndex: undefined,
    mode: sourceIsChat ? "chat" : "agent",
    webEnabled: sourceWebEnabled,
    unsubscribe: () => undefined,
    name: forkedSM.getSessionName(),
    currentExecAbort: undefined,
  };

  forkedLive.unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    handleSessionEvent(forkedLive, event);
  });

  registry.set(forkedLive.sessionId, forkedLive);
  return forkedLive;
}
