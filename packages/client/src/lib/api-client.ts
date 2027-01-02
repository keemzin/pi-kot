/**
 * Typed API client for pi-kot's REST API.
 *
 * All HTTP calls go through this module — components never call fetch() directly.
 */

const BASE = ""; // Same origin via Vite proxy

import type { SessionContextResponse, McpServersResponse, McpSettingsResponse, McpServerConfig, ToolOverridesResponse } from "./api-client/types";

/**
 * Window event dispatched whenever an authenticated request returns 401.
 * The App listens for this to clear auth state and show the login screen.
 */
export const UNAUTHORIZED_EVENT = "pi-kot:unauthorized";

/**
 * Register a handler that fires on any 401 response.
 * Returns a cleanup function to unsubscribe.
 */
export function onUnauthorized(handler: () => void): () => void {
  const fn = (): void => handler();
  window.addEventListener(UNAUTHORIZED_EVENT, fn);
  return () => window.removeEventListener(UNAUTHORIZED_EVENT, fn);
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const token = getStoredToken();
  if (token !== undefined) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  if (res.status === 401) {
    clearStoredToken();
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.message ?? data.error ?? res.statusText);
  }

  return res.json() as Promise<T>;
}

// ---- Version ----

export interface VersionResponse {
  serverVersion: string;
  sdkVersion: string;
}

export interface VersionCheckResponse {
  serverVersion: string;
  sdkVersion: string;
  latestSdkVersion: string;
  updateAvailable: boolean;
}

export async function getVersions(): Promise<VersionResponse> {
  return request<VersionResponse>("GET", "/api/v1/version");
}

export async function checkSdkUpdate(): Promise<VersionCheckResponse> {
  return request<VersionCheckResponse>("GET", "/api/v1/version/check-update");
}

// ---- Auth ----


export interface HealthResponse {
  status: string;
  activeSessions: number;
}

export interface AuthStatusResponse {
  authEnabled: boolean;
}

export interface LoginResponse {
  token: string;
}

export function getStoredToken(): string | undefined {
  try {
    const t = localStorage.getItem("pi-kot/auth-token");
    return t ?? undefined;
  } catch {
    return undefined;
  }
}

export function clearStoredToken(): void {
  try {
    localStorage.removeItem("pi-kot/auth-token");
  } catch {
    // private mode
  }
}

export async function fetchHealth(): Promise<HealthResponse> {
  return request<HealthResponse>("GET", "/api/v1/health");
}

export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  return request<AuthStatusResponse>("GET", "/api/v1/auth/status");
}

export async function login(password: string): Promise<LoginResponse> {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? "login_failed");
  }
  const data = (await res.json()) as LoginResponse;
  try {
    localStorage.setItem("pi-kot/auth-token", data.token);
  } catch {
    // private mode
  }
  return data;
}

// ---- Sessions ----

export const CHATS_PROJECT_ID = "__chats__";

export interface SessionSummary {
  sessionId: string;
  projectId: string;
  isLive: boolean;
  name?: string;
  createdAt: string;
  lastActivityAt: string;
  messageCount: number;
  supervisorId?: string;
  parentSessionId?: string;
  mode?: "agent" | "chat";
  webEnabled?: boolean;
  archivedAt?: string;
  expiresInDays?: number;
}

export interface CreateSessionRequest {
  projectId?: string;
  workspacePath?: string;
  mode?: "agent" | "chat";
  webEnabled?: boolean;
}

export interface CreateSessionResponse {
  sessionId: string;
  projectId: string;
  createdAt: string;
  mode?: "agent" | "chat";
  webEnabled?: boolean;
}

export interface SessionMessagesResponse {
  messages: unknown[];
}

export interface PromptResponse {
  accepted: boolean;
}

export async function createSession(
  req: CreateSessionRequest = {},
): Promise<CreateSessionResponse> {
  return request<CreateSessionResponse>("POST", "/api/v1/sessions", req);
}

export interface SetSessionWebResponse {
  ok: boolean;
  webEnabled: boolean;
  webToolsAvailable: boolean;
  webTools: string[];
}

export async function setSessionWebEnabled(
  sessionId: string,
  webEnabled: boolean,
): Promise<SetSessionWebResponse> {
  return request<SetSessionWebResponse>(
    "PATCH",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/web`,
    { webEnabled },
  );
}

export async function listSessions(
  projectId?: string,
): Promise<{ sessions: SessionSummary[] }> {
  const qs = projectId !== undefined ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return request<{ sessions: SessionSummary[] }>("GET", `/api/v1/sessions${qs}`);
}

export interface RunningSessionInfo {
  sessionId: string;
  projectId: string;
  runningSince: string;
}

export async function listRunningSessions(): Promise<{ running: RunningSessionInfo[] }> {
  return request<{ running: RunningSessionInfo[] }>("GET", "/api/v1/sessions/running");
}

export async function getSessionMessages(
  sessionId: string,
): Promise<SessionMessagesResponse> {
  return request<SessionMessagesResponse>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
  );
}

export async function getSessionContext(
  sessionId: string,
): Promise<SessionContextResponse> {
  return request<SessionContextResponse>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/context`,
  );
}

/** SDK-compatible ImageContent shape (matches @earendil-works/pi-ai's ImageContent). */
export interface ImageContent {
  type: "image";
  data: string;    // base64 encoded image data
  mimeType: string; // e.g., "image/jpeg", "image/png"
}

export async function sendPrompt(
  sessionId: string,
  text: string,
  streamingBehavior?: "steer" | "followUp",
  images?: ImageContent[],
): Promise<PromptResponse> {
  return request<PromptResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/prompt`,
    { text, streamingBehavior, images },
  );
}

export async function abortSession(sessionId: string): Promise<{ aborted: boolean }> {
  return request<{ aborted: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/abort`,
  );
}

