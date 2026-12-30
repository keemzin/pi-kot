/**
 * Tunnel Tab (Remote Access) — Tailscale Serve/Funnel + ngrok tunnel management.
 */
import { useEffect, useState, useCallback } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Globe, Home, RefreshCw } from "lucide-react";
import {
  checkTunnel,
  doctorTunnel,
  getTailscaleStatus,
  getTunnelStatus,
  retryTailscale,
  startTunnel,
  stopTunnel,
  updateTailscaleConfig,
  type TailscaleHttpsPort,
  type TailscaleMode,
  type TailscaleStatusResponse,
  type TunnelCheckResponse,
  type TunnelDoctorResponse,
  type TunnelStatusResponse,
} from "../lib/api-client";
import { copyTextToClipboard } from "../lib/clipboard";
import { useI18n } from "../hooks/useI18n";

type TunnelState = "idle" | "starting" | "stopping" | "error";

const STATUS_COLORS: Record<string, string> = {
  pass: "var(--accent-green, #98c379)",
  fail: "var(--accent-red, #e06c75)",
  warn: "var(--accent-yellow, #e5c07b)",
  muted: "var(--text-dim)",
};

const HTTPS_PORTS: readonly TailscaleHttpsPort[] = [443, 8443, 10000];

function StatusDot({ status }: { status: string }) {
  return (
    <span style={{
      width: 7,
      height: 7,
      borderRadius: "50%",
      background: STATUS_COLORS[status] ?? "var(--text-dim)",
      flexShrink: 0,
      display: "inline-block",
    }} />
  );
}

function StatusBadge({ status, label }: { status: string; label: string }) {
  const color = STATUS_COLORS[status] ?? "var(--text-dim)";
  return (
    <span style={{
      display: "inline-flex",
      alignItems: "center",
      gap: 6,
      padding: "2px 9px",
      borderRadius: 999,
      fontSize: 11.5,
      fontWeight: 500,
      color,
      background: `color-mix(in srgb, ${color} 12%, transparent)`,
      border: `1px solid color-mix(in srgb, ${color} 26%, transparent)`,
    }}>
      <StatusDot status={status} />
      {label}
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        setFailed(false);
        const ok = await copyTextToClipboard(text);
        if (ok) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } else {
          setFailed(true);
          setTimeout(() => setFailed(false), 2000);
        }
      }}
      style={{
        background: "var(--bg-glass)",
        border: "1px solid var(--border)",
        borderRadius: 5,
        padding: "3px 9px",
        fontSize: 11.5,
        cursor: "pointer",
        color: failed ? "var(--accent-red, #e06c75)" : copied ? "var(--accent-green, #98c379)" : "var(--text-secondary)",
        whiteSpace: "nowrap",
      }}
      title="Copy URL"
    >
      {failed ? t("settings.tunnel.failed") : copied ? t("settings.tunnel.copied") : t("settings.tunnel.copy")}
    </button>
  );
}

function UrlPill({ url }: { url: string }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "7px 10px",
        borderRadius: 7,
        background: "var(--bg-glass)",
        border: "1px solid var(--border)",
        maxWidth: "100%",
        flexWrap: "wrap",
      }}
    >
      <code
        style={{
          fontSize: 12.5,
          fontFamily: "var(--font-mono, monospace)",
          color: "var(--text-primary)",
          wordBreak: "break-all",
          flex: "1 1 auto",
          minWidth: 0,
        }}
      >
        {url}
      </code>
      <CopyButton text={url} />
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title="Open in new tab"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 24,
          height: 24,
          borderRadius: 5,
          color: "var(--text-dim)",
          border: "1px solid var(--border)",
          background: "var(--bg-glass)",
        }}
      >
        <ExternalLink size={12} />
      </a>
    </div>
  );
}

