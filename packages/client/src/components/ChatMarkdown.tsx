import { memo, useEffect, useMemo, useState, type HTMLAttributes, type ReactNode } from "react";
import { Check, Copy, ImageOff, LayoutPanelTop } from "lucide-react";
import { Highlight, Prism, type PrismTheme } from "prism-react-renderer";
import ReactMarkdown, { type Components } from "react-markdown";
import { useLayoutStore } from "../stores/layout-store";
import { useSessionStore } from "../stores/session-store";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";
import {
  closeIncompleteCodeFence,
  normalizeDisplayMath,
  normalizeInlineLatexMath,
} from "../lib/markdown";
import { parseAlert, AlertCard, MarkdownDetails, MarkdownSummary } from "./RenderedView.js";
import { MermaidBlock } from "./MermaidBlock.js";

// Register Bash/Shell syntax highlighting in Prism
if (!Prism.languages.bash) {
  const bashGrammar = {
    comment: { pattern: /(^|[\s#])#.*/, lookbehind: true },
    string: { pattern: /"(?:\\.|[^"\\\r\n])*"|'[^']*'/, greedy: true },
    variable: /\$(?:[a-zA-Z0-9_?#*@!$-]+|\{[^}]+\})/,
    function: /\b(?:ls|tail|head|grep|find|sed|awk|cat|mkdir|rm|cp|mv|chmod|chown|tar|gzip|gunzip|curl|wget|git|docker|npm|npx|node|python|ssh|scp|systemctl|journalctl|sudo|apt|brew|pnpm|yarn)\b/,
    keyword: /\b(?:if|then|else|elif|fi|for|while|until|do|done|in|case|esac|function|select|return|exit)\b/,
    builtin: /\b(?:alias|cd|echo|export|kill|pwd|read|set|shift|source|test|trap|type|ulimit|umask|unset)\b/,
    boolean: /\b(?:true|false)\b/,
    operator: /&&|\|\||;;|<<<?|>>?|[!=<>]=?|&|\||\+|-|\*|\//,
    punctuation: /[{}[\]();,]/,
  };
  Prism.languages.bash = bashGrammar;
  Prism.languages.sh = bashGrammar;
  Prism.languages.shell = bashGrammar;
  Prism.languages.zsh = bashGrammar;
}

type Props = { text: string; chatStyleBreaks?: boolean };

/**
 * Regex matching a <proposed_plan>...</proposed_plan> block (non-greedy).
 * Captures the inner content in group 1.
 */
const PROPOSED_PLAN_RE = /<proposed_plan>([\s\S]*?)<\/proposed_plan>/gi;

const LIGHT_RE = /^light/i;

// Flexoki-inspired Prism themes matching PiChamber's calm, unified code blocks.
const FLEXOKI_LIGHT_THEME: PrismTheme = {
  plain: { color: "#100f0f", backgroundColor: "transparent" },
  styles: [
    { types: ["comment", "prolog", "doctype", "cdata"], style: { color: "#878580", fontStyle: "italic" } },
    { types: ["punctuation"], style: { color: "#575653" } },
    { types: ["operator"], style: { color: "#6f6e69" } },
    { types: ["string", "char", "attr-value", "template-string"], style: { color: "#24837b" } },
    { types: ["number", "boolean", "constant", "symbol"], style: { color: "#5e409d" } },
    { types: ["keyword", "atrule", "important", "selector", "tag"], style: { color: "#205ea6" } },
    { types: ["function", "method", "builtin"], style: { color: "#bc5215" } },
    { types: ["class-name", "maybe-class-name"], style: { color: "#ad8301" } },
    { types: ["property", "attr-name"], style: { color: "#205ea6" } },
    { types: ["variable", "parameter"], style: { color: "#100f0f" } },
    { types: ["regex", "url"], style: { color: "#af3029" } },
    { types: ["inserted"], style: { color: "#66800b" } },
    { types: ["deleted"], style: { color: "#af3029" } },
  ],
};

const FLEXOKI_DARK_THEME: PrismTheme = {
  plain: { color: "#cecdc3", backgroundColor: "transparent" },
  styles: [
    { types: ["comment", "prolog", "doctype", "cdata"], style: { color: "#878580", fontStyle: "italic" } },
    { types: ["punctuation"], style: { color: "#9c9a92" } },
    { types: ["operator"], style: { color: "#b7b5ac" } },
    { types: ["string", "char", "attr-value", "template-string"], style: { color: "#3aa99f" } },
    { types: ["number", "boolean", "constant", "symbol"], style: { color: "#8b7ec8" } },
    { types: ["keyword", "atrule", "important", "selector", "tag"], style: { color: "#4385be" } },
    { types: ["function", "method", "builtin"], style: { color: "#da702c" } },
    { types: ["class-name", "maybe-class-name"], style: { color: "#d0a215" } },
    { types: ["property", "attr-name"], style: { color: "#66a0c8" } },
    { types: ["variable", "parameter"], style: { color: "#cecdc3" } },
    { types: ["regex", "url"], style: { color: "#d14d41" } },
    { types: ["inserted"], style: { color: "#879a39" } },
    { types: ["deleted"], style: { color: "#d14d41" } },
  ],
};

function useIsLightTheme(): boolean {
  const [isLight, setIsLight] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      const theme = document.documentElement.getAttribute("data-theme");
      if (theme && LIGHT_RE.test(theme)) return true;
    } catch {}
    return window.matchMedia?.("(prefers-color-scheme: light)")?.matches ?? false;
  });

  useEffect(() => {
    const root = document.documentElement;
    const read = () => {
      const theme = root.getAttribute("data-theme");
      setIsLight(!!(theme && LIGHT_RE.test(theme)));
    };
    read();
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const handler = () => read();
    mq?.addEventListener?.("change", handler);
    const obs = new MutationObserver(handler);
    root && obs.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      mq?.removeEventListener?.("change", handler);
      obs.disconnect();
    };
  }, []);

  return isLight;
}

