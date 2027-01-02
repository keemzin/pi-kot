import { create } from "zustand";
import {
	CHATS_PROJECT_ID,
	type SessionSummary,
	type Project,
	type ImageContent,
	createSession,
	setSessionWebEnabled,
	listSessions,
	listRunningSessions,
	type RunningSessionInfo,
	getSessionMessages,
	sendPrompt,
	abortSession,
	steerSession,
	fetchProjects,
	renameSession as renameSessionAPI,
	archiveSession as archiveSessionAPI,
	unarchiveSession as unarchiveSessionAPI,
	deleteProjectAPI,
	reorderProjectsAPI,
	compactSession,
	getCompactions,
} from "../lib/api-client";
import type { CompactionEvent } from "../lib/api-client";
import { streamSessionSSE, type SSEClient } from "../lib/sse-client";
import { useAskUserQuestionStore } from "./ask-user-question-store";
import { usePlanReviewStore } from "./plan-review-store";
import { useExtensionUIStore } from "./extension-ui-store";
import { useLayoutStore } from "./layout-store";
import { useFavoriteStore } from "./favorite-store";
import { useProcessesStore } from "./processes-store";

export const EMPTY_MESSAGES: unknown[] = [];
export const EMPTY_COMPACTIONS: CompactionEvent[] = [];
export const EMPTY_QUEUED: { steering: string[]; followUp: string[] } = {
	steering: [],
	followUp: [],
};

// Tool input args captured from `tool_execution_start` (which always fires and
// carries `args`, incl. `path` for write/edit tools). Used at
// `tool_execution_end` to bump the exact file the agent edited.
const pendingToolArgs = new Map<string, Record<string, unknown>>();

const ACTIVE_PROJECT_KEY = "pi-kot/active-project-id";
const ACTIVE_SESSION_KEY = "pi-kot/active-session-id";

