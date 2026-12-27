import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, GitBranch, FolderGit2 } from "lucide-react";
import { getStoredToken } from "../lib/api-client";
import {
  mergeGitDiffStats,
  parseGitDiffStats,
  type FileDiffStat,
} from "../lib/git-diff-stats";
import { useLayoutStore } from "../stores/layout-store";
import { useSessionStore } from "../stores/session-store";
import { getFileTypeIcon } from "./FileIcon";
import { ToolPath } from "./ToolPath";

interface GitFileEntry {
  path: string;
  staged: boolean;
  unstaged: boolean;
  kind: string;
  code: string;
}

interface GitStatusData {
  isGitRepo: boolean;
  branch?: string;
  files: GitFileEntry[];
}

interface GitBranchEntry {
  name: string;
  current: boolean;
  remote: boolean;
}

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
    hash = (hash << 5) - hash + id.charCodeAt(i);
    hash |= 0;
  }
  return PROJECT_COLORS[Math.abs(hash) % PROJECT_COLORS.length]!;
}

async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (token !== undefined) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return fetch(input, { ...init, headers });
}

type OpenMenu = "project" | "branch" | "changes" | undefined;

interface ComposerStatusBarProps {
  sessionId: string;
}

/**
 * Compact status strip rendered directly above the composer input box.
 * - On new/empty sessions: left shows a project/folder switcher; right shows git branch.
 * - On active sessions: left shows git branch; right shows repo-wide pending changes
 *   with a popover listing every changed file and +/- line counts.
 */
