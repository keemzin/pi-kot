import { useEffect } from "react";
import {
  Activity,
  Copy,
  GitBranch,
  GitFork,
  LogOut,
  Plug,
  Settings,
  Sparkles,
  SquareCode,
  SquarePen,
  Terminal,
  X,
} from "lucide-react";

interface MobileActionsSheetProps {
  open: boolean;
  onClose: () => void;
  hasProject: boolean;
  hasSession: boolean;
  hasArtifacts: boolean;
  isChatMode?: boolean;
  explorerTab: string | undefined;
  terminalOpen: boolean;
  runningProcessesCount: number;
  onOpenGit: () => void;
  onOpenArtifacts: () => void;
  onOpenTree: () => void;
  onRenameSession?: () => void;
  onCopySessionId?: () => void;
  onOpenTerminal: () => void;
  onOpenProcesses: () => void;
  onOpenSystemPrompt: () => void;
  onOpenMCP: () => void;
  onOpenSettings: () => void;
  onSignOut: () => void;
}

/**
 * Bottom sheet for mobile (`<= 768px`) providing one-tap access to the
 * panels that live on the desktop RightPanelRail (Git, Artifacts,
 * System Prompt, MCP, Settings, Sign Out).
 */
export function MobileActionsSheet({
  open,
  onClose,
  hasProject,
  hasSession,
  hasArtifacts,
  isChatMode = false,
  explorerTab,
  terminalOpen,
  runningProcessesCount,
  onOpenGit,
  onOpenArtifacts,
  onOpenTree,
  onRenameSession,
  onCopySessionId,
  onOpenTerminal,
  onOpenProcesses,
  onOpenSystemPrompt,
  onOpenMCP,
  onOpenSettings,
  onSignOut,
}: MobileActionsSheetProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      className="mobile-actions-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="More actions"
    >
      <div
        className="mobile-actions-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mobile-actions-header">
          <span className="mobile-actions-title">Panels &amp; Tools</span>
          <button
            type="button"
            className="mobile-actions-close"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mobile-actions-grid">
          {hasProject && !isChatMode && (
            <button
              type="button"
              className={`mobile-actions-tile${explorerTab === "git" ? " is-active" : ""}`}
              onClick={() => run(onOpenGit)}
            >
              <GitBranch size={17} />
              <span>Git</span>
            </button>
          )}
          {hasProject && (
            <button
              type="button"
              className={`mobile-actions-tile${explorerTab === "artifacts" ? " is-active" : ""}`}
              onClick={() => run(onOpenArtifacts)}
            >
              <span className="mobile-actions-icon-wrap">
                <SquareCode size={17} />
                {hasArtifacts && <span className="mobile-actions-dot" aria-hidden="true" />}
              </span>
              <span>Artifacts</span>
            </button>
          )}
          {hasProject && !isChatMode && (
            <button
              type="button"
              className="mobile-actions-tile"
              onClick={() => run(onOpenSystemPrompt)}
            >
              <Sparkles size={17} />
              <span>Prompt</span>
            </button>
          )}
          {hasSession && (
            <>
              <button
                type="button"
                className="mobile-actions-tile"
                onClick={() => run(onOpenTree)}
              >
                <GitFork size={17} />
                <span>Tree</span>
              </button>
              {onRenameSession && (
                <button
                  type="button"
                  className="mobile-actions-tile"
                  onClick={() => run(onRenameSession)}
                >
                  <SquarePen size={17} />
                  <span>Rename</span>
                </button>
              )}
              {onCopySessionId && (
                <button
                  type="button"
                  className="mobile-actions-tile"
                  onClick={() => run(onCopySessionId)}
                >
                  <Copy size={17} />
                  <span>Copy ID</span>
                </button>
              )}
            </>
          )}
          {!isChatMode && (
            <>
              <button
                type="button"
                className={`mobile-actions-tile${terminalOpen ? " is-active" : ""}`}
                onClick={() => run(onOpenTerminal)}
              >
                <Terminal size={17} />
                <span>Terminal</span>
              </button>
              <button
                type="button"
                className={`mobile-actions-tile${explorerTab === "processes" ? " is-active" : ""}`}
                onClick={() => run(onOpenProcesses)}
              >
                <span className="mobile-actions-icon-wrap">
                  <Activity size={17} />
                  {runningProcessesCount > 0 && <span className="mobile-actions-dot" aria-hidden="true" />}
                </span>
                <span>Processes</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="mobile-actions-tile"
            onClick={() => run(onOpenMCP)}
          >
            <Plug size={17} />
            <span>MCP</span>
          </button>
          <button
            type="button"
            className="mobile-actions-tile"
            onClick={() => run(onOpenSettings)}
          >
            <Settings size={17} />
            <span>Settings</span>
          </button>
          <button
            type="button"
            className="mobile-actions-tile is-subtle"
            onClick={() => run(onSignOut)}
          >
            <LogOut size={17} />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>
  );
}
