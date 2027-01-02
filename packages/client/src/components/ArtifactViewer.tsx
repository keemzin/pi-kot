/**
 * ArtifactViewer — slides beside the chat when an artifact is clicked in the list.
 * Features:
 * 1. Segmented Preview ↔ Code toggle
 * 2. Action toolbar: Copy, Download, Pop Out / Fullscreen, Refresh
 * 3. Canvas background toggle for HTML/SVG (Light, Dark, Checkerboard)
 * 4. Responsive mobile-friendly layout with back/close button
 * 5. Tab strip with auto-persistence of width and state
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useLayoutStore, type ArtifactItem, VIEWER_MIN_WIDTH } from "../stores/layout-store";
import { displayInSandbox } from "../lib/sandbox";
import { ChatMarkdown } from "./ChatMarkdown";
import { Highlight, themes as prismThemes } from "prism-react-renderer";
import { getUiSettings, updateUiSettings } from "../lib/api-client";
import {
  Eye,
  Code2,
  Copy,
  Check,
  Download,
  ExternalLink,
  RotateCw,
  X,
  ChevronLeft,
  Sun,
  Moon,
  Grid,
} from "lucide-react";

type CanvasTheme = "light" | "dark" | "checker";

/* ── Preview Renderers ── */

function wrapSandboxedPopupHtml(innerHtml: string, title: string): string {
  const csp = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none';";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>${escapeHtmlTitle(title)}</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#000;}iframe{border:none;width:100%;height:100%;display:block;}</style></head><body><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHtmlTitle(innerHtml)}"></iframe></body></html>`;
}

function SandboxPreview({
  item,
  renderKey,
  canvasTheme,
}: {
  item: ArtifactItem;
  renderKey: number;
  canvasTheme: CanvasTheme;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const bgStyle =
      canvasTheme === "light"
        ? "background:#ffffff;color:#111111;"
        : canvasTheme === "dark"
        ? "background:#1e1e2e;color:#cdd6f4;"
        : "background:transparent;";

    const html =
      item.type === "svg"
        ? `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtmlTitle(item.title)}</title>
           <style>
             html, body { margin:0; padding:16px; display:flex; align-items:center; justify-content:center; min-height:100vh; box-sizing:border-box; ${bgStyle} }
             svg { max-width:100%; max-height:100%; height:auto; }
           </style>
           </head><body>${item.content}</body></html>`
        : item.content;

    const cleanup = displayInSandbox(el, html, "allow-scripts", "transparent");
    return cleanup;
  }, [item, renderKey, canvasTheme]);

  const checkerBg =
    canvasTheme === "checker"
      ? {
          backgroundImage:
            "linear-gradient(45deg, rgba(128,128,128,0.12) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.12) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.12) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.12) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
          backgroundColor: "var(--bg-solid, #181825)",
        }
      : canvasTheme === "light"
      ? { backgroundColor: "#ffffff" }
      : { backgroundColor: "var(--bg-solid, #181825)" };

  return (
    <div
      ref={containerRef}
      style={{
        flex: 1,
        minHeight: 0,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        ...checkerBg,
      }}
    />
  );
}

function JsonPreview({ content }: { content: string }) {
  let formatted: string;
  try {
    formatted = JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    formatted = content;
  }
  return (
    <Highlight theme={prismThemes.nightOwl} code={formatted} language="json">
      {({ tokens, getLineProps, getTokenProps }) => (
        <pre
          style={{
            margin: 0,
            padding: "16px",
            fontSize: 12.5,
            lineHeight: 1.6,
            overflow: "auto",
            flex: 1,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
          }}
        >
          {tokens.map((line, i) => (
            <div key={i} {...getLineProps({ line })}>
              {line.map((token, j) => (
                <span key={j} {...getTokenProps({ token })} />
              ))}
            </div>
          ))}
        </pre>
      )}
    </Highlight>
  );
}

function TextPreview({ content }: { content: string }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: "16px",
        fontSize: 12.5,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        overflow: "auto",
        flex: 1,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        color: "var(--text-primary)",
        lineHeight: 1.6,
      }}
    >
      {content}
    </pre>
  );
}