export async function deleteSession(sessionId: string): Promise<{ disposed: boolean }> {
  return request<{ disposed: boolean }>(
    "DELETE",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function steerSession(
  sessionId: string,
  text: string,
  mode: "steer" | "followUp" = "steer",
  images?: ImageContent[],
): Promise<{ accepted: boolean }> {
  return request<{ accepted: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/steer`,
    { text, mode, images },
  );
}

export async function renameSession(
  sessionId: string,
  name: string,
): Promise<{ renamed: boolean }> {
  return request<{ renamed: boolean }>(
    "PATCH",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/name`,
    { name },
  );
}

export async function archiveSession(
  sessionId: string,
  projectId?: string,
): Promise<{ archived: boolean }> {
  return request<{ archived: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/archive`,
    projectId !== undefined ? { projectId } : undefined,
  );
}

export async function unarchiveSession(
  sessionId: string,
  projectId: string,
): Promise<{ unarchived: boolean }> {
  return request<{ unarchived: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/unarchive`,
    { projectId },
  );
}

export async function listArchivedSessions(
  projectId: string,
): Promise<{ sessions: SessionSummary[] }> {
  return request<{ sessions: SessionSummary[] }>(
    "GET",
    `/api/v1/sessions?projectId=${encodeURIComponent(projectId)}&archived=true`,
  );
}

export async function deleteArchivedSession(
  sessionId: string,
  projectId: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(
    "DELETE",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/archived?projectId=${encodeURIComponent(projectId)}`,
  );
}

// ---- Projects ----

export interface SshRemoteConfig {
  type: "ssh";
  host: string;
  user?: string;
  port?: number;
  keyPath?: string;
  remotePath: string;
}

export interface SshConfigHost {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  identityFile?: string;
}

export interface RemoteTestResult {
  ok: boolean;
  error?: string;
  hostname?: string;
  home?: string;
  resolvedPath?: string;
  shell?: string;
  isGitRepo?: boolean;
}

export interface RemoteDirListResult {
  ok: boolean;
  error?: string;
  path: string;
  home: string;
  entries: FsEntry[];
}

export interface RemoteProjectRequest {
  name?: string;
  host: string;
  user?: string;
  port?: number;
  keyPath?: string;
  remotePath?: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  remote?: SshRemoteConfig;
  remoteDisconnected?: boolean;
}

export async function listSshHosts(): Promise<{ hosts: SshConfigHost[] }> {
  return request<{ hosts: SshConfigHost[] }>("GET", "/api/v1/projects/remote/ssh-hosts");
}

export async function testRemoteProject(
  payload: RemoteProjectRequest,
): Promise<RemoteTestResult> {
  return request<RemoteTestResult>("POST", "/api/v1/projects/remote/test", payload);
}

export interface BootstrapSshKeyRequest {
  host: string;
  user: string;
  port?: number;
  password: string;
  keyPath?: string;
  sshConfigAlias?: string;
}

export interface BootstrapSshKeyResult {
  ok: boolean;
  keyPath?: string;
  keyCreated?: boolean;
  alreadyAuthorized?: boolean;
  hostname?: string;
  sshConfigAdded?: boolean;
  sshConfigReason?: string;
  error?: string;
}

export async function bootstrapSshKeyAPI(
  payload: BootstrapSshKeyRequest,
): Promise<BootstrapSshKeyResult> {
  return request<BootstrapSshKeyResult>("POST", "/api/v1/projects/remote/bootstrap-key", payload);
}

export async function listRemoteDirAPI(
  payload: Omit<RemoteProjectRequest, "remotePath" | "name"> & { path?: string },
): Promise<RemoteDirListResult> {
  return request<RemoteDirListResult>("POST", "/api/v1/projects/remote/list", payload);
}

export async function createRemoteProjectAPI(
  payload: RemoteProjectRequest & { remotePath: string },
): Promise<Project> {
  return request<Project>("POST", "/api/v1/projects/remote", payload);
}

export async function disconnectRemoteProjectAPI(
  projectId: string,
): Promise<{ ok: boolean; closedPtys: number }> {
  return request<{ ok: boolean; closedPtys: number }>(
    "POST",
    `/api/v1/projects/${encodeURIComponent(projectId)}/remote/disconnect`,
  );
}

export async function reconnectRemoteProjectAPI(
  projectId: string,
): Promise<{ ok: boolean; hostname?: string; project?: Project; error?: string }> {
  return request<{ ok: boolean; hostname?: string; project?: Project; error?: string }>(
    "POST",
    `/api/v1/projects/${encodeURIComponent(projectId)}/remote/reconnect`,
  );
}

export interface BrowseSuggestions {
  suggestions: string[];
}

export async function browseDirectories(
  query: string,
): Promise<BrowseSuggestions> {
  return request<BrowseSuggestions>(
    "GET",
    `/api/v1/projects/browse?q=${encodeURIComponent(query)}`,
  );
}

export async function fetchProjects(): Promise<{ projects: Project[] }> {
  return request<{ projects: Project[] }>("GET", "/api/v1/projects");
}

export async function createProjectAPI(
  name: string,
  path: string,
): Promise<Project> {
  return request<Project>("POST", "/api/v1/projects", { name, path });
}

export async function deleteProjectAPI(
  id: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(
    "DELETE",
    `/api/v1/projects/${encodeURIComponent(id)}`,
  );
}

export async function reorderProjectsAPI(
  ids: string[],
): Promise<{ projects: Project[] }> {
  return request<{ projects: Project[] }>("PUT", "/api/v1/projects/order", { ids });
}

export async function getProjectSystemPrompt(
  projectId: string,
): Promise<{ addendum: string }> {
  return request<{ addendum: string }>(
    "GET",
    `/api/v1/projects/${encodeURIComponent(projectId)}/system-prompt`,
  );
}

export async function setProjectSystemPrompt(
  projectId: string,
  addendum: string,
): Promise<{ addendum: string }> {
  return request<{ addendum: string }>(
    "PUT",
    `/api/v1/projects/${encodeURIComponent(projectId)}/system-prompt`,
    { addendum },
  );
}

// ---- Filesystem (browsing for Add Project dialog) ----

export interface FsEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isGitRepo?: boolean;
}

export interface HomeDirResponse {
  home: string;
  workspace?: string;
  isContainer?: boolean;
}

export async function fetchHomeDir(): Promise<HomeDirResponse> {
  return request<HomeDirResponse>("GET", "/api/v1/filesystem/home");
}

export async function listDir(path: string): Promise<FsEntry[]> {
  const res = await request<{ entries: FsEntry[] }>(
    "GET",
    `/api/v1/filesystem/list?path=${encodeURIComponent(path)}`,
  );
  return res.entries;
}

export async function createFsDir(
  parentPath: string,
  name: string,
): Promise<{ success: boolean; path: string }> {
  return request<{ success: boolean; path: string }>(
    "POST",
    "/api/v1/filesystem/mkdir",
    { parentPath, name },
  );
}

// ---- Files ----

export interface FileTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: FileTreeNode[];
  truncated?: boolean;
}

export interface FileReadResponse {
  path: string;
  content: string;
  size: number;
  language: string;
  binary: boolean;
}

export async function filesTree(
  projectId: string,
  maxDepth?: number,
): Promise<FileTreeNode> {
  const qs = new URLSearchParams({ projectId });
  if (maxDepth !== undefined) qs.set("maxDepth", String(maxDepth));
  return request<FileTreeNode>("GET", `/api/v1/files/tree?${qs.toString()}`);
}

export async function filesRead(
  projectId: string,
  path: string,
): Promise<FileReadResponse> {
  const qs = new URLSearchParams({ projectId, path });
  return request<FileReadResponse>("GET", `/api/v1/files/read?${qs.toString()}`);
}

export async function filesWrite(
  projectId: string,
  path: string,
  content: string,
): Promise<{ path: string }> {
  return request("PUT", `/api/v1/files/write`, { projectId, path, content });
}

export async function filesRename(
  projectId: string,
  path: string,
  name: string,
): Promise<{ path: string }> {
  return request("POST", `/api/v1/files/rename`, { projectId, path, name });
}

export async function filesMkdir(
  projectId: string,
  parentPath: string,
  name: string,
): Promise<{ path: string }> {
  return request("POST", `/api/v1/files/mkdir`, { projectId, parentPath, name });
}

/**
 * Download a file or directory from the project.
 * Files stream verbatim; directories download as a tar.gz archive.
 * Triggers a browser download via a temporary anchor element.
 */
export async function filesDownload(
  projectId: string,
  path: string,
): Promise<void> {
  const token = getStoredToken();
  const qs = new URLSearchParams({ projectId, path });
  const res = await fetch(`${BASE}/api/v1/files/download?${qs.toString()}`, {
    headers: token !== undefined ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) {
    clearStoredToken();
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.message ?? data.error ?? res.statusText);
  }
  const blob = await res.blob();
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition") ?? "",
    path.split("/").pop() ?? "download",
  );
  triggerBlobDownload(blob, filename);
}

function parseContentDispositionFilename(disposition: string, fallback: string): string {
  const utf8Match = disposition.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\s]+)/i);
  const plainMatch = disposition.match(/filename\s*=\s*"?([^";]+)"?/i);
  const raw = utf8Match?.[1] ?? plainMatch?.[1];
  if (!raw) return fallback;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const base = decoded.split(/[\\/]/).pop()?.trim();
  return base && base.length > 0 ? base : fallback;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Batch download multiple files or directories from the project as a single zip archive.
 * Triggers a browser download via a temporary anchor element.
 */
export async function filesBatchDownload(
  projectId: string,
  paths: string[],
): Promise<void> {
  const token = getStoredToken();
  const res = await fetch(`${BASE}/api/v1/files/batch-download`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token !== undefined ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ projectId, paths }),
  });
  if (res.status === 401) {
    clearStoredToken();
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.message ?? data.error ?? res.statusText);
  }
  const blob = await res.blob();
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition") ?? "",
    "selected-files.zip",
  );
  triggerBlobDownload(blob, filename);
}

export async function filesDelete(
  projectId: string,
  path: string,
  opts?: { recursive?: boolean },
): Promise<void> {
  const qs = new URLSearchParams({ projectId, path });
  if (opts?.recursive === true) qs.set("recursive", "true");
  return request("DELETE", `/api/v1/files/delete?${qs.toString()}`);
}

export async function filesBatchDelete(
  projectId: string,
  paths: string[],
  opts?: { recursive?: boolean },
): Promise<{ deleted: string[]; errors?: Record<string, string> }> {
  return request<{ deleted: string[]; errors?: Record<string, string> }>(
    "POST",
    "/api/v1/files/batch-delete",
    {
      projectId,
      paths,
      recursive: opts?.recursive ?? true,
    },
  );
}

export async function filesBatchMove(
  projectId: string,
  moves: Array<{ src: string; dest: string }>,
): Promise<{ moved: string[]; errors?: Record<string, string> }> {
  return request<{ moved: string[]; errors?: Record<string, string> }>(
    "POST",
    "/api/v1/files/batch-move",
    {
      projectId,
      moves,
    },
  );
}

/**
 * Move a file or directory within a project.
 * @param projectId - project target
 * @param src - source path (relative to project root)
 * @param dest - destination path (relative to project root, full path)
 */
export async function filesMove(
  projectId: string,
  src: string,
  dest: string,
): Promise<{ path: string }> {
  const headers: Record<string, string> = {};
  const token = getStoredToken();
  if (token !== undefined) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const res = await fetch(`${BASE}/api/v1/files/move`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, src, dest }),
  });

  if (res.status === 401) {
    clearStoredToken();
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.message ?? data.error ?? res.statusText);
  }

  return res.json() as Promise<{ path: string }>;
}

export async function filesSearch(
  projectId: string,
  q: string,
  opts?: { limit?: number; regex?: boolean; caseSensitive?: boolean },
): Promise<{
  engine: "ripgrep" | "node";
  matches: Array<{ path: string; line: number; column: number; length: number; lineSnippet: string }>;
  truncated: boolean;
}> {
  const qs = new URLSearchParams({ projectId, q });
  if (opts?.limit !== undefined) qs.set("limit", String(opts.limit));
  if (opts?.regex) qs.set("regex", "1");
  if (opts?.caseSensitive) qs.set("caseSensitive", "1");
  return request("GET", `/api/v1/files/search?${qs.toString()}`);
}

export interface UploadResult {
  path: string;
  size: number;
  sha256: string;
}

export interface UploadResponse {
  files: UploadResult[];
}

/**
 * Upload one or more files into a project folder via multipart/form-data.
 * Each file is streamed to the server, hashed with SHA-256, and atomically
 * renamed into place. Returns the uploaded file paths, sizes, and hashes.
 *
 * @param projectId - project target
 * @param parentPath - project-relative parent directory path ("" for root)
 * @param files - File objects from a file input or drop event
 * @param opts - optional overwrite flag
 */
export async function filesUpload(
  projectId: string,
  parentPath: string,
  files: File[],
  opts?: { overwrite?: boolean },
): Promise<UploadResponse> {
  const fd = new FormData();
  fd.append("projectId", projectId);
  fd.append("parentPath", parentPath);
  if (opts?.overwrite === true) fd.append("overwrite", "1");

  // Detect folder upload via webkitRelativePath (folder picker) or
  // uploadRelativePath (Web FileSystem API from drag-and-drop) and set
  // path:<index> fields so the server can reconstruct nested structure.
  for (const [index, file] of files.entries()) {
    const withPath = file as File & { webkitRelativePath?: string; uploadRelativePath?: string };
    const relPath = withPath.uploadRelativePath ?? withPath.webkitRelativePath;
    if (relPath && relPath.length > 0) {
      fd.append(`path:${index}`, relPath);
    }
    fd.append(`file:${index}`, file, relPath && relPath.length > 0 ? relPath : file.name);
  }

  const headers: Record<string, string> = {};
  const token = getStoredToken();
  if (token !== undefined) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  // Don't set Content-Type — the browser sets it with the multipart boundary

  const res = await fetch(`${BASE}/api/v1/files/upload`, {
    method: "POST",
    headers,
    body: fd,
  });

  if (res.status === 401) {
    clearStoredToken();
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.message ?? data.error ?? res.statusText);
  }

  return res.json() as Promise<UploadResponse>;
}

// ---- Git Clone ----

export interface CloneRepoRequest {
  url: string;
  folderName: string;
  projectName: string;
  branch?: string;
  token?: string;
  insecureTls?: boolean;
  /** Full path to clone into. When set, overrides the default workspace-relative resolution. */
  targetPath?: string;
}

export type CloneEvent =
  | { type: "started"; cloneUrlForDisplay: string }
  | { type: "progress"; phase: string; percent: number | null; raw: string }
  | { type: "stderr"; line: string }
  | { type: "done"; target: string }
  | { type: "project_created"; id: string; name: string; path: string }
  | { type: "error"; message: string };

export function cloneRepo(
  req: CloneRepoRequest,
  onEvent: (event: CloneEvent) => void,
  onError?: (err: Error) => void,
): () => void {
  const controller = new AbortController();
  const token = getStoredToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token !== undefined) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  (async () => {
    try {
      const res = await fetch(`${BASE}/api/v1/projects/clone`, {
        method: "POST",
        headers,
        body: JSON.stringify(req),
        signal: controller.signal,
      });

      if (res.status === 401) {
        clearStoredToken();
        window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new ApiError(res.status, data.message ?? data.error ?? "Clone failed");
      }

      const reader = res.body?.getReader();
      if (!reader) {
        throw new ApiError(0, "No response body");
      }

      const decoder = new TextDecoder();
      let buffer = "";

      const emitLine = (rawLine: string) => {
        if (!rawLine.startsWith("data:")) return;
        const payload = rawLine.startsWith("data: ") ? rawLine.slice(6) : rawLine.slice(5);
        try {
          onEvent(JSON.parse(payload) as CloneEvent);
        } catch {
          // ignore malformed event line
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          emitLine(line);
        }
      }
      if (buffer.length > 0) {
        emitLine(buffer);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  return () => controller.abort();
}

// ---- Providers / Models ----

export interface ModelInfo {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  input: string[];
  hasAuth: boolean;
  supportedThinkingLevels: string[];
}

export interface ProviderGroup {
  provider: string;
  models: ModelInfo[];
}

export interface ProvidersResponse {
  providers: ProviderGroup[];
}

export async function fetchProviders(scoped?: boolean): Promise<ProvidersResponse> {
  const qs = scoped ? "?scoped=true" : "";
  return request<ProvidersResponse>("GET", `/api/v1/config/providers${qs}`);
}

export interface AuthSummaryResponse {
  providers: Record<string, { configured: boolean; source?: string; label?: string }>;
}

export async function getAuthSummary(): Promise<AuthSummaryResponse> {
  return request<AuthSummaryResponse>("GET", "/api/v1/config/auth");
}

export async function setApiKey(provider: string, apiKey: string): Promise<{ provider: string; configured: boolean }> {
  return request("PUT", `/api/v1/config/auth/${encodeURIComponent(provider)}`, { apiKey });
}

export async function removeApiKey(provider: string): Promise<void> {
  await request("DELETE", `/api/v1/config/auth/${encodeURIComponent(provider)}`);
}

export async function getSettings(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>("GET", "/api/v1/config/settings");
}

export async function updateSettings(
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>("PUT", "/api/v1/config/settings", patch);
}

/** UI preferences (theme, toggles) — persisted server-side */
export async function getUiSettings(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>("GET", "/api/v1/config/ui-settings");
}

export async function updateUiSettings(
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>("PUT", "/api/v1/config/ui-settings", patch);
}

export async function getModelsJson(): Promise<{ providers: Record<string, unknown> }> {
  return request("GET", "/api/v1/config/models");
}

export async function putModelsJson(
  data: { providers: Record<string, unknown> },
): Promise<{ providers: Record<string, unknown> }> {
  return request("PUT", `/api/v1/config/models`, data);
}

// ---- Custom Provider Wizard ----

export interface ProbeRequest {
  baseUrl: string;
  apiKey?: string;
  apiType?: string;
  headers?: Record<string, string>;
}

export interface ProbeResult {
  reachable: boolean;
  error?: string;
  detectedApiType?: string;
  suggestedName?: string;
  models?: Array<{ id: string; name?: string }>;
  rawResponse?: unknown;
}

export async function probeProvider(
  req: ProbeRequest,
): Promise<ProbeResult> {
  return request<ProbeResult>("POST", "/api/v1/config/providers/probe", req);
}

export async function addCustomProvider(
  providerName: string,
  config: Record<string, unknown>,
): Promise<{ providers: Record<string, unknown> }> {
  return request<{ providers: Record<string, unknown> }>(
    "POST",
    "/api/v1/config/providers",
    { providerName, config },
  );
}

export async function removeCustomProvider(
  providerName: string,
): Promise<{ providers: Record<string, unknown> }> {
  return request<{ providers: Record<string, unknown> }>(
    "DELETE",
    `/api/v1/config/providers/${encodeURIComponent(providerName)}`,
  );
}

// ---- Enabled Models (scoped models) ----

export interface EnabledModelsResponse {
  enabledModels: string[] | null;
}

export async function getEnabledModels(): Promise<EnabledModelsResponse> {
  return request<EnabledModelsResponse>("GET", "/api/v1/config/enabled-models");
}

export async function setEnabledModels(
  enabledModels: string[] | null,
): Promise<EnabledModelsResponse> {
  return request<EnabledModelsResponse>("PUT", "/api/v1/config/enabled-models", { enabledModels });
}

// ---- Model Management ----

export interface SetModelResponse {
  provider: string;
  modelId: string;
  thinkingLevel: string;
  availableThinkingLevels: string[];
}

export interface GetModelResponse {
  provider: string;
  modelId: string;
  thinkingLevel: string;
  availableThinkingLevels: string[];
}

export async function setSessionModel(
  sessionId: string,
  provider: string,
  modelId: string,
  thinkingLevel?: string,
): Promise<SetModelResponse> {
  return request<SetModelResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/model`,
    { provider, modelId, ...(thinkingLevel !== undefined ? { thinkingLevel } : {}) },
  );
}

export async function getSessionModel(
  sessionId: string,
): Promise<GetModelResponse> {
  return request<GetModelResponse>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/model`,
  );
}

export interface SetThinkingResponse {
  thinkingLevel: string;
  availableThinkingLevels: string[];
}

export async function setSessionThinking(
  sessionId: string,
  thinkingLevel: string,
): Promise<SetThinkingResponse> {
  return request<SetThinkingResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/thinking`,
    { thinkingLevel },
  );
}

export interface ExecResponse {
  exitCode: number | null;
  output: string;
  durationMs: number;
  truncated: boolean;
  cancelled: boolean;
}

export interface CompactSessionResponse {
  summary: string;
  tokensBefore: number;
}

export async function execCommand(
  sessionId: string,
  command: string,
  opts?: { excludeFromContext?: boolean },
): Promise<ExecResponse> {
  return request<ExecResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/exec`,
    { command, excludeFromContext: opts?.excludeFromContext },
  );
}

export function execCommandStream(
  sessionId: string,
  command: string,
  opts?: { excludeFromContext?: boolean },
): { promise: Promise<ExecResponse>; abort: () => void } {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = getStoredToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const abortController = new AbortController();
  const promise = fetch(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/exec-stream`,
    {
      method: "POST",
      headers,
      signal: abortController.signal,
      body: JSON.stringify({ command, excludeFromContext: opts?.excludeFromContext }),
    },
  ).then(async (res) => {
    if (res.status === 401) {
      clearStoredToken();
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `exec-stream failed: ${res.status}`);
    }
    return res.json() as Promise<ExecResponse>;
  });
  return {
    promise,
    abort: () => abortController.abort(),
  };
}

