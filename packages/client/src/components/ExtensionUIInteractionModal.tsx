/**
 * ExtensionUIInteractionModal — renders extension UI bridge interactions
 * (select, confirm, input) as modal dialogs in the web GUI.
 *
 * When an extension command calls `ctx.ui.select()` / `ctx.ui.confirm()`
 * / `ctx.ui.input()`, the server sends an SSE event with type
 * `extension_ui_select` etc. The extension-ui-store captures it and this
 * component renders the appropriate dialog, collects user input, and
 * responds via `POST /extension-ui/respond`.
 */

import { useCallback, useEffect, useState } from "react";
import { ShieldAlert, Key, HelpCircle, Clock } from "lucide-react";
import { useExtensionUIStore, type ExtensionUIEvent } from "../stores/extension-ui-store";
import { respondExtensionUI } from "../lib/api-client";

interface Props {
  sessionId: string;
}

function getBlockedKindMeta(blockedKind?: string) {
  if (blockedKind === "permission") {
    return {
      label: "Permission Request",
      color: "var(--warning, #e5c07b)",
      bgColor: "rgba(229, 192, 123, 0.12)",
      borderColor: "rgba(229, 192, 123, 0.4)",
      isPermission: true,
      Icon: ShieldAlert,
    };
  }
  if (blockedKind === "auth") {
    return {
      label: "Authentication Required",
      color: "#61afef",
      bgColor: "rgba(97, 175, 239, 0.12)",
      borderColor: "rgba(97, 175, 239, 0.4)",
      isPermission: false,
      Icon: Key,
    };
  }
  return {
    label: "Question",
    color: "var(--text-secondary)",
    bgColor: "rgba(255, 255, 255, 0.05)",
    borderColor: "var(--border-color)",
    isPermission: false,
    Icon: HelpCircle,
  };
}

function TimeoutCountdown({ timeoutMs, onExpire }: { timeoutMs: number; onExpire: () => void }) {
  const [remaining, setRemaining] = useState(Math.ceil(timeoutMs / 1000));

  useEffect(() => {
    const start = Date.now();
    const interval = setInterval(() => {
      const left = Math.max(0, Math.ceil((timeoutMs - (Date.now() - start)) / 1000));
      setRemaining(left);
      if (left <= 0) {
        clearInterval(interval);
        onExpire();
      }
    }, 500);
    return () => clearInterval(interval);
  }, [timeoutMs, onExpire]);

  return (
    <span style={{ fontSize: 11, color: "var(--text-dim)", display: "inline-flex", alignItems: "center", gap: 4 }}>
      <Clock size={12} />
      <span>Auto-dismiss in {remaining}s</span>
    </span>
  );
}

