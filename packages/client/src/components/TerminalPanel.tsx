/**
 * TerminalPanel — multi-tab xterm.js terminal with persistent PTY sessions.
 *
 * Architecture:
 *
 * - **Persistent across panel toggle:** The panel stays mounted even
 *   when visually hidden (CSS display:none). Each tab's WebSocket
 *   and xterm instance live in a module-level Map, outlasting React
 *   renders. When the panel is hidden, the WS stays connected and
 *   the PTY keeps running on the server.
 *
 * - **Multi-tab:** Each tab gets its own WS + PTY on the server,
 *   tracked by a stable `tabId`. Tab metadata is in a Zustand store
 *   persisted to sessionStorage.
 *
 * - **Reattach:** On page reload, the store restores tabs from
 *   sessionStorage and reconnects each with the same `tabId`, so the
 *   server reattaches to the existing PTY and replays recent output.
 */

import { useEffect, useRef, useCallback, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ClipboardAddon } from "@xterm/addon-clipboard";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Check, ClipboardPaste, Copy, Maximize2, Minimize2, Trash2, X } from "lucide-react";
import { useTerminalStore, type TerminalTab } from "../stores/terminal-store";
import { getStoredToken } from "../lib/api-client";
import { useSessionStore } from "../stores/session-store";
import {
  applyTerminalModifier,
  terminalSequenceForKey,
  type TerminalModifier,
  type TerminalQuickKey,
} from "../lib/terminal-input";
import { attachTerminalTouchGestures } from "../lib/terminal-touch";

const TERMINAL_FONT_FAMILY =
  '"JetBrainsMono Nerd Font", "FiraCode Nerd Font", "JetBrainsMonoNL Nerd Font", "Cascadia Code PL", "Fira Code", "JetBrains Mono", "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

let nerdFontsPromise: Promise<void> | null = null;

function ensureTerminalNerdFonts(): Promise<void> {
  if (nerdFontsPromise) return nerdFontsPromise;
  if (typeof document === "undefined" || typeof FontFace === "undefined") {
    return Promise.resolve();
  }
  const fonts = [
    {
      name: "JetBrainsMono Nerd Font",
      url: "https://cdn.jsdelivr.net/gh/mshaugh/nerdfont-webfonts@v3.3.0/build/fonts/JetBrainsMonoNerdFont-Regular.woff2",
    },
    {
      name: "FiraCode Nerd Font",
      url: "https://cdn.jsdelivr.net/gh/mshaugh/nerdfont-webfonts@v3.3.0/build/fonts/FiraCodeNerdFont-Regular.woff2",
    },
  ];
  const loads = fonts.map((font) => {
    const face = new FontFace(font.name, `url(${font.url}) format("woff2")`);
    document.fonts.add(face);
    return face.load().catch(() => undefined);
  });
  nerdFontsPromise = Promise.allSettled(loads).then(() => undefined);
  return nerdFontsPromise;
}

function estimateTerminalSize(
  container: HTMLElement,
  fontFamily: string,
  fontSize: number,
): { cols: number; rows: number } | undefined {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx || container.clientWidth < 24 || container.clientHeight < 24) return undefined;
  ctx.font = `${fontSize}px ${fontFamily}`;
  const metrics = ctx.measureText("M");
  const height = Math.ceil(
    (metrics.fontBoundingBoxAscent || fontSize) + (metrics.fontBoundingBoxDescent || 2),
  );
  if (!metrics.width || !height) return undefined;
  return {
    cols: Math.max(2, Math.floor((container.clientWidth - 15) / metrics.width)),
    rows: Math.max(1, Math.floor(container.clientHeight / height)),
  };
}

function dimHexColor(color: string): string {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (!hex) return color;
  const alpha = hex[2] ? Number.parseInt(hex[2], 16) : 255;
  return `#${hex[1]}${Math.round(alpha * 0.31).toString(16).padStart(2, "0")}`;
}

