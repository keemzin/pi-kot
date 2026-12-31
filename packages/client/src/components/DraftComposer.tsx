import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Globe,
  MessageCircle,
  Compass,
  ClipboardList,
  GitCompareArrows,
  GitBranch,
  FolderGit2,
  Bug,
  Lightbulb,
  FileText,
  Sparkles,
  Check,
  Plus,
} from "lucide-react";
import { CHATS_PROJECT_ID, getStoredToken, type Project } from "../lib/api-client";
import { mergeGitDiffStats, parseGitDiffStats, type FileDiffStat } from "../lib/git-diff-stats";
import { useLayoutStore } from "../stores/layout-store";
import { useSessionStore } from "../stores/session-store";
import { getFileTypeIcon } from "./FileIcon";
import { ToolPath } from "./ToolPath";
import { ModelDropdown } from "./ModelDropdown";
import {
  AmbientWallpaper,
  WALLPAPER_OPTIONS,
  loadWallpaperPattern,
  saveWallpaperPattern,
  type WallpaperPattern,
} from "./AmbientWallpaper";

export type DraftMode = "agent" | "chat";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;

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

interface DraftComposerProps {
  projects: Project[];
  mode: DraftMode;
  projectId: string | undefined;
  webEnabled: boolean;
  selectedModel: string;
  thinkingLevel: string;
  submitting?: boolean;
  onChangeTarget: (mode: DraftMode, projectId: string | undefined) => void;
  onToggleWeb: (enabled: boolean) => void;
  onModelSelect: (modelId: string, provider: string) => void;
  onModelError: (error: string) => void;
  onThinkingChange: (level: string) => void;
  onAddProject: () => void;
  onSubmit: (text: string) => void | Promise<void>;
}

const PROJECT_PALETTE = [
  "#2563eb",
  "#7c3aed",
  "#059669",
  "#d97706",
  "#e11d48",
  "#0d9488",
  "#ea580c",
  "#4f46e5",
];

function projectColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return PROJECT_PALETTE[Math.abs(hash) % PROJECT_PALETTE.length];
}

const AGENT_STARTERS = [
  { label: "Explore the codebase", icon: Compass, prompt: "Explore this codebase and summarize its structure, key files, and how to run it." },
  { label: "Plan the work", icon: ClipboardList, prompt: "Help me plan the next changes step by step before editing any code." },
  { label: "Review my changes", icon: GitCompareArrows, prompt: "Review my current uncommitted git changes and highlight any bugs or improvements." },
  { label: "Find bugs", icon: Bug, prompt: "Scan the project for likely bugs, edge cases, or error-handling gaps." },
];

const CHAT_STARTERS = [
  { label: "Summarize", icon: FileText, prompt: "Summarize this clearly in bullet points:\n" },
  { label: "Brainstorm ideas", icon: Lightbulb, prompt: "Help me brainstorm practical ideas for " },
  { label: "Explain simply", icon: Sparkles, prompt: "Explain this in plain, simple terms: " },
];