export function HighlightedCode({
  code,
  language = "text",
  className = "",
  preRef,
}: {
  code: string;
  language?: string;
  className?: string;
  preRef?: React.RefObject<HTMLPreElement | null>;
}): ReactNode {
  const isLight = useIsLightTheme();
  const prismTheme = isLight ? FLEXOKI_LIGHT_THEME : FLEXOKI_DARK_THEME;
  const norm = language.toLowerCase();
  const lang = norm === "shell" || norm === "zsh" || norm === "sh" ? "bash" : norm;

  return (
    <Highlight code={code} language={lang} theme={prismTheme}>
      {({ style, tokens, getLineProps, getTokenProps }) => (
        <pre
          ref={preRef}
          className={className}
          style={{ ...style, background: "transparent" }}
        >
          {tokens.map((line, i) => {
            const lineProps = getLineProps({ line });
            return (
              <div key={i} {...lineProps}>
                {line.map((token, key) => {
                  const tokenProps = getTokenProps({ token });
                  return <span key={key} {...tokenProps} />;
                })}
              </div>
            );
          })}
        </pre>
      )}
    </Highlight>
  );
}

function ThemeAwareCode({ className, children, ...rest }: HTMLAttributes<HTMLElement>): ReactNode {
  const isLight = useIsLightTheme();

  const langMatch = /language-([\w-]+)/.exec(className ?? "");
  const code = String(children ?? "").replace(/\n$/, "");
  const isBlock = langMatch !== null || code.includes("\n");

  if (!isBlock) {
    return (
      <code className="inline-code" {...rest}>
        {children}
      </code>
    );
  }

  const rawLang = (langMatch?.[1] ?? "text").toLowerCase();
  const language = rawLang === "shell" || rawLang === "zsh" ? "bash" : rawLang;
  if (language === "mermaid") {
    return <MermaidBlock code={code} defaultMode="code" />;
  }

  const prismTheme = isLight ? FLEXOKI_LIGHT_THEME : FLEXOKI_DARK_THEME;
  const isPreviewable = ["html", "htm", "svg", "markdown", "md", "json"].includes(language);

  return (
    <div className="code-block-wrap">
      <div className="code-block-header">
        <span className="code-block-lang">{rawLang !== "text" ? rawLang : "code"}</span>
        <div className="code-block-actions">
          {isPreviewable && <OpenAsArtifactButton code={code} language={language} />}
          <CodeCopyButton code={code} isGrouped />
        </div>
      </div>
      <Highlight code={code} language={language} theme={prismTheme}>
        {({ style, tokens, getLineProps, getTokenProps }) => {
          const gutterWidth = `${Math.max(2, String(tokens.length).length)}ch`;
          return (
            <pre
              className="code-block"
              style={{
                ...style,
                background: "transparent",
                ["--code-gutter-w" as string]: gutterWidth,
              }}
            >
              {tokens.map((line, i) => {
                const lineProps = getLineProps({ line });
                return (
                  <div key={i} className="code-line-row">
                    <span className="code-line-number" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span
                      {...lineProps}
                      className={`code-line-content${lineProps.className ? ` ${lineProps.className}` : ""}`}
                    >
                      {line.map((token, key) => {
                        const tokenProps = getTokenProps({ token });
                        return <span key={key} {...tokenProps} />;
                      })}
                    </span>
                  </div>
                );
              })}
            </pre>
          );
        }}
      </Highlight>
    </div>
  );
}