export function ExtensionUIInteractionModal({ sessionId }: Props) {
  const activeInteraction = useExtensionUIStore((s) => s.activeInteraction);
  const clearInteraction = useExtensionUIStore((s) => s.clearInteraction);
  const cancelCommand = useExtensionUIStore((s) => s.cancelCommand);
  const commandRunning = useExtensionUIStore((s) => s.commandRunning);
  const [inputValue, setInputValue] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Cancel: tell the server the user dismissed, then clear client state.
  // Without the server cancel, the pending promise stays alive for 2 minutes
  // before timing out — leaving "Extension command running…" visible.
  const handleCancel = useCallback(() => {
    const inter = useExtensionUIStore.getState().activeInteraction;
    if (inter && 'requestId' in inter) {
      const reqId = (inter as { requestId: string }).requestId;
      respondExtensionUI(sessionId, reqId, "").catch(() => {});
    }
    clearInteraction();
    cancelCommand();
  }, [sessionId, cancelCommand, clearInteraction]);

  // Reset local state when interaction changes
  useEffect(() => {
    setInputValue("");
    setSelectedIndex(0);
  }, [activeInteraction?.type]);

  // Escape key dismiss
  useEffect(() => {
    if (activeInteraction === undefined && !commandRunning) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [activeInteraction, commandRunning, handleCancel]);

  if (activeInteraction === undefined) return null;

  // ── Confirmations, permissions, and small inline selects are rendered inline in ChatView ──
  const rawType = (activeInteraction as { type?: string }).type ?? "";
  const normalizedType = rawType.replace(/^extension_ui_/, "");
  const isPermission = activeInteraction.blockedKind === "permission";
  const isConfirm = normalizedType === "confirm";
  const isSmallSelect =
    normalizedType === "select" &&
    Array.isArray((activeInteraction as unknown as { options?: string[] }).options) &&
    (activeInteraction as unknown as { options: string[] }).options.length <= 4;

  if (isConfirm || isPermission || isSmallSelect) {
    return null;
  }

  // ── Handle select — server sends prefixed type "extension_ui_select"
  //    (store stores original prefixed type; TS type has short name — cast at runtime)
  const evType = (activeInteraction as { type: string } | undefined)?.type ?? "";
  if (evType === "extension_ui_select") { 
    const ev = activeInteraction as ExtensionUIEvent & {
      type: string;
      requestId: string;
      title: string;
      options: string[];
      blockedKind?: string;
      timeout?: number;
    };
    const meta = getBlockedKindMeta(ev.blockedKind);

    return (
      <div className="settings-overlay">
        <div
          className="settings-panel rewind-panel"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: 520,
            maxWidth: "92vw",
            height: "auto",
            maxHeight: "80vh",
            display: "flex",
            flexDirection: "column",
            boxShadow: meta.isPermission
              ? "0 12px 40px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(229, 192, 123, 0.35)"
              : "0 12px 40px rgba(0, 0, 0, 0.4)",
          }}
        >
          <header className="settings-header" style={{ borderBottom: "1px solid var(--border-color)", padding: "12px 16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
              <meta.Icon size={16} style={{ color: meta.color, flexShrink: 0 }} />
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {ev.title}
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  color: meta.color,
                  background: meta.bgColor,
                  border: `1px solid ${meta.borderColor}`,
                  borderRadius: 4,
                  padding: "1px 6px",
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                  marginLeft: 4,
                  flexShrink: 0,
                }}
              >
                {meta.label}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {typeof ev.timeout === "number" && ev.timeout > 0 && (
                <TimeoutCountdown timeoutMs={ev.timeout} onExpire={handleCancel} />
              )}
              <button onClick={handleCancel} className="settings-close" title="Cancel">
                ✕
              </button>
            </div>
          </header>
          <div className="settings-body" style={{ padding: "12px 16px", overflowY: "auto", flex: 1 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {ev.options.map((option, i) => {
                // Parse multi-line checkpoint items: first line is the label, rest is detail
                const lines = option.split("\n").filter(Boolean);
                const label = lines[0] ?? option;
                // Strip ANSI escape codes — browsers don't interpret them
                const detail = lines.slice(1).join(" ").trim().replace(/\u001b\[[0-9;]*m/g, '');
                return (
                  <button
                    key={i}
                    onClick={async (e) => {
                      e.stopPropagation();
                      clearInteraction();
                      try {
                        // Send the FULL option string — pi-rewind uses
                        // items.indexOf(selected) to find the checkpoint.
                        await respondExtensionUI(sessionId, ev.requestId, option);
                      } catch (err) {
                        console.error("Extension UI respond failed:", err);
                      }
                    }}
                    onMouseEnter={() => setSelectedIndex(i)}
                    style={{
                      display: "flex",
                      width: "100%",
                      alignItems: "flex-start",
                      gap: 10,
                      padding: "8px 10px",
                      borderRadius: 6,
                      border: i === selectedIndex ? "1px solid var(--accent-border)" : "1px solid transparent",
                      background: i === selectedIndex ? "var(--accent-subtle)" : "none",
                      cursor: "pointer",
                      textAlign: "left",
                      fontSize: 11,
                      fontFamily: "inherit",
                      color: "var(--text-primary)",
                      transition: "background 0.15s",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 22,
                        height: 22,
                        borderRadius: "50%",
                        background: "var(--bg-glass-hover)",
                        color: "var(--text-dim)",
                        fontSize: 10,
                        fontWeight: 700,
                        flexShrink: 0,
                        marginTop: 1,
                      }}
                    >
                      {i + 1}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {label}
                      </div>
                      {detail && (
                        <div
                          style={{
                            fontSize: 10,
                            color: "var(--text-dim)",
                            marginTop: 2,
                            fontFamily: "monospace",
                          }}
                        >
                          {detail}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
          <div style={{ padding: "8px 16px", borderTop: "1px solid var(--border-color)", fontSize: 10, color: "var(--text-dim)", textAlign: "center" }}>
            Select an option above
          </div>
        </div>
      </div>
    );
  }

  // ── Handle confirm ──
  if (evType === "extension_ui_confirm") {
    const ev = activeInteraction as ExtensionUIEvent & {
      type: string;
      requestId: string;
      title: string;
      message: string;
      blockedKind?: string;
      timeout?: number;
    };
    const meta = getBlockedKindMeta(ev.blockedKind);

    return (
      <div className="settings-overlay">
        <div
          className="settings-panel rewind-panel"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: 440,
            maxWidth: "92vw",
            height: "auto",
            minHeight: 0,
            boxShadow: meta.isPermission
              ? "0 12px 40px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(229, 192, 123, 0.35)"
              : "0 12px 40px rgba(0, 0, 0, 0.4)",
          }}
        >
          <header className="settings-header" style={{ borderBottom: "1px solid var(--border-color)", padding: "12px 16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
              <meta.Icon size={16} style={{ color: meta.color, flexShrink: 0 }} />
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {ev.title}
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  color: meta.color,
                  background: meta.bgColor,
                  border: `1px solid ${meta.borderColor}`,
                  borderRadius: 4,
                  padding: "1px 6px",
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                  marginLeft: 4,
                  flexShrink: 0,
                }}
              >
                {meta.label}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {typeof ev.timeout === "number" && ev.timeout > 0 && (
                <TimeoutCountdown timeoutMs={ev.timeout} onExpire={handleCancel} />
              )}
              <button onClick={handleCancel} className="settings-close" title="Cancel">
                ✕
              </button>
            </div>
          </header>
          <div className="settings-body" style={{ padding: "16px" }}>
            <div
              style={{
                fontSize: 13,
                color: "var(--text-secondary)",
                marginBottom: 20,
                lineHeight: 1.5,
                background: meta.isPermission ? "rgba(0, 0, 0, 0.25)" : "transparent",
                padding: meta.isPermission ? "12px 14px" : 0,
                borderRadius: 6,
                border: meta.isPermission ? "1px solid rgba(255, 255, 255, 0.08)" : "none",
                fontFamily: meta.isPermission && ev.message.includes("\n") ? "monospace" : "inherit",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {ev.message}
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  try { await respondExtensionUI(sessionId, ev.requestId, false); } catch (err) { console.error(err); }
                }}
                className="settings-tab"
                style={{ padding: "6px 16px", fontSize: 12, fontWeight: 500 }}
              >
                {meta.isPermission ? "Deny" : "No"}
              </button>
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  try { await respondExtensionUI(sessionId, ev.requestId, true); } catch (err) { console.error(err); }
                }}
                className="settings-tab settings-tab-active"
                style={{
                  padding: "6px 16px",
                  fontSize: 12,
                  fontWeight: 600,
                  background: meta.isPermission ? "var(--warning, #e5c07b)" : "var(--accent)",
                  color: meta.isPermission ? "#1e1e1e" : "var(--accent-text)",
                  border: "none",
                }}
              >
                {meta.isPermission ? "Allow / Approve" : "Yes"}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── Handle input ──
  if (evType === "extension_ui_input") {
    const ev = activeInteraction as ExtensionUIEvent & {
      type: string;
      requestId: string;
      title: string;
      placeholder: string;
      blockedKind?: string;
      timeout?: number;
    };
    const meta = getBlockedKindMeta(ev.blockedKind);

    return (
      <div className="settings-overlay">
        <div
          className="settings-panel rewind-panel"
          onClick={(e) => e.stopPropagation()}
          style={{ width: 440, maxWidth: "92vw", height: "auto", minHeight: 0 }}
        >
          <header className="settings-header" style={{ borderBottom: "1px solid var(--border-color)", padding: "12px 16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
              <meta.Icon size={16} style={{ color: meta.color, flexShrink: 0 }} />
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {ev.title}
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  color: meta.color,
                  background: meta.bgColor,
                  border: `1px solid ${meta.borderColor}`,
                  borderRadius: 4,
                  padding: "1px 6px",
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                  marginLeft: 4,
                  flexShrink: 0,
                }}
              >
                {meta.label}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {typeof ev.timeout === "number" && ev.timeout > 0 && (
                <TimeoutCountdown timeoutMs={ev.timeout} onExpire={handleCancel} />
              )}
              <button onClick={handleCancel} className="settings-close" title="Cancel">
                ✕
              </button>
            </div>
          </header>
          <div className="settings-body" style={{ padding: "16px" }}>
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={ev.placeholder}
              autoFocus
              style={{
                width: "100%",
                padding: "8px 10px",
                fontSize: 12,
                borderRadius: 6,
                border: "1px solid var(--border-color)",
                background: "var(--bg-glass)",
                color: "var(--text-primary)",
                outline: "none",
                fontFamily: "inherit",
                boxSizing: "border-box",
                marginBottom: 12,
              }}
              onKeyDown={async (e) => {
                if (e.key === "Enter") {
                  e.stopPropagation();
                  clearInteraction();
                  try { await respondExtensionUI(sessionId, ev.requestId, inputValue); } catch (err) { console.error(err); }
                }
                if (e.key === "Escape") {
                  handleCancel();
                }
              }}
            />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button
                onClick={handleCancel}
                className="settings-tab"
                style={{ padding: "6px 14px", fontSize: 12 }}
              >
                Cancel
              </button>
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  clearInteraction();
                  try { await respondExtensionUI(sessionId, ev.requestId, inputValue); } catch (err) { console.error(err); }
                }}
                className="settings-tab settings-tab-active"
                style={{ padding: "6px 14px", fontSize: 12 }}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