/**
 * Cancel the currently running streaming exec command for a session.
 */
export async function cancelExec(sessionId: string): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = getStoredToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  // Send a body so Fastify doesn't wait for one
  const res = await fetch(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/exec-cancel`,
    { method: "POST", headers, body: "{}" },
  );
  if (res.status === 401) {
    clearStoredToken();
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
  if (!res.ok) {
    console.warn("cancelExec failed:", res.status);
  }
}

export async function compactSession(
  sessionId: string,
  customInstructions?: string,
): Promise<CompactSessionResponse> {
  return request<CompactSessionResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/compact`,
    customInstructions !== undefined ? { customInstructions } : {},
  );
}

// ── Compaction History ──

export interface CompactionEvent {
  id: string;
  timestamp: string;
  summary: string;
  tokensBefore: number;
  /** Estimated token size of the kept context after compaction (optional — SDK 0.79.8+). */
  estimatedTokensAfter?: number;
  insertBeforeIndex: number;
  archivedMessages: unknown[];
}

export interface CompactionsResponse {
  compactions: CompactionEvent[];
}

export async function getCompactions(
  sessionId: string,
): Promise<CompactionsResponse> {
  return request<CompactionsResponse>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/compactions`,
  );
}

// ---- Session Tree / Navigate / Fork ----

export interface SessionTreeEntry {
  id: string;
  parentId: string | null;
  type: string;
  timestamp: string;
  role?: string;
  preview?: string;
  label?: string;
}

export interface SessionTreeResponse {
  leafId: string | null;
  branchIds: string[];
  entries: SessionTreeEntry[];
}

export async function getSessionTree(
  sessionId: string,
): Promise<SessionTreeResponse> {
  return request<SessionTreeResponse>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/tree`,
  );
}