function OpenAsArtifactButton({ code, language }: { code: string; language: string }) {
  const isMobile = useLayoutStore((s) => s.isMobile);
  const openArtifactViewer = useLayoutStore((s) => s.openArtifactViewer);
  const pushArtifact = useLayoutStore((s) => s.pushArtifact);
  const setExplorerTab = useLayoutStore((s) => s.setExplorerTab);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);

  const onClick = () => {
    let type: "html" | "svg" | "json" | "markdown" | "text" = "text";
    if (language === "html" || language === "htm") type = "html";
    else if (language === "svg") type = "svg";
    else if (language === "json") type = "json";
    else if (language === "markdown" || language === "md") type = "markdown";

    const id = `code-block-${Date.now()}`;
    const title = `${type.toUpperCase()} Preview`;
    pushArtifact({
      id,
      title,
      type,
      content: code,
      sessionId: activeSessionId || "chat",
    });
    openArtifactViewer(id, title, type);
    if (isMobile) {
      setExplorerTab(undefined);
    }
  };

  return (
    <button
      type="button"
      onClick={onClick}
      className="code-copy-btn"
      style={{ position: "static" }}
      title="Open preview in Artifacts panel"
      aria-label="Open preview in Artifacts panel"
    >
      <LayoutPanelTop size={13} />
    </button>
  );
}

function CodeCopyButton({ code, isGrouped }: { code: string; isGrouped?: boolean }) {
  const [copied, setCopied] = useState(false);
  const flash = () => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  const fallback = (text: string): void => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      flash();
    } catch {
      // Clipboard unavailable
    }
  };
  const onClick = () => {
    if (!code) return;
    const writeAsync = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    if (writeAsync !== undefined) {
      void writeAsync(code).then(flash).catch(() => fallback(code));
    } else {
      fallback(code);
    }
  };
  return (
    <button
      type="button"
      onClick={onClick}
      className="code-copy-btn"
      style={isGrouped ? { position: "static" } : undefined}
      title="Copy code block"
      aria-label="Copy code block"
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const [hasError, setHasError] = useState(false);

  if (src && (src.toLowerCase().endsWith(".html") || src.toLowerCase().endsWith(".htm"))) {
    return (
      <div
        style={{
          padding: "12px",
          border: "1px dashed var(--border)",
          borderRadius: "6px",
          margin: "12px 0",
          background: "var(--bg-subtle)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
          <span style={{ fontSize: "16px" }}>⚠️</span>
          <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>
            HTML Preview Blocked
          </span>
        </div>
        <p style={{ margin: 0, fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.4 }}>
          The agent attempted to embed <strong>{src.split("/").pop() || src}</strong> as an image. HTML files cannot be displayed this way. To view the live preview, open the <strong>Artifacts</strong> tab and click on the file.
        </p>
      </div>
    );
  }

  if (hasError || !src) {
    const label = alt || (src ? src.split("/").pop() : "Image unavailable");
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "6px",
          padding: "4px 10px",
          margin: "4px 0",
          fontSize: "12px",
          color: "var(--text-muted, #888)",
          background: "var(--bg-subtle, rgba(255,255,255,0.04))",
          border: "1px solid var(--border, rgba(255,255,255,0.1))",
          borderRadius: "6px",
          maxWidth: "100%",
          userSelect: "none",
        }}
        title={src ? `Unable to load: ${src}` : "Image unavailable"}
      >
        <ImageOff size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {label}
        </span>
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt ?? ""}
      loading="lazy"
      onError={() => setHasError(true)}
      style={{
        maxWidth: "100%",
        height: "auto",
        borderRadius: 4,
        boxShadow: "0 1px 4px rgba(0,0,0,0.1)",
        display: "inline-block",
      }}
    />
  );
}

const components: Components = {
  h1: ({ children }) => <h1 className="md-h1">{children}</h1>,
  h2: ({ children }) => <h2 className="md-h2">{children}</h2>,
  h3: ({ children }) => <h3 className="md-h3">{children}</h3>,
  h4: ({ children }) => <h4 className="md-h4">{children}</h4>,

  p: ({ children }) => <p className="md-p">{children}</p>,
  ul: ({ children }) => <ul className="md-ul">{children}</ul>,
  ol: ({ children }) => <ol className="md-ol">{children}</ol>,
  li: ({ children }) => <li className="md-li">{children}</li>,

  blockquote: ({ children }) => {
    const alert = parseAlert(children);
    if (alert) {
      return <AlertCard type={alert.type}>{alert.children}</AlertCard>;
    }
    return <blockquote className="md-blockquote">{children}</blockquote>;
  },
  hr: () => <hr className="md-hr" />,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="md-link">
      {children}
    </a>
  ),

  img: ({ src, alt }) => <MarkdownImage src={src} alt={alt} />,

  table: ({ children }) => (
    <div className="table-wrapper">
      <table className="md-table">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="md-th">{children}</th>,
  td: ({ children }) => <td className="md-td">{children}</td>,

  strong: ({ children }) => <strong className="md-strong">{children}</strong>,
  em: ({ children }) => <em>{children}</em>,

  code: ThemeAwareCode,
  pre: ({ children }) => <>{children}</>,
  details: MarkdownDetails,
  summary: MarkdownSummary,
};

