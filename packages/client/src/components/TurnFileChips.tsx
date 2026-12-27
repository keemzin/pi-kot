import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  ExternalLink,
  FileCode2,
  FileDiff,
  RefreshCw,
  Rows,
} from "lucide-react";
import { getTurnDiff, type TurnDiffEntry } from "../lib/api-client";
import { fileBasename, type TurnFileSummary } from "../lib/turn-file-chips";
import { DiffBlock } from "./DiffBlock";
import { ToolPath } from "./ToolPath";

function CopyPathButton({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  const onCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(path).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <button
      type="button"
      className={`turn-changes-icon-btn${copied ? " is-copied" : ""}`}
      onClick={onCopy}
      title={copied ? "Copied path" : "Copy path"}
      aria-label="Copy path"
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

function LineDelta({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  if (additions <= 0 && deletions <= 0) return null;
  return (
    <span className="turn-changes-delta">
      {additions > 0 && <span className="is-add">+{additions}</span>}
      {deletions > 0 && <span className="is-del">−{deletions}</span>}
    </span>
  );
}

/**
 * Compact per-turn changes card rendered below the assistant reply.
 * Shows immediate local `+additions / −deletions` counts derived from
 * successful `write`/`edit` tool calls and upgrades to authoritative
 * server `/turn-diff` stats when expanded.
 */
export function TurnFileChips({
  files,
  summaries,
  sessionId,
  startIndex,
  endIndex,
  onOpen,
}: {
  files: string[];
  summaries?: TurnFileSummary[];
  sessionId?: string;
  /** Raw message-array index of the turn's first user message. */
  startIndex?: number;
  /** Raw message-array index one past the turn's last message. */
  endIndex?: number;
  onOpen: (path: string) => void;
}) {
  const [diffOpen, setDiffOpen] = useState(false);
  const [entries, setEntries] = useState<TurnDiffEntry[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [viewType, setViewType] = useState<"unified" | "split">("unified");

  const canDiff = sessionId !== undefined && startIndex !== undefined;
  const resolvedSummaries: TurnFileSummary[] =
    summaries && summaries.length > 0
      ? summaries
      : files.map((path) => ({ path, additions: 0, deletions: 0, isWrite: false }));

  const fileCount = entries.length > 0 ? entries.length : resolvedSummaries.length;
  const isSingleFile = fileCount === 1;
  const singlePath =
    entries.length === 1 ? entries[0]!.file : resolvedSummaries[0]?.path;

  const totalAdds =
    entries.length > 0
      ? entries.reduce((acc, e) => acc + e.additions, 0)
      : resolvedSummaries.reduce((acc, s) => acc + s.additions, 0);
  const totalDels =
    entries.length > 0
      ? entries.reduce((acc, e) => acc + e.deletions, 0)
      : resolvedSummaries.reduce((acc, s) => acc + s.deletions, 0);

  const loadDiff = async (): Promise<void> => {
    if (sessionId === undefined || startIndex === undefined) return;
    setLoading(true);
    setError(undefined);
    try {
      const r = await getTurnDiff(sessionId, startIndex, endIndex);
      setEntries(r.entries);
      // Auto-expand the diff when the turn only touched a single file.
      if (r.entries.length === 1) {
        setExpanded({ [r.entries[0]!.file]: true });
      } else {
        setExpanded({});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const toggleDiff = (): void => {
    const next = !diffOpen;
    setDiffOpen(next);
    if (next && canDiff && entries.length === 0 && error === undefined) {
      void loadDiff();
    } else if (next && entries.length === 1) {
      setExpanded({ [entries[0]!.file]: true });
    }
  };

  const toggleAll = (): void => {
    const allAreOpen = entries.every((e) => expanded[e.file] ?? false);
    const next: Record<string, boolean> = {};
    for (const e of entries) {
      next[e.file] = !allAreOpen;
    }
    setExpanded(next);
  };

  const allExpanded =
    entries.length > 0 && entries.every((e) => expanded[e.file] ?? false);

  const previewNames =
    !isSingleFile && !diffOpen
      ? resolvedSummaries
          .slice(0, 3)
          .map((s) => fileBasename(s.path))
          .join(" · ") +
        (resolvedSummaries.length > 3
          ? ` +${resolvedSummaries.length - 3}`
          : "")
      : undefined;

  return (
    <div
      className={`turn-changes-card${diffOpen ? " is-open" : ""}`}
      aria-label="Files changed this turn"
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={diffOpen}
        aria-label={diffOpen ? "Hide turn changes" : "Show turn changes"}
        className="turn-changes-bar"
        onClick={toggleDiff}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleDiff();
          }
        }}
      >
        <div className="turn-changes-bar-left">
          <span className="turn-changes-chevron" aria-hidden="true">
            {diffOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
          <FileDiff size={13} className="turn-changes-lead-icon" aria-hidden="true" />
          <span className="turn-changes-summary-label">
            {isSingleFile && singlePath ? (
              <ToolPath value={singlePath} />
            ) : (
              `${fileCount} ${fileCount === 1 ? "file" : "files"} changed`
            )}
          </span>
          <LineDelta additions={totalAdds} deletions={totalDels} />
        </div>

        <div className="turn-changes-bar-right">
          {previewNames && (
            <span className="turn-changes-preview" title={resolvedSummaries.map((s) => s.path).join("\n")}>
              {previewNames}
            </span>
          )}
          {isSingleFile && singlePath && (
            <button
              type="button"
              className="turn-changes-icon-btn"
              title={`Open ${singlePath}`}
              aria-label={`Open ${singlePath}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpen(singlePath);
              }}
            >
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      </div>

      {diffOpen && (
        <div className="turn-changes-body">
          {canDiff && entries.length > 0 && (entries.length > 1 || viewType === "split") && (
            <div className="turn-changes-toolbar">
              <div className="turn-changes-toolbar-left">
                {entries.length > 1 && (
                  <button
                    type="button"
                    className="turn-changes-action-btn"
                    onClick={toggleAll}
                  >
                    {allExpanded ? "Collapse all" : "Expand all"}
                  </button>
                )}
              </div>

              <div
                className="turn-diff-view-segmented turn-changes-desktop-only"
                role="group"
                aria-label="Diff view layout"
              >
                <button
                  type="button"
                  className={`turn-diff-view-btn${viewType === "unified" ? " active" : ""}`}
                  onClick={() => setViewType("unified")}
                  title="Unified line-by-line view"
                >
                  <Rows size={11} />
                  <span>Unified</span>
                </button>
                <button
                  type="button"
                  className={`turn-diff-view-btn${viewType === "split" ? " active" : ""}`}
                  onClick={() => setViewType("split")}
                  title="Side-by-side split view"
                >
                  <Columns2 size={11} />
                  <span>Split</span>
                </button>
              </div>
            </div>
          )}

          {canDiff && error !== undefined && (
            <div className="turn-changes-status is-error">
              Couldn't load turn diff: {error}
            </div>
          )}

          {canDiff && loading && entries.length === 0 && (
            <div className="turn-changes-status">
              <RefreshCw size={12} className="turn-changes-spin" />
              <span>Loading turn diff…</span>
            </div>
          )}

          {canDiff && !loading && entries.length === 0 && error === undefined && (
            <div className="turn-changes-status is-muted">
              No file changes captured for this turn.
            </div>
          )}

          {/* Authoritative server diff entries */}
          {canDiff &&
            entries.map((entry) => {
              const open = expanded[entry.file] ?? false;
              const isAdded = entry.isPureAddition;
              return (
                <div key={entry.file} className="turn-diff-entry">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={open}
                    className={`turn-diff-file-header${open ? " open" : ""}`}
                    title={entry.file}
                    onClick={() =>
                      setExpanded((prev) => ({ ...prev, [entry.file]: !open }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setExpanded((prev) => ({ ...prev, [entry.file]: !open }));
                      }
                    }}
                  >
                    <span className="turn-changes-file-left">
                      <span className="turn-changes-chevron" aria-hidden="true">
                        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                      <FileCode2 size={12.5} className="turn-changes-file-icon" aria-hidden="true" />
                      <ToolPath value={entry.file} className="turn-changes-file-path" />
                      <span
                        className={`turn-changes-status-badge${isAdded ? " is-added" : " is-modified"}`}
                        title={isAdded ? "Added" : "Modified"}
                      >
                        {isAdded ? "A" : "M"}
                      </span>
                    </span>

                    <span className="turn-changes-file-right">
                      <LineDelta
                        additions={entry.additions}
                        deletions={entry.deletions}
                      />
                      <span className="turn-changes-file-actions">
                        <CopyPathButton path={entry.file} />
                        <button
                          type="button"
                          className="turn-changes-icon-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpen(entry.file);
                          }}
                          title={`Open ${entry.file} in editor`}
                          aria-label="Open in editor"
                        >
                          <ExternalLink size={12} />
                        </button>
                      </span>
                    </span>
                  </div>

                  {open && <DiffBlock diff={entry.diff} viewType={viewType} />}
                </div>
              );
            })}

          {/* Fallback list when server turn-diff endpoint isn't available */}
          {!canDiff &&
            resolvedSummaries.map((item) => (
              <div key={item.path} className="turn-diff-entry">
                <button
                  type="button"
                  className="turn-diff-file-header"
                  title={item.path}
                  onClick={() => onOpen(item.path)}
                >
                  <span className="turn-changes-file-left">
                    <FileCode2 size={12.5} className="turn-changes-file-icon" aria-hidden="true" />
                    <ToolPath value={item.path} className="turn-changes-file-path" />
                  </span>
                  <span className="turn-changes-file-right">
                    <LineDelta
                      additions={item.additions}
                      deletions={item.deletions}
                    />
                    <ExternalLink size={12} className="turn-changes-file-icon" aria-hidden="true" />
                  </span>
                </button>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