export interface NavigateSessionResponse {
  cancelled: boolean;
  aborted?: boolean;
  editorText?: string;
}

export async function navigateSession(
  sessionId: string,
  entryId: string,
  opts?: { summarize?: boolean; customInstructions?: string; label?: string },
): Promise<NavigateSessionResponse> {
  return request<NavigateSessionResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/navigate`,
    { entryId, ...opts },
  );
}

export interface ForkSessionResponse {
  sessionId: string;
  projectId: string;
}

export async function forkSession(
  sessionId: string,
  entryId: string,
): Promise<ForkSessionResponse> {
  return request<ForkSessionResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/fork`,
    { entryId },
  );
}

// ---- Turn Diff ----

export interface TurnDiffEntry {
  file: string;
  tool: "write" | "edit";
  diff: string;
  additions: number;
  deletions: number;
  isPureAddition: boolean;
}

export interface TurnDiffResponse {
  entries: TurnDiffEntry[];
}

export async function getTurnDiff(
  sessionId: string,
  startIndex?: number,
  endIndex?: number,
): Promise<TurnDiffResponse> {
  const params = new URLSearchParams();
  if (startIndex !== undefined) params.set("startIndex", String(startIndex));
  if (endIndex !== undefined) params.set("endIndex", String(endIndex));
  const qs = params.toString();
  return request<TurnDiffResponse>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/turn-diff${qs.length > 0 ? `?${qs}` : ""}`,
  );
}

// ---- Ask User Question ----

export interface AskQuestion {
  question: string;
  header: string;
  options: { label: string; description: string; preview?: string }[];
  multiSelect?: boolean;
}

export interface AskUserQuestionAnswer {
  questionIndex: number;
  question: string;
  kind: "option" | "custom" | "chat" | "multi";
  answer: string | null;
  selected?: string[];
  notes?: string;
  preview?: string;
}

export async function getPendingAskQuestions(
  sessionId: string,
): Promise<{ requestId: string; questions: AskQuestion[] }[]> {
  const res = await request<{ pending: { requestId: string; questions: AskQuestion[] }[] }>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/ask-user-question/pending`,
  );
  return res.pending;
}