const SAFE_STYLE_RE = /^(?:(?!position\s*:|z-index\s*:|url\s*\(|expression\s*\(|@import)[^;]+;?\s*)+$/i;

const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    div: [...(defaultSchema.attributes?.div ?? []), ["style", SAFE_STYLE_RE] as [string, ...unknown[]]],
    span: [...(defaultSchema.attributes?.span ?? []), ["style", SAFE_STYLE_RE] as [string, ...unknown[]]],
    strong: [...(defaultSchema.attributes?.strong ?? []), ["style", SAFE_STYLE_RE] as [string, ...unknown[]]],
    p: [...(defaultSchema.attributes?.p ?? []), ["style", SAFE_STYLE_RE] as [string, ...unknown[]]],
  },
  strip: [...(defaultSchema.strip || []), "iframe", "script", "object", "form", "style"],
} as any;

const htmlRehypePlugins: any[] = [
  rehypeRaw,
  [rehypeSanitize, sanitizeSchema],
  [rehypeKatex, { throwOnError: false, strict: false }],
];

/**
 * Styled card for <proposed_plan> blocks rendered by the pi-plan-mode extension.
 * Displays the inner plan content as markdown inside a bordered panel.
 */
function ProposedPlanCard({ content }: { content: string }) {
  return (
    <div
      style={{
        border: "1px solid var(--accent-subtle, rgba(255,255,255,0.12))",
        borderRadius: "var(--radius-md, 10px)",
        padding: "16px 20px",
        margin: "16px 0",
        background: "var(--bg-glass-strong, rgba(255,255,255,0.04))",
      }}
    >
      <div style={{
        fontSize: "11px",
        fontWeight: 600,
        textTransform: "uppercase",
        letterSpacing: "0.08em",
        color: "var(--text-dim, rgba(255,255,255,0.3))",
        marginBottom: "12px",
      }}>
        Proposed Plan
      </div>
      <ChatMarkdown text={content} />
    </div>
  );
}

/**
 * Split input text into an array of segments: either plain markdown strings
 * or ProposedPlanCard components (for <proposed_plan> blocks).
 */
function renderSegments(text: string): (string | ReactNode)[] {
  const segments: (string | ReactNode)[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  // Reset regex state
  PROPOSED_PLAN_RE.lastIndex = 0;

  while ((match = PROPOSED_PLAN_RE.exec(text)) !== null) {
    // Push leading plain text before this match
    if (match.index > lastIndex) {
      segments.push(text.slice(lastIndex, match.index));
    }
    // Push the card for the proposed plan block
    segments.push(<ProposedPlanCard key={match.index} content={match[1].trim()} />);
    lastIndex = match.index + match[0].length;
  }

  // Push any trailing plain text
  if (lastIndex < text.length) {
    segments.push(text.slice(lastIndex));
  }

  return segments.length > 0 ? segments : [text];
}

export const ChatMarkdown = memo(function ChatMarkdown({ text, chatStyleBreaks }: Props) {
  const plugins = chatStyleBreaks ? [remarkGfm, remarkMath, remarkBreaks] : [remarkGfm, remarkMath];

  const segments = useMemo(() => {
    const closedText = closeIncompleteCodeFence(text);
    const normalizedText = normalizeInlineLatexMath(normalizeDisplayMath(closedText));
    return renderSegments(normalizedText);
  }, [text]);

  const innerContent = segments.length === 1 && typeof segments[0] === "string" ? (
    <ReactMarkdown remarkPlugins={plugins} rehypePlugins={htmlRehypePlugins} components={components}>
      {segments[0] as string}
    </ReactMarkdown>
  ) : (
    segments.map((seg, i) =>
      typeof seg === "string" ? (
        <ReactMarkdown
          key={i}
          remarkPlugins={plugins}
          rehypePlugins={htmlRehypePlugins}
          components={components}
        >
          {seg}
        </ReactMarkdown>
      ) : (
        seg
      )
    )
  );

  return (
    <div className="md-root text-sm break-words" style={{ overflowWrap: "anywhere" }}>
      {innerContent}
    </div>
  );
});