function tailscaleBadge(ts: TailscaleStatusResponse | null): { status: string; label: string } {
  if (!ts) return { status: "muted", label: "Checking…" };
  if (!ts.installed) return { status: "fail", label: "Not installed" };
  if (!ts.running || !ts.loggedIn) return { status: "warn", label: "Not signed in" };
  if (ts.state === "active") {
    return {
      status: "pass",
      label: ts.mode === "public" ? "On · Public" : "On · Private",
    };
  }
  if (ts.state === "needs-approval") return { status: "warn", label: "Needs approval" };
  if (ts.state === "conflict") return { status: "warn", label: "Port in use" };
  if (ts.state === "error") return { status: "fail", label: "Error" };
  return { status: "muted", label: "Off" };
}

export function TunnelTab() {
  const { t } = useI18n();

  // Tailscale state
  const [ts, setTs] = useState<TailscaleStatusResponse | null>(null);
  const [tsBusy, setTsBusy] = useState(false);
  const [tsError, setTsError] = useState<string | null>(null);
  const [tsAdvancedOpen, setTsAdvancedOpen] = useState(false);

  // ngrok state (secondary collapsible section)
  const [ngrokOpen, setNgrokOpen] = useState(false);
  const [check, setCheck] = useState<TunnelCheckResponse | null>(null);
  const [doctor, setDoctor] = useState<TunnelDoctorResponse | null>(null);
  const [status, setStatus] = useState<TunnelStatusResponse | null>(null);
  const [tunnelState, setTunnelState] = useState<TunnelState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const refreshTailscale = useCallback(async () => {
    try {
      const next = await getTailscaleStatus();
      setTs(next);
      setTsError(null);
    } catch (err) {
      setTsError(err instanceof Error ? err.message : "Failed to load Tailscale status");
    }
  }, []);

  const refreshNgrok = useCallback(async () => {
    try {
      const [c, d, s] = await Promise.all([
        checkTunnel(),
        doctorTunnel(),
        getTunnelStatus(),
      ]);
      setCheck(c);
      setDoctor(d);
      setStatus(s);
      setRunning(s.active);
      if (s.active) setNgrokOpen(true);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tunnel info");
    }
  }, []);

  useEffect(() => {
    void refreshTailscale();
    void refreshNgrok();
  }, [refreshTailscale, refreshNgrok]);

  const handleTailscaleChange = async (mode: TailscaleMode, httpsPort?: TailscaleHttpsPort) => {
    const port = httpsPort ?? ts?.httpsPort ?? 8443;
    setTsBusy(true);
    setTsError(null);
    try {
      const next = await updateTailscaleConfig(mode, port);
      setTs(next);
    } catch (err) {
      setTsError(err instanceof Error ? err.message : "Failed to update Tailscale");
      await refreshTailscale();
    } finally {
      setTsBusy(false);
    }
  };

  const handleTailscaleRetry = async () => {
    setTsBusy(true);
    setTsError(null);
    try {
      const next = await retryTailscale();
      setTs(next);
    } catch (err) {
      setTsError(err instanceof Error ? err.message : "Failed to retry Tailscale");
    } finally {
      setTsBusy(false);
    }
  };

  const handleStart = async () => {
    setTunnelState("starting");
    setError(null);
    try {
      const result = await startTunnel();
      setRunning(true);
      setStatus({
        active: true,
        url: result.url,
        mode: result.mode,
        provider: result.provider,
        providerMetadata: result.providerMetadata,
        localPort: result.localPort,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start tunnel");
    } finally {
      setTunnelState("idle");
    }
  };

  const handleStop = async () => {
    setTunnelState("stopping");
    setError(null);
    try {
      await stopTunnel();
      setRunning(false);
      setStatus((prev) => prev ? { ...prev, active: false, url: null } : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to stop tunnel");
    } finally {
      setTunnelState("idle");
    }
  };

  const ngrokInstalled = check?.available ?? false;
  const tsBadge = tailscaleBadge(ts);
  const tsReady = Boolean(ts?.installed && ts?.running && ts?.loggedIn);

  return (
    <div className="settings-section" style={{ padding: "20px 24px" }}>
      <h3 style={{ margin: "0 0 14px", fontSize: 15, fontWeight: 600 }}>
        Ways to connect
      </h3>

      {/* Local / Direct Tailscale IP */}
      {ts?.localUrl && (
        <div
          style={{
            background: "var(--bg-frosted)",
            borderRadius: 10,
            padding: 16,
            marginBottom: 12,
            border: "1px solid var(--border)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <Home size={14} style={{ color: "var(--text-dim)" }} />
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>Tailscale IP (Direct)</span>
            <StatusBadge status="pass" label="On" />
          </div>
          <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 10 }}>
            Works immediately on any device signed in to your Tailscale — no DNS setup needed.
          </div>
          <UrlPill url={ts.localUrl} />
        </div>
      )}

      {/* Tailscale Serve / Funnel */}
      <div
        style={{
          background: "var(--bg-frosted)",
          borderRadius: 10,
          padding: 16,
          marginBottom: 16,
          border: "1px solid var(--border)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Globe size={14} style={{ color: "var(--text-dim)" }} />
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>Tailscale</span>
            <StatusBadge status={tsBadge.status} label={tsBadge.label} />
          </div>
          <button
            type="button"
            onClick={() => void handleTailscaleRetry()}
            disabled={tsBusy}
            title="Refresh / retry Tailscale"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "3px 8px",
              fontSize: 11.5,
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-glass)",
              color: "var(--text-secondary)",
              cursor: tsBusy ? "wait" : "pointer",
              opacity: tsBusy ? 0.6 : 1,
            }}
          >
            <RefreshCw size={11} />
            <span>Retry</span>
          </button>
        </div>

        <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 12 }}>
          Reach pi-kot over HTTPS using your Tailscale MagicDNS address, at home or away.
        </div>

        {/* Segmented mode control: Off | Private | Public */}
        <div
          role="group"
          aria-label="Tailscale mode"
          style={{
            display: "inline-flex",
            padding: 3,
            borderRadius: 8,
            background: "var(--bg-glass)",
            border: "1px solid var(--border)",
            gap: 2,
            marginBottom: 12,
          }}
        >
          {(["off", "private", "public"] as const).map((mode) => {
            const active = (ts?.mode ?? "off") === mode;
            const disabled =
              tsBusy ||
              (mode !== "off" && !tsReady) ||
              (mode === "public" && ts !== null && !ts.publicAllowed);
            const label = mode === "off" ? "Off" : mode === "private" ? "Private" : "Public";
            return (
              <button
                key={mode}
                type="button"
                disabled={disabled}
                onClick={() => void handleTailscaleChange(mode)}
                title={
                  mode === "public" && ts && !ts.publicAllowed
                    ? "Set UI_PASSWORD or API_KEY before enabling public Funnel"
                    : undefined
                }
                style={{
                  padding: "5px 12px",
                  fontSize: 12,
                  fontWeight: active ? 600 : 500,
                  borderRadius: 6,
                  border: active ? "1px solid var(--accent-subtle-border, var(--accent))" : "1px solid transparent",
                  background: active ? "var(--accent-subtle)" : "transparent",
                  color: active ? "var(--accent-text)" : "var(--text-secondary)",
                  cursor: disabled ? "not-allowed" : "pointer",
                  opacity: disabled && !active ? 0.45 : 1,
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Mode description & active URL */}
        {ts?.state === "active" && ts.url && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 11.5, color: "var(--text-dim)", marginBottom: 6 }}>
              {ts.mode === "public"
                ? "Reachable from the public internet via Tailscale Funnel."
                : "Only devices signed in to your Tailscale network can reach this URL."}
            </div>
            <UrlPill url={ts.url} />
          </div>
        )}

        {/* Approval URL banner */}
        {ts?.state === "needs-approval" && ts.approvalUrl && (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 7,
              background: "color-mix(in srgb, var(--accent-yellow, #e5c07b) 10%, transparent)",
              border: "1px solid color-mix(in srgb, var(--accent-yellow, #e5c07b) 35%, transparent)",
              fontSize: 12,
              marginBottom: 10,
            }}
          >
            <div style={{ marginBottom: 6, color: "var(--text-primary)" }}>
              Enable Serve/Funnel in Tailscale Admin, then click <strong>Retry</strong>:
            </div>
            <a
              href={ts.approvalUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--accent-text)", wordBreak: "break-all" }}
            >
              {ts.approvalUrl}
            </a>
          </div>
        )}

        {/* Error / unavailable hints */}
        {(tsError || (ts?.errorMessage && ts.state !== "needs-approval")) && (
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 7,
              background: "color-mix(in srgb, var(--accent-red, #e06c75) 10%, transparent)",
              border: "1px solid color-mix(in srgb, var(--accent-red, #e06c75) 30%, transparent)",
              fontSize: 12,
              color: "var(--accent-red, #e06c75)",
              marginBottom: 10,
            }}
          >
            {tsError ?? ts?.errorMessage}
          </div>
        )}

        {ts && !ts.publicAllowed && (
          <div style={{ fontSize: 11.5, color: "var(--text-dim)", marginBottom: 8 }}>
            Public (Funnel) is locked until <code>UI_PASSWORD</code> or <code>API_KEY</code> is configured.
          </div>
        )}

        <div style={{ fontSize: 11.5, color: "var(--text-dim)", lineHeight: 1.5, marginBottom: 10 }}>
          Requires <strong>MagicDNS &amp; HTTPS certificates</strong> in Tailscale Admin, and{" "}
          <strong>Use Tailscale DNS</strong> enabled on client devices.
        </div>

        {/* Advanced HTTPS port selector */}
        <button
          type="button"
          onClick={() => setTsAdvancedOpen((o) => !o)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            border: "none",
            background: "transparent",
            padding: "2px 0",
            fontSize: 12,
            color: "var(--text-secondary)",
            cursor: "pointer",
          }}
        >
          {tsAdvancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>Advanced</span>
        </button>

        {tsAdvancedOpen && (
          <div style={{ marginTop: 8 }}>
            <div style={{ fontSize: 11.5, color: "var(--text-dim)", marginBottom: 6 }}>
              HTTPS port for the Tailscale address. Public (Funnel) only allows 443, 8443, or 10000.
            </div>
            <div style={{ display: "inline-flex", gap: 6 }}>
              {HTTPS_PORTS.map((port) => {
                const selected = (ts?.httpsPort ?? 8443) === port;
                return (
                  <button
                    key={port}
                    type="button"
                    disabled={tsBusy}
                    onClick={() => void handleTailscaleChange(ts?.mode ?? "off", port)}
                    style={{
                      padding: "4px 11px",
                      fontSize: 12,
                      fontFamily: "var(--font-mono, monospace)",
                      borderRadius: 6,
                      border: selected
                        ? "1px solid var(--accent-subtle-border, var(--accent))"
                        : "1px solid var(--border)",
                      background: selected ? "var(--accent-subtle)" : "var(--bg-glass)",
                      color: selected ? "var(--accent-text)" : "var(--text-secondary)",
                      cursor: tsBusy ? "wait" : "pointer",
                      fontWeight: selected ? 600 : 400,
                    }}
                  >
                    {port}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible ngrok (legacy/alternative) */}
      <div
        style={{
          background: "var(--bg-frosted)",
          borderRadius: 10,
          border: "1px solid var(--border)",
          overflow: "hidden",
        }}
      >
        <button
          type="button"
          onClick={() => setNgrokOpen((o) => !o)}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            border: "none",
            background: "transparent",
            cursor: "pointer",
            color: "var(--text-primary)",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 500 }}>
            {ngrokOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>ngrok (Alternative)</span>
            <StatusBadge
              status={running ? "pass" : ngrokInstalled ? "muted" : "fail"}
              label={running ? "Active" : ngrokInstalled ? "Installed" : "Not installed"}
            />
          </span>
        </button>

        {ngrokOpen && (
          <div style={{ padding: "0 16px 16px", borderTop: "1px solid var(--border)" }}>
            <div style={{ paddingTop: 12, marginBottom: 12, fontSize: 12, color: "var(--text-dim)", lineHeight: 1.6 }}>
              {check?.version && <div>Version: {check.version}</div>}
              {!ngrokInstalled && check?.installCommand && (
                <div>
                  <span>{t("settings.tunnel.install")}</span>
                  <code style={{
                    background: "var(--bg-glass)",
                    padding: "2px 8px",
                    borderRadius: 4,
                    fontSize: 12,
                  }}>
                    {check.installCommand}
                  </code>
                  {check.installUrl && (
                    <span style={{ marginLeft: 8 }}>
                      <a
                        href={check.installUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: "var(--accent-text)" }}
                      >
                        {t("settings.tunnel.download")}
                      </a>
                    </span>
                  )}
                </div>
              )}
            </div>

            {doctor && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 8 }}>
                  {t("settings.tunnel.diagnostics")}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {doctor.providerChecks.map((c) => (
                    <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, flexWrap: "wrap" }}>
                      <StatusBadge status={c.status} label={c.label} />
                      <span style={{ color: "var(--text-dim)", fontSize: 11 }}>{c.detail}</span>
                    </div>
                  ))}
                </div>
                {doctor.modes.map((mode) => (
                  <div key={mode.mode} style={{ marginTop: 8 }}>
                    {mode.blockers.length > 0 && (
                      <div style={{ fontSize: 11, color: "var(--accent-red, #e06c75)" }}>
                        {t("settings.tunnel.blockers")}: {mode.blockers.join(", ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {running && status?.url && (
              <div style={{ marginBottom: 12 }}>
                <UrlPill url={status.url} />
              </div>
            )}

            {error && (
              <div style={{ fontSize: 12, color: "var(--accent-red, #e06c75)", marginBottom: 12 }}>
                {error}
              </div>
            )}

            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={handleStart}
                disabled={!ngrokInstalled || running || tunnelState === "starting" || tunnelState === "stopping"}
                style={{
                  padding: "7px 16px",
                  fontSize: 12.5,
                  fontWeight: 500,
                  border: running ? "1px solid var(--accent-green, #98c379)" : "none",
                  borderRadius: 6,
                  cursor: !ngrokInstalled || running || tunnelState !== "idle" ? "not-allowed" : "pointer",
                  opacity: !ngrokInstalled || running || tunnelState !== "idle" ? 0.5 : 1,
                  background: running ? "var(--bg-glass)" : "var(--accent)",
                  color: running ? "var(--accent-green, #98c379)" : "#fff",
                }}
              >
                {tunnelState === "starting"
                  ? t("settings.tunnel.starting")
                  : running
                    ? t("settings.tunnel.active")
                    : t("settings.tunnel.start")}
              </button>
              <button
                type="button"
                onClick={handleStop}
                disabled={!running || tunnelState !== "idle"}
                style={{
                  padding: "7px 16px",
                  fontSize: 12.5,
                  fontWeight: 500,
                  border: "1px solid var(--accent-red, #e06c75)",
                  borderRadius: 6,
                  cursor: !running || tunnelState !== "idle" ? "not-allowed" : "pointer",
                  opacity: !running || tunnelState !== "idle" ? 0.5 : 1,
                  background: "var(--bg-glass)",
                  color: "var(--accent-red, #e06c75)",
                }}
              >
                {tunnelState === "stopping" ? t("settings.tunnel.stopping") : t("settings.tunnel.stop")}
              </button>
              <button
                type="button"
                onClick={() => void refreshNgrok()}
                style={{
                  padding: "7px 11px",
                  fontSize: 12,
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  cursor: "pointer",
                  background: "var(--bg-glass)",
                  color: "var(--text-dim)",
                }}
                title="Refresh"
              >
                ↻
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