export async function answerAskQuestion(
  sessionId: string,
  requestId: string,
  answers: AskUserQuestionAnswer[],
  cancelled = false,
): Promise<void> {
  await request(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/ask-user-question/answer`,
    { requestId, answers, cancelled },
  );
}

export interface PendingPlanReviewItem {
  requestId: string;
  planFilePath: string;
  planContent: string;
}

export async function getPendingPlanReviews(
  sessionId: string,
): Promise<PendingPlanReviewItem[]> {
  const res = await request<{ pending: PendingPlanReviewItem[] }>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/plan-review/pending`,
  );
  return res.pending;
}

export async function submitPlanReviewDecision(
  sessionId: string,
  requestId: string,
  decision: { approved: boolean; feedback?: string; updatedContent?: string },
): Promise<void> {
  await request(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/plan-review/${encodeURIComponent(requestId)}/decision`,
    decision,
  );
}

export interface PlanModeStatus {
  phase: "planning" | "idle";
  planModeActive: boolean;
}

export async function getPlanModeStatus(sessionId: string): Promise<PlanModeStatus> {
  return request<PlanModeStatus>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/plan-mode`,
  );
}

export async function setPlanMode(
  sessionId: string,
  active?: boolean,
): Promise<{ ok: boolean; planModeActive: boolean; phase: string }> {
  return request<{ ok: boolean; planModeActive: boolean; phase: string }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/plan-mode`,
    typeof active === "boolean" ? { active } : {},
  );
}

// ── Orchestration ──

export interface OrchestrationConfig {
  available?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  maxWorkersPerSupervisor?: number;
  tools?: string[];
}

export interface SessionOrchestrationRole {
  sessionId: string;
  role: "supervisor" | "worker" | "standalone";
  supervisorId?: string;
}

export interface WorkerListItem {
  workerId: string;
  state: string;
  isLive: boolean;
  name: string | null;
  messageCount: number | null;
  lastStateAt: string | null;
}

export interface InboxItem {
  id: string;
  type: string;
  workerId: string;
  occurredAt: string;
  data: Record<string, unknown>;
  delivered: boolean;
}

export async function fetchOrchestrationConfig(): Promise<OrchestrationConfig> {
  return request("GET", "/api/v1/orchestration/config");
}

export async function getSessionOrchestrationRole(
  sessionId: string,
): Promise<SessionOrchestrationRole> {
  return request(
    "GET",
    `/api/v1/orchestration/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function enableSupervisorUI(
  sessionId: string,
): Promise<{ enabled: boolean; sessionId: string }> {
  return request(
    "POST",
    `/api/v1/orchestration/sessions/${encodeURIComponent(sessionId)}/enable`,
  );
}

export async function disableSupervisorUI(
  sessionId: string,
): Promise<{ disabled: boolean; sessionId: string }> {
  return request(
    "POST",
    `/api/v1/orchestration/sessions/${encodeURIComponent(sessionId)}/disable`,
  );
}

export async function listWorkers(
  sessionId: string,
): Promise<{ workers: WorkerListItem[] }> {
  return request(
    "GET",
    `/api/v1/orchestration/sessions/${encodeURIComponent(sessionId)}/workers`,
  );
}

export async function fetchInbox(
  sessionId: string,
): Promise<{ items: InboxItem[]; count: number }> {
  return request(
    "GET",
    `/api/v1/orchestration/sessions/${encodeURIComponent(sessionId)}/inbox`,
  );
}

export async function clearInboxUI(
  sessionId: string,
): Promise<{ cleared: boolean }> {
  return request(
    "POST",
    `/api/v1/orchestration/sessions/${encodeURIComponent(sessionId)}/inbox/clear`,
  );
}

export async function detachWorkerUI(
  supervisorId: string,
  workerId: string,
): Promise<{ detached: boolean; workerId: string }> {
  return request(
    "POST",
    `/api/v1/orchestration/sessions/${encodeURIComponent(supervisorId)}/workers/${encodeURIComponent(workerId)}/detach`,
  );
}

export async function killWorkerUI(
  supervisorId: string,
  workerId: string,
): Promise<{ killed: boolean; workerId: string }> {
  return request(
    "POST",
    `/api/v1/orchestration/sessions/${encodeURIComponent(supervisorId)}/workers/${encodeURIComponent(workerId)}/kill`,
  );
}

export async function resumeWorkerUI(
  supervisorId: string,
  workerId: string,
): Promise<{ resumed: boolean; workerId: string; wasCold: boolean }> {
  return request(
    "POST",
    `/api/v1/orchestration/sessions/${encodeURIComponent(supervisorId)}/workers/${encodeURIComponent(workerId)}/resume`,
  );
}

// ---- Extension Discovery ----

export interface DiscoveredExtension {
  name: string;
  source: "extensions_dir" | "agents_dir" | "package" | "builtin";
  description: string;
  version?: string;
  /** Original package identifier (e.g. "npm:@ayulab/pi-rewind"). Only set for package source. */
  package?: string;
  agentTypes?: string[];
  enablesFeatures?: string[];
}

export interface RecommendedExtension {
  id: string;
  name: string;
  description: string;
  package: string;
  category: "orchestration" | "tools" | "ui" | "integration" | "productivity";
  installed: boolean;
  verified?: boolean;
  providesAgentTypes?: string[];
  enablesFeatures?: string[];
  icon: string;
}

export interface AgentDef {
  name: string;
  description: string;
  model?: string;
  tools?: string[];
  source: "file" | "builtin";
}

export interface ExtensionsResponse {
  detected: DiscoveredExtension[];
  recommended: RecommendedExtension[];
  agents: AgentDef[];
}

export interface CompleteFilesResponse {
  paths: string[];
}

/**
 * Fetch file path suggestions for the chat input's `@` autocomplete.
 * Returns paths ranked so basename matches beat deep-path matches.
 */
export async function completeFiles(
  projectId: string,
  query: string,
  opts?: { limit?: number },
): Promise<CompleteFilesResponse> {
  const qs = new URLSearchParams({ projectId, query });
  if (opts?.limit !== undefined) qs.set("limit", String(opts.limit));
  return request<CompleteFilesResponse>(
    "GET",
    `/api/v1/files/complete?${qs.toString()}`,
  );
}

export async function fetchExtensions(): Promise<ExtensionsResponse> {
  return request<ExtensionsResponse>("GET", "/api/v1/extensions");
}

export async function installExtension(
  packageName: string,
): Promise<{ success: boolean; error?: string }> {
  return request("POST", "/api/v1/extensions/install", { package: packageName });
}

export async function installManualExtension(
  installSpec: string,
): Promise<{ success: boolean; error?: string }> {
  return request("POST", "/api/v1/extensions/install-manual", { package: installSpec });
}

export async function uninstallExtension(
  packageName: string,
): Promise<{ success: boolean; error?: string }> {
  return request("POST", "/api/v1/extensions/uninstall", { package: packageName });
}

// ---- Extension Updates ----

export interface ExtensionUpdateInfo {
  package: string;
  name: string;
  installed: string | undefined;
  latest: string | undefined;
  updateAvailable: boolean;
}

export async function checkExtensionUpdates(): Promise<ExtensionUpdateInfo[]> {
  return request<ExtensionUpdateInfo[]>("GET", "/api/v1/extensions/updates");
}

export async function updateExtension(
  packageName: string,
): Promise<{ success: boolean; error?: string }> {
  return request("POST", "/api/v1/extensions/update", { package: packageName });
}

// ---- Extension Config (pi-vision-tool) ----

export const REASONING_LEVELS = ["off", "low", "medium", "high", "xhigh"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export interface VisionConfigResponse {
  installed: boolean;
  provider?: string | null;
  model?: string | null;
  enabled?: boolean;
  maxDimension?: number;
  jpegQuality?: number;
  defaultReasoningEffort?: ReasoningLevel;
}

export async function getVisionConfig(): Promise<VisionConfigResponse> {
  return request<VisionConfigResponse>("GET", "/api/v1/extensions/vision-config");
}

export interface SetVisionConfigPayload {
  provider?: string;
  model?: string;
  enabled?: boolean;
  maxDimension?: number;
  jpegQuality?: number;
  defaultReasoningEffort?: string;
}

export async function setVisionConfig(cfg: SetVisionConfigPayload): Promise<{ saved: boolean }> {
  return request<{ saved: boolean }>("PUT", "/api/v1/extensions/vision-config", cfg);
}

// ---- Control ----

export interface ReloadResponse {
  reloaded: boolean;
  method: string;
}

export async function reloadAgent(): Promise<ReloadResponse> {
  return request<ReloadResponse>("POST", "/api/v1/control/reload");
}

// ---- SDK Packages (DefaultPackageManager-powered) ----

export interface SdkResourceInfo {
  kind: "extension" | "skill" | "prompt" | "theme";
  name: string;
  path: string;
  relativePath: string;
}

export interface SdkPackageCounts {
  extensions: number;
  skills: number;
  prompts: number;
  themes: number;
}

export interface SdkPackageInfo {
  source: string;
  scope: "user" | "project";
  filtered: boolean;
  disabled: boolean;
  installedPath?: string;
  packageName?: string;
  version?: string;
  counts: SdkPackageCounts;
  resources: SdkResourceInfo[];
  status: "loaded" | "disabled" | "installed" | "missing";
}

export interface SdkPackagesResponse {
  packages: SdkPackageInfo[];
  totals: SdkPackageCounts;
}

/**
 * List all configured extension packages with resource details.
 * Uses SDK's DefaultPackageManager under the hood.
 */
export async function fetchSdkPackages(cwd?: string): Promise<SdkPackagesResponse> {
  const qs = cwd !== undefined ? `?cwd=${encodeURIComponent(cwd)}` : "";
  return request<SdkPackagesResponse>("GET", `/api/v1/extensions/sdk-packages${qs}`);
}

/**
 * Install an extension package via the SDK package manager.
 */
export async function installSdkPackage(
  source: string,
  local?: boolean,
  cwd?: string,
): Promise<SdkPackagesResponse> {
  return request<SdkPackagesResponse>("POST", "/api/v1/extensions/sdk-packages/install", { source, local, cwd });
}

/**
 * Remove an extension package via the SDK package manager.
 */
export async function removeSdkPackage(
  source: string,
  local?: boolean,
  cwd?: string,
): Promise<SdkPackagesResponse> {
  return request<SdkPackagesResponse>("POST", "/api/v1/extensions/sdk-packages/remove", { source, local, cwd });
}

/**
 * Enable or disable an extension package.
 */
export async function toggleSdkPackage(
  source: string,
  scope: "user" | "project",
  disabled: boolean,
  cwd?: string,
): Promise<SdkPackagesResponse> {
  return request<SdkPackagesResponse>("POST", "/api/v1/extensions/sdk-packages/toggle", { source, scope, disabled, cwd });
}

// ---- Session Extensions (runtime state) ----

export interface SessionExtensionInfo {
  activeExtensions: Array<{ path: string; displayPath: string }>;
  commands: Array<{
    name: string;
    invocationName: string;
    description: string;
    source?: "extension" | "skill" | "prompt";
  }>;
  registeredTools: Array<{ name: string; description: string }>;
  eventHandlers: string[];
}

/**
 * Get runtime extension state for a live session — what extensions are
 * active, what commands and tools they registered.
 */
export async function fetchSessionExtensions(
  sessionId: string,
): Promise<SessionExtensionInfo> {
  return request<SessionExtensionInfo>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/extensions`,
  );
}

// ---- Extension Commands (generic bridge) ----

export interface InvokeCommandResponse {
  accepted: boolean;
}

/**
 * Invoke a registered extension command (e.g. "/rewind") via the
 * extension UI bridge. Returns 202 Accepted — the command runs
 * asynchronously and drives its UI interactions over SSE
 * (`extension_ui_select`, `extension_ui_confirm`, etc.).
 */
export async function invokeExtensionCommand(
  sessionId: string,
  command: string,
  args?: string,
): Promise<InvokeCommandResponse> {
  return request<InvokeCommandResponse>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/command`,
    { command, args },
  );
}

/**
 * Respond to a pending extension UI interaction (select, confirm, input).
 * The `requestId` comes from the `extension_ui_*` SSE event.
 */
export async function respondExtensionUI(
  sessionId: string,
  requestId: string,
  value: unknown,
): Promise<{ resolved: boolean }> {
  return request<{ resolved: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/extension-ui/respond`,
    { requestId, value },
  );
}

export async function sendExtensionCustomInput(
  sessionId: string,
  surfaceId: string,
  data: string,
  cols?: number,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/extension-ui/custom/input`,
    { surfaceId, data, ...(cols !== undefined ? { cols } : {}) },
  );
}

export async function resizeExtensionCustomSurface(
  sessionId: string,
  surfaceId: string,
  cols: number,
  rows?: number,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/extension-ui/custom/resize`,
    { surfaceId, cols, ...(rows !== undefined ? { rows } : {}) },
  );
}

export async function closeExtensionCustomSurface(
  sessionId: string,
  surfaceId: string,
): Promise<{ closed: boolean }> {
  return request<{ closed: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/extension-ui/custom/close`,
    { surfaceId },
  );
}

