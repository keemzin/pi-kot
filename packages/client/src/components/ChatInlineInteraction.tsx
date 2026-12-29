/**
 * ChatInlineInteraction — renders extension UI prompts (especially permission
 * requests and confirmations) inline in the chat transcript flow.
 *
 * Replaces the disruptive fullscreen modal overlay with an in-chat card matching
 * the native SDK/TUI experience (e.g. `Dangerous Command Intercepted` with Allow / Deny).
 */

import { useCallback, useEffect, useState } from "react";
import { ShieldAlert, Clock, Check, X, AlertCircle } from "lucide-react";
import { useExtensionUIStore, type ExtensionUIInteraction } from "../stores/extension-ui-store";
import { respondExtensionUI } from "../lib/api-client";

interface Props {
  sessionId: string;
}

export function ChatInlineInteraction({ sessionId }: Props) {
  const activeInteraction = useExtensionUIStore((s) => s.activeInteraction);
  const clearInteraction = useExtensionUIStore((s) => s.clearInteraction);

  // If no interaction or belongs to another session, do not render
  const evSessionId = (activeInteraction as unknown as { sessionId?: string })?.sessionId;
  if (!activeInteraction || (evSessionId && evSessionId !== sessionId)) {
    return null;
  }

  // Determine normalized event type
  const rawType = (activeInteraction as { type?: string }).type ?? "";
  const eventType = rawType.replace(/^extension_ui_/, "");

  // Only render inline if it's a confirm, a permission block, or a small inline select (<= 4 options)
  const isConfirm = eventType === "confirm";
  const isPermission = activeInteraction.blockedKind === "permission";
  const isSmallSelect =
    eventType === "select" &&
    Array.isArray((activeInteraction as unknown as { options?: string[] }).options) &&
    (activeInteraction as unknown as { options: string[] }).options.length <= 4;

  if (!isConfirm && !isPermission && !isSmallSelect) {
    // Large selects (like /rewind checkpoints) and complex inputs are handled by the modal
    return null;
  }

  return (
    <InlineCard
      key={(activeInteraction as unknown as { requestId: string }).requestId}
      sessionId={sessionId}
      interaction={activeInteraction}
      eventType={eventType}
      isPermission={isPermission}
      onDismiss={clearInteraction}
    />
  );
}