export function ComposerStatusBar({ sessionId }: ComposerStatusBarProps) {
  const projects = useSessionStore((s) => s.projects);
  const sessions = useSessionStore((s) => s.sessions);
  const activeProjectId = useSessionStore((s) => s.activeProjectId);
  const messagesLength = useSessionStore((s) => s.messages.length);
  const isStreaming = useSessionStore((s) => s.isStreaming);
  const setActiveProject = useSessionStore((s) => s.setActiveProject);
  const createAndActivate = useSessionStore((s) => s.createAndActivate);

  const fileChangeTick = useLayoutStore((s) => s.fileChangeTick);
  const openDiffViewer = useLayoutStore((s) => s.openDiffViewer);
  const setExplorerTab = useLayoutStore((s) => s.setExplorerTab);

  const sessionProjectId = useMemo(() => {
    const match = sessions.find((s) => s.sessionId === sessionId);
    return match?.projectId ?? activeProjectId;
  }, [sessions, sessionId, activeProjectId]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === sessionProjectId),
    [projects, sessionProjectId],
  );

  const isNewSession = messagesLength === 0 && !isStreaming;

  const [gitStatus, setGitStatus] = useState<GitStatusData | undefined>(undefined);
  const [diffStats, setDiffStats] = useState<Record<string, FileDiffStat>>({});
  const [branches, setBranches] = useState<GitBranchEntry[]>([]);
  const [branchBusy, setBranchBusy] = useState<string | undefined>(undefined);
  const [switchingProject, setSwitchingProject] = useState(false);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(undefined);

  const rootRef = useRef<HTMLDivElement>(null);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (openMenu === undefined) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(undefined);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(undefined);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  // Reset menus on session/project change
  useEffect(() => {
    setOpenMenu(undefined);
  }, [sessionId, sessionProjectId]);

  const fetchGit = useCallback(async (projectId: string) => {
    const qs = new URLSearchParams({ projectId });
    try {
      const res = await authFetch(`/api/v1/git/status?${qs}`);
      if (!res.ok) {
        setGitStatus(undefined);
        setDiffStats({});
        return;
      }
      const data = (await res.json()) as GitStatusData;
      setGitStatus(data);

      if (!data.isGitRepo || data.files.length === 0) {
        setDiffStats({});
        return;
      }

      const [uRes, sRes] = await Promise.all([
        authFetch(`/api/v1/git/diff?${qs}`).then((r) =>
          r.ok ? (r.json() as Promise<{ diff: string }>) : { diff: "" },
        ),
        authFetch(`/api/v1/git/diff/staged?${qs}`).then((r) =>
          r.ok ? (r.json() as Promise<{ diff: string }>) : { diff: "" },
        ),
      ]);
      setDiffStats(
        mergeGitDiffStats(parseGitDiffStats(uRes.diff), parseGitDiffStats(sRes.diff)),
      );
    } catch {
      setGitStatus(undefined);
      setDiffStats({});
    }
  }, []);

  // Fetch on mount / project switch + poll gently every 20s
  useEffect(() => {
    if (!sessionProjectId) {
      setGitStatus(undefined);
      setDiffStats({});
      return;
    }
    void fetchGit(sessionProjectId);
    const id = setInterval(() => void fetchGit(sessionProjectId), 20_000);
    return () => clearInterval(id);
  }, [sessionProjectId, fetchGit]);

  // Refresh after agent file edits
  useEffect(() => {
    if (!sessionProjectId || fileChangeTick === 0) return;
    const t = setTimeout(() => void fetchGit(sessionProjectId), 450);
    return () => clearTimeout(t);
  }, [sessionProjectId, fileChangeTick, fetchGit]);

  // Lazy-load local branches when branch picker opens
  useEffect(() => {
    if (openMenu !== "branch" || !sessionProjectId) return;
    const qs = new URLSearchParams({ projectId: sessionProjectId });
    let cancelled = false;
    authFetch(`/api/v1/git/branches?${qs}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ branches: GitBranchEntry[] }>) : { branches: [] }))
      .then((d) => {
        if (!cancelled) setBranches(d.branches.filter((b) => !b.remote));
      })
      .catch(() => {
        if (!cancelled) setBranches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [openMenu, sessionProjectId]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of gitStatus?.files ?? []) {
      const s = diffStats[f.path];
      if (s) {
        additions += s.additions;
        deletions += s.deletions;
      }
    }
    return { additions, deletions };
  }, [gitStatus, diffStats]);

  const handleCheckout = async (branch: string) => {
    if (!sessionProjectId || branchBusy) return;
    setBranchBusy(branch);
    try {
      const res = await authFetch("/api/v1/git/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: sessionProjectId, branch }),
      });
      if (res.ok) {
        setOpenMenu(undefined);
        await fetchGit(sessionProjectId);
        useLayoutStore.getState().bumpFileTick();
      }
    } finally {
      setBranchBusy(undefined);
    }
  };

  const handleSwitchProject = async (projectId: string) => {
    if (projectId === sessionProjectId) {
      setOpenMenu(undefined);
      return;
    }
    setSwitchingProject(true);
    setOpenMenu(undefined);
    try {
      await setActiveProject(projectId);
      await createAndActivate(projectId);
    } finally {
      setSwitchingProject(false);
    }
  };

  const handleOpenFileDiff = async (file: GitFileEntry) => {
    if (!sessionProjectId) return;
    setOpenMenu(undefined);
    const onlyStaged = !file.unstaged && file.staged;
    const fileName = file.path.split(/[\\/]/).pop() ?? file.path;
    try {
      const qs = new URLSearchParams({ projectId: sessionProjectId, path: file.path });
      if (onlyStaged) qs.set("staged", "1");
      const res = await authFetch(`/api/v1/git/diff/file?${qs}`);
      if (!res.ok) {
        setExplorerTab("git");
        return;
      }
      const data = (await res.json()) as { diff: string };
      openDiffViewer({
        path: file.path,
        name: fileName,
        diff: data.diff,
        staged: onlyStaged,
        originalPath: file.path,
        diffTitle: `${fileName} (${onlyStaged ? "Staged" : "Working Tree"})`,
      });
    } catch {
      setExplorerTab("git");
    }
  };

  const showProjectPicker = isNewSession && projects.length > 0 && activeProject !== undefined;
  const showBranch = gitStatus?.isGitRepo === true && Boolean(gitStatus.branch);
  const changedFiles = gitStatus?.isGitRepo ? gitStatus.files : [];
  const showChanges = !isNewSession && changedFiles.length > 0;

  if (!showProjectPicker && !showBranch && !showChanges) {
    return null;
  }

  const branchNode = showBranch ? (
    <div className="composer-status-anchor">
      <button
        type="button"
        className={`composer-status-btn${openMenu === "branch" ? " is-open" : ""}`}
        aria-expanded={openMenu === "branch"}
        onClick={() => setOpenMenu((m) => (m === "branch" ? undefined : "branch"))}
        title={`Branch: ${gitStatus!.branch}`}
      >
        <GitBranch size={12.5} className="composer-status-icon" aria-hidden="true" />
        <span className="composer-status-label">{gitStatus!.branch}</span>
        <ChevronDown size={11.5} className="composer-status-caret" aria-hidden="true" />
      </button>

      {openMenu === "branch" && (
        <div
          className={`composer-status-popover${isNewSession ? " align-end" : " align-start"}`}
          role="menu"
          aria-label="Switch branch"
        >
          <div className="composer-status-popover-header">
            <span>Branches</span>
            <span className="composer-status-popover-count">{branches.length || ""}</span>
          </div>
          <div className="composer-status-popover-list">
            {branches.length === 0 ? (
              <div className="composer-status-empty">No local branches</div>
            ) : (
              branches.map((b) => (
                <button
                  key={b.name}
                  type="button"
                  className={`composer-status-row${b.current ? " is-active" : ""}`}
                  disabled={branchBusy !== undefined}
                  onClick={() => {
                    if (b.current) setOpenMenu(undefined);
                    else void handleCheckout(b.name);
                  }}
                >
                  <GitBranch size={12} className="composer-status-icon" aria-hidden="true" />
                  <span className="composer-status-row-text">{b.name}</span>
                  {b.current && <Check size={12} className="composer-status-check" />}
                </button>
              ))
            )}
          </div>
          <button
            type="button"
            className="composer-status-popover-footer"
            onClick={() => {
              setOpenMenu(undefined);
              setExplorerTab("git");
            }}
          >
            <FolderGit2 size={12} aria-hidden="true" />
            <span>Open Git panel</span>
          </button>
        </div>
      )}
    </div>
  ) : null;

  return (
    <div ref={rootRef} className="composer-status-bar">
      <div className="composer-status-left">
        {showProjectPicker && activeProject ? (
          <div className="composer-status-anchor">
            <button
              type="button"
              className={`composer-status-btn${openMenu === "project" ? " is-open" : ""}`}
              aria-expanded={openMenu === "project"}
              disabled={switchingProject}
              onClick={() => setOpenMenu((m) => (m === "project" ? undefined : "project"))}
              title={activeProject.path ? `${activeProject.name} (${activeProject.path})` : activeProject.name}
            >
              <span
                className="composer-status-monogram"
                style={{
                  color: projectColor(activeProject.id),
                  background: `color-mix(in srgb, ${projectColor(activeProject.id)} 18%, transparent)`,
                }}
                aria-hidden="true"
              >
                {(activeProject.name.trim()[0] ?? "?").toUpperCase()}
              </span>
              <span className="composer-status-label">{activeProject.name}</span>
              <ChevronDown size={11.5} className="composer-status-caret" aria-hidden="true" />
            </button>

            {openMenu === "project" && (
              <div
                className="composer-status-popover align-start"
                role="menu"
                aria-label="Select project folder"
              >
                <div className="composer-status-popover-header">
                  <span>Project folder</span>
                  <span className="composer-status-popover-count">{projects.length}</span>
                </div>
                <div className="composer-status-popover-list">
                  {projects.map((p) => {
                    const color = projectColor(p.id);
                    const isActive = p.id === sessionProjectId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`composer-status-row${isActive ? " is-active" : ""}`}
                        onClick={() => void handleSwitchProject(p.id)}
                        title={p.path}
                      >
                        <span
                          className="composer-status-monogram"
                          style={{
                            color,
                            background: `color-mix(in srgb, ${color} 18%, transparent)`,
                          }}
                          aria-hidden="true"
                        >
                          {(p.name.trim()[0] ?? "?").toUpperCase()}
                        </span>
                        <span className="composer-status-row-meta">
                          <span className="composer-status-row-text">{p.name}</span>
                          {p.path && <ToolPath value={p.path} className="composer-status-row-sub" />}
                        </span>
                        {isActive && <Check size={12} className="composer-status-check" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          branchNode
        )}
      </div>

      <div className="composer-status-right">
        {showProjectPicker ? (
          branchNode
        ) : showChanges ? (
          <div className="composer-status-anchor">
            <button
              type="button"
              className={`composer-status-btn is-changes${openMenu === "changes" ? " is-open" : ""}`}
              aria-expanded={openMenu === "changes"}
              onClick={() => setOpenMenu((m) => (m === "changes" ? undefined : "changes"))}
              title="View uncommitted repository changes"
            >
              <GitBranch size={12.5} className="composer-status-icon" aria-hidden="true" />
              <span className="composer-status-label">
                {changedFiles.length} {changedFiles.length === 1 ? "change" : "changes"}
              </span>
              {(totals.additions > 0 || totals.deletions > 0) && (
                <span className="composer-status-delta">
                  {totals.additions > 0 && <span className="is-add">+{totals.additions}</span>}
                  {totals.deletions > 0 && <span className="is-del">−{totals.deletions}</span>}
                </span>
              )}
              {openMenu === "changes" ? (
                <ChevronDown size={12} className="composer-status-caret" aria-hidden="true" />
              ) : (
                <ChevronUp size={12} className="composer-status-caret" aria-hidden="true" />
              )}
            </button>

            {openMenu === "changes" && (
              <div
                className="composer-status-popover align-end is-wide"
                role="dialog"
                aria-label="Changed files"
              >
                <div className="composer-status-popover-header">
                  <span>Changed files</span>
                  <span className="composer-status-popover-count">{changedFiles.length}</span>
                </div>
                <div className="composer-status-popover-list">
                  {changedFiles.map((file) => {
                    const st = diffStats[file.path];
                    return (
                      <button
                        key={file.path}
                        type="button"
                        className="composer-status-row"
                        onClick={() => void handleOpenFileDiff(file)}
                        title={`Open diff for ${file.path}`}
                      >
                        {getFileTypeIcon(file.path, 13)}
                        <ToolPath value={file.path} className="composer-status-row-path" />
                        {st && (st.additions > 0 || st.deletions > 0) && (
                          <span className="composer-status-delta is-row">
                            {st.additions > 0 && <span className="is-add">+{st.additions}</span>}
                            {st.deletions > 0 && <span className="is-del">−{st.deletions}</span>}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="composer-status-popover-footer"
                  onClick={() => {
                    setOpenMenu(undefined);
                    setExplorerTab("git");
                  }}
                >
                  <FolderGit2 size={12} aria-hidden="true" />
                  <span>Open Git panel</span>
                </button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