// ---- MCP ----

export async function getMcpSettings(): Promise<McpSettingsResponse> {
  return request<McpSettingsResponse>("GET", "/api/v1/mcp/settings");
}

export async function setMcpEnabled(enabled: boolean): Promise<McpSettingsResponse> {
  return request<McpSettingsResponse>("PUT", "/api/v1/mcp/settings", { enabled });
}

export async function listMcpServers(projectId?: string): Promise<McpServersResponse> {
  const qs = projectId !== undefined ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return request<McpServersResponse>("GET", `/api/v1/mcp/servers${qs}`);
}

export async function upsertMcpServer(
  name: string,
  config: McpServerConfig,
): Promise<{ name: string }> {
  return request<{ name: string }>(
    "PUT",
    `/api/v1/mcp/servers/${encodeURIComponent(name)}`,
    config,
  );
}

export async function deleteMcpServer(name: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(
    "DELETE",
    `/api/v1/mcp/servers/${encodeURIComponent(name)}`,
  );
}

export async function probeMcpServer(name: string, projectId?: string): Promise<McpServersResponse> {
  const qs = projectId !== undefined ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return request<McpServersResponse>(
    "POST",
    `/api/v1/mcp/servers/${encodeURIComponent(name)}/probe${qs}`,
  );
}

