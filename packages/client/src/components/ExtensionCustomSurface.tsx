import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Terminal, X, Keyboard } from "lucide-react";
import { encodeKeyboardEvent, parseAnsiLine, type AnsiStyle } from "../lib/ansi-lines";
import {
  closeExtensionCustomSurface,
  resizeExtensionCustomSurface,
  sendExtensionCustomInput,
} from "../lib/api-client";
import { useExtensionUIStore } from "../stores/extension-ui-store";
import { useLayoutStore } from "../stores/layout-store";

function ansiStyleToCss(style: AnsiStyle): React.CSSProperties {
  const css: React.CSSProperties = {};
  if (style.inverse) {
    css.color = style.bg ?? "var(--bg-solid, #111)";
    css.backgroundColor = style.fg ?? "var(--text-primary, #e5e7eb)";
  } else {
    if (style.fg) css.color = style.fg;
    if (style.bg) css.backgroundColor = style.bg;
  }
  if (style.bold) css.fontWeight = 700;
  if (style.dim) css.opacity = 0.68;
  if (style.italic) css.fontStyle = "italic";
  const decorations: string[] = [];
  if (style.underline) decorations.push("underline");
  if (style.strikethrough) decorations.push("line-through");
  if (decorations.length > 0) css.textDecoration = decorations.join(" ");
  return css;
}

const MOBILE_KEYS: Array<{ label: string; data: string; title: string }> = [
  { label: "Esc", data: "\x1b", title: "Escape" },
  { label: "Tab", data: "\t", title: "Tab" },
  { label: "↑", data: "\x1b[A", title: "Up" },
  { label: "↓", data: "\x1b[B", title: "Down" },
  { label: "←", data: "\x1b[D", title: "Left" },
  { label: "→", data: "\x1b[C", title: "Right" },
  { label: "Space", data: " ", title: "Space" },
  { label: "Enter", data: "\r", title: "Enter" },
];