function InlineCard({
  sessionId,
  interaction,
  eventType,
  isPermission,
  onDismiss,
}: {
  sessionId: string;
  interaction: ExtensionUIInteraction;
  eventType: string;
  isPermission: boolean;
  onDismiss: () => void;
}) {
  const reqId = interaction.requestId;
  const title = (interaction as unknown as { title?: string }).title ?? "Action Confirmation";
  const message =
    (interaction as unknown as { message?: string }).message ??
    (interaction as unknown as { placeholder?: string }).placeholder ??
    "";
  const timeoutMs = (interaction as unknown as { timeout?: number }).timeout;
  const options = (interaction as unknown as { options?: string[] }).options;
  const isSmallSelect = eventType === "select" && Array.isArray(options) && options.length <= 4;

  const [remainingSecs, setRemainingSecs] = useState<number | undefined>(() =>
    typeof timeoutMs === "number" && timeoutMs > 0 ? Math.ceil(timeoutMs / 1000) : undefined,
  );
  const [submitting, setSubmitting] = useState(false);

  // Auto-scroll into view when mounted
  useEffect(() => {
    const el = document.getElementById(`inline-ext-${reqId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [reqId]);

  // Submit response handler
  const handleRespond = useCallback(
    async (value: unknown) => {
      if (submitting) return;
      setSubmitting(true);
      // Immediately clear the prompt from UI (optimistic dismissal)
      onDismiss();
      try {
        await respondExtensionUI(sessionId, reqId, value);
      } catch (err) {
        console.error("Extension UI respond failed:", err);
      }
    },
    [sessionId, reqId, submitting, onDismiss],
  );

  // Timeout countdown
  useEffect(() => {
    if (remainingSecs === undefined || remainingSecs <= 0) return;
    const interval = setInterval(() => {
      setRemainingSecs((prev) => {
        if (prev === undefined || prev <= 1) {
          clearInterval(interval);
          // Timed out: auto-deny
          handleRespond(eventType === "confirm" ? false : null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [remainingSecs, eventType, handleRespond]);

  // Keyboard navigation: Enter / Y = Allow, Esc / N = Deny
  useEffect(() => {
    if (eventType !== "confirm") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Enter" || e.key === "y" || e.key === "Y") {
        e.preventDefault();
        handleRespond(true);
      } else if (e.key === "Escape" || e.key === "n" || e.key === "N") {
        e.preventDefault();
        handleRespond(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [eventType, handleRespond]);

  const accentColor = isPermission ? "var(--warning, #e5c07b)" : "var(--accent, #61afef)";
  const borderColor = isPermission ? "rgba(229, 192, 123, 0.45)" : "var(--accent-border, rgba(97, 175, 239, 0.35))";
  const badgeBg = isPermission ? "rgba(229, 192, 123, 0.15)" : "rgba(97, 175, 239, 0.15)";

  return (
    <div
      id={`inline-ext-${reqId}`}
      className="chat-inline-interaction"
      style={{
        margin: "12px 0 16px",
        borderRadius: 8,
        background: "var(--bg-glass-strong, rgba(28, 28, 30, 0.85))",
        border: `1px solid ${borderColor}`,
        boxShadow: "0 6px 24px rgba(0, 0, 0, 0.3)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        padding: "14px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        maxWidth: "var(--chat-max-width)",
        width: "100%",
        boxSizing: "border-box",
        animation: "fadeSlideIn 0.15s ease-out",
      }}
    >
      {/* Header row */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          {isPermission ? (
            <ShieldAlert size={17} style={{ color: accentColor, flexShrink: 0 }} />
          ) : (
            <AlertCircle size={17} style={{ color: accentColor, flexShrink: 0 }} />
          )}
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: "var(--text-primary)",
              letterSpacing: "-0.01em",
            }}
          >
            {title}
          </span>
          {isPermission && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: accentColor,
                background: badgeBg,
                border: `1px solid ${borderColor}`,
                borderRadius: 4,
                padding: "1px 6px",
                letterSpacing: "0.04em",
                textTransform: "uppercase",
              }}
            >
              Permission
            </span>
          )}
        </div>

        {remainingSecs !== undefined && remainingSecs > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              color: "var(--text-dim, #888)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <Clock size={12} />
            <span>({remainingSecs}s)</span>
          </div>
        )}
      </div>

      {/* Message / Command Body */}
      {message && (
        <div
          style={{
            background: "rgba(0, 0, 0, 0.35)",
            border: "1px solid rgba(255, 255, 255, 0.08)",
            borderRadius: 6,
            padding: "10px 12px",
            fontFamily: "var(--font-mono, ui-monospace, monospace)",
            fontSize: 12,
            lineHeight: 1.5,
            color: "var(--text-primary)",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            maxHeight: 200,
            overflowY: "auto",
          }}
        >
          {message}
        </div>
      )}

      {/* Actions */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 10,
          marginTop: 2,
        }}
      >
        {eventType === "confirm" ? (
          <>
            <button
              type="button"
              onClick={() => handleRespond(false)}
              disabled={submitting}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 14px",
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 500,
                background: "transparent",
                border: "1px solid var(--border-color, rgba(255, 255, 255, 0.15))",
                color: "var(--text-secondary, #aaa)",
                cursor: "pointer",
                transition: "all 0.15s ease",
              }}
            >
              <X size={13} />
              <span>Deny</span>
              <kbd
                style={{
                  fontSize: 10,
                  opacity: 0.65,
                  padding: "0 4px",
                  background: "rgba(255, 255, 255, 0.08)",
                  borderRadius: 3,
                }}
              >
                Esc
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => handleRespond(true)}
              disabled={submitting}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 16px",
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 600,
                background: accentColor,
                color: isPermission ? "#181818" : "#ffffff",
                border: "none",
                cursor: "pointer",
                boxShadow: "0 2px 8px rgba(0, 0, 0, 0.2)",
                transition: "all 0.15s ease",
              }}
            >
              <Check size={14} />
              <span>Allow</span>
              <kbd
                style={{
                  fontSize: 10,
                  opacity: 0.8,
                  padding: "0 4px",
                  background: isPermission ? "rgba(0, 0, 0, 0.2)" : "rgba(255, 255, 255, 0.2)",
                  borderRadius: 3,
                }}
              >
                ↵
              </kbd>
            </button>
          </>
        ) : isSmallSelect && Array.isArray(options) ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", width: "100%", justifyContent: "flex-end" }}>
            {options.map((option, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => handleRespond(option)}
                disabled={submitting}
                style={{
                  padding: "6px 14px",
                  borderRadius: 6,
                  fontSize: 12,
                  fontWeight: 500,
                  background: "var(--bg-glass-hover, rgba(255, 255, 255, 0.08))",
                  border: "1px solid var(--border-color, rgba(255, 255, 255, 0.15))",
                  color: "var(--text-primary)",
                  cursor: "pointer",
                }}
              >
                {option}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