function blendCssColorToHex(fg: string, bg: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return fallback;
  ctx.fillStyle = bg || fallback;
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillStyle = fg || fallback;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

function readTerminalTheme(outerChrome = false) {
  const solidBg = cssVar("--bg-solid", "#1e1e2e");
  const background = outerChrome
    ? blendCssColorToHex(cssVar("--sidebar-bg", solidBg), solidBg, solidBg)
    : solidBg;
  const selectionBackground = cssVar("--accent", "#89b4fa");
  return {
    background,
    foreground: cssVar("--text-primary", "#cdd6f4"),
    cursor: cssVar("--accent-text", "#89b4fa"),
    cursorAccent: background,
    selectionBackground,
    selectionInactiveBackground: dimHexColor(selectionBackground),
    black: cssVar("--ansi-black", "#45475a"),
    red: cssVar("--ansi-red", "#f38ba8"),
    green: cssVar("--ansi-green", "#a6e3a1"),
    yellow: cssVar("--ansi-yellow", "#f9e2af"),
    blue: cssVar("--ansi-blue", "#89b4fa"),
    magenta: cssVar("--ansi-magenta", "#f5c2e7"),
    cyan: cssVar("--ansi-cyan", "#94e2d5"),
    white: cssVar("--ansi-white", "#bac2de"),
    brightBlack: cssVar("--ansi-bright-black", "#585b70"),
    brightRed: cssVar("--ansi-bright-red", "#f38ba8"),
    brightGreen: cssVar("--ansi-bright-green", "#a6e3a1"),
    brightYellow: cssVar("--ansi-bright-yellow", "#f9e2af"),
    brightBlue: cssVar("--ansi-bright-blue", "#89b4fa"),
    brightMagenta: cssVar("--ansi-bright-magenta", "#f5c2e7"),
    brightCyan: cssVar("--ansi-bright-cyan", "#94e2d5"),
    brightWhite: cssVar("--ansi-bright-white", "#a6adc8"),
  };
}

function pasteToTerminal(entry: Live, text: string): void {
  if (!text) return;
  if (typeof entry.term.paste === "function") {
    entry.term.paste(text);
  } else if (entry.ws.readyState === WebSocket.OPEN) {
    entry.ws.send(JSON.stringify({ type: "input", data: text }));
  }
  entry.term.focus();
}

interface TerminalPanelProps {
  open: boolean;
  onClose: () => void;
}

const TERMINAL_HEIGHT_LS_KEY = "pi-kot/terminal-height-px";
const DEFAULT_TERMINAL_HEIGHT = 280;
const MIN_TERMINAL_HEIGHT = 140;

function loadTerminalHeight(): number {
  if (typeof window === "undefined") return DEFAULT_TERMINAL_HEIGHT;
  try {
    const raw = window.localStorage.getItem(TERMINAL_HEIGHT_LS_KEY);
    if (!raw) return DEFAULT_TERMINAL_HEIGHT;
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n >= MIN_TERMINAL_HEIGHT) return n;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_TERMINAL_HEIGHT;
}

interface Live {
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket;
  observer: ResizeObserver;
  dataDisposable: { dispose: () => void };
  selectionDisposable: { dispose: () => void };
  lastSize: { cols: number; rows: number };
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  disposed: boolean;
  ctrlActive: boolean;
}

const live = new Map<string, Live>();

function disableBrowserTextAssist(host: HTMLElement): void {
  const input = host.querySelector("textarea");
  if (input === null) return;
  input.setAttribute("autocomplete", "off");
  input.setAttribute("autocorrect", "off");
  input.setAttribute("autocapitalize", "none");
  input.setAttribute("spellcheck", "false");
}

function syncPtySize(entry: Live, force = false): void {
  const cols = entry.term.cols;
  const rows = entry.term.rows;
  if (!force && cols === entry.lastSize.cols && rows === entry.lastSize.rows) return;
  entry.lastSize = { cols, rows };
  if (entry.ws.readyState === WebSocket.OPEN) {
    entry.ws.send(JSON.stringify({ type: "resize", cols, rows }));
  }
}

function fitAndSyncPty(entry: Live, force = false): void {
  const parent = entry.term.element?.parentElement;
  if (!parent || parent.clientHeight < 48 || parent.clientWidth < 48) return;
  entry.fit.fit();
  syncPtySize(entry, force);
}

function reconnectDelayMs(attempt: number): number {
  const seconds = [1, 2, 4, 8, 16, 30];
  return (seconds[Math.min(attempt, seconds.length - 1)] ?? 30) * 1000;
}

function isTerminalCloseCode(code: number): boolean {
  return code === 1000 || code === 4401 || code === 4404 || code === 4410;
}

export function TerminalPanel({ open, onClose }: TerminalPanelProps) {
  const projectId = useSessionStore((s) => s.activeProjectId);
  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const openTab = useTerminalStore((s) => s.openTab);
  const closeTab = useTerminalStore((s) => s.closeTab);
  const setActiveTab = useTerminalStore((s) => s.setActiveTab);

  // Track exact visualViewport rect on mobile so the overlay stays flush above the soft keyboard
  // and matches the visible screen width (preventing horizontal overflow when the layout viewport is wider).
  const [vvRect, setVvRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
    keyboardOpen: boolean;
  } | null>(null);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 600 : false,
  );
  const [modifier, setModifier] = useState<TerminalModifier | null>(null);
  const ctrlActive = modifier === "ctrl";
  const [copied, setCopied] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [panelHeight, setPanelHeight] = useState<number>(loadTerminalHeight);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const resizeCleanupRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current);
      resizeCleanupRef.current?.();
    };
  }, []);

  const projectTabs = tabs.filter((t) => t.projectId === projectId);
  const activeTab = projectTabs.find((t) => t.id === activeTabId) ?? projectTabs[0];
  const currentTabId = activeTab?.id;

  useEffect(() => {
    const checkMobile = () => setIsMobile(window.innerWidth <= 600);
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  // VisualViewport: track exact top/height (resize + scroll) for flush keyboard alignment
  useEffect(() => {
    if (!isMobile || !open) {
      setVvRect(null);
      return;
    }
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const keyboardOpen =
        vv.offsetTop > 0 || (window.screen.height - vv.height > 180 && window.innerHeight - vv.height > 60);
      setVvRect({
        top: Math.max(0, Math.round(vv.offsetTop)),
        left: Math.max(0, Math.round(vv.offsetLeft)),
        width: Math.max(1, Math.round(vv.width)),
        height: Math.max(1, Math.round(vv.height)),
        keyboardOpen,
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("orientationchange", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("orientationchange", update);
    };
  }, [isMobile, open]);

  // Sync selection state immediately when switching active tab
  useEffect(() => {
    if (!currentTabId) {
      setHasSelection(false);
      return;
    }
    const entry = live.get(currentTabId);
    setHasSelection(entry ? entry.term.hasSelection() : false);
  }, [currentTabId]);

  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      if (isMobile) return;
      e.preventDefault();
      if (isMaximized) setIsMaximized(false);
      const startY = e.clientY;
      const startHeight = isMaximized
        ? Math.round(window.innerHeight * 0.72)
        : panelHeight;
      setIsResizing(true);

      const onMove = (ev: MouseEvent) => {
        const delta = startY - ev.clientY;
        const maxH = Math.max(MIN_TERMINAL_HEIGHT + 80, Math.floor(window.innerHeight * 0.85));
        const next = Math.min(maxH, Math.max(MIN_TERMINAL_HEIGHT, startHeight + delta));
        setPanelHeight(next);
      };

      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        setIsResizing(false);
        resizeCleanupRef.current = undefined;
      };

      const onUp = (ev: MouseEvent) => {
        const delta = startY - ev.clientY;
        const maxH = Math.max(MIN_TERMINAL_HEIGHT + 80, Math.floor(window.innerHeight * 0.85));
        const finalHeight = Math.min(maxH, Math.max(MIN_TERMINAL_HEIGHT, startHeight + delta));
        try {
          window.localStorage.setItem(TERMINAL_HEIGHT_LS_KEY, String(finalHeight));
        } catch {
          // ignore
        }
        cleanup();
      };

      resizeCleanupRef.current?.();
      resizeCleanupRef.current = cleanup;
      document.body.style.cursor = "row-resize";
      document.body.style.userSelect = "none";
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [isMobile, isMaximized, panelHeight],
  );

  const onNewTab = (): void => {
    if (projectId === undefined) return;
    openTab(projectId);
  };

  const onCloseTab = (id: string): void => {
    teardown(id);
    closeTab(id);
  };

  // On mobile: full-screen overlay. On desktop: docked bottom pane inside workspace column.
  const isFullScreen = isMobile && open;

  // Sends raw ANSI sequence directly to the active WebSocket
  const sendKey = (sequence: string) => {
    if (!currentTabId) return;
    const entry = live.get(currentTabId);
    if (entry && entry.ws.readyState === WebSocket.OPEN) {
      entry.ws.send(JSON.stringify({ type: "input", data: sequence }));
      entry.term.focus();
    }
  };

  const sendQuickKey = (key: TerminalQuickKey) => {
    sendKey(terminalSequenceForKey(key, modifier));
    if (modifier) setModifier(null);
  };

  const toggleModifier = (next: TerminalModifier) => {
    setModifier((cur) => (cur === next ? null : next));
  };

  // Reads clipboard and sends text to the active terminal
  const handlePaste = useCallback(() => {
    if (!currentTabId) return;
    const entry = live.get(currentTabId);
    if (!entry) return;
    navigator.clipboard
      ?.readText()
      .then((text) => {
        if (text) pasteToTerminal(entry, text);
      })
      .catch((err) => {
        console.warn("[Terminal] Clipboard read error:", err);
      });
  }, [currentTabId]);

  const handleCopy = useCallback(() => {
    if (!currentTabId) return;
    const entry = live.get(currentTabId);
    if (entry && entry.term.hasSelection()) {
      const selected = entry.term.getSelection();
      navigator.clipboard
        ?.writeText(selected)
        .then(() => {
          setCopied(true);
          if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(() => setCopied(false), 1200);
        })
        .catch(() => {});
    }
  }, [currentTabId]);

  const handleClear = useCallback(() => {
    if (!currentTabId) return;
    const entry = live.get(currentTabId);
    if (entry) {
      entry.term.clear();
      entry.term.focus();
    }
  }, [currentTabId]);

  const handleSelectionChange = useCallback(
    (tabId: string, selected: boolean) => {
      if (tabId === currentTabId) {
        setHasSelection(selected);
      }
    },
    [currentTabId],
  );

  const desktopHeight = isMaximized ? "72vh" : `${panelHeight}px`;

  const handlePanelTransitionEnd = useCallback(
    (e: React.TransitionEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget || e.propertyName !== "height" || !open || !currentTabId) {
        return;
      }
      const entry = live.get(currentTabId);
      if (entry) {
        try {
          fitAndSyncPty(entry);
        } catch {
          // ignore
        }
      }
    },
    [open, currentTabId],
  );

  return (
    <div
      className={`terminal-panel-root${isMobile ? " is-mobile" : " is-desktop"}${open ? " is-open" : ""}${isResizing ? " is-resizing" : ""}`}
      aria-hidden={!open}
      onTransitionEnd={handlePanelTransitionEnd}
      style={{
        display: isMobile ? (open ? "flex" : "none") : "flex",
        flexDirection: "column",
        background: isMobile ? "var(--bg-solid, #1e1e2e)" : "transparent",
        overscrollBehavior: "none",
        ...(isMobile
          ? {
              // Mobile full-screen: pin exact rect to visualViewport so nothing overflows horizontally
              // or bleeds behind the soft keyboard.
              position: "fixed",
              zIndex: 300,
              boxSizing: "border-box",
              overflow: "hidden",
              ...(vvRect
                ? {
                    top: vvRect.top,
                    left: vvRect.left,
                    width: vvRect.width,
                    height: vvRect.height,
                    right: "auto",
                    bottom: "auto",
                  }
                : {
                    inset: 0,
                    width: "100%",
                    maxWidth: "100vw",
                  }),
              paddingTop: "env(safe-area-inset-top, 0px)",
              paddingBottom: vvRect?.keyboardOpen ? 0 : "env(safe-area-inset-bottom, 0px)",
            }
          : {
              // Desktop: docked bottom panel in outer chrome below inset workspace card
              position: "relative",
              flexShrink: 0,
              height: open ? desktopHeight : 0,
              minHeight: 0,
              maxHeight: "85%",
              overflow: "hidden",
            }),
      }}
    >
      {/* Desktop drag-to-resize handle */}
      {!isFullScreen && (
        <div
          onMouseDown={handleResizeStart}
          onDoubleClick={() => setIsMaximized((v) => !v)}
          title="Drag to resize · Double-click to maximize/restore"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 6,
            cursor: "row-resize",
            zIndex: 10,
            background: isResizing ? "var(--accent, #89b4fa)" : "transparent",
            opacity: isResizing ? 0.5 : 1,
            transition: "background 0.15s ease",
          }}
        />
      )}
      {/* Tab bar */}
      <div
        className="terminal-tab-bar"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          width: "100%",
          minWidth: 0,
          boxSizing: "border-box",
          padding: isFullScreen ? "0 8px" : "0 10px 0 12px",
          height: isFullScreen ? 40 : 34,
          fontSize: 12,
          color: "var(--text-dim, #6c7086)",
          userSelect: "none",
          flexShrink: 0,
          overflow: "hidden",
          borderBottom: isFullScreen
            ? "1px solid var(--border)"
            : "1px solid color-mix(in srgb, var(--border) 60%, transparent)",
          background: isFullScreen
            ? "var(--bg-glass, rgba(255,255,255,0.04))"
            : "transparent",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 2,
            flex: "1 1 0%",
            minWidth: 0,
            overflowX: "auto",
            scrollbarWidth: "none",
          }}
        >
          {projectTabs.length === 0 && (
            <span style={{ padding: "0 8px", fontSize: 11, fontStyle: "italic", color: "var(--text-dim)", whiteSpace: "nowrap" }}>
              No terminals open.
            </span>
          )}
          {projectTabs.map((t) => {
            const isActive = t.id === activeTab?.id;
            return (
              <div
                key={t.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  flexShrink: 0,
                  borderRadius: 4,
                  padding: "2px 8px",
                  fontSize: 11,
                  cursor: "default",
                  background: isActive ? "var(--bg-glass-active, rgba(255,255,255,0.08))" : "transparent",
                  color: isActive ? "var(--text-primary, #fff)" : "var(--text-dim, #6c7086)",
                }}
              >
                <span
                  onClick={() => setActiveTab(t.id)}
                  style={{
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    whiteSpace: "nowrap",
                  }}
                >
                  <span style={{ fontSize: 10 }}>{`>`}_</span>
                  {t.label}
                </span>
                <button
                  onClick={() => onCloseTab(t.id)}
                  style={{
                    all: "unset",
                    cursor: "pointer",
                    padding: "1px 3px",
                    borderRadius: 3,
                    fontSize: 10,
                    lineHeight: 1,
                    color: "var(--text-dim, #6c7086)",
                    opacity: 0.6,
                  }}
                  title="Close terminal (kills the PTY)"
                >
                  ✕
                </button>
              </div>
            );
          })}
          <button
            onClick={onNewTab}
            style={{
              all: "unset",
              cursor: "pointer",
              padding: "2px 6px",
              borderRadius: 4,
              fontSize: 11,
              color: "var(--text-dim, #6c7086)",
              marginLeft: 4,
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
            title="New terminal"
          >
            {isFullScreen ? "+" : "+ New"}
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
          {/* Quick paste button (desktop; mobile has Paste in bottom keybar) */}
          {!isFullScreen && (
            <button
              type="button"
              onClick={handlePaste}
              className="terminal-action-btn"
              title="Paste from clipboard"
              aria-label="Paste from clipboard"
            >
              <ClipboardPaste size={12} />
              <span>Paste</span>
            </button>
          )}

          {/* Quick copy button (on mobile show only when text is selected to keep header compact) */}
          {(!isFullScreen || hasSelection) && (
            <button
              type="button"
              onClick={handleCopy}
              disabled={!hasSelection}
              className="terminal-action-btn"
              style={{
                opacity: hasSelection ? 1 : 0.4,
                ...(isFullScreen ? { padding: "0 6px" } : undefined),
              }}
              title={copied ? "Copied!" : hasSelection ? "Copy selected text" : "Select text to copy"}
              aria-label={copied ? "Copied" : "Copy selected text"}
            >
              {copied ? <Check size={12} style={{ color: "var(--success, #22c55e)" }} /> : <Copy size={12} />}
              {!isFullScreen && <span>{copied ? "Copied" : "Copy"}</span>}
            </button>
          )}

          {/* Clear button */}
          <button
            type="button"
            onClick={handleClear}
            className="terminal-action-btn"
            style={isFullScreen ? { padding: "0 6px" } : undefined}
            title="Clear terminal buffer"
            aria-label="Clear terminal buffer"
          >
            <Trash2 size={isFullScreen ? 14 : 12} />
          </button>

          {/* Maximize / Restore button (desktop) */}
          {!isFullScreen && (
            <button
              type="button"
              onClick={() => setIsMaximized((v) => !v)}
              className="terminal-action-btn"
              title={isMaximized ? "Restore terminal height" : "Maximize terminal"}
              aria-label={isMaximized ? "Restore terminal height" : "Maximize terminal"}
            >
              {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            </button>
          )}

          <div style={{ width: 1, height: 14, background: "var(--border)", margin: "0 3px" }} />

          <button
            type="button"
            onClick={onClose}
            style={{
              all: "unset",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              minWidth: isFullScreen ? 32 : 24,
              height: isFullScreen ? 32 : 24,
              borderRadius: 4,
              color: "var(--text-primary, #cdd6f4)",
              opacity: isFullScreen ? 0.9 : 0.7,
              lineHeight: 1,
              flexShrink: 0,
            }}
            title="Close terminal panel"
            aria-label="Close terminal panel"
          >
            <X size={isFullScreen ? 16 : 14} />
          </button>
        </div>
      </div>

      {/* Terminal hosts */}
      <div style={{ position: "relative", flex: 1, width: "100%", minWidth: 0, overflow: "hidden" }}>
        {projectTabs.length === 0 && (
          <div
            style={{
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 12,
              fontStyle: "italic",
              color: "var(--text-dim, #6c7086)",
            }}
          >
            Click "New" to open a terminal.
          </div>
        )}
        {tabs.map((t) => (
          <TerminalHost
            key={t.id}
            tab={t}
            visible={open && t.projectId === projectId && t.id === activeTab?.id}
            modifier={t.id === activeTab?.id ? modifier : null}
            setModifier={setModifier}
            onSelectionChange={handleSelectionChange}
          />
        ))}
      </div>

      {/* Mobile Quick Keys (Tab, ESC, Ctrl+C, Arrows) */}
      {isFullScreen && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            width: "100%",
            minWidth: 0,
            boxSizing: "border-box",
            padding: "4px 8px",
            background: "var(--bg-frosted, rgba(33, 33, 33, 0.85))",
            borderTop: "1px solid var(--border-color, #313244)",
            overflowX: "auto",
            WebkitOverflowScrolling: "touch",
            flexShrink: 0,
            scrollbarWidth: "none", // hide scrollbar on Firefox
          }}
        >
          <style>{`
            .terminal-quick-key {
              all: unset;
              display: flex;
              align-items: center;
              justify-content: center;
              min-width: 40px;
              height: 32px;
              border-radius: 4px;
              background: var(--bg-glass, rgba(255, 255, 255, 0.04));
              color: var(--text-primary, #cdd6f4);
              font-size: 13px;
              font-family: ui-monospace, SFMono-Regular, monospace;
              cursor: pointer;
            }
            .terminal-quick-key:active {
              background: var(--bg-glass-active, rgba(255, 255, 255, 0.08));
            }
            .terminal-quick-key.active {
              background: var(--accent, #89b4fa);
              color: #11111b;
              font-weight: bold;
            }
          `}</style>
          
          <button
            type="button"
            className="terminal-quick-key"
            onPointerDown={(e) => { e.preventDefault(); sendQuickKey("esc"); }}
          >
            Esc
          </button>
          <button
            type="button"
            className="terminal-quick-key"
            onPointerDown={(e) => { e.preventDefault(); sendQuickKey("tab"); }}
          >
            Tab
          </button>
          <button
            type="button"
            className={`terminal-quick-key${modifier === "ctrl" ? " active" : ""}`}
            aria-pressed={ctrlActive}
            onPointerDown={(e) => {
              e.preventDefault();
              toggleModifier("ctrl");
            }}
          >
            Ctrl
          </button>
          <button
            type="button"
            className={`terminal-quick-key${modifier === "alt" ? " active" : ""}`}
            aria-pressed={modifier === "alt"}
            onPointerDown={(e) => {
              e.preventDefault();
              toggleModifier("alt");
            }}
          >
            Alt
          </button>
          <button
            type="button"
            className="terminal-quick-key"
            onPointerDown={(e) => { e.preventDefault(); sendKey("\x03"); }}
          >
            ^C
          </button>
          <button
            type="button"
            className="terminal-quick-key"
            onPointerDown={(e) => { e.preventDefault(); handlePaste(); }}
            aria-label="Paste"
          >
            <ClipboardPaste size={14} />
          </button>
          <div style={{ width: 1, height: 20, background: "var(--border-color, #313244)", margin: "0 4px", flexShrink: 0 }} />
          <button type="button" className="terminal-quick-key" onPointerDown={(e) => { e.preventDefault(); sendQuickKey("arrow-up"); }} aria-label="Arrow up">↑</button>
          <button type="button" className="terminal-quick-key" onPointerDown={(e) => { e.preventDefault(); sendQuickKey("arrow-left"); }} aria-label="Arrow left">←</button>
          <button type="button" className="terminal-quick-key" onPointerDown={(e) => { e.preventDefault(); sendQuickKey("arrow-down"); }} aria-label="Arrow down">↓</button>
          <button type="button" className="terminal-quick-key" onPointerDown={(e) => { e.preventDefault(); sendQuickKey("arrow-right"); }} aria-label="Arrow right">→</button>
          <button type="button" className="terminal-quick-key" onPointerDown={(e) => { e.preventDefault(); sendQuickKey("enter"); }} aria-label="Enter">↵</button>
        </div>
      )}
    </div>
  );
}