export async function grantStdioMcpTrust(projectId: string): Promise<{ trusted: boolean }> {
  return request<{ trusted: boolean }>("POST", `/api/v1/mcp/trust/${encodeURIComponent(projectId)}`);
}

export async function revokeStdioMcpTrust(projectId: string): Promise<void> {
  return request<void>("DELETE", `/api/v1/mcp/trust/${encodeURIComponent(projectId)}`);
}

// ---- Tool listing / overrides ----

export interface ToolListingItem {
  name: string;
  description: string;
  enabled: boolean;
  globalEnabled: boolean;
  projectOverride?: "enabled" | "disabled";
}

export interface ToolListing {
  builtin: ToolListingItem[];
  mcp: {
    server: string;
    scope: "global" | "project";
    projectId?: string;
    enabled: boolean;
    state: string;
    lastError?: string;
    tools: (ToolListingItem & { shortName: string })[];
  }[];
  extension: { packageSource: string; tools: ToolListingItem[] }[];
}

export async function listTools(projectId?: string): Promise<ToolListing> {
  const qs = projectId !== undefined ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return request<ToolListing>("GET", `/api/v1/config/tools${qs}`);
}

export async function setToolEnabled(
  family: "builtin" | "mcp" | "extension",
  name: string,
  enabled: boolean,
  opts?: { scope?: "global" | "project"; projectId?: string },
): Promise<{ ok: boolean }> {
  const qs = opts?.projectId !== undefined ? `?projectId=${encodeURIComponent(opts.projectId)}` : "";
  return request<{ ok: boolean }>(
    "PUT",
    `/api/v1/config/tools/${encodeURIComponent(family)}/${encodeURIComponent(name)}/enabled${qs}`,
    { enabled, scope: opts?.scope },
  );
}

export async function listToolOverrides(): Promise<ToolOverridesResponse> {
  return request<ToolOverridesResponse>("GET", "/api/v1/config/tools/overrides");
}

export async function clearToolProjectOverride(
  family: "builtin" | "mcp" | "extension",
  name: string,
  projectId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    "DELETE",
    `/api/v1/config/tools/${encodeURIComponent(family)}/${encodeURIComponent(name)}/enabled?projectId=${encodeURIComponent(projectId)}`,
  );
}

// ---- Skills listing / overrides ----

import type {
  SkillsListResponse,
  SkillOverridesResponse,
  SkillDetailResponse,
} from "./api-client/types";

export async function listSkills(
  projectId?: string,
): Promise<SkillsListResponse> {
  const qs =
    projectId !== undefined
      ? `?projectId=${encodeURIComponent(projectId)}`
      : "";
  return request<SkillsListResponse>(
    "GET",
    `/api/v1/config/skills${qs}`,
  );
}

export async function listSkillOverrides(): Promise<SkillOverridesResponse> {
  return request<SkillOverridesResponse>(
    "GET",
    "/api/v1/config/skills/overrides",
  );
}

export async function setSkillEnabled(
  name: string,
  enabled: boolean,
  opts?: { scope?: "global" | "project"; projectId?: string },
): Promise<{ ok: boolean }> {
  const qs =
    opts?.projectId !== undefined
      ? `?projectId=${encodeURIComponent(opts.projectId)}`
      : "";
  return request<{ ok: boolean }>(
    "PUT",
    `/api/v1/config/skills/${encodeURIComponent(name)}/enabled${qs}`,
    { enabled, scope: opts?.scope },
  );
}