function getInitialActiveProjectId(): string | undefined {
	try {
		const hash = window.location.hash;
		const m = hash.match(/^#\/project\/([^/]+)/);
		if (m) return m[1];
		return localStorage.getItem(ACTIVE_PROJECT_KEY) ?? undefined;
	} catch {
		return undefined;
	}
}

function getInitialActiveSessionId(): string | undefined {
	try {
		const hash = window.location.hash;
		const m = hash.match(/^#\/project\/[^/]+\/session\/([^/]+)/);
		if (m) return m[1];
		return localStorage.getItem(ACTIVE_SESSION_KEY) ?? undefined;
	} catch {
		return undefined;
	}
}

export interface MessageLike {
	role?: string;
	content?: unknown;
	[k: string]: unknown;
}

interface StreamState {
	text: string;
	activeToolName: string | undefined;
	isStreaming: boolean;
}

export interface ActiveCompaction {
	reason: "manual" | "threshold" | "overflow";
	startedAt: number;
	/** Set when compaction_end fires — transitions notice to done state */
	completedAt?: number;
	aborted?: boolean;
	errorMessage?: string;
	phase?: string;
	tokensBefore?: number;
	estimatedTokensAfter?: number;
}

interface SessionState {
	projects: Project[];
	activeProjectId: string | undefined;
	sessions: SessionSummary[];
	projectSessions: Record<string, SessionSummary[]>;
	archivedSessions: Record<string, SessionSummary[]>;
	activeSessionId: string | undefined;
	/** Raw SDK messages for the active session. */
	messages: unknown[];
	compactionsBySession: Record<string, CompactionEvent[]>;
	compactionEndCountBySession: Record<string, number>;
	toolsRevisionBySession: Record<string, number>;
	activeCompaction: ActiveCompaction | null;
	queuedBySession: Record<
		string,
		{ steering: string[]; followUp: string[] } | undefined
	>;
	thinkingBySession: Record<
		string,
		{ thinkingLevel: string; availableThinkingLevels: string[] } | undefined
	>;
	streamState: StreamState;
	/** Raw streaming SDK message (from message_update). Rendered directly by ChatView. */
	streamingMessage: Record<string, unknown> | undefined;
	isStreaming: boolean;
	/** Currently streaming sessions across all projects (keyed by sessionId). */
	runningSessions: Record<string, { projectId: string; runningSince: string }>;
	loading: boolean;
	error: string | undefined;
	sseClient: SSEClient | undefined;
	connectionState: "disconnected" | "connecting" | "connected" | "error";
}

interface SessionActions {
	loadProjects: () => Promise<void>;
	setActiveProject: (id: string) => Promise<void>;
	loadProjectSessions: (projectId: string) => Promise<void>;
	loadRunningSessions: () => Promise<void>;
	createAndActivate: (projectId?: string) => Promise<string>;
	createChatSession: (webEnabled?: boolean) => Promise<string>;
	clearActiveSession: () => void;
	setChatWebEnabled: (
		sessionId: string,
		webEnabled: boolean,
	) => Promise<{ ok: boolean; webEnabled: boolean; webToolsAvailable: boolean }>;
	setActiveSession: (id: string) => Promise<void>;
	connectSSE: (sessionId: string) => void;
	sendPrompt: (text: string, images?: ImageContent[]) => Promise<void>;
	sendSteer: (text: string, images?: ImageContent[]) => Promise<void>;
	sendFollowUp: (text: string, images?: ImageContent[]) => Promise<void>;
	abort: () => Promise<void>;
	refreshSessions: () => Promise<void>;
	renameSession: (sessionId: string, name: string) => Promise<void>;
	archiveSession: (sessionId: string) => Promise<void>;
	unarchiveSession: (sessionId: string, projectId: string) => Promise<void>;
	deleteArchivedSession: (sessionId: string, projectId: string) => Promise<void>;
	loadArchivedSessions: (projectId: string) => Promise<void>;
	loadCompactions: (sessionId: string) => Promise<void>;
	compactAndReload: (
		sessionId: string,
		customInstructions?: string,
	) => Promise<{ summary: string; tokensBefore: number }>;
	reloadMessages: (sessionId: string) => Promise<void>;
	clearError: () => void;
	deleteProject: (id: string) => Promise<void>;
	reorderProjects: (ids: string[]) => Promise<void>;
	moveProject: (id: string, direction: "up" | "down") => Promise<void>;
	getSessionTree: (sessionId: string) => Promise<unknown>;
	navigateSession: (
		sessionId: string,
		entryId: string,
		opts?: { summarize?: boolean; customInstructions?: string; label?: string },
	) => Promise<{
		editorText?: string;
		cancelled: boolean;
		summaryEntry?: unknown;
	}>;
	forkSession: (
		sessionId: string,
		entryId: string,
	) => Promise<{ sessionId: string }>;
}

type SessionStore = SessionState & SessionActions;

export const useSessionStore = create<SessionStore>((set, get) => ({
	// State
	projects: [],
	activeProjectId: getInitialActiveProjectId(),
	sessions: [],
	projectSessions: {},
	archivedSessions: {},
	activeSessionId: getInitialActiveSessionId(),
	messages: [],
	compactionsBySession: {},
	compactionEndCountBySession: {},
	toolsRevisionBySession: {},
	queuedBySession: {},
	thinkingBySession: {},
	streamState: { text: "", activeToolName: undefined, isStreaming: false },
	activeCompaction: null,
	streamingMessage: undefined,
	isStreaming: false,
	runningSessions: {},
	loading: false,
	error: undefined,
	sseClient: undefined,
	connectionState: "disconnected",

	// ── Actions ──

	loadRunningSessions: async () => {
		try {
			const { running } = await listRunningSessions();
			const prev = get().runningSessions;
			const prevKeys = Object.keys(prev);
			const next: Record<string, { projectId: string; runningSince: string }> = {};
			let changed = prevKeys.length !== running.length;
			for (const r of running as RunningSessionInfo[]) {
				next[r.sessionId] = { projectId: r.projectId, runningSince: r.runningSince };
				const p = prev[r.sessionId];
				if (!p || p.projectId !== r.projectId || p.runningSince !== r.runningSince) {
					changed = true;
				}
			}
			if (changed) {
				set({ runningSessions: next });
			}
		} catch {
			// transient network error — keep last known state
		}
	},

	loadProjects: async () => {
		try {
			const { projects } = await fetchProjects();
			const state = get();
			let nextProjectId = state.activeProjectId;

			if (
				nextProjectId !== undefined &&
				!projects.some((p) => p.id === nextProjectId)
			) {
				nextProjectId = undefined;
			}
			if (nextProjectId === undefined && projects.length > 0) {
				nextProjectId = projects[0].id;
			}

			set({ projects, activeProjectId: nextProjectId });

			if (nextProjectId !== undefined) {
				try {
					localStorage.setItem(ACTIVE_PROJECT_KEY, nextProjectId);
				} catch {
					/* private */
				}
				await get().loadProjectSessions(nextProjectId);
			}
			// Always load lightweight Chat sessions too so the sidebar Chats section populates on startup.
			if (nextProjectId !== CHATS_PROJECT_ID) {
				void get().loadProjectSessions(CHATS_PROJECT_ID);
			}
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to load projects",
			});
		}
	},

	setActiveProject: async (id: string) => {
		try {
			localStorage.setItem(ACTIVE_PROJECT_KEY, id);
			localStorage.removeItem(ACTIVE_SESSION_KEY);
		} catch {
			/* private */
		}
		set({ activeProjectId: id, activeSessionId: undefined, messages: [] });
		const old = get().sseClient;
		old?.close();
		set({ sseClient: undefined, connectionState: "disconnected" });
		await get().loadProjectSessions(id);
	},

	loadProjectSessions: async (projectId) => {
		try {
			const { sessions } = await listSessions(projectId);
			set((s) => ({
				projectSessions: { ...s.projectSessions, [projectId]: sessions },
				sessions: s.activeProjectId === projectId ? sessions : s.sessions,
			}));
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to load sessions",
			});
		}
	},

	refreshSessions: async () => {
		const { activeProjectId } = get();
		if (activeProjectId !== undefined) {
			await get().loadProjectSessions(activeProjectId);
		}
	},

	createAndActivate: async (projectId?: string) => {
		set({ loading: true, error: undefined });
		const pid = projectId ?? get().activeProjectId ?? "default";
		try {
			const res = await createSession({ projectId: pid });
			const targetPid = res.projectId;
			const summary: SessionSummary = {
				sessionId: res.sessionId,
				projectId: targetPid,
				isLive: true,
				messageCount: 0,
				lastActivityAt: res.createdAt,
				createdAt: res.createdAt,
			};
			set((s) => {
				const existingTargetList = (s.projectSessions[targetPid] ?? []).filter(
					(item) => item.sessionId !== res.sessionId,
				);
				const nextTargetList = [summary, ...existingTargetList];
				return {
					activeProjectId: targetPid,
					sessions: nextTargetList,
					projectSessions: {
						...s.projectSessions,
						[targetPid]: nextTargetList,
					},
					activeSessionId: res.sessionId,
					messages: [],
					loading: false,
				};
			});
			try {
				localStorage.setItem(ACTIVE_PROJECT_KEY, targetPid);
				localStorage.setItem(ACTIVE_SESSION_KEY, res.sessionId);
			} catch {
				/* private */
			}
			get().connectSSE(res.sessionId);
			// Ensure the target project's full session list is loaded when switching projects.
			if (!get().projectSessions[targetPid] || get().projectSessions[targetPid]!.length <= 1) {
				void get().loadProjectSessions(targetPid);
			}
			return res.sessionId;
		} catch (err) {
			set({
				loading: false,
				error: err instanceof Error ? err.message : "Failed to create session",
			});
			return "";
		}
	},

	createChatSession: async (webEnabled = false) => {
		set({ loading: true, error: undefined });
		try {
			const res = await createSession({
				projectId: CHATS_PROJECT_ID,
				mode: "chat",
				webEnabled,
			});
			const summary: SessionSummary = {
				sessionId: res.sessionId,
				projectId: CHATS_PROJECT_ID,
				isLive: true,
				messageCount: 0,
				lastActivityAt: res.createdAt,
				createdAt: res.createdAt,
				mode: "chat",
				webEnabled: res.webEnabled ?? webEnabled,
			};
			set((s) => {
				const existing = (s.projectSessions[CHATS_PROJECT_ID] ?? []).filter(
					(item) => item.sessionId !== res.sessionId,
				);
				const nextList = [summary, ...existing];
				return {
					activeProjectId: CHATS_PROJECT_ID,
					sessions: nextList,
					projectSessions: {
						...s.projectSessions,
						[CHATS_PROJECT_ID]: nextList,
					},
					activeSessionId: res.sessionId,
					messages: [],
					loading: false,
				};
			});
			try {
				localStorage.setItem(ACTIVE_PROJECT_KEY, CHATS_PROJECT_ID);
				localStorage.setItem(ACTIVE_SESSION_KEY, res.sessionId);
			} catch {
				/* private */
			}
			get().connectSSE(res.sessionId);
			return res.sessionId;
		} catch (err) {
			set({
				loading: false,
				error: err instanceof Error ? err.message : "Failed to create chat",
			});
			return "";
		}
	},

	clearActiveSession: () => {
		const old = get().sseClient;
		old?.close();
		try {
			localStorage.removeItem(ACTIVE_SESSION_KEY);
		} catch {
			/* private */
		}
		set({
			activeSessionId: undefined,
			messages: [],
			isStreaming: false,
			streamingMessage: undefined,
			sseClient: undefined,
			connectionState: "disconnected",
			error: undefined,
		});
	},

	setChatWebEnabled: async (sessionId: string, webEnabled: boolean) => {
		const updateList = (list: SessionSummary[], val: boolean) =>
			list.map((item) =>
				item.sessionId === sessionId ? { ...item, webEnabled: val } : item,
			);
		set((s) => ({
			sessions: updateList(s.sessions, webEnabled),
			projectSessions: {
				...s.projectSessions,
				...(s.projectSessions[CHATS_PROJECT_ID]
					? {
							[CHATS_PROJECT_ID]: updateList(
								s.projectSessions[CHATS_PROJECT_ID]!,
								webEnabled,
							),
						}
					: {}),
			},
		}));
		try {
			const res = await setSessionWebEnabled(sessionId, webEnabled);
			if (res.webEnabled !== webEnabled) {
				set((s) => ({
					sessions: updateList(s.sessions, res.webEnabled),
					projectSessions: {
						...s.projectSessions,
						...(s.projectSessions[CHATS_PROJECT_ID]
							? {
									[CHATS_PROJECT_ID]: updateList(
										s.projectSessions[CHATS_PROJECT_ID]!,
										res.webEnabled,
									),
								}
							: {}),
					},
				}));
			}
			return {
				ok: res.ok,
				webEnabled: res.webEnabled,
				webToolsAvailable: res.webToolsAvailable,
			};
		} catch (err) {
			set((s) => ({
				sessions: updateList(s.sessions, !webEnabled),
				projectSessions: {
					...s.projectSessions,
					...(s.projectSessions[CHATS_PROJECT_ID]
						? {
								[CHATS_PROJECT_ID]: updateList(
									s.projectSessions[CHATS_PROJECT_ID]!,
									!webEnabled,
								),
							}
						: {}),
				},
				error: err instanceof Error ? err.message : "Failed to toggle Web search",
			}));
			return { ok: false, webEnabled: !webEnabled, webToolsAvailable: true };
		}
	},

	setActiveSession: async (id: string) => {
		const prev = get();
		let ownerProjectId = prev.sessions.find((s) => s.sessionId === id)?.projectId;
		if (!ownerProjectId) {
			for (const [pid, list] of Object.entries(prev.projectSessions)) {
				if (list.some((s) => s.sessionId === id)) {
					ownerProjectId = pid;
					break;
				}
			}
		}
		try {
			if (ownerProjectId) {
				localStorage.setItem(ACTIVE_PROJECT_KEY, ownerProjectId);
			}
			localStorage.setItem(ACTIVE_SESSION_KEY, id);
		} catch {
			/* private */
		}
		const old = prev.sseClient;
		old?.close();
		set((s) => ({
			...(ownerProjectId && ownerProjectId !== s.activeProjectId
				? {
						activeProjectId: ownerProjectId,
						sessions: s.projectSessions[ownerProjectId] ?? s.sessions,
					}
				: {}),
			activeSessionId: id,
			messages: [],
			streamState: { text: "", activeToolName: undefined, isStreaming: false },
			activeCompaction: null,
			streamingMessage: undefined,
			isStreaming: false,
			queuedBySession: {},
			thinkingBySession: {},
			error: undefined,
		}));

		// Load messages
		try {
			const { messages } = await getSessionMessages(id);
			set({ messages, streamingMessage: undefined });
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to load messages",
			});
		}

		// Connect SSE
		get().connectSSE(id);

		// Synchronize plan mode status & pending reviews
		void usePlanReviewStore.getState().fetchPlanModeStatus(id);
	},

	connectSSE: (sessionId: string) => {
		const old = get().sseClient;
		old?.close();
		pendingToolArgs.clear();
		set({ connectionState: "connecting" });

		// RAF-coalesced partial message (raw SDK message, no normalization)
		let rafPartialId: number | undefined;
		let pendingPartial: Record<string, unknown> | undefined;
		let disposed = false;

		const cancelPendingPartial = () => {
			disposed = true;
			if (rafPartialId !== undefined) {
				cancelAnimationFrame(rafPartialId);
				rafPartialId = undefined;
			}
			pendingPartial = undefined;
		};

		const flushPartial = () => {
			rafPartialId = undefined;
			if (disposed || get().activeSessionId !== sessionId) {
				pendingPartial = undefined;
				return;
			}
			if (pendingPartial === undefined) return;
			set({
				streamingMessage: pendingPartial,
				isStreaming: true,
			});
			pendingPartial = undefined;
		};

		let refetchInflight = false;
		let refetchQueued = false;

		const refetchMessages = () => {
			if (disposed || get().activeSessionId !== sessionId) return;
			if (refetchInflight) {
				refetchQueued = true;
				return;
			}
			refetchInflight = true;
			getSessionMessages(sessionId)
				.then(({ messages }) => {
					if (disposed || get().activeSessionId !== sessionId) return;
					set({ messages });
				})
				.catch(() => {})
				.finally(() => {
					if (disposed || get().activeSessionId !== sessionId) {
						refetchInflight = false;
						refetchQueued = false;
						return;
					}
					if (refetchQueued) {
						refetchQueued = false;
						refetchInflight = false;
						refetchMessages();
					} else {
						refetchInflight = false;
					}
				});
		};

		void get().loadCompactions(sessionId);

		const client = streamSessionSSE(sessionId, {
			onConnect: () => {
				set((s) => ({
					connectionState: "connected",
					error: s.error?.startsWith("Reconnecting...") ? undefined : s.error,
				}));
			},
			onEvent: (event) => {
				set((s) =>
					s.connectionState === "connected" && !s.error?.startsWith("Reconnecting...")
						? s
						: {
								connectionState: "connected",
								error: s.error?.startsWith("Reconnecting...") ? undefined : s.error,
							},
				);
				switch (event.type) {
					case "snapshot": {
						const msgs = (event.messages as unknown[]) ?? [];
						const isStreaming = event.isStreaming === true;
						set((s) => {
							const nextRunning = { ...s.runningSessions };
							if (isStreaming) {
								if (!nextRunning[sessionId]) {
									nextRunning[sessionId] = {
										projectId: s.activeProjectId ?? "",
										runningSince: new Date().toISOString(),
									};
								}
							} else {
								delete nextRunning[sessionId];
							}
							return {
								messages: msgs,
								streamingMessage: undefined,
								isStreaming,
								runningSessions: nextRunning,
								streamState: {
									text: "",
									activeToolName: undefined,
									isStreaming,
								},
							};
						});
						break;
					}
					case "agent_start": {
						set((s) => ({
							streamState: {
								text: "",
								activeToolName: undefined,
								isStreaming: true,
							},
							isStreaming: true,
							streamingMessage: undefined,
							runningSessions: {
								...s.runningSessions,
								[sessionId]: {
									projectId: s.activeProjectId ?? "",
									runningSince: new Date().toISOString(),
								},
							},
						}));
						break;
					}
					case "message_update": {
						// Store raw SDK message — ChatView renders content[] directly
						const msg = event.message as Record<string, unknown> | undefined;
						if (msg !== undefined && typeof msg === "object") {
							pendingPartial = msg;
							if (rafPartialId === undefined) {
								rafPartialId = requestAnimationFrame(flushPartial);
							}
						}
						break;
					}
					case "tool_execution_start": {
						const toolName = event.toolName as string;
						const { toolCallId, args } = event as unknown as {
							toolCallId?: string;
							args?: unknown;
						};
						if (toolCallId && typeof args === "object" && args !== null) {
							pendingToolArgs.set(toolCallId, args as Record<string, unknown>);
						}
						set((s) => ({
							streamState: {
								...s.streamState,
								activeToolName: toolName,
							},
						}));
						break;
					}
					case "tool_execution_end": {
						const { toolCallId, toolName, result, isError } =
							event as unknown as {
								toolCallId?: string;
								toolName?: string;
								result?: { content?: unknown; details?: unknown };
								isError?: boolean;
							};
						set((s) => ({
							streamState: {
								...s.streamState,
								activeToolName: undefined,
							},
							// Append a synthetic toolResult message so ChatView pairs it
							// with the tool call and shows "completed" immediately.
							// Without this, every tool in the batch stays "running"
							// until agent_end triggers refetchMessages().
							messages: [
								...s.messages,
								{
									role: "toolResult",
									toolCallId: toolCallId ?? "",
									toolName: toolName ?? "tool",
									content: result?.content ?? [],
									details: result?.details,
									isError: isError === true,
								} as never,
							],
						}));
						// Live file refresh: bump the EXACT file the tool edited using
						// the `args` captured at `tool_execution_start` (that event
						// always fires and carries `path` for write/edit tools). A tool
						// with no file path (bash etc.) only refreshes the git tick, so
						// the open tab's "file changed on disk" banner never appears
						// for edits to OTHER files.
						const capturedArgs = toolCallId
							? pendingToolArgs.get(toolCallId)
							: undefined;
						if (toolCallId) pendingToolArgs.delete(toolCallId);
						if (toolName) {
							const changing = /[_-]?(write|write_file|edit|edit_file|apply_patch|patch|bash|shell|run|exec|mv|cp|rm|mkdir|create|rename|delete|remove|move|copy)[_-]?/i.test(
								toolName,
							);
							if (changing) {
								const rawPath = capturedArgs?.path;
								setTimeout(() => {
									const ls = useLayoutStore.getState();
									let matchedPath: string | undefined = undefined;
									if (typeof rawPath === "string" && rawPath.length > 0) {
										// The agent might use absolute paths (/home/...) while the UI
										// uses project-relative paths (src/App.tsx).
										// Check if any open tab's path is a suffix of the agent's path.
										const match = ls.viewerTabs.find(
											(t) => rawPath === t.path || rawPath.endsWith("/" + t.path)
										);
										if (match) {
											matchedPath = match.path;
										} else {
											// Fallback to exactly what the agent passed (cleaned)
											matchedPath = rawPath.startsWith("./") ? rawPath.slice(2) : rawPath;
										}
									}

									if (matchedPath !== undefined) ls.fileChanged(matchedPath);
									else ls.bumpFileTick();
								}, 80);
							}
						}
						break;
					}
					case "tool_result": {
						if (rafPartialId !== undefined) {
							cancelAnimationFrame(rafPartialId);
							rafPartialId = undefined;
						}
						flushPartial();
						refetchMessages();
						break;
					}
					case "message_end": {
						if (rafPartialId !== undefined) {
							cancelAnimationFrame(rafPartialId);
							rafPartialId = undefined;
						}
						flushPartial();
						// Append finalized streaming message to messages locally
						// instead of refetching from server — avoids full array
						// replacement which causes a full re-render ("refresh" feeling).
						// The SSE events already delivered the complete state.
						const finalMsg = get().streamingMessage;
						set((s) => ({
							streamingMessage: undefined,
							messages: finalMsg ? [...s.messages, finalMsg] : s.messages,
						}));
						break;
					}
					case "ask_user_question": {
						const { requestId, questions } = event as unknown as {
							requestId: string;
							questions: import("../lib/api-client").AskQuestion[];
						};
						useAskUserQuestionStore
							.getState()
							.setPending({ requestId, sessionId, questions });
						break;
					}
					case "ask_user_question_cancelled": {
						const { requestId: cancelledId } = event as unknown as {
							requestId: string;
						};
						useAskUserQuestionStore
							.getState()
							.clearPending(sessionId, cancelledId);
						break;
					}
					case "plan_review_requested": {
						const { requestId, planFilePath, planContent } = event as unknown as {
							requestId: string;
							planFilePath: string;
							planContent: string;
						};
						usePlanReviewStore
							.getState()
							.openReview({ requestId, sessionId, planFilePath, planContent });
						break;
					}
					case "plan_review_resolved": {
						const { requestId: resolvedId } = event as unknown as {
							requestId: string;
						};
						usePlanReviewStore
							.getState()
							.resolveReview(resolvedId);
						break;
					}
					case "process_update": {
						const { processes } = event as unknown as {
							processes: import("./processes-store").ProcessInfo[];
						};
						useProcessesStore.getState().setProcesses(sessionId, processes);
						break;
					}
					case "process_alert": {
						const { alert } = event as unknown as {
							alert: import("./processes-store").ProcessAlert;
						};
						useProcessesStore.getState().addAlert(sessionId, alert);
						break;
					}
					case "compaction_start": {
						const compactionEvent = event as {
							reason?: "manual" | "threshold" | "overflow";
						};
						set((s) => ({
							activeCompaction: {
								reason: compactionEvent.reason ?? "overflow",
								startedAt: Date.now(),
							},
						}));
						break;
					}
					case "compaction_end": {
						const endEv = event as {
							reason?: "manual" | "threshold" | "overflow";
							aborted?: boolean;
							errorMessage?: string;
							result?: {
								summary: string;
								tokensBefore: number;
								estimatedTokensAfter?: number;
							};
						};
						// Synthesize a CompactionEvent from the SSE data so
						// the card renders immediately — no dependency on
						// the async GET /compactions API call which may race
						// with compactAndReload's parallel loadCompactions().
						const synResult = endEv.result;
						const syntheticMarker = synResult
							? {
									role: "compactionMarker",
									id: `syn-compact-${Date.now()}`,
									timestamp: new Date().toISOString(),
									summary: synResult.summary ?? "",
									tokensBefore: synResult.tokensBefore ?? 0,
									estimatedTokensAfter:
										synResult.estimatedTokensAfter,
								}
							: null;
						const syntheticEvent = synResult
							? {
									id: syntheticMarker!.id,
									timestamp: syntheticMarker!.timestamp,
									summary: syntheticMarker!.summary,
									tokensBefore: syntheticMarker!.tokensBefore,
									estimatedTokensAfter:
										syntheticMarker!.estimatedTokensAfter,
									insertBeforeIndex: 0,
									archivedMessages: [],
								}
							: null;
						set((s) => ({
							messages:
								syntheticMarker && s.activeSessionId === sessionId
									? [...s.messages, syntheticMarker]
									: s.messages,
							activeCompaction: s.activeCompaction
								? {
										...s.activeCompaction,
										completedAt: Date.now(),
										aborted: endEv.aborted ?? false,
										errorMessage: endEv.errorMessage,
										tokensBefore: endEv.result?.tokensBefore,
										estimatedTokensAfter:
											endEv.result?.estimatedTokensAfter,
									}
								: null,
							compactionEndCountBySession: {
								...s.compactionEndCountBySession,
								[sessionId]:
									(s.compactionEndCountBySession[sessionId] ?? 0) + 1,
							},
							compactionsBySession: syntheticEvent
								? {
										...s.compactionsBySession,
										[sessionId]: [
											syntheticEvent,
											...(s.compactionsBySession[sessionId] ??
												EMPTY_COMPACTIONS),
										],
									}
								: s.compactionsBySession,
						}));
						// Refresh full-branch messages + compaction metadata so the
						// synthetic marker is replaced with the persisted entry id
						// while keeping every pre-compaction message intact inline.
						if (!endEv.aborted) {
							void get()
								.loadCompactions(sessionId)
								.then(() => refetchMessages());
						}
						// Auto-dismiss completion notice after 5s (card should be visible by then)
						const dismissTimer = setTimeout(() => {
							const current = get();
							if (current.activeSessionId !== sessionId) return;
							if (current.activeCompaction?.completedAt) {
								set({ activeCompaction: null });
							}
						}, 5000);
						break;
					}
					case "thinking_level_changed": {
						const ev = event as {
							thinkingLevel?: unknown;
							availableThinkingLevels?: unknown;
						};
						if (typeof ev.thinkingLevel !== "string") break;
						const nextLevel = ev.thinkingLevel;
						const levels = Array.isArray(ev.availableThinkingLevels)
							? (ev.availableThinkingLevels as unknown[]).filter(
									(v): v is string => typeof v === "string",
								)
							: undefined;
						set((s) => ({
							thinkingBySession: {
								...s.thinkingBySession,
								[sessionId]: {
									thinkingLevel: nextLevel,
									availableThinkingLevels:
										levels ?? s.thinkingBySession[sessionId]?.availableThinkingLevels ?? [],
								},
							},
						}));
						break;
					}
					case "queue_update":
					case "queued": {
						const ev = event as { steering?: unknown; followUp?: unknown };
						const steering = Array.isArray(ev.steering)
							? (ev.steering as unknown[]).filter(
									(v): v is string => typeof v === "string",
								)
							: [];
						const followUp = Array.isArray(ev.followUp)
							? (ev.followUp as unknown[]).filter(
									(v): v is string => typeof v === "string",
								)
							: [];
						set((s) => ({
							queuedBySession: {
								...s.queuedBySession,
								[sessionId]:
									steering.length === 0 && followUp.length === 0
										? undefined
										: { steering, followUp },
							},
						}));
						break;
					}
					case "agent_end": {
						if (rafPartialId !== undefined) {
							cancelAnimationFrame(rafPartialId);
							rafPartialId = undefined;
						}
						flushPartial();

						const agentEndEv = event as Record<string, unknown>;
						const willRetry = agentEndEv.willRetry === true;

						if (willRetry) {
							set({ streamingMessage: undefined });
						} else {
							let errorMessage = agentEndEv.errorMessage as string | undefined;
							const finalMsgs = agentEndEv.messages as unknown[] | undefined;
							if (!errorMessage && finalMsgs && finalMsgs.length > 0) {
								const last = finalMsgs[finalMsgs.length - 1] as
									| Record<string, unknown>
									| undefined;
								if (
									last?.role === "assistant" &&
									last?.stopReason === "error"
								) {
									errorMessage = last.errorMessage as string | undefined;
								}
							}

							set((s) => {
								const nextRunning = { ...s.runningSessions };
								delete nextRunning[sessionId];
								return {
									streamState: {
										text: "",
										activeToolName: undefined,
										isStreaming: false,
									},
									streamingMessage: undefined,
									isStreaming: false,
									runningSessions: nextRunning,
									error: errorMessage ?? undefined,
									queuedBySession: {
										...s.queuedBySession,
										[sessionId]: undefined,
									},
								};
							});
						}

						refetchMessages();
						// Synchronize plan mode status & pending reviews upon turn completion
						void usePlanReviewStore.getState().fetchPlanModeStatus(sessionId);
						// Safety net after a turn ends (also covers sub-agent /
						// orchestration edits that don't emit `tool_result` on this
						// stream). We only bump the git tick here — the specific file
						// is unknown, so we must NOT banner the open tab (that would
						// prompt a reload even when the agent edited a different file).
						setTimeout(() => {
							useLayoutStore.getState().bumpFileTick();
						}, 150);
						break;
					}
					case "auto_retry_start": {
						const retryEv = event as Record<string, unknown>;
						const attempt = retryEv.attempt ?? "?";
						const maxAttempts = retryEv.maxAttempts ?? "?";
						const errMsg = (retryEv.errorMessage as string) ?? "Unknown error";
						set({
							error: `Model error — retrying (${attempt}/${maxAttempts}): ${errMsg}`,
						});
						break;
					}
					case "auto_retry_end": {
						set({ error: undefined });
						break;
					}
					case "custom_tools_changed": {
						import("../hooks/use-extensions").then(({ invalidateExtensionsCache }) => {
							invalidateExtensionsCache();
						});
						set((s) => ({
							toolsRevisionBySession: {
								...s.toolsRevisionBySession,
								[sessionId]: (s.toolsRevisionBySession[sessionId] ?? 0) + 1,
							},
						}));
						break;
					}
					// ── Extension UI bridge events ──
					case "extension_ui_status":
					case "extension_ui_select":
					case "extension_ui_confirm":
					case "extension_ui_input":
					case "extension_ui_notify":
					case "extension_ui_dismiss":
					case "extension_ui_done":
					case "extension_custom_open":
					case "extension_custom_frame":
					case "extension_custom_dismiss": {
						useExtensionUIStore
							.getState()
							.pushEvent(
								event as unknown as import("./extension-ui-store").ExtensionUIEvent,
							);
						break;
					}
					// ── Streaming exec events ──
					case "exec_start": {
						const { command, excludeFromContext } = event as unknown as {
							command: string;
							excludeFromContext: boolean;
						};
						const optimisticMsg = {
							role: "bashExecution",
							command,
							output: "",
							exitCode: undefined as number | undefined,
							cancelled: false,
							truncated: false,
							excludeFromContext,
							timestamp: Date.now(),
							_pendingExec: true,
						};
						set((s) => ({ messages: [...s.messages, optimisticMsg] }));
						break;
					}
					case "exec_update": {
						const { output } = event as unknown as { output: string };
						set((s) => {
							const msgs = [...s.messages];
							const last = msgs[msgs.length - 1];
							if (last && (last as Record<string, unknown>)._pendingExec) {
								const prev = last as Record<string, unknown>;
								msgs[msgs.length - 1] = {
									...prev,
									output: ((prev.output as string) ?? "") + output,
								};
							}
							return { messages: msgs };
						});
						break;
					}
					case "exec_end": {
						const {
							exitCode,
							output,
							error,
							cancelled: execCancelled,
						} = event as unknown as {
							exitCode: number | null;
							output: string;
							error?: string;
							cancelled?: boolean;
						};
						set((s) => {
							const msgs = [...s.messages];
							const last = msgs[msgs.length - 1];
							if (last && (last as Record<string, unknown>)._pendingExec) {
								const prev = last as Record<string, unknown>;
								msgs[msgs.length - 1] = {
									...prev,
									cancelled: Boolean(execCancelled),
									exitCode,
									output: error
										? `${prev.output as string}${output}\n\n[error] ${error}`
										: output,
									truncated: false,
									_pendingExec: false,
								};
							}
							return { messages: msgs };
						});
						const sid = get().activeSessionId;
						if (sid !== undefined) {
							setTimeout(() => {
								if (get().activeSessionId === sid) {
									void get().reloadMessages(sid);
								}
							}, 500);
						}
						break;
					}
				}
			},
			onReconnect: ({ attempt }: { attempt: number }) => {
				if (disposed || get().activeSessionId !== sessionId) return;
				set((s) => ({
					connectionState: "connecting",
					error:
						attempt > 1
							? `Reconnecting... (attempt ${attempt})`
							: s.error,
				}));
			},
			onClose: () => {
				cancelPendingPartial();
				if (get().activeSessionId !== sessionId) return;
				set({ connectionState: "disconnected" });
			},
		});

		const wrappedClient = {
			...client,
			close: () => {
				cancelPendingPartial();
				client.close();
			},
		};
		set({ sseClient: wrappedClient });
	},

	// ── Prompt / Abort ──

	sendPrompt: async (text: string, images?: ImageContent[]) => {
		const { activeSessionId } = get();
		if (activeSessionId === undefined) return;

		// Skip optimistic user bubble for slash commands: extension commands execute
		// silently (no user turn), and /skill or prompt templates emit their real
		// message_start event immediately via SSE.
		if (!text.trimStart().startsWith("/")) {
			const optimisticContent: Record<string, unknown>[] = [
				{ type: "text", text },
			];
			if (images !== undefined && images.length > 0) {
				for (const img of images) {
					optimisticContent.push({
						type: "image",
						mimeType: img.mimeType,
						data: `data:${img.mimeType};base64,${img.data}`,
						__blobUrl: true,
					});
				}
			}

			set((s) => ({
				messages: [...s.messages, { role: "user", content: optimisticContent }],
			}));
		}

		try {
			await sendPrompt(activeSessionId, text, undefined, images);
		} catch (err) {
			set((s) => ({
				error: err instanceof Error ? err.message : "Failed to send prompt",
				streamState: s.streamState.isStreaming
					? { text: "", activeToolName: undefined, isStreaming: false }
					: s.streamState,
			}));
		}
	},

	sendSteer: async (text: string, images?: ImageContent[]) => {
		const { activeSessionId } = get();
		if (activeSessionId === undefined) return;

		const optimisticContent: Record<string, unknown>[] = [
			{ type: "text", text },
		];
		if (images !== undefined && images.length > 0) {
			for (const img of images) {
				optimisticContent.push({
					type: "image",
					mimeType: img.mimeType,
					data: `data:${img.mimeType};base64,${img.data}`,
					__blobUrl: true,
				});
			}
		}

		set((s) => ({
			messages: [
				...s.messages,
				{ role: "user", content: optimisticContent, metadata: { steer: true } },
			],
		}));

		try {
			await steerSession(activeSessionId, text, "steer", images);
		} catch (err) {
			set((s) => ({
				error: err instanceof Error ? err.message : "Failed to steer",
				streamState: s.streamState.isStreaming
					? { text: "", activeToolName: undefined, isStreaming: false }
					: s.streamState,
			}));
		}
	},

	sendFollowUp: async (text: string, images?: ImageContent[]) => {
		const { activeSessionId } = get();
		if (activeSessionId === undefined) return;

		const optimisticContent: Record<string, unknown>[] = [{ type: "text", text }];
		if (images !== undefined && images.length > 0) {
			for (const img of images) {
				optimisticContent.push({
					type: "image",
					mimeType: img.mimeType,
					data: `data:${img.mimeType};base64,${img.data}`,
					__blobUrl: true,
				});
			}
		}

		set((s) => ({
			messages: [
				...s.messages,
				{ role: "user", content: optimisticContent, metadata: { followUp: true } },
			],
		}));

		try {
			await steerSession(activeSessionId, text, "followUp", images);
		} catch (err) {
			set((s) => ({
				error: err instanceof Error ? err.message : "Failed to follow up",
				streamState: s.streamState.isStreaming
					? { text: "", activeToolName: undefined, isStreaming: false }
					: s.streamState,
			}));
		}
	},

	abort: async () => {
		const { activeSessionId } = get();
		if (activeSessionId === undefined) return;

		set({
			streamState: { text: "", activeToolName: undefined, isStreaming: false },
			activeCompaction: null,
			streamingMessage: undefined,
			isStreaming: false,
		});

		try {
			await abortSession(activeSessionId);
		} catch {
			// best-effort
		}
	},

	// ── Session management ──

	renameSession: async (sessionId: string, name: string) => {
		try {
			await renameSessionAPI(sessionId, name);
			set((s) => ({
				sessions: s.sessions.map((sess) =>
					sess.sessionId === sessionId ? { ...sess, name } : sess,
				),
				projectSessions: Object.fromEntries(
					Object.entries(s.projectSessions).map(([pid, sessions]) => [
						pid,
						sessions.map((sess) =>
							sess.sessionId === sessionId ? { ...sess, name } : sess,
						),
					]),
				),
			}));
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to rename session",
			});
		}
	},

	archiveSession: async (sessionId: string) => {
		const state = get();
		const session = state.sessions.find((s) => s.sessionId === sessionId);
		const projectId = session?.projectId ?? state.activeProjectId;
		try {
			await archiveSessionAPI(sessionId, projectId);
			useFavoriteStore.getState().unfavorite(sessionId);
			const wasActive = get().activeSessionId === sessionId;
			set((s) => ({
				sessions: s.sessions.filter((sess) => sess.sessionId !== sessionId),
				projectSessions: projectId
					? {
							...s.projectSessions,
							[projectId]: (s.projectSessions[projectId] ?? []).filter(
								(sess) => sess.sessionId !== sessionId,
							),
						}
					: s.projectSessions,
				activeSessionId:
					s.activeSessionId === sessionId ? undefined : s.activeSessionId,
			}));
			if (wasActive) {
				try {
					localStorage.removeItem(ACTIVE_SESSION_KEY);
				} catch {
					/* private */
				}
			}
			if (projectId) void get().loadArchivedSessions(projectId);
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to archive session",
			});
		}
	},

	unarchiveSession: async (sessionId: string, projectId: string) => {
		try {
			await unarchiveSessionAPI(sessionId, projectId);
			await get().loadProjectSessions(projectId);
			await get().loadArchivedSessions(projectId);
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to restore session",
			});
		}
	},

	loadArchivedSessions: async (projectId: string) => {
		try {
			const { listArchivedSessions } = await import("../lib/api-client");
			const { sessions } = await listArchivedSessions(projectId);
			set((s) => ({
				archivedSessions: { ...s.archivedSessions, [projectId]: sessions },
			}));
		} catch {
			// silently fail
		}
	},

	deleteArchivedSession: async (sessionId: string, projectId: string) => {
		try {
			const { deleteArchivedSession: deleteArchivedAPI } = await import("../lib/api-client");
			await deleteArchivedAPI(sessionId, projectId);
			set((s) => ({
				archivedSessions: {
					...s.archivedSessions,
					[projectId]: (s.archivedSessions[projectId] ?? []).filter(
						(sess) => sess.sessionId !== sessionId,
					),
				},
			}));
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to permanently delete session",
			});
		}
	},

	loadCompactions: async (sessionId: string) => {
		try {
			const { compactions } = await getCompactions(sessionId);
			// Only overwrite if the API returned data. If the API
			// returns empty (race between compaction_end SSE and
			// compactAndReload), keep any synthetic event that was
			// injected by the compaction_end handler.
			if (compactions.length > 0) {
				set((s) => ({
					compactionsBySession: {
						...s.compactionsBySession,
						[sessionId]: compactions,
					},
				}));
			}
		} catch {
			// non-fatal
		}
	},

	compactAndReload: async (sessionId: string, customInstructions?: string) => {
		const result = await compactSession(sessionId, customInstructions);
		await get().loadCompactions(sessionId);
		await get().reloadMessages(sessionId);
		return result;
	},

	reloadMessages: async (sessionId: string) => {
		try {
			const { getSessionMessages } = await import("../lib/api-client");
			const { messages } = await getSessionMessages(sessionId);
			set({ messages });
		} catch {
			// silently fail
		}
	},

	clearError: () => set({ error: undefined }),

	deleteProject: async (id: string) => {
		try {
			await deleteProjectAPI(id);
			const state = get();
			if (state.activeProjectId === id) {
				try {
					localStorage.removeItem(ACTIVE_PROJECT_KEY);
					localStorage.removeItem(ACTIVE_SESSION_KEY);
				} catch {
					/* private */
				}
			}
			let nextActiveProjectId: string | undefined = state.activeProjectId;
			let nextSessions: SessionSummary[] = state.sessions;
			if (state.activeProjectId === id) {
				nextActiveProjectId = undefined;
				nextSessions = [];
			}
			const old = get().sseClient;
			old?.close();
			const { projects } = await fetchProjects();
			if (nextActiveProjectId === undefined && projects.length > 0) {
				nextActiveProjectId = projects[0].id;
				const { sessions } = await listSessions(nextActiveProjectId);
				nextSessions = sessions;
			}
			set({
				projects,
				activeProjectId: nextActiveProjectId,
				activeSessionId: undefined,
				messages: [],
				sessions: nextSessions,
				projectSessions: nextActiveProjectId
					? { [nextActiveProjectId]: nextSessions }
					: {},
				sseClient: undefined,
				streamState: {
					text: "",
					activeToolName: undefined,
					isStreaming: false,
				},
				error: undefined,
			});
		} catch (err) {
			set({
				error: err instanceof Error ? err.message : "Failed to delete project",
			});
		}
	},

	reorderProjects: async (ids: string[]) => {
		const previous = get().projects;
		const byId = new Map(previous.map((p) => [p.id, p] as const));
		const next = ids
			.map((id) => byId.get(id))
			.filter((p): p is Project => p !== undefined);
		if (next.length !== previous.length) return;
		set({ projects: next, error: undefined });
		try {
			const { projects } = await reorderProjectsAPI(ids);
			set({ projects });
		} catch (err) {
			set({
				projects: previous,
				error:
					err instanceof Error ? err.message : "Failed to reorder projects",
			});
			throw err;
		}
	},

	moveProject: async (id: string, direction: "up" | "down") => {
		const { projects, reorderProjects } = get();
		const idx = projects.findIndex((p) => p.id === id);
		if (idx === -1) return;
		const newIdx = direction === "up" ? idx - 1 : idx + 1;
		if (newIdx < 0 || newIdx >= projects.length) return;
		const ids = projects.map((p) => p.id);
		[ids[idx], ids[newIdx]] = [ids[newIdx], ids[idx]];
		await reorderProjects(ids);
	},

	// ── Session Tree / Navigate / Fork ──

	getSessionTree: async (sessionId: string) => {
		const { getSessionTree: api } = await import("../lib/api-client");
		return api(sessionId);
	},

	navigateSession: async (sessionId, entryId, opts) => {
		const { navigateSession: api } = await import("../lib/api-client");
		return api(sessionId, entryId, opts);
	},

	forkSession: async (sessionId: string, entryId: string) => {
		const { forkSession: api } = await import("../lib/api-client");
		return api(sessionId, entryId);
	},
}));