function TerminalHost({
  tab,
  visible,
  modifier,
  setModifier,
  onSelectionChange,
}: {
  tab: TerminalTab;
  visible: boolean;
  modifier: TerminalModifier | null;
  setModifier: (v: TerminalModifier | null) => void;
  onSelectionChange: (tabId: string, selected: boolean) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [showCopyBtn, setShowCopyBtn] = useState(false);
  const [callout, setCallout] = useState<{
    x: number;
    y: number;
    hasSelection: boolean;
    selectedText: string;
  } | null>(null);

  const modifierRef = useRef<TerminalModifier | null>(modifier);
  useEffect(() => {
    modifierRef.current = modifier;
  }, [modifier]);
  const onSelectionChangeRef = useRef(onSelectionChange);
  useEffect(() => {
    onSelectionChangeRef.current = onSelectionChange;
  }, [onSelectionChange]);

  useEffect(() => {
    if (hostRef.current === null) return undefined;
    const host = hostRef.current;

    const attachHostListeners = (term: Terminal) => {
      const isDesktopChrome = () => window.innerWidth > 600;
      const detachTouch = attachTerminalTouchGestures(host, term);
      const themeObserver = new MutationObserver(() => {
        term.options.theme = readTerminalTheme(isDesktopChrome());
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "data-accent"],
      });
      const onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        const rect = host.getBoundingClientRect();
        const relX = Math.min(Math.max(10, e.clientX - rect.left - 60), Math.max(10, rect.width - 220));
        const relY = Math.min(Math.max(10, e.clientY - rect.top), rect.height - 40);
        const hasSel = term.hasSelection();
        const selText = hasSel ? term.getSelection() : "";
        setCallout({ x: relX, y: relY, hasSelection: hasSel, selectedText: selText });
      };
      host.addEventListener("contextmenu", onContextMenu as EventListener);
      return () => {
        themeObserver.disconnect();
        detachTouch();
        host.removeEventListener("contextmenu", onContextMenu as EventListener);
      };
    };

    // Re-mount path: existing live entry — re-attach xterm, observers, gestures, and context menu
    const existing = live.get(tab.id);
    if (existing !== undefined) {
      try {
        const root = existing.term.element;
        if (root !== undefined && root.parentNode !== host) {
          host.appendChild(root);
        } else {
          existing.term.open(host);
        }
        existing.term.options.theme = readTerminalTheme(window.innerWidth > 600);
        disableBrowserTextAssist(host);
        fitAndSyncPty(existing, true);
      } catch {
        // transient
      }
      const detachListeners = attachHostListeners(existing.term);
      const observer = new ResizeObserver(() => {
        try {
          fitAndSyncPty(existing);
        } catch {
          // host detached momentarily
        }
      });
      observer.observe(host);
      try {
        existing.observer.disconnect();
      } catch {
        // ignore
      }
      existing.observer = observer;
      requestAnimationFrame(() => {
        try {
          fitAndSyncPty(existing);
          existing.term.focus();
        } catch {
          // ignore
        }
      });
      return () => {
        try {
          observer.disconnect();
          detachListeners();
        } catch {
          // ignore
        }
      };
    }

    // First mount: create xterm + WS with pre-estimated size, WCAG contrast, and live theme sync
    const isMobileDevice = window.innerWidth <= 600;
    const fontSize = isMobileDevice ? 12 : 13;
    const estimate = estimateTerminalSize(host, TERMINAL_FONT_FAMILY, fontSize);
    const term = new Terminal({
      theme: readTerminalTheme(!isMobileDevice),
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize,
      minimumContrastRatio: 4.5,
      cursorBlink: true,
      cursorStyle: "bar",
      cursorInactiveStyle: "none",
      convertEol: true,
      scrollback: 10000,
      allowTransparency: false,
      allowProposedApi: true,
      rightClickSelectsWord: true,
      macOptionIsMeta: true,
      smoothScrollDuration: 100,
      ...estimate,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.loadAddon(new ClipboardAddon());
    term.open(host);
    disableBrowserTextAssist(host);
    fit.fit();

    const detachListeners = attachHostListeners(term);

    void ensureTerminalNerdFonts().then(() => {
      const entry = live.get(tab.id);
      if (!entry || entry.disposed) return;
      // Re-assign fontFamily so xterm clears its glyph atlas and redraws Nerd Font icons.
      entry.term.options.fontFamily = TERMINAL_FONT_FAMILY;
      try {
        fitAndSyncPty(entry);
        entry.term.refresh(0, Math.max(0, entry.term.rows - 1));
      } catch {
        // ignore
      }
    });

    const initialSize = { cols: term.cols, rows: term.rows };
    const ws = attachWebSocket(tab.id, tab.projectId, term, initialSize, false);

    const dataDisposable = term.onData((data) => {
      const sock = live.get(tab.id)?.ws;
      if (sock?.readyState === WebSocket.OPEN) {
        const activeMod = modifierRef.current;
        if (activeMod && data.length === 1) {
          sock.send(
            JSON.stringify({
              type: "input",
              data: applyTerminalModifier(data, activeMod),
            }),
          );
          setModifier(null);
        } else {
          sock.send(JSON.stringify({ type: "input", data }));
        }
      }
    });

    const selectionDisposable = term.onSelectionChange(() => {
      const hasSel = term.hasSelection();
      setShowCopyBtn(hasSel);
      onSelectionChangeRef.current(tab.id, hasSel);
    });

    const observer = new ResizeObserver(() => {
      try {
        const entry = live.get(tab.id);
        if (entry === undefined) return;
        fitAndSyncPty(entry);
      } catch {
        // host detached momentarily
      }
    });
    observer.observe(host);

    live.set(tab.id, {
      term,
      fit,
      ws,
      observer,
      dataDisposable,
      selectionDisposable,
      lastSize: initialSize,
      reconnectAttempt: 0,
      reconnectTimer: undefined,
      disposed: false,
      ctrlActive: false,
    });

    return () => {
      // Panel hidden: disconnect observers/gestures. WS + term survive.
      try {
        observer.disconnect();
        detachListeners();
      } catch {
        // ignore
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id]);

  // Visible → fit + focus
  useEffect(() => {
    if (!visible) return;
    const entry = live.get(tab.id);
    if (entry === undefined) return;
    requestAnimationFrame(() => {
      try {
        fitAndSyncPty(entry);
        entry.term.focus();
      } catch {
        // ignore
      }
    });
  }, [visible, tab.id]);

  const onHostClick = (): void => {
    live.get(tab.id)?.term.focus();
  };

  return (
    <div
      ref={hostRef}
      onClick={onHostClick}
      className="terminal-host"
      style={{
        position: "absolute",
        inset: 0,
        visibility: visible ? "visible" : "hidden",
        pointerEvents: visible ? "auto" : "none",
        zIndex: visible ? 1 : 0,
        padding: "6px 10px 8px 12px",
        touchAction: "none", // Prevent native browser pinch-zoom/pan inside the terminal area
      }}
    >
      {/* Floating native-style Callout Popover */}
      {callout && visible && (
        <div
          className="terminal-callout-popover"
          style={{
            left: callout.x,
            top: Math.max(6, callout.y - 38),
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          {callout.hasSelection ? (
            <>
              <button
                type="button"
                className="terminal-callout-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const entry = live.get(tab.id);
                  if (entry) {
                    navigator.clipboard?.writeText(callout.selectedText).catch(() => {});
                    entry.term.clearSelection();
                  }
                  setCallout(null);
                }}
              >
                <Copy size={11} />
                <span>Copy</span>
              </button>
              <div className="terminal-callout-divider" />
              <button
                type="button"
                className="terminal-callout-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const entry = live.get(tab.id);
                  if (entry) {
                    entry.term.selectAll();
                    setCallout({
                      ...callout,
                      hasSelection: true,
                      selectedText: entry.term.getSelection(),
                    });
                  }
                }}
              >
                <span>Select All</span>
              </button>
              <div className="terminal-callout-divider" />
              <button
                type="button"
                className="terminal-callout-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const entry = live.get(tab.id);
                  if (entry) {
                    navigator.clipboard?.readText().then((text) => {
                      if (text) pasteToTerminal(entry, text);
                    }).catch(() => {});
                  }
                  setCallout(null);
                }}
              >
                <ClipboardPaste size={11} />
                <span>Paste</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="terminal-callout-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const entry = live.get(tab.id);
                  if (entry) {
                    navigator.clipboard?.readText().then((text) => {
                      if (text) pasteToTerminal(entry, text);
                    }).catch(() => {});
                  }
                  setCallout(null);
                }}
              >
                <ClipboardPaste size={11} />
                <span>Paste</span>
              </button>
              <div className="terminal-callout-divider" />
              <button
                type="button"
                className="terminal-callout-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const entry = live.get(tab.id);
                  if (entry) {
                    entry.term.selectAll();
                    setCallout({
                      ...callout,
                      hasSelection: true,
                      selectedText: entry.term.getSelection(),
                    });
                  }
                }}
              >
                <span>Select All</span>
              </button>
              <div className="terminal-callout-divider" />
              <button
                type="button"
                className="terminal-callout-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const entry = live.get(tab.id);
                  if (entry) {
                    entry.term.clear();
                    entry.term.focus();
                  }
                  setCallout(null);
                }}
              >
                <Trash2 size={11} />
                <span>Clear</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Floating Copy button (desktop drag-selection fallback) */}
      {showCopyBtn && !callout && (
        <div
          style={{
            position: "absolute",
            bottom: 12,
            right: 12,
            zIndex: 20,
            display: "flex",
            gap: 6,
          }}
        >
          <button
            onClick={() => {
              const entry = live.get(tab.id);
              if (entry?.term.hasSelection()) {
                navigator.clipboard?.writeText(entry.term.getSelection()).catch(() => {});
                entry.term.clearSelection();
                setShowCopyBtn(false);
              }
            }}
            style={{
              all: "unset",
              padding: "6px 14px",
              borderRadius: 6,
              background: "var(--accent, #89b4fa)",
              color: "#11111b",
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
              boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
            }}
          >
            📋 Copy
          </button>
        </div>
      )}
    </div>
  );
}