export function ExtensionCustomSurface({ sessionId }: { sessionId: string }) {
  const surface = useExtensionUIStore((s) => s.activeCustomSurface);
  const clearCustomSurface = useExtensionUIStore((s) => s.clearCustomSurface);
  const isMobile = useLayoutStore((s) => s.isMobile);

  const screenRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const lastColsRef = useRef<number>(0);
  const [focused, setFocused] = useState(false);
  const [closing, setClosing] = useState(false);
  const [mobileTypeOpen, setMobileTypeOpen] = useState(false);
  const [mobileDraft, setMobileDraft] = useState("");

  const activeSurface = surface && surface.sessionId === sessionId ? surface : undefined;

  const parsedLines = useMemo(
    () => (activeSurface ? activeSurface.lines.map((line) => parseAnsiLine(line)) : []),
    [activeSurface?.lines],
  );

  // Auto-focus surface on open so desktop keyboard navigation works immediately.
  useEffect(() => {
    if (!activeSurface || isMobile) return;
    screenRef.current?.focus();
  }, [activeSurface?.surfaceId, isMobile]);

  // Measure visible column count and notify the server host when it changes.
  useEffect(() => {
    if (!activeSurface) return;
    const el = screenRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const reportSize = () => {
      const charWidth = measureRef.current?.getBoundingClientRect().width || 7.2;
      const available = Math.max(120, el.clientWidth - 20);
      const cols = Math.max(28, Math.min(200, Math.floor(available / charWidth)));
      if (cols === lastColsRef.current) return;
      lastColsRef.current = cols;
      void resizeExtensionCustomSurface(sessionId, activeSurface.surfaceId, cols).catch(() => {});
    };

    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(reportSize, 150);
    };

    schedule();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : undefined;
    ro?.observe(el);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      ro?.disconnect();
    };
  }, [activeSurface?.surfaceId, sessionId]);

  const sendData = useCallback(
    (data: string) => {
      if (!activeSurface) return;
      void sendExtensionCustomInput(
        sessionId,
        activeSurface.surfaceId,
        data,
        lastColsRef.current > 0 ? lastColsRef.current : undefined,
      ).catch((err) => {
        // If server already dropped the surface, clear local state cleanly.
        if (String(err).includes("404") || String(err).includes("surface_not_found")) {
          clearCustomSurface(activeSurface.surfaceId);
        }
      });
    },
    [activeSurface, sessionId, clearCustomSurface],
  );

  const handleClose = useCallback(() => {
    if (!activeSurface || closing) return;
    setClosing(true);
    void closeExtensionCustomSurface(sessionId, activeSurface.surfaceId)
      .catch(() => {
        clearCustomSurface(activeSurface.surfaceId);
      })
      .finally(() => {
        setClosing(false);
      });
  }, [activeSurface, closing, sessionId, clearCustomSurface]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const seq = encodeKeyboardEvent(e);
    if (seq === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    sendData(seq);
  };

  const handleMobileSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mobileDraft.length > 0) {
      sendData(mobileDraft);
      setMobileDraft("");
    }
    sendData("\r");
  };

  if (!activeSurface) return null;

  return (
    <div className={`ext-custom-surface${focused ? " is-focused" : ""}`}>
      <div className="ext-custom-header">
        <div className="ext-custom-title">
          <Terminal size={13} aria-hidden="true" />
          <span>Interactive Extension</span>
          {!isMobile && (
            <span className="ext-custom-hint">
              {focused ? "Keyboard active" : "Click to focus"}
            </span>
          )}
        </div>
        <div className="ext-custom-header-actions">
          {isMobile && (
            <button
              type="button"
              className={`ext-custom-btn${mobileTypeOpen ? " is-active" : ""}`}
              onClick={() => setMobileTypeOpen((v) => !v)}
              title="Type text"
              aria-label="Type text"
            >
              <Keyboard size={13} />
            </button>
          )}
          <button
            type="button"
            className="ext-custom-btn ext-custom-close"
            onClick={handleClose}
            disabled={closing}
            title="Send Esc / Close"
          >
            <X size={13} />
            <span>Esc</span>
          </button>
        </div>
      </div>

      <div
        ref={screenRef}
        className="ext-custom-screen"
        tabIndex={0}
        role="application"
        aria-label="Interactive extension terminal surface"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={() => screenRef.current?.focus()}
        onKeyDown={handleKeyDown}
      >
        {/* Hidden single-character probe for monospace column calculation */}
        <span ref={measureRef} className="ext-custom-probe" aria-hidden="true">
          0
        </span>
        {parsedLines.length === 0 ? (
          <div className="ext-custom-empty">Waiting for extension UI…</div>
        ) : (
          parsedLines.map((spans, lineIdx) => (
            <div key={lineIdx} className="ext-custom-line">
              {spans.length === 0
                ? "\u00a0"
                : spans.map((span, spanIdx) => (
                    <span key={spanIdx} style={ansiStyleToCss(span.style)}>
                      {span.text}
                    </span>
                  ))}
            </div>
          ))
        )}
      </div>

      {isMobile && mobileTypeOpen && (
        <form className="ext-custom-type-bar" onSubmit={handleMobileSubmit}>
          <input
            type="text"
            className="ext-custom-type-input"
            value={mobileDraft}
            onChange={(e) => setMobileDraft(e.target.value)}
            placeholder="Type text to send…"
            autoFocus
          />
          <button
            type="button"
            className="ext-custom-btn"
            onClick={() => sendData("\x7f")}
          >
            ⌫
          </button>
          <button type="submit" className="ext-custom-btn ext-custom-send">
            Send
          </button>
        </form>
      )}

      <div className="ext-custom-keybar">
        {MOBILE_KEYS.map((k) => (
          <button
            key={k.label}
            type="button"
            className="ext-custom-key"
            title={k.title}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => sendData(k.data)}
          >
            {k.label}
          </button>
        ))}
      </div>
    </div>
  );
}
