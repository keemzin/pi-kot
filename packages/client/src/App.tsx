import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import {
  Search,
  X,
  Plus,
  MoreHorizontal,
  Trash2,
  Copy,
  Check,
  ChevronUp,
  ChevronDown,
  SquarePen,
  PanelLeftClose,
  FolderPlus,
  Archive,
  History,
  Blocks,
  Settings,
  Sparkles,
  MessageCircle,
  RotateCcw,
  Unplug,
} from "lucide-react";
import { useSessionStore } from "./stores/session-store";
import { ChatView } from "./components/ChatView";
import { ChatInput } from "./components/ChatInput";
import { DraftComposer, type DraftMode } from "./components/DraftComposer";
import { AskUserQuestionPanel } from "./components/AskUserQuestionPanel";

import { ContextInspectPopover, useContextData, ContextPill } from "./components/ContextBar";
import { SessionTreePanel } from "./components/SessionTreePanel";
import { SettingsPanel, type SettingsTab } from "./components/SettingsPanel";
import { FileExplorer } from "./components/FileExplorer";
import { FileViewerPanel } from "./components/FileViewerPanel";
import { ArtifactViewer } from "./components/ArtifactViewer";
import { PlanReviewPanel } from "./components/PlanReviewPanel";
import { TerminalPanel } from "./components/TerminalPanel";
import { ArtifactsPanel } from "./components/ArtifactsPanel";
import { ExtensionUIInteractionModal } from "./components/ExtensionUIInteractionModal";
import { NotificationToast } from "./components/NotificationToast";
import { GlobalConfirmDialog } from "./components/GlobalConfirmDialog";
import { ImagePreviewModal } from "./components/ImagePreviewModal";
import { RightPanelRail } from "./components/RightPanelRail";
import { MobileActionsSheet } from "./components/MobileActionsSheet";
import { confirmDialog } from "./stores/dialog-store";
import { copyTextToClipboard } from "./lib/clipboard";
import { SessionList, type ProjectBadgeInfo } from "./components/SessionList";
import { ThinkingIndicator } from "./components/ThinkingIndicator";
import { AddProjectDialog } from "./components/AddProjectDialog";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LoadingSkeleton } from "./components/LoadingSkeleton";
import { SystemPromptTab } from "./components/SystemPromptTab";
import { useTouchSwipe } from "./hooks/useTouchSwipe";
import { useLayoutStore } from "./stores/layout-store";
import { usePreferencesStore } from "./stores/preferences-store";
import { useI18n } from "./hooks/useI18n";
import { fetchAndApplyUiSettings } from "./lib/apply-ui-settings";
import { useProcessesStore, selectRunningCount } from "./stores/processes-store";
import { useExtensionUIStore } from "./stores/extension-ui-store";

import type { SessionContextResponse } from "./lib/api-client/types";
import {
  CHATS_PROJECT_ID,
  fetchAuthStatus,
  login,
  onUnauthorized,
  clearStoredToken,
  type SessionSummary,
  type Project,
  fetchProviders,
  type ProviderGroup,
  getSessionModel,
  getSettings,
  setSessionModel,
  setSessionThinking,
  disconnectRemoteProjectAPI,
  reconnectRemoteProjectAPI,
} from "./lib/api-client";

// Module-level guard against React StrictMode double-invocation
// Tracks which project IDs have had an auto-created session.
const _autoCreatedProjects = new Set<string>();

// Tracks whether the initial app boot is done. Once true, subsequent
// project switches (user clicking a folder) stop auto-selecting the
// first session — the welcome screen stays visible instead.
let _initialBootDone = false;

const PROJECT_COLORS = [
  "var(--accent)",
  "#d19a66",
  "#56b6c2",
  "#c678dd",
  "#e5c07b",
  "#98c379",
  "#e06c75",
  "#61afef",
];

function projectColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = ((hash << 5) - hash) + id.charCodeAt(i);
    hash |= 0;
  }
  return PROJECT_COLORS[Math.abs(hash) % PROJECT_COLORS.length];
}

function getParentFolderHint(path?: string): string {
  if (!path) return "";
  const normalized = path.replace(/\/+$/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length > 1) {
    return parts[parts.length - 2];
  }
  return "";
}

