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
import { Check, ClipboardPaste, Copy, Trash2 } from "lucide-react";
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

function readTerminalTheme() {
  const background = cssVar("--bg-solid", "#1e1e2e");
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

interface Live {
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket;
  observer: ResizeObserver;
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
  entry.fit.fit();
  syncPtySize(entry, force);
}

function reconnectDelayMs(attempt: number): number {
  const seconds = [1, 2, 4, 8, 16, 30];
  return (seconds[Math.min(attempt, seconds.length - 1)] ?? 30) * 1000;
}

function isTerminalCloseCode(code: number): boolean {
  return code === 1000 || code === 4401 || code === 4404;
}

export function TerminalPanel({ open, onClose }: TerminalPanelProps) {
  const projectId = useSessionStore((s) => s.activeProjectId);
  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const openTab = useTerminalStore((s) => s.openTab);
  const closeTab = useTerminalStore((s) => s.closeTab);
  const setActiveTab = useTerminalStore((s) => s.setActiveTab);

  // Track virtual keyboard offset on mobile so the panel sits above it
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const [isMobile, setIsMobile] = useState(false);
  const [modifier, setModifier] = useState<TerminalModifier | null>(null);
  const ctrlActive = modifier === "ctrl";
  const [copied, setCopied] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);

  useEffect(() => {
    const checkMobile = () => setIsMobile(window.innerWidth <= 600);
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  // VisualViewport: track keyboard height for the bottom offset
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const offset = Math.max(0, window.innerHeight - vv.height);
      setKeyboardOffset(offset);
    };
    vv.addEventListener("resize", update);
    return () => vv.removeEventListener("resize", update);
  }, []);

  // Track selection state on the active terminal tab
  useEffect(() => {
    if (!activeTabId) return;
    const entry = live.get(activeTabId);
    if (!entry) return;
    setHasSelection(entry.term.hasSelection());
    const disp = entry.term.onSelectionChange(() => {
      setHasSelection(entry.term.hasSelection());
    });
    return () => disp.dispose();
  }, [activeTabId]);

  const projectTabs = tabs.filter((t) => t.projectId === projectId);
  const activeTab = projectTabs.find((t) => t.id === activeTabId) ?? projectTabs[0];

  const onNewTab = (): void => {
    if (projectId === undefined) return;
    openTab(projectId);
  };

  const onCloseTab = (id: string): void => {
    teardown(id);
    closeTab(id);
  };

  // On mobile: full-screen overlay. On desktop: bottom panel.
  const isFullScreen = isMobile && open;

  // Sends raw ANSI sequence directly to the active WebSocket
  const sendKey = (sequence: string) => {
    if (!activeTabId) return;
    const entry = live.get(activeTabId);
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
    if (!activeTabId) return;
    const entry = live.get(activeTabId);
    if (!entry) return;
    navigator.clipboard
      ?.readText()
      .then((text) => {
        if (text) pasteToTerminal(entry, text);
      })
      .catch((err) => {
        console.warn("[Terminal] Clipboard read error:", err);
      });
  }, [activeTabId]);

  const handleCopy = useCallback(() => {
    if (!activeTabId) return;
    const entry = live.get(activeTabId);
    if (entry && entry.term.hasSelection()) {
      const selected = entry.term.getSelection();
      navigator.clipboard?.writeText(selected).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }).catch(() => {});
    }
  }, [activeTabId]);

  const handleClear = useCallback(() => {
    if (!activeTabId) return;
    const entry = live.get(activeTabId);
    if (entry) {
      entry.term.clear();
      entry.term.focus();
    }
  }, [activeTabId]);

  return (
    <div
      className="terminal-panel-root"
      style={{
        display: open ? "flex" : "none",
        position: "fixed",
        zIndex: isFullScreen ? 300 : 100,
        flexDirection: "column",
        background: "var(--bg-solid, #1e1e2e)",
        overscrollBehavior: "none",
        transition: "bottom 0.15s ease",
        ...(isFullScreen
          ? {
              // Full-screen: cover the entire viewport above the keyboard
              inset: `0 0 ${keyboardOffset}px 0`,
              paddingTop: "env(safe-area-inset-top, 0px)",
              paddingBottom: keyboardOffset === 0 ? "env(safe-area-inset-bottom, 0px)" : 0,
            }
          : {
              // Desktop: bottom panel
              bottom: keyboardOffset,
              left: 0,
              right: 0,
              height: "35vh",
              minHeight: 180,
              borderTop: "1px solid var(--border-color, #313244)",
            }),
      }}
    >
      {/* Tab bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 8px",
          height: 32,
          fontSize: 12,
          color: "var(--text-dim, #6c7086)",
          userSelect: "none",
          flexShrink: 0,
          borderBottom: "1px solid var(--border-color, #313244)",
          background: "var(--bg-glass, rgba(255,255,255,0.04))",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 2, overflow: "hidden" }}>
          {projectTabs.length === 0 && (
            <span style={{ padding: "0 8px", fontSize: 11, fontStyle: "italic", color: "var(--text-dim)" }}>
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
            }}
            title="New terminal"
          >
            + New
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
          {/* Quick paste button */}
          <button
            type="button"
            onClick={handlePaste}
            className="terminal-action-btn"
            title="Paste from clipboard"
          >
            <ClipboardPaste size={12} />
            <span>Paste</span>
          </button>

          {/* Quick copy button */}
          <button
            type="button"
            onClick={handleCopy}
            disabled={!hasSelection}
            className="terminal-action-btn"
            style={{ opacity: hasSelection ? 1 : 0.4 }}
            title={copied ? "Copied!" : hasSelection ? "Copy selected text" : "Select text to copy"}
          >
            {copied ? <Check size={12} style={{ color: "var(--success, #22c55e)" }} /> : <Copy size={12} />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>

          {/* Clear button */}
          <button
            type="button"
            onClick={handleClear}
            className="terminal-action-btn"
            title="Clear terminal buffer"
          >
            <Trash2 size={12} />
          </button>

          <div style={{ width: 1, height: 14, background: "var(--border-color, #313244)", margin: "0 3px" }} />

          <button
            onClick={onClose}
            style={{
              all: "unset",
              cursor: "pointer",
              padding: "2px 6px",
              borderRadius: 4,
              fontSize: 13,
              color: "var(--text-dim, #6c7086)",
              lineHeight: 1,
            }}
            title="Close terminal panel"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Terminal hosts */}
      <div style={{ position: "relative", flex: 1, overflow: "hidden" }}>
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
            visible={t.projectId === projectId && t.id === activeTab?.id}
            modifier={t.id === activeTab?.id ? modifier : null}
            setModifier={setModifier}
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
}: {
  tab: TerminalTab;
  visible: boolean;
  modifier: TerminalModifier | null;
  setModifier: (v: TerminalModifier | null) => void;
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

  useEffect(() => {
    if (hostRef.current === null) return undefined;
    const host = hostRef.current;

    // Re-mount path: existing live entry — re-attach xterm to fresh host div
    const existing = live.get(tab.id);
    if (existing !== undefined) {
      try {
        const root = existing.term.element;
        if (root !== undefined && root.parentNode !== host) {
          host.appendChild(root);
        } else {
          existing.term.open(host);
        }
        disableBrowserTextAssist(host);
        fitAndSyncPty(existing, true);
      } catch {
        // transient
      }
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
        } catch {
          // ignore
        }
      };
    }

    // First mount: create xterm + WS with pre-estimated size and live theme sync
    const isMobileDevice = window.innerWidth <= 600;
    const fontSize = isMobileDevice ? 12 : 13;
    const estimate = estimateTerminalSize(host, TERMINAL_FONT_FAMILY, fontSize);
    const term = new Terminal({
      theme: readTerminalTheme(),
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize,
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

    const detachTouch = attachTerminalTouchGestures(host, term);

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

    const themeObserver = new MutationObserver(() => {
      term.options.theme = readTerminalTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-accent"],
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
      setShowCopyBtn(term.hasSelection());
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

    // Helper to select word at client coordinates and display callout popover
    const triggerWordSelection = (clientX: number, clientY: number) => {
      const screen = host.querySelector(".xterm-screen");
      if (screen) {
        // Dispatch synthetic double-click to select word under tap/hold
        const downEvt = new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
          detail: 2,
          button: 0,
        });
        screen.dispatchEvent(downEvt);
        const upEvt = new MouseEvent("mouseup", {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
          detail: 2,
          button: 0,
        });
        screen.dispatchEvent(upEvt);
      }

      const rect = host.getBoundingClientRect();
      const relX = Math.min(Math.max(10, clientX - rect.left - 60), Math.max(10, rect.width - 220));
      const relY = Math.min(Math.max(10, clientY - rect.top), rect.height - 40);

      const hasSel = term.hasSelection();
      const selText = hasSel ? term.getSelection() : "";

      setCallout({
        x: relX,
        y: relY,
        hasSelection: hasSel,
        selectedText: selText,
      });
    };

    // --- Touch Handling: Single-finger smooth scroll, 2-finger scroll, Double-tap & Long-press ---
    let touchStartX = 0;
    let touchStartY = 0;
    let lastTouchY = 0;
    let touchStartTime = 0;
    let isScrolling = false;
    let remainderPx = 0;
    const lineHeightPx = 16;
    let lastTapTime = 0;
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let twoFingerTouchY: number | null = null;
    let twoFingerRemainderPx = 0;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        const touch = e.touches[0];
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        lastTouchY = touch.clientY;
        touchStartTime = Date.now();
        isScrolling = false;
        remainderPx = 0;

        const now = Date.now();
        // Double-tap detected (within 320ms and within 15px)
        if (now - lastTapTime < 320) {
          if (longPressTimer) clearTimeout(longPressTimer);
          longPressTimer = null;
          lastTapTime = 0;
          triggerWordSelection(touch.clientX, touch.clientY);
          return;
        }
        lastTapTime = now;

        if (longPressTimer) clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => {
          if (!isScrolling) {
            triggerWordSelection(touch.clientX, touch.clientY);
          }
        }, 360);
      } else if (e.touches.length === 2) {
        if (longPressTimer) clearTimeout(longPressTimer);
        longPressTimer = null;
        twoFingerTouchY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        twoFingerRemainderPx = 0;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        const touch = e.touches[0];
        const dx = touch.clientX - touchStartX;
        const dy = touch.clientY - touchStartY;

        // If moved more than 8px, cancel long-press and do smooth vertical scroll
        if (Math.hypot(dx, dy) > 8) {
          if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
          }
          isScrolling = true;
          e.preventDefault(); // Stop native page bounce/pan
          const stepY = lastTouchY - touch.clientY;
          lastTouchY = touch.clientY;
          if (Math.abs(stepY) >= 1) {
            const totalPx = remainderPx + stepY;
            const lines = Math.trunc(totalPx / lineHeightPx);
            remainderPx = totalPx - lines * lineHeightPx;
            if (lines !== 0) term.scrollLines(lines);
          }
        }
      } else if (e.touches.length === 2 && twoFingerTouchY !== null) {
        e.preventDefault();
        const currentY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const stepY = twoFingerTouchY - currentY;
        twoFingerTouchY = currentY;
        if (Math.abs(stepY) >= 1) {
          const totalPx = twoFingerRemainderPx + stepY;
          const lines = Math.trunc(totalPx / lineHeightPx);
          twoFingerRemainderPx = totalPx - lines * lineHeightPx;
          if (lines !== 0) term.scrollLines(lines);
        }
      }
    };

    const onTouchEnd = (_e: TouchEvent) => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      twoFingerTouchY = null;
      if (!isScrolling && Date.now() - touchStartTime < 250) {
        // Quick tap: dismiss active callout
        setCallout(null);
        term.focus();
      }
    };

    const onTouchCancel = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      twoFingerTouchY = null;
      isScrolling = false;
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      const rect = host.getBoundingClientRect();
      const relX = Math.min(Math.max(10, e.clientX - rect.left - 60), Math.max(10, rect.width - 220));
      const relY = Math.min(Math.max(10, e.clientY - rect.top), rect.height - 40);

      const hasSel = term.hasSelection();
      const selText = hasSel ? term.getSelection() : "";

      setCallout({
        x: relX,
        y: relY,
        hasSelection: hasSel,
        selectedText: selText,
      });
    };

    host.addEventListener("contextmenu", onContextMenu as EventListener);

    live.set(tab.id, {
      term,
      fit,
      ws,
      observer,
      lastSize: initialSize,
      reconnectAttempt: 0,
      reconnectTimer: undefined,
      disposed: false,
      ctrlActive: false,
    });

    void dataDisposable;

    return () => {
      // Panel hidden: disconnect observers/gestures. WS + term survive.
      try {
        observer.disconnect();
        themeObserver.disconnect();
        detachTouch();
        host.removeEventListener("contextmenu", onContextMenu as EventListener);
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
        padding: "8px 10px 8px 12px",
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
                navigator.clipboard.writeText(entry.term.getSelection());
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
    const currentSize =
      entry !== undefined ? { cols: entry.term.cols, rows: entry.term.rows } : size;
    ws.send(JSON.stringify({ type: "resize", cols: currentSize.cols, rows: currentSize.rows }));
    if (entry !== undefined) {
      entry.lastSize = currentSize;
      entry.reconnectAttempt = 0;
    }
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
  } catch {
    // ignore
  }
  try {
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
