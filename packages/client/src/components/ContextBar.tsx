import { useEffect, useRef, useState } from "react";
import { getSessionContext } from "../lib/api-client";
import { useSessionStore } from "../stores/session-store";
import type { SessionContextResponse } from "../lib/api-client/types";

export function useContextData(sessionId: string | undefined) {
  const [data, setData] = useState<SessionContextResponse | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  useEffect(() => {
    if (sessionId === undefined) {
      setData(null);
      return;
    }

    const fetch = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await getSessionContext(sessionId);
        setData(res);
      } catch {
        // Preserve last known context reading across transient fetch errors.
      }
    };

    fetch();
    intervalRef.current = setInterval(fetch, 5000);

    return () => {
      clearInterval(intervalRef.current);
    };
  }, [sessionId]);

  return data;
}

export function ContextRing({
  percent,
  size = 16,
  strokeWidth = 2,
}: {
  percent: number | null | undefined;
  size?: number;
  strokeWidth?: number;
}) {
  const hasValue = typeof percent === "number" && Number.isFinite(percent);
  const clamped = hasValue ? Math.max(0, Math.min(100, percent)) : 0;
  const r = (size - strokeWidth) / 2;
  const center = size / 2;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - clamped / 100);
  const tone = clamped >= 85 ? "danger" : clamped >= 60 ? "warn" : "ok";

  return (
    <svg
      className={`ctx-pill-ring ctx-ring-${tone}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <circle
        className="ctx-pill-ring-track"
        cx={center}
        cy={center}
        r={r}
        fill="none"
        strokeWidth={strokeWidth}
      />
      {clamped > 0 && (
        <circle
          className="ctx-pill-ring-fill"
          cx={center}
          cy={center}
          r={r}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${center} ${center})`}
        />
      )}
    </svg>
  );
}

export function ContextPill({
  data,
  active,
  onInspect,
}: {
  data: SessionContextResponse | null;
  active?: boolean;
  onInspect: (data: SessionContextResponse) => void;
}) {
  const pct = data?.contextUsage?.percent ?? null;
  if (pct === null) return null;

  const rounded = Math.max(0, Math.min(100, Math.round(pct)));
  const tone = rounded >= 85 ? "danger" : rounded >= 60 ? "warn" : "ok";

  return (
    <button
      type="button"
      className={`ctx-pill ctx-pill-${tone}${active ? " active" : ""}`}
      onClick={() => data !== null && onInspect(data)}
      title={`Context: ${data!.contextUsage!.tokens?.toLocaleString() ?? "?"} / ${data!.contextUsage!.contextWindow.toLocaleString()} tokens (${rounded}%)`}
      aria-label={`Context usage ${rounded}%`}
      aria-expanded={Boolean(active)}
    >
      <ContextRing percent={pct} size={16} strokeWidth={2} />
      <span className="ctx-pill-pct">{rounded}%</span>
    </button>
  );
}

function formatCost(cost: number): string {
  if (cost < 0.001) return "$0.00";
  return `$${cost.toFixed(4)}`;
}

export function ContextInspectPopover({
  data,
  sessionId,
  onClose,
}: {
  data: SessionContextResponse;
  sessionId?: string;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  // Click outside and Escape key dismissal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        const target = e.target as HTMLElement | null;
        if (target?.closest?.(".ctx-popover-anchor")) return;
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [onClose]);

  const usage = data.contextUsage;
  const s = data.stats;
  const pct = usage?.percent ?? null;
  const barColor =
    pct !== null && pct >= 90
      ? "var(--error)"
      : pct !== null && pct >= 70
        ? "var(--warning)"
        : "var(--accent)";

  const [compacting, setCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactResult, setCompactResult] = useState<{
    summary: string;
    tokensBefore: number;
  } | null>(null);

  const handleCompact = async () => {
    if (sessionId === undefined) return;
    setCompacting(true);
    setCompactError(null);
    setCompactResult(null);
    try {
      const result =
        await useSessionStore.getState().compactAndReload(sessionId);
      setCompactResult(result);
    } catch (err) {
      setCompactError(err instanceof Error ? err.message : String(err));
    } finally {
      setCompacting(false);
    }
  };

  return (
    <div
      ref={panelRef}
      className="ctx-popover-card"
      role="dialog"
      aria-label="Context Inspector"
    >
      <header className="ctx-popover-header">
        <div className="ctx-popover-title-row">
          <span className="ctx-popover-title">Context Inspector</span>
          {pct !== null && (
            <span
              className="ctx-popover-pct-pill"
              style={{
                color: barColor,
                borderColor: `color-mix(in srgb, ${barColor} 30%, transparent)`,
                background: `color-mix(in srgb, ${barColor} 10%, transparent)`,
              }}
            >
              {Math.round(pct)}%
            </span>
          )}
        </div>
        <button
          type="button"
          className="ctx-popover-close-btn"
          onClick={onClose}
          title="Close (Esc)"
          aria-label="Close"
        >
          ✕
        </button>
      </header>

      <div className="ctx-popover-body">
        {pct !== null && (
          <div className="ctx-gauge-section">
            <div className="ctx-modal-track">
              <div
                className="ctx-modal-fill"
                style={{
                  width: `${Math.min(pct, 100)}%`,
                  background: barColor,
                }}
              />
            </div>
            <div className="ctx-modal-labels">
              <span>
                {usage!.tokens?.toLocaleString() ?? "?"} / {usage!.contextWindow.toLocaleString()} tokens
              </span>
              <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                {formatCost(s.cost)}
              </span>
            </div>
          </div>
        )}

        <div className="ctx-stats-card">
          <div className="ctx-stats-col">
            <div className="ctx-section-header">Tokens</div>
            <Row label="Input" value={s.tokens.input.toLocaleString()} />
            <Row label="Output" value={s.tokens.output.toLocaleString()} />
            <Row label="Cache" value={s.tokens.cacheRead.toLocaleString()} />
            <Row label="Total" value={s.tokens.total.toLocaleString()} accent />
          </div>
          <div className="ctx-stats-divider" />
          <div className="ctx-stats-col">
            <div className="ctx-section-header">Activity</div>
            <Row label="User msgs" value={String(s.userMessages)} />
            <Row label="Asst msgs" value={String(s.assistantMessages)} />
            <Row label="Tool calls" value={String(s.toolCalls)} />
            <Row label="Tool results" value={String(s.toolResults)} />
          </div>
        </div>

        <button
          type="button"
          className="ctx-compact-btn"
          onClick={handleCompact}
          disabled={compacting}
        >
          {compacting ? "⏳ Compacting…" : "🗜️ Compact session"}
        </button>

        {compactResult !== null && (
          <div className="ctx-compact-result">
            <div style={{ fontWeight: 600, marginBottom: "2px" }}>
              ✅ Compacted — context was {compactResult.tokensBefore.toLocaleString()} tokens
            </div>
            <div style={{ color: "var(--text-dim)" }}>
              {compactResult.summary.slice(0, 300)}
              {compactResult.summary.length > 300 ? "…" : ""}
            </div>
          </div>
        )}

        {compactError !== null && (
          <div className="ctx-compact-error">{compactError}</div>
        )}
      </div>
    </div>
  );
}

export const ContextInspectModal = ContextInspectPopover;

function Row({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div style={{
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      padding: "2px 0",
      fontSize: "11px",
      color: "var(--text-secondary)",
    }}>
      <span>{label}</span>
      <span style={{
        fontVariantNumeric: "tabular-nums",
        color: accent ? "var(--accent)" : "var(--text-primary)",
        fontWeight: accent ? 600 : 500,
      }}>{value}</span>
    </div>
  );
}