export async function clearSkillProjectOverride(
  name: string,
  projectId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    "DELETE",
    `/api/v1/config/skills/${encodeURIComponent(name)}/enabled?projectId=${encodeURIComponent(projectId)}`,
  );
}

export async function setAllSkillsEnabled(
  enabled: boolean,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    "PUT",
    "/api/v1/config/skills/all/enabled",
    { enabled },
  );
}

// ── Skill Detail ────────────────────────────────────────────────────

export async function getSkillDetail(
  name: string,
): Promise<SkillDetailResponse> {
  return request<SkillDetailResponse>(
    "GET",
    `/api/v1/config/skills/${encodeURIComponent(name)}`,
  );
}

export async function updateSkill(
  name: string,
  body: { description: string; instructions: string },
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    "PUT",
    `/api/v1/config/skills/${encodeURIComponent(name)}`,
    body,
  );
}

export interface ExportedSkill {
  name: string;
  content: string;
  files?: Array<{ path: string; content: string }>;
}

export interface SkillExportBundle {
  format: "pi-kot-skills";
  version: number;
  exportedAt: string;
  skills: ExportedSkill[];
}

export interface SkillImportResult {
  imported: string[];
  skipped: string[];
  errors: Array<{ name: string; reason: string }>;
}

export async function exportSkillsBundle(name?: string): Promise<SkillExportBundle> {
  const qs = name ? `?name=${encodeURIComponent(name)}` : "";
  return request<SkillExportBundle>("GET", `/api/v1/config/skills/export${qs}`);
}

export async function importSkills(body: {
  bundle?: SkillExportBundle;
  markdown?: { name: string; content: string };
  overwrite?: boolean;
}): Promise<SkillImportResult> {
  return request<SkillImportResult>("POST", "/api/v1/config/skills/import", body);
}

// ── Tunnel ────────────────────────────────────────────────────────────────

export interface TunnelCheckResponse {
  available: boolean;
  provider: string;
  version: string | null;
  dependency: string | null;
  installCommand: string | null;
  installUrl: string | null;
  platform: string;
  message: string | null;
}

export interface TunnelDoctorCheck {
  id: string;
  label: string;
  status: "pass" | "fail" | "warn";
  detail: string;
}

export interface TunnelDoctorMode {
  mode: string;
  checks: TunnelDoctorCheck[];
  summary: { ready: boolean; failures: number; warnings: number };
  ready: boolean;
  blockers: string[];
}

export interface TunnelDoctorResponse {
  ok: boolean;
  provider: string;
  providerChecks: TunnelDoctorCheck[];
  modes: TunnelDoctorMode[];
}

export interface TunnelStatusResponse {
  active: boolean;
  url: string | null;
  mode: string | null;
  provider: string | null;
  providerMetadata: Record<string, unknown> | null;
  localPort: number | null;
}

export interface TunnelStartResponse {
  ok: boolean;
  url: string;
  mode: string;
  provider: string;
  providerMetadata: Record<string, unknown> | null;
  localPort: number;
}

export interface TunnelStopResponse {
  ok: boolean;
  wasActive: boolean;
}

export async function checkTunnel(): Promise<TunnelCheckResponse> {
  return request<TunnelCheckResponse>("GET", "/api/v1/tunnel/check");
}

export async function doctorTunnel(): Promise<TunnelDoctorResponse> {
  return request<TunnelDoctorResponse>("GET", "/api/v1/tunnel/doctor");
}

export async function getTunnelStatus(): Promise<TunnelStatusResponse> {
  return request<TunnelStatusResponse>("GET", "/api/v1/tunnel/status");
}

export async function startTunnel(body?: Record<string, unknown>): Promise<TunnelStartResponse> {
  return request<TunnelStartResponse>("POST", "/api/v1/tunnel/start", body ?? {});
}

export async function stopTunnel(): Promise<TunnelStopResponse> {
  return request<TunnelStopResponse>("POST", "/api/v1/tunnel/stop");
}

// ---- Tailscale Serve / Funnel ----

export type TailscaleMode = "off" | "private" | "public";
export type TailscaleHttpsPort = 443 | 8443 | 10000;
export type TailscaleState =
  | "off"
  | "unavailable"
  | "needs-approval"
  | "active"
  | "conflict"
  | "error";

export interface TailscaleStatusResponse {
  installed: boolean;
  running: boolean;
  loggedIn: boolean;
  magicDnsName: string | null;
  tailscaleIp: string | null;
  httpsCertsAvailable: boolean | null;
  mode: TailscaleMode;
  httpsPort: TailscaleHttpsPort;
  url: string | null;
  localUrl: string | null;
  state: TailscaleState;
  approvalUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  managedByUs: boolean;
  publicAllowed: boolean;
}

export async function getTailscaleStatus(): Promise<TailscaleStatusResponse> {
  return request<TailscaleStatusResponse>("GET", "/api/v1/tunnel/tailscale/status");
}

export async function updateTailscaleConfig(
  mode: TailscaleMode,
  httpsPort: TailscaleHttpsPort,
): Promise<TailscaleStatusResponse> {
  return request<TailscaleStatusResponse>("PUT", "/api/v1/tunnel/tailscale/config", { mode, httpsPort });
}

export async function retryTailscale(): Promise<TailscaleStatusResponse> {
  return request<TailscaleStatusResponse>("POST", "/api/v1/tunnel/tailscale/retry");
}

// ---- Artifacts (saved files from .pi/artifacts/) ----

export interface ArtifactFileInfo {
  name: string;
  type: string;
  size: number;
  modified: string;
  source: string;
}

export async function listArtifacts(cwd?: string): Promise<{ files: ArtifactFileInfo[] }> {
  const qs = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  return request<{ files: ArtifactFileInfo[] }>("GET", `/api/v1/artifacts${qs}`);
}

// ---- Background Processes ----

import type { ProcessInfo } from "../stores/processes-store";

export async function listProcesses(sessionId: string): Promise<{ processes: ProcessInfo[] }> {
  return request<{ processes: ProcessInfo[] }>("GET", `/api/v1/sessions/${encodeURIComponent(sessionId)}/processes`);
}

export async function killProcess(sessionId: string, processId: string): Promise<{ ok: boolean; process?: ProcessInfo }> {
  return request<{ ok: boolean; process?: ProcessInfo }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(processId)}/kill`,
  );
}

export async function clearProcesses(sessionId: string): Promise<{ cleared: number }> {
  return request<{ cleared: number }>("DELETE", `/api/v1/sessions/${encodeURIComponent(sessionId)}/processes/finished`);
}

export async function getProcessOutput(
  sessionId: string,
  processId: string,
  lines: number = 200,
): Promise<{ stdout: string[]; stderr: string[]; status: string }> {
  return request<{ stdout: string[]; stderr: string[]; status: string }>(
    "GET",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(processId)}/output?lines=${lines}`,
  );
}

export async function sendProcessStdin(
  sessionId: string,
  processId: string,
  input: string,
  end?: boolean,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    "POST",
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(processId)}/stdin`,
    { input, end },
  );
}