function ImagePreview({ content }: { content: string }) {
  const isDataUri = /^data:image\//.test(content) || content.startsWith("http") || content.startsWith("/api/");
  const src = isDataUri ? content : `data:image/png;base64,${content}`;

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        overflow: "auto",
        background: "var(--bg-solid, #181825)",
      }}
    >
      <img
        src={src}
        alt="artifact"
        style={{
          maxWidth: "100%",
          maxHeight: "100%",
          borderRadius: 8,
          boxShadow: "0 8px 30px rgba(0,0,0,0.25)",
          objectFit: "contain",
        }}
      />
    </div>
  );
}

function CodeView({ item }: { item: ArtifactItem }) {
  const isLight = document.documentElement.getAttribute("data-theme")?.includes("light");
  const prismTheme = isLight ? prismThemes.vsLight : prismThemes.nightOwl;

  let language = "markup";
  if (item.type === "json") language = "json";
  else if (item.type === "markdown") language = "markdown";
  else if (item.type === "html" || item.type === "svg") language = "markup";
  else language = "text";

  let formattedCode = item.content;
  if (item.type === "json") {
    try {
      formattedCode = JSON.stringify(JSON.parse(item.content), null, 2);
    } catch {
      formattedCode = item.content;
    }
  }

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        background: isLight ? "#f8fafc" : "var(--bg-solid, #121218)",
      }}
    >
      <Highlight theme={prismTheme} code={formattedCode} language={language}>
        {({ tokens, getLineProps, getTokenProps }) => (
          <pre
            style={{
              margin: 0,
              padding: "16px 12px",
              fontSize: 12.5,
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
              lineHeight: 1.6,
              tabSize: 2,
            }}
          >
            {tokens.map((line, i) => (
              <div key={i} {...getLineProps({ line })} style={{ display: "flex" }}>
                <span
                  style={{
                    width: "36px",
                    textAlign: "right",
                    paddingRight: "14px",
                    userSelect: "none",
                    opacity: 0.35,
                    flexShrink: 0,
                    fontSize: 11,
                  }}
                >
                  {i + 1}
                </span>
                <span style={{ flex: 1, minWidth: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                  {line.map((token, j) => (
                    <span key={j} {...getTokenProps({ token })} />
                  ))}
                </span>
              </div>
            ))}
          </pre>
        )}
      </Highlight>
    </div>
  );
}

