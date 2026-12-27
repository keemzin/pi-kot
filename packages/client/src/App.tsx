import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { Search, X, Plus, MoreHorizontal, Trash2, Copy, Check, ChevronUp, ChevronDown } from "lucide-react";
import { useSessionStore } from "./stores/session-store";
import { ChatView } from "./components/ChatView";
import { ChatInput } from "./components/ChatInput";
import { AskUserQuestionPanel } from "./components/AskUserQuestionPanel";

import { ContextInspectPopover, useContextData, ContextPill } from "./components/ContextBar";
import { MCPPanel } from "./components/MCPPanel";
import { SessionTreePanel } from "./components/SessionTreePanel";
import { SettingsPanel } from "./components/SettingsPanel";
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
import { confirmDialog } from "./stores/dialog-store";
import { SessionList } from "./components/SessionList";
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

import type { SessionContextResponse } from "./lib/api-client/types";
import {
  fetchAuthStatus,
  login,
  onUnauthorized,
  clearStoredToken,
  type SessionSummary,
  type Project,
  fetchProviders,
  type ProviderGroup,
  getSessionModel,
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
  const loadProjects = useSessionStore((s) => s.loadProjects);
  const setActiveProject = useSessionStore((s) => s.setActiveProject);
  const createAndActivate = useSessionStore((s) => s.createAndActivate);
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
  const [inspectData, setInspectData] = useState<SessionContextResponse | undefined>(undefined);
  const [expandedWorkerGroups, setExpandedWorkerGroups] = useState<Set<string>>(new Set());
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // Project search & filter omnibar
  const [projectFilter, setProjectFilter] = useState("");
  const projectFilterInputRef = useRef<HTMLInputElement | null>(null);
  const [activeMenuProjectId, setActiveMenuProjectId] = useState<string | undefined>(undefined);
  const [copiedProjectId, setCopiedProjectId] = useState<string | undefined>(undefined);

  // Close project options menu on outside click or Escape
  useEffect(() => {
    if (!activeMenuProjectId) return;
    const handleClick = () => setActiveMenuProjectId(undefined);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setActiveMenuProjectId(undefined);
    };
    document.addEventListener("click", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("click", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [activeMenuProjectId]);

  // Pressing "/" focuses project search filter when not in an input
  useEffect(() => {
    const onSlashKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
        if (tag !== "input" && tag !== "textarea") {
          e.preventDefault();
          projectFilterInputRef.current?.focus();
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

  useEffect(() => {
    if (projectToDelete === undefined && !showPrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (projectToDelete !== undefined) setProjectToDelete(undefined);
        if (showPrompt) setShowPrompt(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [projectToDelete, showPrompt]);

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

  const {
    sidebarCollapsed, showTreePanel, showSettings, showOrch, showMCP, showTerminal,
    showAddProjectDialog, explorerTab, isMobile,
    toggleSidebar, setSidebarCollapsed, closeSidebarOnMobile,
    setShowTreePanel, setShowSettings, setShowOrch, setShowMCP, setShowTerminal,
    setShowAddProjectDialog, setExplorerTab, toggleExplorerTab,
    setIsMobile,
  } = useLayoutStore();
  const viewerTabs = useLayoutStore((s) => s.viewerTabs);
  const swipeToOpenSidebar = usePreferencesStore((s) => s.swipeToOpenSidebar);
  const [viewerMinimized, setViewerMinimized] = useState(false);
  const viewerActive = viewerTabs.length > 0 && !viewerMinimized;

  const viewerActivePath = useLayoutStore((s) => s.viewerActivePath);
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
    onSwipeLeft: () => setSidebarCollapsed(true),
    onSwipeRight: () => setSidebarCollapsed(false),
    threshold: 60,
    enabled: swipeToOpenSidebar,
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
      {/* Mobile backdrop — tapping outside sidebar closes it */}
      {!sidebarCollapsed && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarCollapsed(true)}
          aria-hidden="true"
        />
      )}
      {/* Sidebar — collapsible */}
      <div className={`sidebar${sidebarCollapsed ? " collapsed" : ""}`}>
        <div className="sidebar-header">
          <span
            style={{
              fontSize: "14px",
              fontWeight: 700,
              color: "var(--accent-text)",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <span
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
                display: "inline-block",
                width: 8,
                height: 8,
                borderRadius: "50%",
                background:
                  connectionState === "connected"
                    ? "#4caf50"
                    : connectionState === "connecting"
                      ? "#f0c040"
                      : connectionState === "error"
                        ? "#e06c75"
                        : "#666",
                transition: "all 0.3s",
                animation: connectionState === "connecting"
                  ? "connection-pulse 1.2s ease-in-out infinite"
                  : "none",
              }}
            />
            pi-kot
          </span>
          <button
            onClick={() => setShowAddProjectDialog(true)}
            title="Add or open project (⌘O)"
            className="sidebar-add-project"
            aria-label="Add or open project (⌘O)"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
        </div>

        {/* Project search / filter omnibar */}
        {projects.length > 3 && (
          <div className="project-filter-container">
            <div className="project-filter-box">
              <Search size={13} className="project-filter-icon" />
              <input
                ref={projectFilterInputRef}
                type="text"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setProjectFilter("");
                    e.currentTarget.blur();
                  } else if (e.key === "Enter" && filteredProjects.length > 0) {
                    setActiveProject(filteredProjects[0].id);
                  }
                }}
                placeholder="Filter projects… (/)"
                className="project-filter-input"
                spellCheck={false}
              />
              {projectFilter ? (
                <button
                  type="button"
                  onClick={() => {
                    setProjectFilter("");
                    projectFilterInputRef.current?.focus();
                  }}
                  className="project-filter-clear"
                  title="Clear filter (Esc)"
                >
                  <X size={12} />
                </button>
              ) : (
                <span className="project-filter-kbd">/</span>
              )}
            </div>
          </div>
        )}

        {/* Project list */}
        <div className="project-list">
          {filteredProjects.length === 0 && projectFilter && (
            <div className="project-list-empty">
              <span>No projects match "{projectFilter}"</span>
              <button
                type="button"
                onClick={() => setProjectFilter("")}
                className="project-list-empty-clear"
              >
                Clear filter
              </button>
            </div>
          )}

          {filteredProjects.map((project: Project) => {
            const isActive = project.id === activeProjectId;
            const isExpanded = expandedProjects.has(project.id);
            const pSessions = projectSessions[project.id] ?? [];
            const isDragging = draggingProjectId === project.id;
            const isDragOver = dragOverProjectId === project.id;
            const isDuplicate = (duplicateNameCounts.get(project.name.trim().toLowerCase()) ?? 0) > 1;
            const parentHint = isDuplicate ? getParentFolderHint(project.path) : "";
            const isMenuOpen = activeMenuProjectId === project.id;

            return (
              <div
                key={project.id}
                className={`project-group${isActive ? " active" : ""}`}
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
                style={{ opacity: isDragging ? 0.6 : 1 }}
              >
                {/* Project header */}
                <div
                  className={`project-row${isActive ? " active" : ""}${isDragOver ? " drag-over" : ""}`}
                  title={project.path ? `${project.name} (${project.path})` : project.name}
                  onClick={() => {
                    if (isActive) {
                      toggleProject(project.id);
                    } else {
                      setActiveProject(project.id);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                >
                  {/* Drag handle */}
                  <span
                    className="project-drag-handle"
                    title="Drag to reorder projects"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      cursor: "grab",
                      color: "var(--text-ghost)",
                      marginRight: "2px",
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="9" cy="5" r="1"/>
                      <circle cx="15" cy="5" r="1"/>
                      <circle cx="9" cy="12" r="1"/>
                      <circle cx="15" cy="12" r="1"/>
                      <circle cx="9" cy="19" r="1"/>
                      <circle cx="15" cy="19" r="1"/>
                    </svg>
                  </span>

                  {/* Folder icon (default) / arrow (on hover) */}
                  <span className="project-icon">
                    <svg
                      className="project-icon-folder"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ color: projectColor(project.id) }}
                    >
                      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                    </svg>
                    <svg
                      className="project-icon-arrow"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M9 18l6-6-6-6" />
                    </svg>
                  </span>

                  {/* Project name with duplicate disambiguation */}
                  <div className="project-name-wrapper">
                    <span className="project-name">{project.name.toLowerCase()}</span>
                    {parentHint && (
                      <span className="project-path-tag" title={project.path}>
                        {parentHint}
                      </span>
                    )}
                  </div>

                  {/* Session count badge — visible when collapsed */}
                  {!isExpanded && pSessions.length > 0 && !isMenuOpen && (
                    <span className="project-session-count">{pSessions.length}</span>
                  )}

                  {/* Clean project actions group */}
                  <div className="project-actions-group" onClick={(e) => e.stopPropagation()}>
                    {/* Mobile reorder buttons */}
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

                    {/* New session button */}
                    <button
                      type="button"
                      onClick={() => createAndActivate(project.id)}
                      className="project-action-btn"
                      title="New session"
                    >
                      <Plus size={14} />
                    </button>

                    {/* Options / Kebab button (···) */}
                    <button
                      type="button"
                      onClick={() => setActiveMenuProjectId((curr) => curr === project.id ? undefined : project.id)}
                      className={`project-action-btn${isMenuOpen ? " active" : ""}`}
                      title="Project options"
                    >
                      <MoreHorizontal size={14} />
                    </button>

                    {/* Dropdown context menu */}
                    {isMenuOpen && (
                      <div className="project-context-menu" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="project-context-menu-item"
                          onClick={() => {
                            createAndActivate(project.id);
                            setActiveMenuProjectId(undefined);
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
                              void navigator.clipboard.writeText(project.path!);
                              setCopiedProjectId(project.id);
                              setTimeout(() => setCopiedProjectId(undefined), 1500);
                              setActiveMenuProjectId(undefined);
                            }}
                          >
                            {copiedProjectId === project.id ? <Check size={13} /> : <Copy size={13} />}
                            <span>{copiedProjectId === project.id ? "Copied path" : "Copy path"}</span>
                          </button>
                        )}
                        {project.name !== "Default" && (
                          <button
                            type="button"
                            className="project-context-menu-item danger"
                            onClick={() => {
                              setActiveMenuProjectId(undefined);
                              setProjectToDelete(project.id);
                            }}
                          >
                            <Trash2 size={13} />
                            <span>Remove from sidebar</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Session list inside project */}
                {isExpanded && (
                  <SessionList
                    projectId={project.id}
                    sessions={pSessions}
                    activeSessionId={activeSessionId}
                    isStreaming={isStreaming}
                    renamingSessionId={renamingSessionId}
                    renameValue={renameValue}
                    renameInputRef={renameInputRef}
                    expandedWorkerGroups={expandedWorkerGroups}
                    onSelect={(sessionId) => {
                      setActiveSession(sessionId);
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
                        useSessionStore.getState().renameSession(sessionId, trimmed);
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
                      createAndActivate(project.id);
                      closeSidebarOnMobile();
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Archived sessions section */}
        {activeProjectId !== undefined && (
          <>
            <div
              className="archived-toggle"
              title="Archived sessions are automatically deleted after 30 days if not restored"
              onClick={() => {
                const next = showArchived === activeProjectId ? undefined : activeProjectId;
                if (next !== undefined) {
                  useSessionStore.getState().loadArchivedSessions(activeProjectId);
                }
                setShowArchived(next);
              }}
            >
              <span className="project-chevron">{showArchived === activeProjectId ? "▾" : "▸"}</span>
              <span className="project-name" style={{ fontSize: "12px" }}>
                Archive
              </span>
              <span style={{ fontSize: "9px", marginLeft: "auto", opacity: 0.6, textTransform: "none", letterSpacing: "normal" }}>
                30d auto-delete
              </span>
            </div>
            {showArchived === activeProjectId && (() => {
              const archived = useSessionStore.getState().archivedSessions[activeProjectId];
              if (archived === undefined) return <div className="archived-status"><LoadingSkeleton variant="list" count={2} /></div>;
              return (
                <div className="sidebar-section-content" style={{ marginTop: 4 }}>
                  {archived.length === 0 ? (
                    <div className="archived-status">{t("app.noArchived")}</div>
                  ) : (
                    <div className="session-list project-sublist archived-list">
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
                                className="session-restore-btn"
                                title="Restore session to active list"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  useSessionStore.getState().unarchiveSession(s.sessionId, activeProjectId);
                                }}
                              >
                                ↻
                              </button>
                              <button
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
                                    useSessionStore.getState().deleteArchivedSession(s.sessionId, activeProjectId);
                                  }
                                }}
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </>
        )}

        {/* Sidebar Footer */}
        <div className="sidebar-footer">
          <div className="sidebar-nav-items">
            <button
              type="button"
              onClick={() => { setShowMCP(true); setSidebarCollapsed(true); }}
              className="sidebar-nav-btn"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="sidebar-nav-icon">
                <path d="M12 2L2 7l10 5 10-5-10-5z" />
                <path d="M2 17l10 5 10-5" />
                <path d="M2 12l10 5 10-5" />
              </svg>
              <span>{t("sidebar.nav.mcp")}</span>
            </button>
            <button
              type="button"
              onClick={() => { setShowSettings(true); setSidebarCollapsed(true); }}
              className="sidebar-nav-btn"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="sidebar-nav-icon">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              <span>{t("sidebar.nav.settings")}</span>
            </button>
            <button
              type="button"
              onClick={() => { handleClearToken(); setSidebarCollapsed(true); }}
              className="sidebar-nav-btn sidebar-nav-btn-muted"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="sidebar-nav-icon">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
              <span>{t("sidebar.nav.signOut")}</span>
            </button>
          </div>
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
              className="sidebar-toggle"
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
            {activeSessionId !== undefined && (
              <>
                <span
                  style={{
                    fontSize: "13px",
                    fontWeight: 500,
                    color: "var(--text-secondary)",
                    marginLeft: "8px",
                  }}
                >
                  {activeProjectId !== undefined && projects.find(p => p.id === activeProjectId)?.name
                    ? <><span style={{ color: "var(--text-dim)" }}>{projects.find(p => p.id === activeProjectId)!.name.toLowerCase()}</span><span style={{ color: "var(--text-ghost)", margin: "0 4px" }}>/</span></>
                    : null
                  }
                  {sessions.find(s => s.sessionId === activeSessionId)?.name ?? `session ${activeSessionId.slice(0, 8)}`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowTreePanel(true)}
                  title="Session tree (branching history)"
                  className="header-btn"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="6" y1="3" x2="6" y2="15" />
                    <circle cx="18" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path d="M18 9a9 9 0 0 1-9 9" />
                  </svg>
                </button>
                {activeProjectId !== undefined && (
                  <button
                    type="button"
                    onClick={() => setShowPrompt((v) => !v)}
                    title="System prompt for this project"
                    className={`header-btn${showPrompt ? " active" : ""}`}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z" />
                    </svg>
                  </button>
                )}
              </>
            )}
          </div>
          <div className="header-right">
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

            <button
              type="button"
              onClick={() => toggleExplorerTab("processes")}
              title={runningProcessesCount > 0 ? `${runningProcessesCount} background process(es) running` : "Background processes"}
              className={`header-btn${explorerTab === "processes" ? " active" : ""}`}
              style={{ position: "relative" }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 17 10 11 4 5" />
                <line x1="12" y1="19" x2="20" y2="19" />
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
            <div className="header-overflow desktop-only">
              <button
                type="button"
                onClick={() => setShowMCP(true)}
                title={t("sidebar.nav.mcp")}
                className={`header-btn${showMCP ? " active" : ""}`}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2L2 7l10 5 10-5-10-5z" />
                  <path d="M2 17l10 5 10-5" />
                  <path d="M2 12l10 5 10-5" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                title={t("sidebar.nav.settings")}
                className={`header-btn${showSettings ? " active" : ""}`}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </button>
              <button
                type="button"
                onClick={handleClearToken}
                title={t("sidebar.nav.signOut")}
                className="header-btn"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16 17 21 12 16 7" />
                  <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* Model error banner */}
        {modelError !== undefined && (
          <div
            onClick={() => setModelError(undefined)}
            className="error-banner"
            style={{
              position: "absolute",
              top: "52px",
              left: "16px",
              right: "16px",
              zIndex: 9,
              cursor: "pointer",
            }}
          >
            {modelError} — click to dismiss
          </div>
        )}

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
              <div className="centered" style={{ height: "100%" }}>
                <div className="welcome-message" style={{ margin: "auto" }}>
                  <div className="welcome-icon">⌨️</div>
                  <div className="welcome-text">{t("app.selectSession")}</div>
                  <div className="welcome-hint">{t("app.startChatting")}</div>
                </div>
              </div>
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

          {/* File tree / git panel — slides in */}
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
          <SettingsPanel onClose={() => setShowSettings(false)} />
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

      <ErrorBoundary label="TerminalPanel" compact>
        <TerminalPanel
          open={showTerminal}
          onClose={() => setShowTerminal(false)}
        />
      </ErrorBoundary>

      {showMCP && (
        <ErrorBoundary label="MCPPanel" compact>
          <MCPPanel onClose={() => setShowMCP(false)} />
        </ErrorBoundary>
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