function attachWebSocket(
  tabId: string,
  projectId: string,
  term: Terminal,
  size: { cols: number; rows: number },
  isReconnect: boolean,
): WebSocket {
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  const stored = getStoredToken();
  const tokenQs = stored !== undefined ? `&token=${encodeURIComponent(stored)}` : "";
  const url = `${proto}://${window.location.host}/api/v1/terminal?projectId=${encodeURIComponent(
    projectId,
  )}&tabId=${encodeURIComponent(tabId)}${tokenQs}`;

  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";

  ws.onopen = () => {
    const entry = live.get(tabId);
    if (entry === undefined || entry.disposed) return;
    const currentSize = { cols: entry.term.cols, rows: entry.term.rows };
    ws.send(JSON.stringify({ type: "resize", cols: currentSize.cols, rows: currentSize.rows }));
    entry.lastSize = currentSize;
    entry.reconnectAttempt = 0;
    void isReconnect;
  };

  ws.onmessage = (e) => {
    if (typeof e.data === "string") {
      // JSON control messages (open, exit, error)
      try {
        const msg = JSON.parse(e.data);
        if (msg && typeof msg === "object") {
          if (msg.type === "open") {
            term.writeln(`\r\n\x1b[32mTerminal opened at ${msg.cwd}\x1b[0m`);
            return;
          }
          if (msg.type === "exit") {
            term.writeln(`\r\n\x1b[31mProcess exited with code ${msg.code}\x1b[0m`);
            return;
          }
          if (msg.type === "error") {
            term.writeln(`\r\n\x1b[31mError: ${msg.message}\x1b[0m`);
            return;
          }
        }
      } catch {
        // not JSON — fall through and write raw output
      }
      term.write(e.data);
    } else if (e.data instanceof ArrayBuffer) {
      term.write(new Uint8Array(e.data));
    }
  };

  ws.onclose = (e) => {
    const entry = live.get(tabId);
    if (entry === undefined || entry.disposed) return;
    if (isTerminalCloseCode(e.code)) {
      let msg = `[connection closed: ${String(e.code)}]`;
      if (e.code === 4401) {
        msg = "[connection closed (4401): session expired — refresh the page after logging back in]";
      } else if (e.code === 4404) {
        msg = "[connection closed (4404): project no longer exists]";
      } else if (e.code === 4410) {
        msg = "[connection closed: SSH workspace is disconnected — reconnect first]";
      }
      term.write(`\r\n${msg}\r\n`);
      return;
    }
    const attempt = entry.reconnectAttempt + 1;
    entry.reconnectAttempt = attempt;
    const delay = reconnectDelayMs(attempt);
    term.write(
      `\r\n[connection lost (${String(e.code)}) — reconnecting in ${String(delay / 1000)}s, attempt ${String(attempt)}]\r\n`,
    );
    entry.reconnectTimer = setTimeout(() => {
      const cur = live.get(tabId);
      if (cur === undefined || cur.disposed) return;
      cur.reconnectTimer = undefined;
      cur.ws = attachWebSocket(tabId, projectId, term, cur.lastSize, true);
    }, delay);
  };

  return ws;
}

function teardown(id: string): void {
  const entry = live.get(id);
  if (entry === undefined) return;
  entry.disposed = true;
  if (entry.reconnectTimer !== undefined) clearTimeout(entry.reconnectTimer);
  live.delete(id);
  try {
    entry.observer.disconnect();
    entry.dataDisposable.dispose();
    entry.selectionDisposable.dispose();
  } catch {
    // ignore
  }
  try {
    entry.ws.onopen = null;
    entry.ws.onmessage = null;
    entry.ws.onclose = null;
    if (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING) {
      entry.ws.close(1000, "tab_closed");
    }
  } catch {
    // ignore
  }
  try {
    // Blur any focused textarea first so mobile WebViews never stall during IME composition.
    const active = document.activeElement;
    if (active instanceof HTMLElement && entry.term.element?.contains(active)) {
      active.blur();
    }
    entry.term.dispose();
  } catch {
    // ignore
  }
}

function cssVar(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}