function escapeHtmlTitle(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildStandaloneMarkdownHtml(title: string, bodyHtml: string, isLight: boolean): string {
  const palette = isLight
    ? {
        bg: "#fafaf9",
        surface: "#f3f4f6",
        text: "#18181b",
        muted: "#52525b",
        border: "#e4e4e7",
        accent: "#2563eb",
        codeBg: "#f1f5f9",
        quoteBg: "#f4f4f5",
        rowAlt: "#f8fafc",
      }
    : {
        bg: "#141416",
        surface: "#1c1c20",
        text: "#ececf1",
        muted: "#a1a1aa",
        border: "#2e2e34",
        accent: "#60a5fa",
        codeBg: "#1e2028",
        quoteBg: "#1a1a1f",
        rowAlt: "#19191d",
      };

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;">
<title>${escapeHtmlTitle(title)}</title>
<style>
  :root { color-scheme: ${isLight ? "light" : "dark"}; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: ${palette.bg};
    color: ${palette.text};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Arabic", "Amiri", Roboto, Helvetica, Arial, sans-serif;
    font-size: 15.5px;
    line-height: 1.7;
    -webkit-font-smoothing: antialiased;
  }
  main {
    max-width: 820px;
    margin: 0 auto;
    padding: 36px 24px 64px;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  main :is(p, li, blockquote, h1, h2, h3, h4, h5, h6, td, th) {
    unicode-bidi: plaintext;
  }
  h1, h2, h3, h4, h5, h6 {
    margin: 1.5em 0 0.6em;
    line-height: 1.3;
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  h1 { font-size: 1.9em; padding-bottom: 0.3em; border-bottom: 1px solid ${palette.border}; margin-top: 0; }
  h2 { font-size: 1.45em; padding-bottom: 0.25em; border-bottom: 1px solid ${palette.border}; }
  h3 { font-size: 1.2em; }
  p { margin: 0 0 1em; }
  a { color: ${palette.accent}; text-decoration: none; }
  a:hover { text-decoration: underline; }
  ul, ol { margin: 0 0 1em; padding-inline-start: 1.6em; }
  li { margin: 0.25em 0; }
  blockquote {
    margin: 1em 0;
    padding: 0.6em 1em;
    border-inline-start: 3px solid ${palette.accent};
    background: ${palette.quoteBg};
    color: ${palette.muted};
    border-radius: 6px;
  }
  blockquote > :last-child { margin-bottom: 0; }
  hr { border: none; border-top: 1px solid ${palette.border}; margin: 1.8em 0; }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.88em;
    background: ${palette.codeBg};
    padding: 0.15em 0.38em;
    border-radius: 4px;
    border: 1px solid ${palette.border};
  }
  pre {
    margin: 1em 0;
    padding: 14px 16px;
    background: ${palette.codeBg};
    border: 1px solid ${palette.border};
    border-radius: 8px;
    overflow-x: auto;
    line-height: 1.5;
    direction: ltr;
    text-align: left;
  }
  pre code {
    background: none;
    border: none;
    padding: 0;
    font-size: 13.5px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 1.1em 0;
    display: block;
    overflow-x: auto;
    font-size: 0.94em;
  }
  th, td {
    border: 1px solid ${palette.border};
    padding: 8px 12px;
    text-align: start;
    vertical-align: top;
  }
  th { background: ${palette.surface}; font-weight: 600; }
  tbody tr:nth-child(even) { background: ${palette.rowAlt}; }
  img { max-width: 100%; height: auto; border-radius: 6px; }
  button, [role="button"] { display: none !important; }
  @media (max-width: 600px) {
    main { padding: 20px 16px 48px; }
    html, body { font-size: 15px; }
  }
</style>
</head>
<body>
<main dir="auto">${bodyHtml}</main>
</body>
</html>`;
}

function ArtifactContentRenderer({
  item,
  mode,
  renderKey,
  canvasTheme,
  markdownRef,
}: {
  item: ArtifactItem;
  mode: "preview" | "code";
  renderKey: number;
  canvasTheme: CanvasTheme;
  markdownRef?: React.RefObject<HTMLDivElement | null>;
}) {
  if (mode === "code" && item.type !== "image") {
    return <CodeView item={item} />;
  }

  switch (item.type) {
    case "html":
    case "svg":
      return <SandboxPreview item={item} renderKey={renderKey} canvasTheme={canvasTheme} />;
    case "markdown":
      return (
        <div
          ref={markdownRef}
          dir="auto"
          style={{ flex: 1, overflow: "auto", padding: "16px 20px", background: "var(--bg-primary)" }}
        >
          <ChatMarkdown text={item.content} />
        </div>
      );
    case "json":
      return <JsonPreview content={item.content} />;
    case "image":
      return <ImagePreview content={item.content} />;
    default:
      return <TextPreview content={item.content} />;
  }
}

/* ── Main Viewer ── */

const ARTIFACT_ICONS: Record<string, string> = {
  html: "◈",
  svg: "◇",
  markdown: "📝",
  json: "{}",
  text: "¶",
  image: "🖼",
};

export function ArtifactViewer() {
  const isMobile = useLayoutStore((s) => s.isMobile);
  const artifactItems = useLayoutStore((s) => s.artifactItems);
  const artifactViewerTabs = useLayoutStore((s) => s.artifactViewerTabs);
  const artifactViewerActiveId = useLayoutStore((s) => s.artifactViewerActiveId);
  const artifactViewerWidth = useLayoutStore((s) => s.artifactViewerWidth);
  const setArtifactViewerActiveId = useLayoutStore((s) => s.setArtifactViewerActiveId);
  const closeArtifactViewerTab = useLayoutStore((s) => s.closeArtifactViewerTab);
  const closeAllArtifactViewerTabs = useLayoutStore((s) => s.closeAllArtifactViewerTabs);
  const setArtifactViewerWidth = useLayoutStore((s) => s.setArtifactViewerWidth);

  const [mode, setMode] = useState<"preview" | "code">("preview");
  const [canvasTheme, setCanvasTheme] = useState<CanvasTheme>("checker");
  const [renderKey, setRenderKey] = useState<number>(0);
  const [copied, setCopied] = useState<boolean>(false);

  const resizeRef = useRef<{ startX: number; startW: number } | undefined>(undefined);
  const markdownRef = useRef<HTMLDivElement>(null);
  const [isResizing, setIsResizing] = useState(false);

  const activeTab =
    artifactViewerTabs.find((t) => t.id === artifactViewerActiveId) ??
    artifactViewerTabs[artifactViewerTabs.length - 1];

  const activeItem = activeTab
    ? artifactItems.find((a) => a.id === activeTab.id)
    : undefined;

  const hasViewer = artifactViewerTabs.length > 0;

  // Load width on mount
  useEffect(() => {
    let cancelled = false;
    getUiSettings()
      .then((s) => {
        if (cancelled) return;
        const w = (s as Record<string, unknown>).artifactViewerWidth;
        if (typeof w === "number" && w > 0) {
          setArtifactViewerWidth(w);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setArtifactViewerWidth]);

  // Resize handler
  const onResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      setIsResizing(true);
      resizeRef.current = { startX: e.clientX, startW: artifactViewerWidth };
      const onMove = (ev: MouseEvent) => {
        if (!resizeRef.current) return;
        const dx = ev.clientX - resizeRef.current.startX;
        setArtifactViewerWidth(resizeRef.current.startW - dx);
      };
      const onUp = () => {
        setIsResizing(false);
        resizeRef.current = undefined;
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        const finalW = useLayoutStore.getState().artifactViewerWidth;
        updateUiSettings({ artifactViewerWidth: finalW }).catch(() => {});
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    },
    [artifactViewerWidth, setArtifactViewerWidth],
  );

  // Actions
  const handleCopy = () => {
    if (!activeItem) return;
    navigator.clipboard
      .writeText(activeItem.content)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {
        const ta = document.createElement("textarea");
        ta.value = activeItem.content;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      });
  };

  const handleDownload = () => {
    if (!activeItem) return;
    let ext = "txt";
    let mime = "text/plain";
    if (activeItem.type === "html") {
      ext = "html";
      mime = "text/html";
    } else if (activeItem.type === "svg") {
      ext = "svg";
      mime = "image/svg+xml";
    } else if (activeItem.type === "json") {
      ext = "json";
      mime = "application/json";
    } else if (activeItem.type === "markdown") {
      ext = "md";
      mime = "text/markdown";
    } else if (activeItem.type === "image") {
      ext = "png";
      mime = "image/png";
    }

    const safeName = (activeItem.title || "artifact")
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const filename = safeName.endsWith(`.${ext}`) ? safeName : `${safeName}.${ext}`;

    if (activeItem.type === "image" && (activeItem.content.startsWith("http") || activeItem.content.startsWith("/api/"))) {
      const a = document.createElement("a");
      a.href = activeItem.content;
      a.download = filename;
      a.click();
      return;
    }

    const blob = new Blob([activeItem.content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handlePopOut = () => {
    if (!activeItem) return;
    if (activeItem.content.startsWith("http") || activeItem.content.startsWith("/api/")) {
      window.open(activeItem.content, "_blank");
      return;
    }
    let html = activeItem.content;
    if (activeItem.type === "markdown" && mode === "preview" && markdownRef.current) {
      const currentTheme = document.documentElement.getAttribute("data-theme") ?? "";
      const isLight = currentTheme === "light" || currentTheme === "light-warm";
      const doc = buildStandaloneMarkdownHtml(
        activeItem.title || "Markdown",
        markdownRef.current.innerHTML,
        isLight,
      );
      const blob = new Blob([doc], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return;
    }
    if (activeItem.type === "svg") {
      html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtmlTitle(activeItem.title)}</title>
        <style>body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#1e1e2e;}</style>
        </head><body>${activeItem.content}</body></html>`;
    } else if (activeItem.type === "markdown" || activeItem.type === "text" || activeItem.type === "json") {
      const blob = new Blob([activeItem.content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return;
    }
    const sandboxedPopup = wrapSandboxedPopupHtml(html, activeItem.title || "Artifact");
    const blob = new Blob([sandboxedPopup], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const outStyle: React.CSSProperties = isMobile
    ? {
        position: "fixed" as const,
        top: 50,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 130,
        background: "var(--bg-solid)",
        display: "flex",
        flexDirection: "column",
        transform: hasViewer ? "translateX(0)" : "translateX(100%)",
        transition: "transform 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
        willChange: "transform",
        overflow: "hidden",
      }
    : {
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: hasViewer ? artifactViewerWidth : 0,
        minWidth: hasViewer ? VIEWER_MIN_WIDTH : 0,
        overflow: "hidden",
        flexShrink: 0,
        position: "relative" as const,
        borderLeft: hasViewer ? "1px solid var(--border)" : "none",
        background: "var(--bg-solid)",
        transition: isResizing ? "none" : "width 0.2s cubic-bezier(0.16, 1, 0.3, 1), min-width 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
        willChange: "width",
        paddingTop: "var(--workspace-header-offset, 0px)",
      };

  return (
    <div style={outStyle}>
      {hasViewer && (
        <>
          {/* Resize handle (desktop only) */}
          {!isMobile && (
            <div
              onMouseDown={onResizeStart}
              className="artifact-viewer-resize-handle"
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
            />
          )}

          {/* ── Top Header Bar ── */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              borderBottom: "1px solid var(--border)",
              background: "var(--bg-glass-strong, rgba(20,20,28,0.7))",
              backdropFilter: "blur(12px)",
              flexShrink: 0,
            }}
          >
            {/* Top row: Back/title (mobile) + Actions */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: isMobile ? "8px 10px" : "6px 10px",
                gap: 8,
                minHeight: 40,
                boxSizing: "border-box",
              }}
            >
              {/* Left side */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => closeAllArtifactViewerTabs()}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      background: "var(--bg-glass)",
                      border: "1px solid var(--border)",
                      color: "var(--text-primary)",
                      padding: "5px 10px",
                      borderRadius: "var(--radius-sm, 6px)",
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    <ChevronLeft size={14} />
                    <span>Back</span>
                  </button>
                )}

                {/* Title badge */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "var(--text-primary)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={activeItem?.title}
                >
                  <span style={{ color: "var(--accent-text)", flexShrink: 0 }}>
                    {ARTIFACT_ICONS[activeItem?.type ?? ""] ?? "◈"}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                    {activeItem?.title || "Artifact"}
                  </span>
                </div>
              </div>

              {/* Right side: Action toolbar */}
              <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                {/* Mode Segmented Toggle: [ Preview | Code ] */}
                {activeItem?.type !== "image" && (
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      background: "var(--bg-glass, rgba(255,255,255,0.06))",
                      border: "1px solid var(--border)",
                      borderRadius: "var(--radius-sm, 6px)",
                      padding: "2px",
                      marginRight: 4,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setMode("preview")}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: isMobile ? "4px 8px" : "3px 8px",
                        fontSize: 11,
                        fontWeight: mode === "preview" ? 600 : 400,
                        border: "none",
                        borderRadius: 4,
                        background: mode === "preview" ? "var(--accent)" : "transparent",
                        color: mode === "preview" ? "#ffffff" : "var(--text-secondary)",
                        cursor: "pointer",
                        transition: "all 0.15s ease",
                      }}
                      title="Rendered visual preview"
                    >
                      <Eye size={12} />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode("code")}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: isMobile ? "4px 8px" : "3px 8px",
                        fontSize: 11,
                        fontWeight: mode === "code" ? 600 : 400,
                        border: "none",
                        borderRadius: 4,
                        background: mode === "code" ? "var(--accent)" : "transparent",
                        color: mode === "code" ? "#ffffff" : "var(--text-secondary)",
                        cursor: "pointer",
                        transition: "all 0.15s ease",
                      }}
                      title="Inspect source code"
                    >
                      <Code2 size={12} />
                      <span>Code</span>
                    </button>
                  </div>
                )}

                {/* Canvas background toggle (HTML/SVG in Preview mode) */}
                {mode === "preview" && (activeItem?.type === "html" || activeItem?.type === "svg") && (
                  <button
                    type="button"
                    onClick={() => {
                      setCanvasTheme((cur) => (cur === "checker" ? "light" : cur === "light" ? "dark" : "checker"));
                    }}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 28,
                      height: 28,
                      background: "transparent",
                      border: "1px solid var(--border)",
                      borderRadius: 4,
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                    }}
                    title={`Canvas Background: ${canvasTheme} (Click to switch)`}
                  >
                    {canvasTheme === "checker" ? (
                      <Grid size={13} />
                    ) : canvasTheme === "light" ? (
                      <Sun size={13} />
                    ) : (
                      <Moon size={13} />
                    )}
                  </button>
                )}

                {/* Reload (HTML/SVG in Preview mode) */}
                {mode === "preview" && (activeItem?.type === "html" || activeItem?.type === "svg") && (
                  <button
                    type="button"
                    onClick={() => setRenderKey((k) => k + 1)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 28,
                      height: 28,
                      background: "transparent",
                      border: "1px solid var(--border)",
                      borderRadius: 4,
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                    }}
                    title="Reload preview"
                  >
                    <RotateCw size={13} />
                  </button>
                )}

                {/* Copy button */}
                <button
                  type="button"
                  onClick={handleCopy}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 28,
                    height: 28,
                    background: copied ? "var(--success-subtle, rgba(46, 213, 115, 0.15))" : "transparent",
                    border: "1px solid var(--border)",
                    borderRadius: 4,
                    color: copied ? "var(--success, #2ed573)" : "var(--text-secondary)",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                  }}
                  title={copied ? "Copied!" : "Copy content"}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                </button>

                {/* Download button */}
                <button
                  type="button"
                  onClick={handleDownload}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 28,
                    height: 28,
                    background: "transparent",
                    border: "1px solid var(--border)",
                    borderRadius: 4,
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                  }}
                  title="Download artifact file"
                >
                  <Download size={13} />
                </button>

                {/* Pop out to new window */}
                <button
                  type="button"
                  onClick={handlePopOut}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 28,
                    height: 28,
                    background: "transparent",
                    border: "1px solid var(--border)",
                    borderRadius: 4,
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                  }}
                  title="Open in new window / full page"
                >
                  <ExternalLink size={13} />
                </button>

                {/* Close Viewer */}
                {!isMobile && (
                  <button
                    type="button"
                    onClick={() => closeAllArtifactViewerTabs()}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 28,
                      height: 28,
                      background: "transparent",
                      border: "none",
                      color: "var(--text-dim)",
                      cursor: "pointer",
                      marginLeft: 2,
                    }}
                    title="Close artifact viewer"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
            </div>

            {/* Bottom row: Tabs strip (if > 1 tab or desktop) */}
            {artifactViewerTabs.length > 1 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "2px",
                  padding: "0 8px 4px 8px",
                  overflowX: "auto",
                  minHeight: "30px",
                  boxSizing: "border-box",
                }}
              >
                {artifactViewerTabs.map((tab) => {
                  const isActive = tab.id === artifactViewerActiveId;
                  return (
                    <div
                      key={tab.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                        padding: "3px 8px",
                        fontSize: "11.5px",
                        fontWeight: isActive ? 600 : 400,
                        whiteSpace: "nowrap",
                        borderRadius: "var(--radius-xs, 4px)",
                        background: isActive ? "var(--accent-subtle)" : "transparent",
                        color: isActive ? "var(--accent-text)" : "var(--text-secondary)",
                        cursor: "pointer",
                        flexShrink: 0,
                        borderBottom: isActive ? "2px solid var(--accent-text)" : "2px solid transparent",
                        transition: "all 0.12s ease",
                      }}
                      onClick={() => setArtifactViewerActiveId(tab.id)}
                    >
                      <span>{ARTIFACT_ICONS[tab.type] ?? "◈"}</span>
                      <span style={{ maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {tab.title}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeArtifactViewerTab(tab.id);
                        }}
                        style={{
                          background: "none",
                          border: "none",
                          color: "var(--text-dim)",
                          cursor: "pointer",
                          padding: "1px 2px",
                          display: "inline-flex",
                          alignItems: "center",
                          opacity: 0.6,
                        }}
                        title="Close tab"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ── Content Viewport ── */}
          <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
            {activeItem ? (
              <ArtifactContentRenderer
                key={`${activeItem.id}-${renderKey}`}
                item={activeItem}
                mode={mode}
                renderKey={renderKey}
                canvasTheme={canvasTheme}
                markdownRef={markdownRef}
              />
            ) : (
              <div
                style={{
                  flex: 1,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--text-tertiary)",
                  fontSize: 13,
                }}
              >
                Artifact not found
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