export function DraftComposer({
  projects,
  mode,
  projectId,
  webEnabled,
  selectedModel,
  thinkingLevel,
  submitting = false,
  onChangeTarget,
  onToggleWeb,
  onModelSelect,
  onModelError,
  onThinkingChange,
  onAddProject,
  onSubmit,
}: DraftComposerProps) {
  const [text, setText] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);
  const [gitMenu, setGitMenu] = useState<"branch" | "changes" | undefined>(undefined);
  const [gitStatus, setGitStatus] = useState<GitStatusData | undefined>(undefined);
  const [diffStats, setDiffStats] = useState<Record<string, FileDiffStat>>({});
  const [branches, setBranches] = useState<GitBranchEntry[]>([]);
  const [branchBusy, setBranchBusy] = useState<string | undefined>(undefined);
  const [wallpaper, setWallpaper] = useState<WallpaperPattern>(loadWallpaperPattern);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const gitBarRef = useRef<HTMLDivElement>(null);
  const thinkingAnchorRef = useRef<HTMLDivElement>(null);

  const openDiffViewer = useLayoutStore((s) => s.openDiffViewer);
  const setExplorerTab = useLayoutStore((s) => s.setExplorerTab);
  const fileChangeTick = useLayoutStore((s) => s.fileChangeTick);

  const handleSelectWallpaper = useCallback((next: WallpaperPattern) => {
    setWallpaper(next);
    saveWallpaperPattern(next);
  }, []);

  const isChat = mode === "chat" || projectId === CHATS_PROJECT_ID;
  const activeProject = !isChat
    ? projects.find((p) => p.id === projectId) ?? projects[0]
    : undefined;
  const gitProjectId =
    !isChat && activeProject && !(activeProject.remote && activeProject.remoteDisconnected)
      ? activeProject.id
      : undefined;
  const canSend = text.trim().length > 0 && !submitting && (isChat || activeProject !== undefined);

  const fetchGit = useCallback(async (pid: string) => {
    const qs = new URLSearchParams({ projectId: pid });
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

  useEffect(() => {
    setGitMenu(undefined);
    if (!gitProjectId) {
      setGitStatus(undefined);
      setDiffStats({});
      return;
    }
    void fetchGit(gitProjectId);
  }, [gitProjectId, fileChangeTick, fetchGit]);

  useEffect(() => {
    if (gitMenu !== "branch" || !gitProjectId) return;
    const qs = new URLSearchParams({ projectId: gitProjectId });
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
  }, [gitMenu, gitProjectId]);

  const gitTotals = useMemo(() => {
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
    if (!gitProjectId || branchBusy) return;
    setBranchBusy(branch);
    try {
      const res = await authFetch("/api/v1/git/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: gitProjectId, branch }),
      });
      if (res.ok) {
        setGitMenu(undefined);
        await fetchGit(gitProjectId);
        useLayoutStore.getState().bumpFileTick();
      }
    } finally {
      setBranchBusy(undefined);
    }
  };

  const ensureDraftProjectActive = async (pid: string) => {
    if (useSessionStore.getState().activeProjectId !== pid) {
      await useSessionStore.getState().setActiveProject(pid);
    }
  };

  const handleOpenGitPanel = async () => {
    setGitMenu(undefined);
    if (gitProjectId) await ensureDraftProjectActive(gitProjectId);
    setExplorerTab("git");
  };

  const handleOpenFileDiff = async (file: GitFileEntry) => {
    if (!gitProjectId) return;
    setGitMenu(undefined);
    const onlyStaged = !file.unstaged && file.staged;
    const fileName = file.path.split(/[\\/]/).pop() ?? file.path;
    await ensureDraftProjectActive(gitProjectId);
    try {
      const qs = new URLSearchParams({ projectId: gitProjectId, path: file.path });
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

  useEffect(() => {
    textareaRef.current?.focus();
  }, [mode, projectId]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  useEffect(() => {
    if (!menuOpen && !thinkingMenuOpen && !gitMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuOpen && pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (thinkingMenuOpen && thinkingAnchorRef.current && !thinkingAnchorRef.current.contains(e.target as Node)) {
        setThinkingMenuOpen(false);
      }
      if (gitMenu && gitBarRef.current && !gitBarRef.current.contains(e.target as Node)) {
        setGitMenu(undefined);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setThinkingMenuOpen(false);
        setGitMenu(undefined);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, thinkingMenuOpen, gitMenu]);

  const handleSend = useCallback(() => {
    const trimmed = text.trim();
    if (!trimmed || submitting) return;
    if (!isChat && !activeProject) return;
    setText("");
    void onSubmit(trimmed);
  }, [text, submitting, isChat, activeProject, onSubmit]);

  const starters = isChat ? CHAT_STARTERS : AGENT_STARTERS;
  const placeholder = isChat
    ? webEnabled
      ? "Search the web or ask anything…"
      : "Ask anything…"
    : activeProject
      ? `Plan, build, or ask about ${activeProject.name}…`
      : "Add a folder or switch to Chat to start…";

  const showBranch = gitProjectId !== undefined && gitStatus?.isGitRepo === true && Boolean(gitStatus.branch);
  const changedFiles = gitProjectId !== undefined && gitStatus?.isGitRepo ? gitStatus.files : [];

  return (
    <div className="draft-stage">
      <AmbientWallpaper pattern={wallpaper} />
      <div className="draft-inner">
        {/* Target selector pill + git branch/changes strip directly above composer */}
        <div className="draft-top-bar" ref={gitBarRef}>
          <div className="draft-top-left">
            <div className="draft-picker-wrap" ref={pickerRef}>
              <button
                type="button"
                className="draft-picker-btn"
                onClick={() => {
                  setGitMenu(undefined);
                  setMenuOpen((o) => !o);
                }}
                aria-haspopup="listbox"
                aria-expanded={menuOpen}
              >
                {isChat ? (
                  <>
                    <span className="draft-picker-chat-icon">
                      <MessageCircle size={13} strokeWidth={1.9} />
                    </span>
                    <span>Chat</span>
                  </>
                ) : activeProject ? (
                  <>
                    <span
                      className="project-monogram is-xs"
                      style={{
                        background: `${projectColor(activeProject.id)}22`,
                        color: projectColor(activeProject.id),
                      }}
                    >
                      {activeProject.name.trim().charAt(0).toUpperCase() || "?"}
                    </span>
                    <span className="draft-picker-name">{activeProject.name}</span>
                    {activeProject.remote && (
                      <span className="draft-picker-ssh">
                        {activeProject.remoteDisconnected ? "SSH off" : "SSH"}
                      </span>
                    )}
                  </>
                ) : (
                  <span>Select workspace</span>
                )}
                <ChevronDown size={13} style={{ opacity: 0.65, flexShrink: 0 }} />
              </button>

              {menuOpen && (
                <div className="draft-picker-menu" role="listbox">
                  <button
                    type="button"
                    className={`draft-picker-item${isChat ? " is-active" : ""}`}
                    onClick={() => {
                      onChangeTarget("chat", CHATS_PROJECT_ID);
                      setMenuOpen(false);
                    }}
                  >
                    <span className="draft-picker-chat-icon">
                      <MessageCircle size={13} strokeWidth={1.9} />
                    </span>
                    <span className="draft-picker-item-label">Chat</span>
                    <span className="draft-picker-item-hint">Lightweight</span>
                    {isChat && <Check size={13} className="draft-picker-check" />}
                  </button>

                  {projects.length > 0 && <div className="draft-picker-divider" />}

                  <div className="draft-picker-list">
                    {projects.map((p) => {
                      const selected = !isChat && activeProject?.id === p.id;
                      const color = projectColor(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className={`draft-picker-item${selected ? " is-active" : ""}`}
                          onClick={() => {
                            onChangeTarget("agent", p.id);
                            setMenuOpen(false);
                          }}
                        >
                          <span
                            className="project-monogram is-xs"
                            style={{ background: `${color}22`, color }}
                          >
                            {p.name.trim().charAt(0).toUpperCase() || "?"}
                          </span>
                          <span className="draft-picker-item-label">{p.name}</span>
                          {p.remote && (
                            <span className="draft-picker-ssh">
                              {p.remoteDisconnected ? "SSH off" : "SSH"}
                            </span>
                          )}
                          {selected && <Check size={13} className="draft-picker-check" />}
                        </button>
                      );
                    })}
                  </div>

                  <div className="draft-picker-divider" />
                  <button
                    type="button"
                    className="draft-picker-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onAddProject();
                    }}
                  >
                    <Plus size={13} style={{ opacity: 0.7 }} />
                    <span className="draft-picker-item-label">Add folder…</span>
                  </button>
                </div>
              )}
            </div>

            {showBranch && (
              <div className="composer-status-anchor">
                <button
                  type="button"
                  className={`composer-status-btn draft-status-pill${gitMenu === "branch" ? " is-open" : ""}`}
                  aria-expanded={gitMenu === "branch"}
                  onClick={() => {
                    setMenuOpen(false);
                    setGitMenu((m) => (m === "branch" ? undefined : "branch"));
                  }}
                  title={`Branch: ${gitStatus!.branch}`}
                >
                  <GitBranch size={12.5} className="composer-status-icon" aria-hidden="true" />
                  <span className="composer-status-label">{gitStatus!.branch}</span>
                  <ChevronDown size={11.5} className="composer-status-caret" aria-hidden="true" />
                </button>

                {gitMenu === "branch" && (
                  <div className="composer-status-popover align-start draft-git-popover" role="menu" aria-label="Switch branch">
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
                              if (b.current) setGitMenu(undefined);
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
                      onClick={() => void handleOpenGitPanel()}
                    >
                      <FolderGit2 size={12} aria-hidden="true" />
                      <span>Open Git panel</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {changedFiles.length > 0 && (
            <div className="composer-status-anchor">
              <button
                type="button"
                className={`composer-status-btn is-changes draft-status-pill${gitMenu === "changes" ? " is-open" : ""}`}
                aria-expanded={gitMenu === "changes"}
                onClick={() => {
                  setMenuOpen(false);
                  setGitMenu((m) => (m === "changes" ? undefined : "changes"));
                }}
                title="View uncommitted repository changes"
              >
                <GitBranch size={12.5} className="composer-status-icon" aria-hidden="true" />
                <span className="composer-status-label">
                  {changedFiles.length} {changedFiles.length === 1 ? "file changed" : "files changed"}
                </span>
                {(gitTotals.additions > 0 || gitTotals.deletions > 0) && (
                  <span className="composer-status-delta">
                    {gitTotals.additions > 0 && <span className="is-add">+{gitTotals.additions}</span>}
                    {gitTotals.deletions > 0 && <span className="is-del">−{gitTotals.deletions}</span>}
                  </span>
                )}
                {gitMenu === "changes" ? (
                  <ChevronDown size={12} className="composer-status-caret" aria-hidden="true" />
                ) : (
                  <ChevronUp size={12} className="composer-status-caret" aria-hidden="true" />
                )}
              </button>

              {gitMenu === "changes" && (
                <div className="composer-status-popover align-end is-wide draft-git-popover" role="dialog" aria-label="Changed files">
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
                    onClick={() => void handleOpenGitPanel()}
                  >
                    <FolderGit2 size={12} aria-hidden="true" />
                    <span>Open Git panel</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Composer card */}
        <div className="draft-composer-card">
          <textarea
            ref={textareaRef}
            className="draft-textarea"
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={placeholder}
            disabled={submitting}
          />
          <div className="draft-toolbar">
            <div className="draft-toolbar-left">
              {isChat && (
                <button
                  type="button"
                  className={`ti-toolbar-btn${webEnabled ? " active" : ""}`}
                  onClick={() => onToggleWeb(!webEnabled)}
                  title={
                    webEnabled
                      ? "Web search ON (will lock on when you send)"
                      : "Web search OFF (click to enable for this chat)"
                  }
                  aria-label="Toggle web search for new chat"
                  aria-pressed={webEnabled}
                >
                  <Globe size={14} />
                </button>
              )}
            </div>
            <div className="draft-toolbar-right">
              <ModelDropdown
                sessionId={undefined}
                selected={selectedModel}
                onSelect={onModelSelect}
                onError={onModelError}
                compact
              />
              <div className="ti-thinking-anchor" ref={thinkingAnchorRef}>
                <button
                  type="button"
                  className={`ti-thinking-btn${thinkingMenuOpen ? " is-open" : ""}`}
                  onClick={() => setThinkingMenuOpen((o) => !o)}
                  aria-haspopup="listbox"
                  aria-expanded={thinkingMenuOpen}
                  title={`Thinking: ${thinkingLevel || "off"} — click to choose level`}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <path d="M12 2a10 10 0 1 0 10 10" />
                    <path d="M12 6v6l4 2" />
                  </svg>
                  <span className="ti-thinking-label">{thinkingLevel || "off"}</span>
                </button>
                {thinkingMenuOpen && (
                  <div className="ti-thinking-popover" role="listbox" aria-label="Thinking level">
                    {THINKING_LEVELS.map((level) => {
                      const active = (thinkingLevel || "off") === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={`ti-thinking-option${active ? " is-active" : ""}`}
                          onClick={() => {
                            onThinkingChange(level);
                            setThinkingMenuOpen(false);
                          }}
                        >
                          <span className="ti-thinking-option-label">{level}</span>
                          {active && <Check size={12} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <button
                type="button"
                className={`draft-send-btn${canSend ? " is-ready" : ""}`}
                onClick={handleSend}
                disabled={!canSend}
                aria-label="Send message"
              >
                <ArrowUp size={15} strokeWidth={2.2} />
              </button>
            </div>
          </div>
        </div>

        {/* Quick starter chips */}
        <div className="draft-starters">
          {starters.map((chip) => {
            const Icon = chip.icon;
            return (
              <button
                key={chip.label}
                type="button"
                className="draft-starter-chip"
                onClick={() => {
                  setText(chip.prompt);
                  window.setTimeout(() => textareaRef.current?.focus(), 0);
                }}
              >
                <Icon size={13} strokeWidth={1.75} />
                <span>{chip.label}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="welcome-wallpaper-picker draft-wallpaper-picker" role="group" aria-label="Welcome background pattern">
        {WALLPAPER_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`welcome-wallpaper-btn${wallpaper === opt.id ? " is-active" : ""}`}
            onClick={() => handleSelectWallpaper(opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
