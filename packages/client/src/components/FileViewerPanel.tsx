import { useCallback, useEffect, useRef, useState } from "react";
import { FileEditor } from "./FileEditor";
import { FileViewer } from "./FileViewer";
import { LoadingSkeleton } from "./LoadingSkeleton";
import { filesRead, filesWrite, getUiSettings, updateUiSettings } from "../lib/api-client";
import { useLayoutStore, VIEWER_MAX_WIDTH, VIEWER_MIN_WIDTH } from "../stores/layout-store";
import { useSelectionBridge } from "../stores/selection-bridge";
import { ConfirmDialog } from "./Modal";
import { isImagePath, isAudioPath, isDocumentPath } from "../lib/file-types";
import { getFileTypeIcon } from "./FileIcon";
import { DiffEditorView } from "./DiffEditorView";
import { FileDiff } from "lucide-react";

export function FileViewerPanel({ projectId, onClose, fullWidth }: { projectId: string; onClose?: () => void; fullWidth?: boolean }) {
  const viewerTabs = useLayoutStore((s) => s.viewerTabs);
  const viewerActivePath = useLayoutStore((s) => s.viewerActivePath);
  const viewerWidth = useLayoutStore((s) => s.viewerWidth);
  const setViewerActivePath = useLayoutStore((s) => s.setViewerActivePath);
  const sendSelection = useSelectionBridge((s) => s.sendSelection);
  const closeFileViewerTab = useLayoutStore((s) => s.closeFileViewerTab);
  const closeAllViewerTabs = useLayoutStore((s) => s.closeAllViewerTabs);
  const setViewerWidth = useLayoutStore((s) => s.setViewerWidth);
  const openFileViewer = useLayoutStore((s) => s.openFileViewer);

  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [language, setLanguage] = useState<string | undefined>();
  const [fileSize, setFileSize] = useState<number | undefined>();
  const [savedAt, setSavedAt] = useState<Date | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<
    | { kind: "close-tab"; path: string; name: string }
    | { kind: "close-all" }
    | { kind: "reload" }
    | undefined
  >(undefined);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<{ startX: number; startW: number; currentW: number } | undefined>(undefined);
  const resizeCleanupRef = useRef<(() => void) | undefined>(undefined);
  const [isResizing, setIsResizing] = useState(false);

  useEffect(() => () => {
    resizeCleanupRef.current?.();
  }, []);

  const activeFile = viewerTabs.find((t) => t.path === viewerActivePath);
  const isDirty = activeFile?.isDiff ? false : content !== savedContent;
  const isBinaryFile = activeFile !== undefined && !activeFile.isDiff && (isImagePath(activeFile.path) || isAudioPath(activeFile.path) || isDocumentPath(activeFile.path));

  // External disk changes (agent writes/edits, git, bash) bump `fileRev[path]`.
  // We do NOT auto-reload — that would interrupt manual editing and flash on
  // every agent tool. Instead we flag `externalChange` and let the user reload
  // via a banner button (with a discard-confirm when unsaved edits exist).
  const fileRev = useLayoutStore((s) => (activeFile ? s.fileRev[activeFile.path] : undefined));
  const lastPathRef = useRef<string | undefined>(undefined);
  const lastRevRef = useRef(0);
  const [externalChange, setExternalChange] = useState(false);

  // Load file content when the active file changes (open / switch only).
  useEffect(() => {
    if (!activeFile) {
      setContent("");
      setSavedContent("");
      setError(undefined);
      setExternalChange(false);
      lastPathRef.current = undefined;
      lastRevRef.current = 0;
      return;
    }
    lastPathRef.current = activeFile.path;
    lastRevRef.current = fileRev ?? 0;
    setExternalChange(false);
    // Diff tabs render their own view — no filesRead needed.
    if (activeFile.isDiff) {
      setContent("");
      setSavedContent("");
      setLanguage(undefined);
      setFileName(activeFile.name);
      setFileSize(undefined);
      setSavedAt(undefined);
      setLoading(false);
      return;
    }
    // Binary files (images, audio, PDF) are streamed directly by FileViewer
    // — no need to fetch JSON content for them.
    if (isBinaryFile) {
      setContent("");
      setSavedContent("");
      setLanguage(undefined);
      setFileName(activeFile.name);
      setFileSize(undefined);
      setSavedAt(undefined);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(undefined);
    filesRead(projectId, activeFile.path)
      .then((data) => {
        if (cancelled) return;
        const c = data.content ?? "";
        // CM6 always terminates documents with \n — normalize so
        // the onChange callback doesn't fire after the sync sync
        // effect, which would make content !== savedContent and
        // mark a freshly opened file as dirty.
        const normalized = c === "" || c.endsWith("\n") ? c : c + "\n";
        setContent(normalized);
        setSavedContent(normalized);
        setLanguage(data.language);
        setFileName(activeFile.name);
        setFileSize(data.size);
        setSavedAt(undefined);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "read failed");
        setContent("");
        setSavedContent("");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeFile?.path, projectId, isBinaryFile]);

  // Manual reload from disk (banner button). Discards in-buffer edits.
  const handleReload = useCallback(async () => {
    if (!activeFile) return;
    setLoading(true);
    setError(undefined);
    setExternalChange(false);
    try {
      const data = await filesRead(projectId, activeFile.path);
      const c = data.content ?? "";
      const normalized = c === "" || c.endsWith("\n") ? c : c + "\n";
      setContent(normalized);
      setSavedContent(normalized);
      setLanguage(data.language);
      setFileName(activeFile.name);
      setFileSize(data.size);
      setSavedAt(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "read failed");
    } finally {
      setLoading(false);
    }
  }, [activeFile, projectId]);

  // Detect an external disk change on the ACTIVE file (rev bump).
  // If the file is NOT dirty (no unsaved manual edits), auto-reload it instantly.
  // If the file IS dirty, flag it for manual reload via banner.
  useEffect(() => {
    if (!activeFile || activeFile.path !== lastPathRef.current) return;
    const rev = fileRev ?? 0;
    if (rev > lastRevRef.current) {
      if (!isDirty) {
        // Auto-reload since user hasn't made manual edits
        void handleReload();
      } else {
        // User has unsaved edits, show banner to prevent data loss
        setExternalChange(true);
      }
    }
    lastRevRef.current = rev;
  }, [fileRev, activeFile?.path, isDirty, handleReload]);

  const handleSave = useCallback(async () => {
    if (!activeFile || !isDirty || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await filesWrite(projectId, activeFile.path, content);
      setSavedContent(content);
      setSavedAt(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "save failed");
    } finally {
      setSaving(false);
    }
  }, [activeFile, content, isDirty, saving, projectId]);

  const handleContentChange = useCallback((value: string) => {
    setContent(value);
  }, []);

  // ── Load persisted width from server on mount ──
  useEffect(() => {
    let cancelled = false;
    getUiSettings()
      .then((s) => {
        if (cancelled) return;
        const w = (s as Record<string, unknown>).viewerWidth;
        if (typeof w === "number" && w > 0) {
          setViewerWidth(w);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [setViewerWidth]);

  // ── Resize ──
  const onResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    setIsResizing(true);
    const startW = wrapperRef.current?.getBoundingClientRect().width || viewerWidth;
    resizeRef.current = { startX: e.clientX, startW, currentW: startW };
    let raf = 0;
    const onMove = (ev: MouseEvent) => {
      if (!resizeRef.current) return;
      const dx = ev.clientX - resizeRef.current.startX;
      const w = Math.min(VIEWER_MAX_WIDTH, Math.max(VIEWER_MIN_WIDTH, Math.round(resizeRef.current.startW - dx)));
      resizeRef.current.currentW = w;
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (wrapperRef.current && resizeRef.current) {
          wrapperRef.current.style.width = `${resizeRef.current.currentW}px`;
        }
      });
    };
    const cleanup = () => {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      resizeCleanupRef.current = undefined;
    };
    const onUp = () => {
      const finalW = resizeRef.current?.currentW;
      resizeRef.current = undefined;
      cleanup();
      setIsResizing(false);
      if (finalW !== undefined) {
        setViewerWidth(finalW);
        updateUiSettings({ viewerWidth: finalW }).catch(() => {});
      }
    };
    resizeCleanupRef.current = cleanup;
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [viewerWidth, setViewerWidth]);

  // ── Keyboard: Ctrl+S / Cmd+S ──
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        handleSave();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [handleSave]);

  const hasViewer = viewerTabs.length > 0;

  return (
    <div
      ref={wrapperRef}
      className="file-viewer-wrapper"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: hasViewer ? viewerWidth : 0,
        minWidth: hasViewer ? VIEWER_MIN_WIDTH : 0,
        overflow: "hidden",
        flexShrink: 0,
        position: "relative",
        borderLeft: hasViewer ? "1px solid var(--border)" : "none",
        background: "var(--bg-solid)",
        transition: isResizing ? "none" : "width 0.2s cubic-bezier(0.16, 1, 0.3, 1), min-width 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
        willChange: "width",
        paddingTop: "var(--workspace-header-offset, 0px)",
        userSelect: isResizing ? "none" : undefined,
      }}
    >
      {hasViewer && (
        <>
          {/* ── Resize handle ── */}
          <div
            onMouseDown={onResizeStart}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              bottom: 0,
              width: "4px",
              cursor: "col-resize",
              zIndex: 10,
              background: "transparent",
              transition: "background 0.15s ease",
            }}
            className="viewer-resize-handle"
          />

          {/* ── Tab strip ── */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              padding: "0 8px",
              borderBottom: "1px solid var(--border)",
              background: "var(--bg-glass)",
              flexShrink: 0,
              overflowX: "auto",
              minHeight: "38px",
              height: "38px",
              boxSizing: "border-box",
            }}
          >
            {onClose && (
              <button
                onClick={onClose}
                title="Close viewer"
                className="viewer-back-btn"
                type="button"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
            )}
            {viewerTabs.length > 1 && (
              <button
                onClick={() => {
                  if (isDirty) { setPendingConfirm({ kind: "close-all" }); return; }
                  closeAllViewerTabs();
                }}
                title="Close all tabs"
                className="viewer-close-all-btn"
                type="button"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="13" height="13" rx="2" />
                  <path d="m7 7 5 5m0-5-5 5" />
                  <path d="M7 19h12a2 2 0 0 0 2-2V7" />
                </svg>
              </button>
            )}
            {viewerTabs.map((tab) => {
              const isActive = tab.path === viewerActivePath;
              return (
                <div
                  key={tab.path}
                  onClick={() => setViewerActivePath(tab.path)}
                  className={`viewer-tab-item${isActive ? " active" : ""}`}
                  title={tab.path}
                >
                  {/* File type badge / icon */}
                  {tab.isDiff ? (
                    <FileDiff size={13} style={{ color: "var(--accent)", flexShrink: 0 }} />
                  ) : (
                    getFileTypeIcon(tab.name)
                  )}

                  {/* Dirty dot indicator — only for the active tab */}
                  {isActive && isDirty && (
                    <span
                      style={{
                        display: "inline-block",
                        width: "6px",
                        height: "6px",
                        borderRadius: "50%",
                        background: "var(--accent-text, #e8a838)",
                        flexShrink: 0,
                      }}
                      aria-label="Unsaved changes"
                      title="Unsaved changes"
                    />
                  )}

                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      maxWidth: "220px",
                    }}
                  >
                    {tab.diffTitle ?? tab.name}
                  </span>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isActive && isDirty) {
                        setPendingConfirm({ kind: "close-tab", path: tab.path, name: tab.name });
                        return;
                      }
                      closeFileViewerTab(tab.path);
                    }}
                    title="Close tab"
                    className="viewer-tab-close"
                    type="button"
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>
              );
            })}
          </div>

          {/* ── Error ── */}
          {error && (
            <div
              style={{
                padding: "4px 12px",
                fontSize: "10px",
                color: "var(--error)",
                background: "rgba(248,113,113,0.08)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              {error}
            </div>
          )}

          {/* ── External-change banner (manual reload) ── */}
          {externalChange && activeFile && !isBinaryFile && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "4px 12px",
                fontSize: "11px",
                color: "var(--text-secondary)",
                background: "var(--warning-bg, rgba(240,204,21,0.10))",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <span
                style={{
                  flex: 1,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {isDirty
                  ? "File changed on disk — reloading will discard unsaved edits"
                  : "File changed on disk"}
              </span>
              <button
                onClick={() => {
                  if (isDirty) setPendingConfirm({ kind: "reload" });
                  else void handleReload();
                }}
                title="Reload file from disk"
                style={{
                  background: "none",
                  border: "1px solid var(--border-bright)",
                  color: "var(--accent-text)",
                  cursor: "pointer",
                  padding: "2px 8px",
                  fontSize: "11px",
                  borderRadius: "var(--radius-xs)",
                  flexShrink: 0,
                }}
                type="button"
              >
                ↻ Reload
              </button>
            </div>
          )}

          {/* ── Editor area ── */}
          <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
            {loading ? (
              <div style={{ padding: "12px" }}>
                <LoadingSkeleton variant="card" count={3} />
              </div>
            ) : activeFile ? (
              <>
                {/* Diff tabs: use dedicated DiffEditorView */}
                {activeFile.isDiff ? (
                  <DiffEditorView
                    tab={activeFile}
                    projectId={projectId}
                    onOpenFile={(p, n) => openFileViewer(p, n)}
                  />
                ) : isBinaryFile ? (
                  <FileViewer
                    projectId={projectId}
                    filePath={activeFile.path}
                  />
                ) : (
                  <FileEditor
                    path={activeFile.path}
                    fileName={activeFile.name}
                    content={content}
                    language={language}
                    saving={saving}
                    dirty={isDirty}
                    onChange={handleContentChange}
                    onSave={handleSave}
                    savedAt={savedAt}
                    error={error}
                    size={fileSize}
                    onSendSelection={(range) =>
                      sendSelection({ path: activeFile.path, ...range })
                    }
                  />
                )}
              </>
            ) : null}
          </div>
        </>
      )}

      {/* Theme confirmation dialog — replaces browser confirm() */}
      <ConfirmDialog
        open={pendingConfirm !== undefined}
        onClose={() => setPendingConfirm(undefined)}
        onConfirm={() => {
          if (pendingConfirm?.kind === "close-tab") {
            closeFileViewerTab(pendingConfirm.path);
          } else if (pendingConfirm?.kind === "close-all") {
            closeAllViewerTabs();
          } else if (pendingConfirm?.kind === "reload") {
            void handleReload();
          }
          setPendingConfirm(undefined);
        }}
        title={pendingConfirm?.kind === "reload" ? "Reload file" : "Unsaved changes"}
        message={
          pendingConfirm?.kind === "close-tab"
            ? `Close “${pendingConfirm.name}”? Unsaved changes will be lost.`
            : pendingConfirm?.kind === "close-all"
              ? `Close all ${viewerTabs.length} tabs? Unsaved changes in the active tab will be lost.`
              : "Reload this file from disk? Unsaved edits will be lost."
        }
        primaryLabel={pendingConfirm?.kind === "reload" ? "Reload" : "Discard & close"}
        tone="danger"
      />
    </div>
  );
}