export function App() {
  const { t } = useI18n();
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const activeProjectId = useSessionStore((s) => s.activeProjectId);
  const sessions = useSessionStore((s) => s.sessions);
  const projects = useSessionStore((s) => s.projects);
  const projectSessions = useSessionStore((s) => s.projectSessions);
  const archivedSessions = useSessionStore((s) => s.archivedSessions);
  const loadProjects = useSessionStore((s) => s.loadProjects);
  const loadProjectSessions = useSessionStore((s) => s.loadProjectSessions);
  const loadRunningSessions = useSessionStore((s) => s.loadRunningSessions);
  const runningSessions = useSessionStore((s) => s.runningSessions);
  const setActiveProject = useSessionStore((s) => s.setActiveProject);
  const createAndActivate = useSessionStore((s) => s.createAndActivate);
  const createChatSession = useSessionStore((s) => s.createChatSession);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const refreshSessions = useSessionStore((s) => s.refreshSessions);
  const reorderProjects = useSessionStore((s) => s.reorderProjects);
  const moveProject = useSessionStore((s) => s.moveProject);
  const isStreaming = useSessionStore((s) => s.streamState.isStreaming);
  const connectionState = useSessionStore((s) => s.connectionState);

  const [draggingProjectId, setDraggingProjectId] = useState<string | undefined>();
  const [dragOverProjectId, setDragOverProjectId] = useState<string | undefined>();

  const [authRequired, setAuthRequired] = useState(false);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedProvider, setSelectedProvider] = useState("");
  const [providers, setProviders] = useState<ProviderGroup[]>([]);
  const [modelError, setModelError] = useState<string | undefined>();
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [renamingSessionId, setRenamingSessionId] = useState<string | undefined>();
  const [renameValue, setRenameValue] = useState("");
  const [showArchived, setShowArchived] = useState<string | undefined>();
  const [projectToDelete, setProjectToDelete] = useState<string | undefined>();
  const [reconnectPrompt, setReconnectPrompt] = useState<
    | { projectId: string; sessionId?: string; action: "project" | "session" | "menu" }
    | undefined
  >();
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | undefined>();
  const [inspectData, setInspectData] = useState<SessionContextResponse | undefined>(undefined);
  const [expandedWorkerGroups, setExpandedWorkerGroups] = useState<Set<string>>(new Set());
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // Project search & filter omnibar
  const [projectFilter, setProjectFilter] = useState("");
  const projectFilterInputRef = useRef<HTMLInputElement | null>(null);
  const [sidebarScope, setSidebarScope] = useState<"all" | string>("all");
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const [activeMenuProjectId, setActiveMenuProjectId] = useState<string | undefined>(undefined);
  const [menuAnchorRect, setMenuAnchorRect] = useState<{
    top: number;
    bottom: number;
    left: number;
    right: number;
  } | undefined>(undefined);
  const [headerMenuAnchorRect, setHeaderMenuAnchorRect] = useState<{
    top: number;
    bottom: number;
    left: number;
    right: number;
  } | undefined>(undefined);
  const [headerRenaming, setHeaderRenaming] = useState(false);
  const [headerRenameValue, setHeaderRenameValue] = useState("");
  const [copiedSessionId, setCopiedSessionId] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab | undefined>(undefined);
  const headerRenameInputRef = useRef<HTMLInputElement | null>(null);
  const [copiedProjectId, setCopiedProjectId] = useState<string | undefined>(undefined);

  // Load sessions for all projects so "All sessions" shows every workspace's chats.
  const loadedProjectIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const p of projects) {
      if (loadedProjectIdsRef.current.has(p.id)) continue;
      if (projectSessions[p.id] !== undefined) {
        loadedProjectIdsRef.current.add(p.id);
        continue;
      }
      loadedProjectIdsRef.current.add(p.id);
      void loadProjectSessions(p.id);
    }
  }, [projects, projectSessions, loadProjectSessions]);

  // Poll live running sessions across all projects while authenticated and tab is visible
  useEffect(() => {
    if (authRequired) return;
    void loadRunningSessions();
    const tick = () => {
      if (document.visibilityState === "visible") {
        void loadRunningSessions();
      }
    };
    const id = window.setInterval(tick, 2000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void loadRunningSessions();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [authRequired, loadRunningSessions]);

  const projectLookup = useMemo(() => {
    const map = new Map<string, ProjectBadgeInfo>();
    map.set(CHATS_PROJECT_ID, {
      name: "Chat",
      color: "var(--accent)",
      isRemote: false,
      remoteDisconnected: false,
    });
    for (const p of projects) {
      map.set(p.id, {
        name: p.name,
        color: projectColor(p.id),
        isRemote: Boolean(p.remote),
        remoteDisconnected: Boolean(p.remote && p.remoteDisconnected),
      });
    }
    return map;
  }, [projects]);

  const allSessionsSorted = useMemo(() => {
    const seen = new Set<string>();
    const combined: SessionSummary[] = [];
    for (const s of projectSessions[CHATS_PROJECT_ID] ?? []) {
      if (seen.has(s.sessionId)) continue;
      seen.add(s.sessionId);
      combined.push(s.projectId ? s : { ...s, projectId: CHATS_PROJECT_ID });
    }
    for (const p of projects) {
      const list = projectSessions[p.id] ?? [];
      for (const s of list) {
        if (seen.has(s.sessionId)) continue;
        seen.add(s.sessionId);
        combined.push(s.projectId ? s : { ...s, projectId: p.id });
      }
    }
    combined.sort((a, b) => {
      const ta = new Date(a.lastActivityAt || a.createdAt || 0).getTime();
      const tb = new Date(b.lastActivityAt || b.createdAt || 0).getTime();
      return tb - ta;
    });
    return combined;
  }, [projects, projectSessions]);

  const scopedProjectId =
    sidebarScope === CHATS_PROJECT_ID
      ? CHATS_PROJECT_ID
      : sidebarScope !== "all" && projects.some((p) => p.id === sidebarScope)
        ? sidebarScope
        : undefined;
  const displayedSessions =
    scopedProjectId !== undefined
      ? (projectSessions[scopedProjectId] ?? [])
      : allSessionsSorted;
  const archiveTargetProjectId = scopedProjectId ?? activeProjectId ?? projects[0]?.id;

  // Close project / session header menus on outside click, Escape, resize, or scroll
  useEffect(() => {
    if (!activeMenuProjectId && !headerMenuAnchorRect) return;
    const closeMenu = () => {
      setActiveMenuProjectId(undefined);
      setMenuAnchorRect(undefined);
      setHeaderMenuAnchorRect(undefined);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    document.addEventListener("click", closeMenu);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", closeMenu);
    document.addEventListener("scroll", closeMenu, true);
    return () => {
      document.removeEventListener("click", closeMenu);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", closeMenu);
      document.removeEventListener("scroll", closeMenu, true);
    };
  }, [activeMenuProjectId, headerMenuAnchorRect]);

  // Reset inline header rename & menu when switching sessions
  useEffect(() => {
    setHeaderRenaming(false);
    setHeaderMenuAnchorRect(undefined);
    setCopiedSessionId(false);
  }, [activeSessionId]);

  // Pressing "/" focuses project search filter when not in an input
  useEffect(() => {
    const onSlashKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
        if (tag !== "input" && tag !== "textarea") {
          e.preventDefault();
          setSidebarSearchOpen(true);
          setTimeout(() => projectFilterInputRef.current?.focus(), 0);
        }
      }
    };
    window.addEventListener("keydown", onSlashKey);
    return () => window.removeEventListener("keydown", onSlashKey);
  }, []);

  // Compute duplicate project name counts to disambiguate identical folder names
  const duplicateNameCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of projects) {
      const k = p.name.trim().toLowerCase();
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return map;
  }, [projects]);

  // Filter projects by name or path query
  const filteredProjects = useMemo(() => {
    const q = projectFilter.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) =>
      p.name.toLowerCase().includes(q) ||
      (p.path && p.path.toLowerCase().includes(q))
    );
  }, [projects, projectFilter]);

  const [showPrompt, setShowPrompt] = useState(false);
  const [showMobileActions, setShowMobileActions] = useState(false);

  useEffect(() => {
    if (projectToDelete === undefined && reconnectPrompt === undefined && !showPrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (projectToDelete !== undefined) setProjectToDelete(undefined);
        if (reconnectPrompt !== undefined && !reconnecting) {
          setReconnectPrompt(undefined);
          setReconnectError(undefined);
        }
        if (showPrompt) setShowPrompt(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [projectToDelete, reconnectPrompt, reconnecting, showPrompt]);

  const resetDragState = useCallback(() => {
    setDraggingProjectId(undefined);
    setDragOverProjectId(undefined);
  }, []);

  const handleProjectDrop = useCallback(async (targetId: string): Promise<void> => {
    const sourceId = draggingProjectId;
    resetDragState();
    if (sourceId === undefined || sourceId === targetId) return;
    const sourceIndex = projects.findIndex((p) => p.id === sourceId);
    const targetIndex = projects.findIndex((p) => p.id === targetId);
    if (sourceIndex === -1 || targetIndex === -1) return;
    const ids = projects.map((p) => p.id);
    const [moved] = ids.splice(sourceIndex, 1);
    if (moved === undefined) return;
    ids.splice(targetIndex, 0, moved);
    try {
      await reorderProjects(ids);
    } catch {
      // store.error surfaces; optimistic ordering rolls back in the store.
    }
  }, [draggingProjectId, projects, reorderProjects, resetDragState]);

  const contextData = useContextData(activeSessionId);
  const runningProcessesCount = useProcessesStore((s) => selectRunningCount(s, activeSessionId));
  const hasArtifacts = useLayoutStore((s) => s.artifactItems.length > 0);

  const {
    sidebarCollapsed, showTreePanel, showSettings, showOrch, showMCP, showTerminal,
    showAddProjectDialog, explorerTab, isMobile,
    toggleSidebar, setSidebarCollapsed, closeSidebarOnMobile,
    setShowTreePanel, setShowSettings, setShowOrch, setShowMCP, setShowTerminal,
    setShowAddProjectDialog, setExplorerTab, toggleExplorerTab,
    setIsMobile,
  } = useLayoutStore();
  // Route any showMCP trigger (e.g. `/mcp` slash command) straight into Settings → MCP Servers
  useEffect(() => {
    if (showMCP) {
      setShowMCP(false);
      setSettingsInitialTab("mcp");
      setShowSettings(true);
    }
  }, [showMCP, setShowMCP, setShowSettings]);

  // In Chat mode, close coding-only side panels (keep Artifacts)
  useEffect(() => {
    if (activeProjectId !== CHATS_PROJECT_ID) return;
    if (explorerTab && explorerTab !== "artifacts") {
      setExplorerTab(undefined);
    }
    if (showTerminal) setShowTerminal(false);
  }, [activeProjectId, explorerTab, showTerminal, setExplorerTab, setShowTerminal]);

  // Lazy draft new-session state (no empty JSONL file created until first message is sent)
  const [draftMode, setDraftMode] = useState<DraftMode>("agent");
  const [draftProjectId, setDraftProjectId] = useState<string | undefined>(undefined);
  const [draftWebEnabled, setDraftWebEnabled] = useState(false);
  const [draftThinkingLevel, setDraftThinkingLevel] = useState<string>(() => {
    try {
      return localStorage.getItem("pi-kot-thinking") || "";
    } catch {
      return "";
    }
  });
  const [draftSubmitting, setDraftSubmitting] = useState(false);
  const skipNextModelRestoreRef = useRef(false);

  // Seed default thinking level from server settings if user hasn't picked one yet
  useEffect(() => {
    if (draftThinkingLevel) return;
    getSettings()
      .then((res) => {
        if (typeof res.defaultThinkingLevel === "string" && res.defaultThinkingLevel) {
          setDraftThinkingLevel((prev) => prev || (res.defaultThinkingLevel as string));
        }
      })
      .catch(() => { /* ignore */ });
  }, [draftThinkingLevel]);

  const handleDraftThinkingChange = useCallback((level: string) => {
    setDraftThinkingLevel(level);
    try {
      localStorage.setItem("pi-kot-thinking", level);
    } catch {
      /* private mode */
    }
  }, []);

  const effectiveDraftMode: DraftMode =
    draftProjectId === CHATS_PROJECT_ID ? "chat" : draftMode;
  const effectiveDraftProjectId: string | undefined =
    effectiveDraftMode === "chat"
      ? CHATS_PROJECT_ID
      : draftProjectId && projects.some((p) => p.id === draftProjectId)
        ? draftProjectId
        : activeProjectId && activeProjectId !== CHATS_PROJECT_ID && projects.some((p) => p.id === activeProjectId)
          ? activeProjectId
          : projects[0]?.id;

  const openDraft = useCallback(
    (mode: DraftMode, projectId?: string) => {
      setShowArchived(undefined);
      setDraftMode(mode);
      if (mode === "chat") {
        setDraftProjectId(CHATS_PROJECT_ID);
        setDraftWebEnabled(false);
      } else {
        const nextPid =
          projectId && projectId !== CHATS_PROJECT_ID
            ? projectId
            : activeProjectId && activeProjectId !== CHATS_PROJECT_ID
              ? activeProjectId
              : projects[0]?.id;
        setDraftProjectId(nextPid);
      }
      useSessionStore.getState().clearActiveSession();
      closeSidebarOnMobile();
    },
    [activeProjectId, projects, closeSidebarOnMobile],
  );

  const applyDraftConfig = useCallback(
    async (sessionId: string) => {
      try {
        if (selectedModel && selectedProvider) {
          await setSessionModel(
            sessionId,
            selectedProvider,
            selectedModel,
            draftThinkingLevel || undefined,
          );
        } else if (draftThinkingLevel) {
          await setSessionThinking(sessionId, draftThinkingLevel);
        }
      } catch {
        // Proceed with server defaults if applying overrides fails
      }
    },
    [selectedModel, selectedProvider, draftThinkingLevel],
  );

  const handleDraftSubmit = useCallback(
    async (text: string) => {
      if (draftSubmitting) return;
      if (effectiveDraftMode === "chat") {
        setDraftSubmitting(true);
        skipNextModelRestoreRef.current = true;
        try {
          const id = await createChatSession(draftWebEnabled);
          if (id) {
            await applyDraftConfig(id);
            await useSessionStore.getState().sendPrompt(text);
          }
        } finally {
          setDraftSubmitting(false);
        }
        return;
      }

      const targetPid = effectiveDraftProjectId;
      if (!targetPid) {
        setShowAddProjectDialog(true);
        return;
      }
      const targetProject = projects.find((p) => p.id === targetPid);
      if (targetProject?.remote && targetProject.remoteDisconnected) {
        setReconnectError(undefined);
        setReconnectPrompt({ projectId: targetProject.id, action: "project" });
        return;
      }
      setDraftSubmitting(true);
      skipNextModelRestoreRef.current = true;
      try {
        const id = await createAndActivate(targetPid);
        if (id) {
          await applyDraftConfig(id);
          await useSessionStore.getState().sendPrompt(text);
        }
      } finally {
        setDraftSubmitting(false);
      }
    },
    [
      draftSubmitting,
      effectiveDraftMode,
      effectiveDraftProjectId,
      draftWebEnabled,
      projects,
      createChatSession,
      createAndActivate,
      applyDraftConfig,
    ],
  );
  const viewerTabs = useLayoutStore((s) => s.viewerTabs);
  const swipeToOpenSidebar = usePreferencesStore((s) => s.swipeToOpenSidebar);
  const [viewerMinimized, setViewerMinimized] = useState(false);
  const viewerActive = viewerTabs.length > 0 && !viewerMinimized;

  const viewerActivePath = useLayoutStore((s) => s.viewerActivePath);
  const sidebarElRef = useRef<HTMLDivElement | null>(null);
  const backdropElRef = useRef<HTMLDivElement | null>(null);
  // Opening a file (viewerTabs adds a tab or active path changes) un-minimizes the viewer.
  // This applies on every device — on desktop the viewer is a side panel,
  // on mobile CSS makes it full-width.
  useEffect(() => {
    if (viewerTabs.length > 0 && viewerActivePath !== undefined) setViewerMinimized(false);
  }, [viewerTabs.length, viewerActivePath]);

  // Global ⌘O / Ctrl+O shortcut to open Add / Open Project command palette
  useEffect(() => {
    const onKeyOpenProject = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setShowAddProjectDialog(!useLayoutStore.getState().showAddProjectDialog);
      }
    };
    window.addEventListener("keydown", onKeyOpenProject);
    return () => window.removeEventListener("keydown", onKeyOpenProject);
  }, [setShowAddProjectDialog]);



  // Keep isMobile in sync with viewport
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 600);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useTouchSwipe({
    sidebarRef: sidebarElRef,
    backdropRef: backdropElRef,
    isOpen: !sidebarCollapsed,
    onOpenChange: (open) => setSidebarCollapsed(!open),
    enabled: isMobile && swipeToOpenSidebar,
  });

  // Bootstrap: check auth, load projects, fetch models
  useEffect(() => {
    (async () => {
      try {
        const { authEnabled } = await fetchAuthStatus();
        if (authEnabled) {
          const token =
            typeof localStorage !== "undefined"
              ? localStorage.getItem("pi-kot/auth-token")
              : null;
          if (token === null) {
            setAuthRequired(true);
            setLoading(false);
            return;
          }
        }
        await loadProjects();
        void fetchAndApplyUiSettings();
      } catch {
        // server not reachable yet
      }

      // Fetch available models
      try {
        const res = await fetchProviders();
        setProviders(res.providers);
        const allModels = res.providers.flatMap((p) => p.models);

        // Try to restore previously selected model from localStorage
        let restored = false;
        try {
          const stored = localStorage.getItem("pi-kot-model");
          if (stored) {
            const parsed = JSON.parse(stored) as { modelId: string; provider: string };
            const match = allModels.find(
              (m) => m.id === parsed.modelId && m.hasAuth,
            );
            if (match) {
              setSelectedModel(match.id);
              setSelectedProvider(parsed.provider);
              restored = true;
            }
          }
        } catch {
          // localStorage read or parse failed
        }

        if (!restored) {
          const firstWithAuth = allModels.find((m) => m.hasAuth);
          if (firstWithAuth) {
            setSelectedModel(firstWithAuth.id);
            setSelectedProvider(
              res.providers.find((p) =>
                p.models.some((m) => m.id === firstWithAuth.id)
              )?.provider ?? "",
            );
          } else if (allModels.length > 0) {
            setSelectedModel(allModels[0].id);
            setSelectedProvider(res.providers[0]?.provider ?? "");
          }
        }
      } catch {
        // providers not available
      }

      setLoading(false);
    })();
  }, []);

  // Auto-expand active project
  useEffect(() => {
    if (activeProjectId !== undefined) {
      setExpandedProjects((prev) => new Set(prev).add(activeProjectId));
    }
  }, [activeProjectId]);

  // Restore stored session on refresh, or auto-select/auto-create as fallback
  useEffect(() => {
    if (loading || authRequired || projects.length === 0) return;
    if (activeProjectId === undefined) return;

    const projectSessionsList = projectSessions[activeProjectId];
    // Wait for sessions to finish loading (undefined = still loading)
    if (projectSessionsList === undefined) return;

    // Initial boot (first time we reach here after loading completes).
    // Restore a stored session, auto-select the first, or auto-create.
    // Subsequent project switches (user clicking a folder) leave the
    // welcome screen visible — no auto-select, no lag from loading a
    // session the user didn't ask for.
    if (!_initialBootDone) {
      _initialBootDone = true;

      // We have a stored session ID (from localStorage or URL hash)
      if (activeSessionId !== undefined) {
        const exists = projectSessionsList.some(
          (s) => s.sessionId === activeSessionId,
        );
        if (!exists) {
          // Stored session was deleted on the server — clear ID and fall through
          try {
            localStorage.removeItem("pi-kot/active-session-id");
          } catch { /* private mode */ }
          useSessionStore.setState({ activeSessionId: undefined });
          return; // Let next render auto-select/create
        }
        // Session still exists — check if it needs activation (page refresh case)
        const st = useSessionStore.getState();
        if (st.sseClient === undefined) {
          setActiveSession(activeSessionId);
        }
        return;
      }

      // No stored session — auto-select first or create
      if (projectSessionsList.length > 0) {
        setActiveSession(projectSessionsList[0].sessionId);
      } else if (!_autoCreatedProjects.has(activeProjectId)) {
        _autoCreatedProjects.add(activeProjectId);
        createAndActivate(activeProjectId);
      }
    }
  }, [loading, authRequired, activeProjectId, projectSessions, activeSessionId]);

  // Restore per-session model override when switching sessions
  useEffect(() => {
    if (!activeSessionId) return;
    if (skipNextModelRestoreRef.current) {
      skipNextModelRestoreRef.current = false;
      return;
    }
    (async () => {
      try {
        const res = await getSessionModel(activeSessionId);
        if (res.provider && res.modelId) {
          setSelectedModel(res.modelId);
          setSelectedProvider(res.provider);
          try {
            localStorage.setItem(
              "pi-kot-model",
              JSON.stringify({ modelId: res.modelId, provider: res.provider }),
            );
          } catch {
            // private mode
          }
        }
      } catch {
        // Session not live or not available — keep current selection
      }
    })();
  }, [activeSessionId]);

  // ── URL hash sync (deep-linkable sessions) ──
  // Write the active project/session into the URL hash so a refresh
  // or bookmark restores the same view.
  useEffect(() => {
    const pid = activeProjectId;
    const sid = activeSessionId;
    let newHash: string;
    if (pid && sid) {
      newHash = `#/project/${pid}/session/${sid}`;
    } else if (pid) {
      newHash = `#/project/${pid}`;
    } else {
      newHash = "#";
    }
    if (window.location.hash !== newHash) {
      history.replaceState(null, "", newHash);
    }
  }, [activeProjectId, activeSessionId]);

  // Respond to back/forward hash navigation
  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash;
      const m = hash.match(/^#\/project\/([^/]+)(?:\/session\/([^/]+))?$/);
      if (!m) return;
      const hashProjectId = m[1];
      const hashSessionId = m[2] ?? undefined;
      const state = useSessionStore.getState();
      if (hashSessionId && hashSessionId !== state.activeSessionId) {
        const exists = Object.values(state.projectSessions).some((list) =>
          list.some((s) => s.sessionId === hashSessionId),
        );
        if (exists) {
          // Ensure we're on the right project first
          if (hashProjectId !== state.activeProjectId) {
            state.setActiveProject(hashProjectId).then(() => {
              state.setActiveSession(hashSessionId);
            });
          } else {
            state.setActiveSession(hashSessionId);
          }
        }
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Listen for 401 unauthorized events from the API client.
  // When the server rejects a stale token (e.g. password changed,
  // server restarted) this clears auth and shows the login form.
  useEffect(() => {
    const unsub = onUnauthorized(() => {
      setPassword("");
      setLoginError(undefined);
      setAuthRequired(true);
    });
    return unsub;
  }, []);

  const handleClearToken = useCallback(() => {
    clearStoredToken();
    setPassword("");
    setLoginError(undefined);
    setAuthRequired(true);
  }, []);

  // Auto-expand worker groups when any worker in any project is live
  useEffect(() => {
    const allSessions = Object.values(projectSessions).flat();
    const toExpand = new Set(expandedWorkerGroups);
    allSessions.filter((s) => s.supervisorId && s.isLive).forEach((s) => toExpand.add(s.supervisorId!));
    setExpandedWorkerGroups(toExpand);
  }, [projectSessions]);

  const handleLogin = async () => {
    try {
      await login(password);
      setLoginError(undefined);
      setAuthRequired(false);
      await loadProjects();
      void fetchAndApplyUiSettings();
    } catch {
      setLoginError("Invalid password");
    }
  };

  const handleModelSelect = useCallback(
    (modelId: string, provider: string) => {
      setSelectedModel(modelId);
      setSelectedProvider(provider);
      setModelError(undefined);
      try {
        localStorage.setItem("pi-kot-model", JSON.stringify({ modelId, provider }));
      } catch {
        // private mode
      }
    },
    [],
  );

  const handleModelError = useCallback((error: string) => {
    setModelError(error);
  }, []);

  const toggleProject = (projectId: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  };

  if (loading) {
    return (
      <div className="centered">
        <div style={{ width: "100%", maxWidth: 400, display: "flex", flexDirection: "column", gap: 24 }}>
          <LoadingSkeleton variant="card" count={2} />
          <LoadingSkeleton variant="list" count={4} />
        </div>
      </div>
    );
  }

  if (authRequired) {
    return (
      <div className="centered">
        <form
          onSubmit={(e) => { e.preventDefault(); handleLogin(); }}
          className="login-form"
        >
          <h2 className="login-title">pi-kot</h2>
          <input
            type="password"
            value={password}
            onChange={(e) => { setPassword(e.target.value); setLoginError(undefined); }}
            placeholder="Enter password"
            autoFocus
            autoComplete="new-password"
            className={`login-input${loginError ? " login-input-error" : ""}`}
          />
          {loginError && <div className="login-error">{loginError}</div>}
          <button type="submit" className="login-btn">Login</button>
          <button
            type="button"
            onClick={handleClearToken}
            className="login-btn"
            style={{
              background: "none",
              border: "1px solid var(--border-color, #444)",
              color: "var(--text-dim, #888)",
              fontSize: "11px",
              marginTop: "4px",
            }}
          >
            Clear stored token
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="app-layout">
      {/* Mobile backdrop — stays mounted on mobile so drag fades opacity 1:1 */}
      <div
        ref={backdropElRef}
        className={`sidebar-backdrop${!sidebarCollapsed ? " is-open" : ""}`}
        onClick={() => setSidebarCollapsed(true)}
        aria-hidden="true"
      />
      {/* Sidebar — collapsible */}
      <div ref={sidebarElRef} className={`sidebar${sidebarCollapsed ? " collapsed" : ""}`}>
        {/* Top bar: New session + New Chat + connection indicator + collapse */}
        <div className="sidebar-header">
          <button
            type="button"
            className="sidebar-new-session-btn"
            onClick={() => {
              if (scopedProjectId === CHATS_PROJECT_ID) {
                openDraft("chat", CHATS_PROJECT_ID);
                return;
              }
              const target =
                scopedProjectId ??
                (activeProjectId && activeProjectId !== CHATS_PROJECT_ID
                  ? activeProjectId
                  : projects[0]?.id);
              if (target) {
                openDraft("agent", target);
              } else {
                setShowAddProjectDialog(true);
              }
            }}
            title="New agent session"
          >
            <SquarePen size={14} strokeWidth={1.85} />
            <span>{t("sidebar.newSession")}</span>
          </button>

          <div className="sidebar-header-right">
            <span
              className="sidebar-conn-dot"
              title={
                connectionState === "connected"
                  ? "Connected"
                  : connectionState === "connecting"
                    ? "Connecting…"
                    : connectionState === "error"
                      ? "Connection error"
                      : "Disconnected"
              }
              style={{
                background:
                  connectionState === "connected"
                    ? "var(--git-add-color, #16a34a)"
                    : connectionState === "connecting"
                      ? "var(--git-mod-color, #d97706)"
                      : connectionState === "error"
                        ? "var(--git-del-color, #dc2626)"
                        : "var(--text-dim)",
                animation: connectionState === "connecting"
                  ? "connection-pulse 1.2s ease-in-out infinite"
                  : "none",
              }}
            />
            {!isMobile && (
              <button
                type="button"
                onClick={toggleSidebar}
                className="sidebar-utility-btn"
                title="Hide sidebar"
                aria-label="Hide sidebar"
              >
                <PanelLeftClose size={15} strokeWidth={1.75} />
              </button>
            )}
          </div>
        </div>

        {/* Band 1: Utility bar + All sessions + flat project list */}
        <div className="sidebar-projects-band">
          <div className="sidebar-utility-bar">
            <div className="sidebar-utility-group">
              <button
                type="button"
                className="sidebar-utility-btn"
                onClick={() => setShowAddProjectDialog(true)}
                title="Add or open folder (⌘O)"
                aria-label="Add or open folder"
              >
                <FolderPlus size={14} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                className={`sidebar-utility-btn${showArchived !== undefined ? " is-active" : ""}`}
                onClick={() => {
                  const target = archiveTargetProjectId;
                  if (!target) return;
                  if (showArchived !== undefined) {
                    setShowArchived(undefined);
                  } else {
                    void useSessionStore.getState().loadArchivedSessions(target);
                    setShowArchived(target);
                  }
                }}
                title="Archived sessions (30d auto-delete)"
                aria-label="Archived sessions"
              >
                <Archive size={14} strokeWidth={1.75} />
              </button>
            </div>
            <button
              type="button"
              className={`sidebar-utility-btn${sidebarSearchOpen ? " is-active" : ""}`}
              onClick={() => {
                setSidebarSearchOpen((open) => {
                  const next = !open;
                  if (next) setTimeout(() => projectFilterInputRef.current?.focus(), 0);
                  else setProjectFilter("");
                  return next;
                });
              }}
              title="Search sessions & folders (/)"
              aria-label="Search sessions and folders"
            >
              <Search size={14} strokeWidth={1.75} />
            </button>
          </div>

          <button
            type="button"
            className={`sidebar-scope-pill${scopedProjectId === undefined && showArchived === undefined ? " is-active" : ""}`}
            onClick={() => {
              setShowArchived(undefined);
              setSidebarScope("all");
            }}
          >
            <History size={14} strokeWidth={1.8} />
            <span>All sessions</span>
          </button>

          <div
            className={`sidebar-scope-pill${scopedProjectId === CHATS_PROJECT_ID && showArchived === undefined ? " is-active" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => {
              setShowArchived(undefined);
              if (scopedProjectId === CHATS_PROJECT_ID) {
                setSidebarScope("all");
              } else {
                setSidebarScope(CHATS_PROJECT_ID);
                void loadProjectSessions(CHATS_PROJECT_ID);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setShowArchived(undefined);
                if (scopedProjectId === CHATS_PROJECT_ID) {
                  setSidebarScope("all");
                } else {
                  setSidebarScope(CHATS_PROJECT_ID);
                  void loadProjectSessions(CHATS_PROJECT_ID);
                }
              }
            }}
            title="Lightweight Chat sessions (no coding tools, optional Web toggle)"
            style={{ cursor: "pointer" }}
          >
            <MessageCircle size={14} strokeWidth={1.8} />
            <span>Chats</span>
            <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className="project-action-btn"
                title="New Chat"
                aria-label="New Chat"
                onClick={(e) => {
                  e.stopPropagation();
                  setSidebarScope(CHATS_PROJECT_ID);
                  openDraft("chat", CHATS_PROJECT_ID);
                }}
              >
                <Plus size={14} />
              </button>
              {(projectSessions[CHATS_PROJECT_ID]?.length ?? 0) > 0 &&
                (Object.values(runningSessions).some((r) => r.projectId === CHATS_PROJECT_ID) ||
                (isStreaming &&
                  (projectSessions[CHATS_PROJECT_ID] ?? []).some((s) => s.sessionId === activeSessionId)) ? (
                  <ThinkingIndicator className="session-working-wave" style={{ marginRight: 6 }} />
                ) : (
                  <span className="sidebar-project-count" style={{ minWidth: 20, textAlign: "right", marginRight: 6 }}>
                    {projectSessions[CHATS_PROJECT_ID]!.length}
                  </span>
                ))}
            </span>
          </div>

          <div className="sidebar-project-rows">
            {projects.map((project: Project) => {
              const isSelectedScope = scopedProjectId === project.id && showArchived === undefined;
              const pSessions = projectSessions[project.id] ?? [];
              const isDragging = draggingProjectId === project.id;
              const isDragOver = dragOverProjectId === project.id;
              const isDuplicate = (duplicateNameCounts.get(project.name.trim().toLowerCase()) ?? 0) > 1;
              const parentHint = isDuplicate ? getParentFolderHint(project.path) : "";
              const isMenuOpen = activeMenuProjectId === project.id;
              const isProjectStreaming =
                Object.values(runningSessions).some((r) => r.projectId === project.id) ||
                (isStreaming && pSessions.some((s) => s.sessionId === activeSessionId));
              const color = projectColor(project.id);
              const initial = project.name.trim().charAt(0).toUpperCase() || "?";

              return (
                <div
                  key={project.id}
                  className={`sidebar-project-row${isSelectedScope ? " is-active" : ""}${isDragOver ? " drag-over" : ""}${isMenuOpen ? " menu-open" : ""}`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", project.id);
                    setDraggingProjectId(project.id);
                  }}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    if (draggingProjectId !== undefined && draggingProjectId !== project.id) {
                      setDragOverProjectId(project.id);
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                  }}
                  onDragEnd={resetDragState}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleProjectDrop(project.id);
                  }}
                  onClick={() => {
                    setShowArchived(undefined);
                    if (scopedProjectId === project.id) {
                      setSidebarScope("all");
                      return;
                    }
                    if (project.remote && project.remoteDisconnected) {
                      setReconnectError(undefined);
                      setReconnectPrompt({ projectId: project.id, action: "project" });
                      return;
                    }
                    setSidebarScope(project.id);
                    if (project.id !== activeProjectId) {
                      void loadProjectSessions(project.id);
                    }
                  }}
                  title={
                    project.remote
                      ? `${project.name} (ssh://${project.remote.user ? `${project.remote.user}@` : ""}${project.remote.host}${project.remote.port && project.remote.port !== 22 ? `:${project.remote.port}` : ""}${project.remote.remotePath})`
                      : project.path
                        ? `${project.name} (${project.path})`
                        : project.name
                  }
                  role="button"
                  tabIndex={0}
                  style={{ opacity: isDragging ? 0.55 : 1 }}
                >
                  <span
                    className="project-monogram"
                    style={{
                      color,
                      background: `color-mix(in srgb, ${color} 15%, transparent)`,
                    }}
                    aria-hidden="true"
                  >
                    {initial}
                  </span>

                  <div className="project-name-wrapper">
                    <span className="sidebar-project-name">{project.name}</span>
                    {project.remote && (
                      <span
                        style={{
                          fontSize: "10px",
                          fontWeight: 600,
                          letterSpacing: "0.02em",
                          padding: "1px 5px",
                          borderRadius: "4px",
                          background: project.remoteDisconnected
                            ? "var(--bg-glass-active, rgba(128,128,128,0.16))"
                            : "var(--accent-subtle)",
                          color: project.remoteDisconnected
                            ? "var(--text-dim)"
                            : "var(--accent-text, var(--accent))",
                          marginLeft: "4px",
                          flexShrink: 0,
                          opacity: project.remoteDisconnected ? 0.85 : 1,
                        }}
                        title={
                          project.remoteDisconnected
                            ? `SSH disconnected (${project.remote.host}) — click to reconnect`
                            : `SSH remote: ${project.remote.host}`
                        }
                      >
                        {project.remoteDisconnected ? "SSH off" : "SSH"}
                      </span>
                    )}
                    {parentHint && (
                      <span className="project-path-tag" title={project.path}>
                        {parentHint}
                      </span>
                    )}
                  </div>

                  <div className="sidebar-project-meta" onClick={(e) => e.stopPropagation()}>
                    <div className="sidebar-project-status">
                      {isProjectStreaming ? (
                        <ThinkingIndicator className="session-working-wave" />
                      ) : pSessions.length > 0 ? (
                        <span className="sidebar-project-count">{pSessions.length}</span>
                      ) : null}
                    </div>

                    <div className="project-actions-group">
                      <button
                        type="button"
                        onClick={() => void moveProject(project.id, "up")}
                        className="project-action-btn mobile-reorder-btn"
                        title="Move up"
                        disabled={projects.indexOf(project) === 0}
                      >
                        <ChevronUp size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void moveProject(project.id, "down")}
                        className="project-action-btn mobile-reorder-btn"
                        title="Move down"
                        disabled={projects.indexOf(project) === projects.length - 1}
                      >
                        <ChevronDown size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          openDraft("agent", project.id);
                        }}
                        className="project-action-btn"
                        title="New session"
                      >
                        <Plus size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setActiveMenuProjectId((curr) => {
                            if (curr === project.id) {
                              setMenuAnchorRect(undefined);
                              return undefined;
                            }
                            setMenuAnchorRect({
                              top: rect.top,
                              bottom: rect.bottom,
                              left: rect.left,
                              right: rect.right,
                            });
                            return project.id;
                          });
                        }}
                        className={`project-action-btn${isMenuOpen ? " active" : ""}`}
                        title="Project options"
                      >
                        <MoreHorizontal size={13} />
                      </button>

                      {isMenuOpen && menuAnchorRect && createPortal(
                        (() => {
                          const menuWidth = 172;
                          const estimatedHeight = project.remote ? 150 : 120;
                          const openAbove =
                            menuAnchorRect.bottom + estimatedHeight > window.innerHeight - 12 &&
                            menuAnchorRect.top > estimatedHeight;
                          const left = Math.max(
                            8,
                            Math.min(menuAnchorRect.right - menuWidth, window.innerWidth - menuWidth - 8),
                          );
                          const top = openAbove
                            ? Math.max(8, menuAnchorRect.top - estimatedHeight - 4)
                            : menuAnchorRect.bottom + 4;
                          return (
                            <div
                              className="project-context-menu"
                              style={{ position: "fixed", top, left, right: "auto", width: menuWidth }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="project-context-menu-item"
                                onClick={() => {
                                  setShowArchived(undefined);
                                  void createAndActivate(project.id);
                                  setActiveMenuProjectId(undefined);
                                  setMenuAnchorRect(undefined);
                                }}
                              >
                                <Plus size={13} />
                                <span>New session</span>
                              </button>
                              {project.path && (
                                <button
                                  type="button"
                                  className="project-context-menu-item"
                                  onClick={() => {
                                    void copyTextToClipboard(project.path!);
                                    setCopiedProjectId(project.id);
                                    setTimeout(() => setCopiedProjectId(undefined), 1500);
                                    setActiveMenuProjectId(undefined);
                                    setMenuAnchorRect(undefined);
                                  }}
                                >
                                  {copiedProjectId === project.id ? <Check size={13} /> : <Copy size={13} />}
                                  <span>{copiedProjectId === project.id ? "Copied path" : "Copy path"}</span>
                                </button>
                              )}
                              {project.remote && (
                                <button
                                  type="button"
                                  className="project-context-menu-item"
                                  onClick={() => {
                                    setActiveMenuProjectId(undefined);
                                    setMenuAnchorRect(undefined);
                                    if (project.remoteDisconnected) {
                                      setReconnectError(undefined);
                                      setReconnectPrompt({ projectId: project.id, action: "menu" });
                                      return;
                                    }
                                    void disconnectRemoteProjectAPI(project.id)
                                      .then(async ({ closedPtys }) => {
                                        await loadProjects();
                                        useExtensionUIStore.getState().pushNotification({
                                          type: "info",
                                          message:
                                            closedPtys > 0
                                              ? `Disconnected SSH (${project.remote!.host}) and closed ${closedPtys} terminal${closedPtys === 1 ? "" : "s"}.`
                                              : `Disconnected SSH (${project.remote!.host}).`,
                                        });
                                      })
                                      .catch((err) => {
                                        useExtensionUIStore.getState().pushNotification({
                                          type: "error",
                                          message: err instanceof Error ? err.message : "Failed to disconnect SSH",
                                        });
                                      });
                                  }}
                                >
                                  <Unplug size={13} />
                                  <span>{project.remoteDisconnected ? "Reconnect SSH" : "Disconnect SSH"}</span>
                                </button>
                              )}
                              {project.name !== "Default" && (
                                <button
                                  type="button"
                                  className="project-context-menu-item danger"
                                  onClick={() => {
                                    setActiveMenuProjectId(undefined);
                                    setMenuAnchorRect(undefined);
                                    setProjectToDelete(project.id);
                                  }}
                                >
                                  <Trash2 size={13} />
                                  <span>Remove from sidebar</span>
                                </button>
                              )}
                            </div>
                          );
                        })(),
                        document.body,
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="sidebar-add-folder-row"
            onClick={() => setShowAddProjectDialog(true)}
          >
            <Plus size={13} strokeWidth={1.9} />
            <span>Add folder</span>
          </button>
        </div>

        {/* Band 2: Open session list OR Archive list */}
        <div className="sidebar-sessions-band">
          {sidebarSearchOpen && showArchived === undefined && (
            <div className="sidebar-inline-search">
              <Search size={12} className="session-search-icon" />
              <input
                ref={projectFilterInputRef}
                type="text"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setProjectFilter("");
                    setSidebarSearchOpen(false);
                    e.currentTarget.blur();
                  }
                }}
                placeholder="Search sessions…"
                className="session-search-input"
                spellCheck={false}
              />
              {projectFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setProjectFilter("");
                    projectFilterInputRef.current?.focus();
                  }}
                  className="project-filter-clear"
                  title="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )}

          {showArchived !== undefined ? (
            <div className="sidebar-archive-view">
              <div className="sidebar-archive-header">
                <span className="sidebar-archive-title">Archive</span>
                <span className="sidebar-archive-hint">30d auto-delete</span>
                <button
                  type="button"
                  className="sidebar-utility-btn"
                  onClick={() => setShowArchived(undefined)}
                  title="Back to sessions"
                  aria-label="Back to sessions"
                >
                  <X size={13} />
                </button>
              </div>
              {(() => {
                const archived = archivedSessions[showArchived];
                if (archived === undefined) {
                  return <div className="archived-status"><LoadingSkeleton variant="list" count={2} /></div>;
                }
                if (archived.length === 0) {
                  return <div className="archived-status">{t("app.noArchived")}</div>;
                }
                return (
                  <div className="session-list archived-list">
                    {archived.map((s: SessionSummary) => {
                      const displayName = s.name ?? `Session ${s.sessionId.slice(0, 8)}`;
                      const isExpiringSoon = typeof s.expiresInDays === "number" && s.expiresInDays <= 3;
                      return (
                        <div key={s.sessionId} className="session-item archived">
                          <span className="session-name" title={displayName}>
                            {displayName}
                          </span>
                          {s.expiresInDays !== undefined && (
                            <span
                              className={`session-expiry-badge${isExpiringSoon ? " expiring-soon" : ""}`}
                              title={`Auto-deletes in ${s.expiresInDays} day${s.expiresInDays === 1 ? "" : "s"} if not restored`}
                            >
                              {s.expiresInDays}d left
                            </span>
                          )}
                          <div className="archived-actions">
                            <button
                              type="button"
                              className="session-restore-btn"
                              title="Restore session to active list"
                              onClick={(e) => {
                                e.stopPropagation();
                                void useSessionStore.getState().unarchiveSession(s.sessionId, showArchived);
                              }}
                            >
                              <RotateCcw size={12} />
                            </button>
                            <button
                              type="button"
                              className="session-permanent-delete-btn"
                              title="Permanently delete session now"
                              onClick={async (e) => {
                                e.stopPropagation();
                                const ok = await confirmDialog({
                                  title: "Delete Session",
                                  message: `Permanently delete "${displayName}" now?`,
                                  detail: "This action cannot be undone. All messages and data will be removed.",
                                  confirmText: "Delete Permanently",
                                  tone: "danger",
                                });
                                if (ok) {
                                  void useSessionStore.getState().deleteArchivedSession(s.sessionId, showArchived);
                                }
                              }}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          ) : (
            <SessionList
              projectId={scopedProjectId ?? activeProjectId ?? projects[0]?.id ?? "default"}
              sessions={displayedSessions}
              activeSessionId={activeSessionId}
              isStreaming={isStreaming}
              runningSessions={runningSessions}
              renamingSessionId={renamingSessionId}
              renameValue={renameValue}
              renameInputRef={renameInputRef}
              expandedWorkerGroups={expandedWorkerGroups}
              showProjectBadge={scopedProjectId === undefined}
              projectLookup={projectLookup}
              externalQuery={projectFilter}
              hideSearch
              hideNewSessionRow
              onSelect={(sessionId, targetProjectId) => {
                const resolvedProjectId = targetProjectId ?? scopedProjectId ?? activeProjectId;
                const targetProject = resolvedProjectId
                  ? projects.find((p) => p.id === resolvedProjectId)
                  : undefined;
                if (targetProject?.remote && targetProject.remoteDisconnected) {
                  setReconnectError(undefined);
                  setReconnectPrompt({
                    projectId: targetProject.id,
                    sessionId,
                    action: "session",
                  });
                  return;
                }
                if (targetProjectId && targetProjectId !== activeProjectId) {
                  try {
                    localStorage.setItem("pi-kot/active-project-id", targetProjectId);
                  } catch {
                    /* private */
                  }
                  useSessionStore.setState({
                    activeProjectId: targetProjectId,
                    sessions: projectSessions[targetProjectId] ?? [],
                  });
                }
                void setActiveSession(sessionId);
                closeSidebarOnMobile();
              }}
              onRenameStart={(sessionId, currentName) => {
                setRenamingSessionId(sessionId);
                setRenameValue(currentName);
                setTimeout(() => renameInputRef.current?.focus(), 50);
              }}
              onRenameChange={setRenameValue}
              onRenameCommit={(sessionId, oldName) => {
                const trimmed = renameValue.trim();
                if (trimmed.length > 0 && trimmed !== oldName) {
                  void useSessionStore.getState().renameSession(sessionId, trimmed);
                }
                setRenamingSessionId(undefined);
              }}
              onRenameCancel={() => setRenamingSessionId(undefined)}
              onToggleWorkerGroup={(sessionId) => {
                setExpandedWorkerGroups((prev) => {
                  const next = new Set(prev);
                  if (next.has(sessionId)) next.delete(sessionId);
                  else next.add(sessionId);
                  return next;
                });
              }}
              onNewSession={() => {
                if (scopedProjectId === CHATS_PROJECT_ID) {
                  openDraft("chat", CHATS_PROJECT_ID);
                } else {
                  openDraft("agent", scopedProjectId);
                }
              }}
            />
          )}
        </div>

        {/* Quiet bottom utility icons */}
        <div className="sidebar-footer">
          <button
            type="button"
            onClick={() => { setSettingsInitialTab(undefined); setShowSettings(true); setSidebarCollapsed(true); }}
            className="sidebar-footer-icon-btn"
            title={t("sidebar.nav.settings")}
            aria-label={t("sidebar.nav.settings")}
          >
            <Settings size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => { setSettingsInitialTab("mcp"); setShowSettings(true); setSidebarCollapsed(true); }}
            className="sidebar-footer-icon-btn"
            title={t("sidebar.nav.mcp")}
            aria-label={t("sidebar.nav.mcp")}
          >
            <Blocks size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => { setSettingsInitialTab("skills"); setShowSettings(true); setSidebarCollapsed(true); }}
            className="sidebar-footer-icon-btn"
            title={t("settings.tabs.skills") || "Skills"}
            aria-label={t("settings.tabs.skills") || "Skills"}
          >
            <Sparkles size={14} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Main chat area */}
      <div className="main-area">
        {/* Sticky header bar */}
        <div className="header">
          <div className="header-left">
            <button
              type="button"
              onClick={toggleSidebar}
              className={`sidebar-toggle${!sidebarCollapsed ? " is-mobile-only" : ""}`}
              title={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
            >
              {sidebarCollapsed ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="18" height="18" x="3" y="3" rx="2" />
                  <path d="M9 3v18" />
                  <path d="m14 9 3 3-3 3" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="18" height="18" x="3" y="3" rx="2" />
                  <path d="M9 3v18" />
                  <path d="m16 15-3-3 3-3" />
                </svg>
              )}
            </button>
            {activeSessionId === undefined && (
              <span className="header-breadcrumb">
                <span className="header-breadcrumb-scope">
                  {effectiveDraftMode === "chat" ? "new chat" : "new session"}
                </span>
                {effectiveDraftMode !== "chat" &&
                  effectiveDraftProjectId &&
                  projects.find((p) => p.id === effectiveDraftProjectId)?.name && (
                    <>
                      <span className="header-breadcrumb-sep">/</span>
                      <span className="header-breadcrumb-title">
                        {projects.find((p) => p.id === effectiveDraftProjectId)!.name.toLowerCase()}
                      </span>
                    </>
                  )}
              </span>
            )}
            {activeSessionId !== undefined && (() => {
              const activeSession = sessions.find(s => s.sessionId === activeSessionId);
              const activeSessionName = activeSession?.name ?? `session ${activeSessionId.slice(0, 8)}`;
              const startHeaderRename = () => {
                setHeaderMenuAnchorRect(undefined);
                setHeaderRenameValue(activeSession?.name ?? "");
                setHeaderRenaming(true);
                window.setTimeout(() => {
                  headerRenameInputRef.current?.focus();
                  headerRenameInputRef.current?.select();
                }, 0);
              };
              const commitHeaderRename = () => {
                const trimmed = headerRenameValue.trim();
                if (trimmed.length > 0 && trimmed !== activeSession?.name) {
                  void useSessionStore.getState().renameSession(activeSessionId, trimmed);
                }
                setHeaderRenaming(false);
              };
              return (
              <>
                <span className="header-breadcrumb">
                  {activeProjectId === CHATS_PROJECT_ID
                    ? <><span className="header-breadcrumb-scope">chat</span><span className="header-breadcrumb-sep">/</span></>
                    : activeProjectId !== undefined && projects.find(p => p.id === activeProjectId)?.name
                      ? <><span className="header-breadcrumb-scope">{projects.find(p => p.id === activeProjectId)!.name.toLowerCase()}</span><span className="header-breadcrumb-sep">/</span></>
                      : null
                  }
                  {headerRenaming ? (
                    <input
                      ref={headerRenameInputRef}
                      type="text"
                      className="header-rename-input"
                      value={headerRenameValue}
                      onChange={(e) => setHeaderRenameValue(e.target.value)}
                      onBlur={commitHeaderRename}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitHeaderRename();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setHeaderRenaming(false);
                        }
                      }}
                      aria-label="Session name"
                    />
                  ) : (
                    <span
                      className="header-session-title"
                      onDoubleClick={() => {
                        if (!isMobile) startHeaderRename();
                      }}
                      title={isMobile ? activeSessionName : `${activeSessionName} (double-click to rename)`}
                    >
                      {activeSessionName}
                    </span>
                  )}
                </span>
                {(Boolean(runningSessions[activeSessionId]) || isStreaming) && (
                  <ThinkingIndicator className="header-working-wave" />
                )}
                {headerMenuAnchorRect && createPortal(
                  <div
                    className="project-context-menu"
                    style={{
                      position: "fixed",
                      top: headerMenuAnchorRect.bottom + 4,
                      left: Math.max(8, Math.min(headerMenuAnchorRect.right - 180, window.innerWidth - 188)),
                      right: "auto",
                      width: 180,
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="project-context-menu-item"
                      onClick={startHeaderRename}
                    >
                      <SquarePen size={13} />
                      <span>Rename</span>
                    </button>
                    <button
                      type="button"
                      className="project-context-menu-item"
                      onClick={() => {
                        void copyTextToClipboard(activeSessionId);
                        setCopiedSessionId(true);
                        window.setTimeout(() => {
                          setCopiedSessionId(false);
                          setHeaderMenuAnchorRect(undefined);
                        }, 550);
                      }}
                    >
                      {copiedSessionId ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedSessionId ? "Copied ID" : "Copy session ID"}</span>
                    </button>
                    <button
                      type="button"
                      className="project-context-menu-item is-danger"
                      onClick={() => {
                        setHeaderMenuAnchorRect(undefined);
                        void useSessionStore.getState().archiveSession(activeSessionId);
                      }}
                    >
                      <Archive size={13} />
                      <span>Archive</span>
                    </button>
                  </div>,
                  document.body,
                )}
              </>
              );
            })()}
          </div>
          {!isMobile && activeSessionId !== undefined && (
            <div className="header-right-desktop">
              <button
                type="button"
                onClick={() => setShowTreePanel(true)}
                title="Session tree (branching history)"
                aria-label="Session tree"
                className="header-btn"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path d="M18 9a9 9 0 0 1-9 9" />
                </svg>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setHeaderMenuAnchorRect((prev) =>
                    prev
                      ? undefined
                      : { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
                  );
                }}
                title="Session actions"
                aria-label="Session actions"
                aria-expanded={Boolean(headerMenuAnchorRect)}
                className={`header-btn${headerMenuAnchorRect ? " active" : ""}`}
              >
                <MoreHorizontal size={15} />
              </button>
            </div>
          )}
          <div className="header-right rail-mobile-only">
            <div className="ctx-popover-anchor">
              <ContextPill
                data={contextData}
                active={inspectData !== undefined}
                onInspect={(d) => setInspectData(inspectData !== undefined ? undefined : d)}
              />
              {inspectData !== undefined && (
                <ContextInspectPopover
                  data={inspectData}
                  onClose={() => setInspectData(undefined)}
                  sessionId={activeSessionId}
                />
              )}
            </div>
            {activeProjectId !== CHATS_PROJECT_ID && (
            <button
              type="button"
              onClick={() => toggleExplorerTab("files")}
              title="File explorer"
              className={`header-btn${explorerTab === "files" ? " active" : ""}`}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
              </svg>
            </button>
            )}

            {!isMobile && (
            <button
              type="button"
              onClick={() => { setShowTerminal(true); setSidebarCollapsed(true); }}
              title="Terminal"
              className={`header-btn${showTerminal ? " active" : ""}`}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 17 10 11 4 5" />
                <line x1="12" y1="19" x2="20" y2="19" />
              </svg>
            </button>
            )}

            {!isMobile && (
            <button
              type="button"
              onClick={() => toggleExplorerTab("processes")}
              title={runningProcessesCount > 0 ? `${runningProcessesCount} background process(es) running` : "Background processes"}
              className={`header-btn${explorerTab === "processes" ? " active" : ""}`}
              style={{ position: "relative" }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
              </svg>
              {runningProcessesCount > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: "5px",
                    right: "5px",
                    width: "7px",
                    height: "7px",
                    borderRadius: "50%",
                    background: "#10b981",
                    boxShadow: "0 0 6px #10b981",
                  }}
                />
              )}
            </button>
            )}

            <button
              type="button"
              onClick={() => setShowMobileActions(true)}
              title="More panels & settings"
              aria-label="More panels & settings"
              className="header-btn"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="5" cy="12" r="2" />
                <circle cx="12" cy="12" r="2" />
                <circle cx="19" cy="12" r="2" />
              </svg>
            </button>
          </div>
        </div>

        {/* Model error banner */}
        {modelError !== undefined && (
          <div
            onClick={() => setModelError(undefined)}
            className="error-banner"
            style={{
              position: "absolute",
              top: "calc(var(--header-height, 50px) + 6px)",
              left: "16px",
              right: "16px",
              zIndex: 9,
              cursor: "pointer",
            }}
          >
            {modelError} — click to dismiss
          </div>
        )}

        {/* ── Workspace row: workspace card | outer explorer | right rail ── */}
        <div
          className="workspace-shell"
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "row",
            minHeight: 0,
            overflow: "hidden",
            position: "relative",
          }}
        >
          <div
            className="workspace-column"
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              minWidth: 0,
              minHeight: 0,
              overflow: "hidden",
            }}
          >
          <div
            className={`workspace-card${showTerminal && !isMobile ? " has-terminal" : ""}`}
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              minWidth: 0,
              minHeight: 0,
              overflow: "hidden",
            }}
          >
            {/* ── Flex row: chat | file viewer | file tree ── */}
            <div
              className={`main-content-row${viewerActive ? " viewer-active" : ""}`}
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "row",
                minHeight: 0,
                overflow: "hidden",
                position: "relative",
              }}
            >
          <div
            className="chat-column"
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              minWidth: 0,
              overflow: "hidden",
            }}
          >
            {activeSessionId !== undefined ? (
              <>
                <ErrorBoundary label="ChatView" compact>
                  <ChatView sessionId={activeSessionId} modelName={selectedModel || undefined} providerName={selectedProvider || undefined} />
                </ErrorBoundary>
                <AskUserQuestionPanel sessionId={activeSessionId} />
                <ChatInput
      sessionId={activeSessionId}
      showOrch={showOrch}
      setShowOrch={setShowOrch}
      selectedModel={selectedModel}
      onModelSelect={handleModelSelect}
      onModelError={handleModelError}
    />
              </>
            ) : (
              <DraftComposer
                projects={projects}
                mode={effectiveDraftMode}
                projectId={effectiveDraftProjectId}
                webEnabled={draftWebEnabled}
                selectedModel={selectedModel}
                thinkingLevel={draftThinkingLevel || "off"}
                submitting={draftSubmitting}
                onChangeTarget={(nextMode, nextPid) => {
                  setDraftMode(nextMode);
                  setDraftProjectId(nextPid);
                  if (nextMode !== "chat") setDraftWebEnabled(false);
                }}
                onToggleWeb={setDraftWebEnabled}
                onModelSelect={handleModelSelect}
                onModelError={handleModelError}
                onThinkingChange={handleDraftThinkingChange}
                onAddProject={() => setShowAddProjectDialog(true)}
                onSubmit={handleDraftSubmit}
              />
            )}
          </div>

          {/* File viewer — slides in when a file is opened (CSS handles mobile full-width) */}
          {activeProjectId !== undefined && (
            <FileViewerPanel projectId={activeProjectId} onClose={() => setViewerMinimized(true)} />
          )}

          {/* Artifact viewer — slides in when an artifact is clicked */}
          {activeProjectId !== undefined && (
            <ArtifactViewer />
          )}

          {/* Plan Review panel — slides in when a plan is submitted for review */}
          <PlanReviewPanel />
            </div>
          </div>

            {/* Desktop docked terminal (sits in outer chrome below inset workspace card) */}
            {!isMobile && (
              <ErrorBoundary label="TerminalPanel" compact>
                <TerminalPanel
                  open={showTerminal}
                  onClose={() => setShowTerminal(false)}
                />
              </ErrorBoundary>
            )}
          </div>

          {/* Desktop file tree / git panel (sits in outer chrome beside workspace card) */}
          {activeProjectId !== undefined && !isMobile && (
            <ErrorBoundary label="FileExplorer" compact>
              <FileExplorer
                projectId={activeProjectId}
                open={explorerTab !== undefined}
                onClose={() => setExplorerTab(undefined)}
                initialTab={explorerTab}
                flexLayout
              />
            </ErrorBoundary>
          )}

          {/* Desktop vertical right-edge panel rail (below top header) */}
          {!isMobile && (
            <RightPanelRail
              activeProjectId={activeProjectId}
              activeSessionId={activeSessionId}
              contextData={contextData ?? undefined}
              inspectData={inspectData}
              onToggleInspect={() =>
                setInspectData(inspectData !== undefined ? undefined : (contextData ?? undefined))
              }
              onCloseInspect={() => setInspectData(undefined)}
              explorerTab={explorerTab}
              onToggleExplorerTab={toggleExplorerTab}
              showTerminal={showTerminal}
              onToggleTerminal={() => {
                if (showTerminal) setShowTerminal(false);
                else {
                  setShowTerminal(true);
                  setSidebarCollapsed(true);
                }
              }}
              runningProcessesCount={runningProcessesCount}
              hasArtifacts={hasArtifacts}
              showMCP={showMCP}
              onOpenMCP={() => { setSettingsInitialTab("mcp"); setShowSettings(true); }}
              showSettings={showSettings}
              onOpenSettings={() => { setSettingsInitialTab(undefined); setShowSettings(true); }}
              onSignOut={handleClearToken}
            />
          )}
        </div>
      </div>

      {/* Mobile explorer: use overlay (fixed position) instead of flex layout */}
      {activeProjectId !== undefined && isMobile && (
        <ErrorBoundary label="FileExplorer" compact>
          <FileExplorer
            projectId={activeProjectId}
            open={explorerTab !== undefined}
            onClose={() => setExplorerTab(undefined)}
            initialTab={explorerTab}
            flexLayout={false}
          />
        </ErrorBoundary>
      )}

      {/* Mobile CSS: viewer takes full width on small screens */}
      <style>{`
/* On mobile, viewer fills the whole width when active */
@media (max-width: 600px) {
  .main-content-row.viewer-active .chat-column {
    display: none;
  }
  .main-content-row.viewer-active .file-viewer-wrapper {
    width: 100% !important;
    min-width: 0 !important;
  }
}

/* Hide back button on desktop (side panel doesn't need it) */
@media (min-width: 601px) {
  .viewer-back-btn {
    display: none;
  }
}

/* Collapse the viewer when minimized (tabs exist but hidden) or empty */
.main-content-row:not(.viewer-active) .file-viewer-wrapper {
  width: 0 !important;
  min-width: 0 !important;
}
`}</style>

      {/* Session Tree Panel overlay */}
      {activeSessionId !== undefined && activeProjectId !== undefined && (
        <ErrorBoundary label="SessionTreePanel" compact>
          <SessionTreePanel
            sessionId={activeSessionId}
            projectId={activeProjectId}
            open={showTreePanel}
            onClose={() => setShowTreePanel(false)}
          />
        </ErrorBoundary>
      )}

      {/* Settings Panel overlay */}
      {/* Confirm project delete — matches settings/rewind modal animation */}
      {reconnectPrompt !== undefined && (() => {
        const proj = projects.find((p) => p.id === reconnectPrompt.projectId);
        const openWithoutReconnect = () => {
          const prompt = reconnectPrompt;
          setReconnectPrompt(undefined);
          setReconnectError(undefined);
          if (prompt.action === "project") {
            setSidebarScope(prompt.projectId);
            if (prompt.projectId !== activeProjectId) {
              void loadProjectSessions(prompt.projectId);
            }
          } else if (prompt.action === "session" && prompt.sessionId) {
            if (prompt.projectId !== activeProjectId) {
              try {
                localStorage.setItem("pi-kot/active-project-id", prompt.projectId);
              } catch {
                /* private */
              }
              useSessionStore.setState({
                activeProjectId: prompt.projectId,
                sessions: projectSessions[prompt.projectId] ?? [],
              });
            }
            void setActiveSession(prompt.sessionId);
            closeSidebarOnMobile();
          }
        };
        const confirmReconnect = async () => {
          const prompt = reconnectPrompt;
          setReconnecting(true);
          setReconnectError(undefined);
          try {
            const res = await reconnectRemoteProjectAPI(prompt.projectId);
            if (!res.ok) {
              setReconnectError(res.error ?? "Failed to reconnect SSH");
              return;
            }
            await loadProjects();
            useExtensionUIStore.getState().pushNotification({
              type: "info",
              message: `Reconnected SSH${res.hostname ? ` (${res.hostname})` : proj?.remote ? ` (${proj.remote.host})` : ""}.`,
            });
            setReconnectPrompt(undefined);
            setReconnectError(undefined);
            if (prompt.action === "project") {
              setSidebarScope(prompt.projectId);
              if (prompt.projectId !== activeProjectId) {
                void loadProjectSessions(prompt.projectId);
              }
            } else if (prompt.action === "session" && prompt.sessionId) {
              if (prompt.projectId !== activeProjectId) {
                try {
                  localStorage.setItem("pi-kot/active-project-id", prompt.projectId);
                } catch {
                  /* private */
                }
                useSessionStore.setState({
                  activeProjectId: prompt.projectId,
                  sessions: projectSessions[prompt.projectId] ?? [],
                });
              }
              void setActiveSession(prompt.sessionId);
              closeSidebarOnMobile();
            }
          } catch (err) {
            setReconnectError(err instanceof Error ? err.message : "Failed to reconnect SSH");
          } finally {
            setReconnecting(false);
          }
        };
        return (
          <div className="settings-overlay">
            <div
              className="settings-panel rewind-panel"
              onClick={(e) => e.stopPropagation()}
              style={{ width: 420, maxWidth: "90vw", height: "auto", minHeight: 0 }}
            >
              <header className="settings-header">
                <span style={{ fontSize: 14, fontWeight: 600 }}>Reconnect SSH?</span>
                <button
                  type="button"
                  onClick={() => {
                    if (reconnecting) return;
                    setReconnectPrompt(undefined);
                    setReconnectError(undefined);
                  }}
                  className="settings-close"
                  title="Close"
                  disabled={reconnecting}
                >
                  ✕
                </button>
              </header>
              <div className="settings-body" style={{ padding: "16px" }}>
                <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 14, lineHeight: 1.5 }}>
                  <strong>{proj?.name ?? "Remote workspace"}</strong>
                  {proj?.remote && (
                    <>
                      {" "}(<code>{proj.remote.user ? `${proj.remote.user}@` : ""}{proj.remote.host}:{proj.remote.remotePath}</code>)
                    </>
                  )}{" "}
                  is currently disconnected. Reconnect now to use remote tools and terminal?
                </p>
                {reconnectError && (
                  <div
                    className="add-project-dialog-error"
                    style={{ marginBottom: 14 }}
                  >
                    {reconnectError}
                  </div>
                )}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => {
                      setReconnectPrompt(undefined);
                      setReconnectError(undefined);
                    }}
                    className="settings-tab"
                    style={{ padding: "6px 12px", fontSize: 12 }}
                    disabled={reconnecting}
                  >
                    Cancel
                  </button>
                  {reconnectPrompt.action !== "menu" && (
                    <button
                      type="button"
                      onClick={openWithoutReconnect}
                      className="settings-tab"
                      style={{ padding: "6px 12px", fontSize: 12 }}
                      disabled={reconnecting}
                    >
                      View history only
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void confirmReconnect()}
                    className="settings-tab settings-tab-active"
                    style={{ padding: "6px 14px", fontSize: 12 }}
                    disabled={reconnecting}
                  >
                    {reconnecting ? "Reconnecting…" : "Reconnect"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {projectToDelete !== undefined && (
        <div className="settings-overlay">
          <div
            className="settings-panel rewind-panel"
            onClick={(e) => e.stopPropagation()}
            style={{ width: 420, maxWidth: "90vw", height: "auto", minHeight: 0 }}
          >
            <header className="settings-header">
              <span style={{ fontSize: 14, fontWeight: 600 }}>{t("app.removeProject")}</span>
              <button
                onClick={() => setProjectToDelete(undefined)}
                className="settings-close"
                title="Close"
              >
                ✕
              </button>
            </header>
            <div className="settings-body" style={{ padding: "16px" }}>
              <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 20, lineHeight: 1.5 }}>
                This removes <strong>{projects.find(p => p.id === projectToDelete)?.name ?? projectToDelete}</strong> from the sidebar — all sessions stay safely on disk. You can add it back anytime.
              </p>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button
                  onClick={() => setProjectToDelete(undefined)}
                  className="settings-tab"
                  style={{ padding: "6px 14px", fontSize: 12 }}
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    useSessionStore.getState().deleteProject(projectToDelete);
                    setProjectToDelete(undefined);
                  }}
                  className="settings-tab settings-tab-active"
                  style={{ padding: "6px 14px", fontSize: 12, background: "var(--accent-red, #e06c75)", color: "#fff", border: "none" }}
                >
                  Remove
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showSettings && (
        <ErrorBoundary label="SettingsPanel" compact>
          <SettingsPanel
            initialTab={settingsInitialTab}
            onClose={() => {
              setShowSettings(false);
              setSettingsInitialTab(undefined);
            }}
          />
        </ErrorBoundary>
      )}


      {/* System Prompt popup — anchored to header ✦ button */}
      {showPrompt && activeProjectId !== undefined && (
        <div className="prompt-popup-overlay">
          <div
            className="prompt-popup"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="prompt-popup-header">
              <span className="prompt-popup-title">System Prompt</span>
              <span style={{ color: "var(--text-dim)", fontSize: "13px" }}>·</span>
              <span className="prompt-popup-project">
                {projects.find(p => p.id === activeProjectId)?.name.toLowerCase() ?? activeProjectId}
              </span>
              <button
                className="prompt-popup-close"
                onClick={() => setShowPrompt(false)}
                type="button"
                title="Close"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
            <div className="prompt-popup-body">
              <SystemPromptTab projectId={activeProjectId} />
            </div>
          </div>
        </div>
      )}

      {isMobile && (
        <ErrorBoundary label="TerminalPanel" compact>
          <TerminalPanel
            open={showTerminal}
            onClose={() => setShowTerminal(false)}
          />
        </ErrorBoundary>
      )}

      {isMobile && (
        <MobileActionsSheet
          open={showMobileActions}
          onClose={() => setShowMobileActions(false)}
          hasProject={activeProjectId !== undefined}
          hasSession={activeSessionId !== undefined}
          hasArtifacts={hasArtifacts}
          isChatMode={activeProjectId === CHATS_PROJECT_ID}
          explorerTab={explorerTab}
          terminalOpen={showTerminal}
          runningProcessesCount={runningProcessesCount}
          onOpenGit={() => toggleExplorerTab("git")}
          onOpenArtifacts={() => toggleExplorerTab("artifacts")}
          onOpenTree={() => setShowTreePanel(true)}
          onRenameSession={
            activeSessionId !== undefined
              ? () => {
                  const activeSession = sessions.find((s) => s.sessionId === activeSessionId);
                  setHeaderRenameValue(activeSession?.name ?? "");
                  setHeaderRenaming(true);
                  window.setTimeout(() => {
                    headerRenameInputRef.current?.focus();
                    headerRenameInputRef.current?.select();
                  }, 120);
                }
              : undefined
          }
          onCopySessionId={
            activeSessionId !== undefined
              ? () => {
                  void copyTextToClipboard(activeSessionId);
                }
              : undefined
          }
          onOpenTerminal={() => { setShowTerminal(true); setSidebarCollapsed(true); }}
          onOpenProcesses={() => toggleExplorerTab("processes")}
          onOpenSystemPrompt={() => setShowPrompt(true)}
          onOpenMCP={() => { setSettingsInitialTab("mcp"); setShowSettings(true); }}
          onOpenSettings={() => { setSettingsInitialTab(undefined); setShowSettings(true); }}
          onSignOut={handleClearToken}
        />
      )}

      {/* Extension UI bridge interactions (select/confirm/input from extension commands) */}
      {activeSessionId !== undefined && (
        <ExtensionUIInteractionModal sessionId={activeSessionId} />
      )}

      {/* Extension command notifications (toast from ctx.ui.notify) */}
      <NotificationToast />

      {/* Shared full-screen image lightbox */}
      <ImagePreviewModal />

      {/* Global confirm & alert dialogs */}
      <GlobalConfirmDialog />

      {showAddProjectDialog && (
        <AddProjectDialog
          open={showAddProjectDialog}
          onClose={() => setShowAddProjectDialog(false)}
        />
      )}
    </div>
  );
}
