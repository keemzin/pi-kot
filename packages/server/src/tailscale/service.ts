import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "../config.js";

export type TailscaleMode = "off" | "private" | "public";
export type TailscaleHttpsPort = 443 | 8443 | 10000;
export type TailscaleState =
  | "off"
  | "unavailable"
  | "needs-approval"
  | "active"
  | "conflict"
  | "error";

export const ALLOWED_HTTPS_PORTS: readonly TailscaleHttpsPort[] = [443, 8443, 10000];

export interface TailscaleMappingRecord {
  mode: "private" | "public";
  httpsPort: TailscaleHttpsPort;
  localPort: number;
}

export interface TailscaleConfigFile {
  mode: TailscaleMode;
  httpsPort: TailscaleHttpsPort;
  mapping?: TailscaleMappingRecord;
}

export interface TailscaleStatusResponse {
  installed: boolean;
  running: boolean;
  loggedIn: boolean;
  magicDnsName: string | null;
  tailscaleIp: string | null;
  httpsCertsAvailable: boolean | null;
  mode: TailscaleMode;
  httpsPort: TailscaleHttpsPort;
  url: string | null;
  localUrl: string | null;
  state: TailscaleState;
  approvalUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  managedByUs: boolean;
  publicAllowed: boolean;
}

export interface TailscaleRunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  reason?: "not_found" | "timeout" | "exit" | "error";
}

export type TailscaleRunner = (
  args: string[],
  timeoutMs?: number,
) => Promise<TailscaleRunResult>;

export function findTailscaleExecutable(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") {
    const appBin = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    if (existsSync(appBin)) return appBin;
    return "tailscale";
  }
  if (platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const winBin = join(pf, "Tailscale", "tailscale.exe");
    if (existsSync(winBin)) return winBin;
    return "tailscale.exe";
  }
  return "tailscale";
}

export function defaultTailscaleRunner(
  args: string[],
  timeoutMs = 10_000,
): Promise<TailscaleRunResult> {
  const bin = findTailscaleExecutable();
  return new Promise((resolve) => {
    const child = execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true, code: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
          return;
        }
        const e = err as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: NodeJS.Signals;
          code?: number | string;
        };
        if (e.code === "ENOENT") {
          resolve({ ok: false, code: null, stdout: stdout ?? "", stderr: stderr ?? "", reason: "not_found" });
          return;
        }
        if (e.killed || e.signal === "SIGTERM") {
          resolve({ ok: false, code: null, stdout: stdout ?? "", stderr: stderr ?? "", reason: "timeout" });
          return;
        }
        const exitCode = typeof e.code === "number" ? e.code : null;
        resolve({
          ok: false,
          code: exitCode,
          stdout: stdout ?? "",
          stderr: stderr ?? (e.message || ""),
          reason: "exit",
        });
      },
    );
    child.stdin?.end();
  });
}

export function normalizeTailscaleMode(value: unknown): TailscaleMode | null {
  return value === "off" || value === "private" || value === "public" ? value : null;
}

export function normalizeHttpsPort(value: unknown): TailscaleHttpsPort | null {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : value;
  if (n === 443 || n === 8443 || n === 10000) return n;
  return null;
}

export function buildTailscaleUrl(magicDnsName: string, httpsPort: TailscaleHttpsPort): string {
  const host = magicDnsName.replace(/\.$/, "");
  return httpsPort === 443 ? `https://${host}` : `https://${host}:${httpsPort}`;
}

export function extractApprovalUrl(text: string): string | null {
  const match = /https:\/\/login\.tailscale\.com\/f\/(?:serve|funnel)\S+/i.exec(text);
  if (!match) return null;
  return match[0].replace(/[).,;]+$/, "");
}

export function parseTailscaleStatusJson(stdout: string): {
  running: boolean;
  loggedIn: boolean;
  magicDnsName: string | null;
  tailscaleIp: string | null;
  httpsCertsAvailable: boolean | null;
} {
  try {
    const data = JSON.parse(stdout) as Record<string, unknown>;
    const backendState = typeof data.BackendState === "string" ? data.BackendState : "";
    const running = backendState === "Running";
    const loggedIn = backendState !== "NeedsLogin" && backendState !== "NoState" && running;
    const self = (data.Self ?? {}) as Record<string, unknown>;
    const rawDns = typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "").trim() : "";
    const magicDnsName = rawDns.length > 0 ? rawDns : null;
    const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : [];
    const ipv4 = ips.find((ip): ip is string => typeof ip === "string" && ip.includes("."));
    const tailscaleIp = ipv4 ?? (typeof ips[0] === "string" ? ips[0] : null);
    const certDomains = Array.isArray(data.CertDomains) ? data.CertDomains : undefined;
    const httpsCertsAvailable = certDomains === undefined ? null : certDomains.length > 0;
    return { running, loggedIn, magicDnsName, tailscaleIp, httpsCertsAvailable };
  } catch {
    return {
      running: false,
      loggedIn: false,
      magicDnsName: null,
      tailscaleIp: null,
      httpsCertsAvailable: null,
    };
  }
}

export interface ParsedServeMapping {
  mode: "private" | "public";
  targets: string[];
}

/**
 * Parse `tailscale serve status --json` into a map of HTTPS port -> mapping info.
 */
export function parseServeMappings(stdout: string): Map<number, ParsedServeMapping> {
  const out = new Map<number, ParsedServeMapping>();
  const trimmed = stdout.trim();
  if (!trimmed || trimmed === "{}") return out;
  try {
    const data = JSON.parse(trimmed) as Record<string, unknown>;
    const web = data.Web && typeof data.Web === "object" ? (data.Web as Record<string, unknown>) : {};
    const allowFunnel =
      data.AllowFunnel && typeof data.AllowFunnel === "object"
        ? (data.AllowFunnel as Record<string, boolean>)
        : {};

    for (const [hostPort, entry] of Object.entries(web)) {
      const m = /:(\d+)$/.exec(hostPort);
      if (!m) continue;
      const port = Number.parseInt(m[1]!, 10);
      if (!Number.isFinite(port)) continue;
      const handlers =
        entry && typeof entry === "object" && (entry as Record<string, unknown>).Handlers && typeof (entry as Record<string, unknown>).Handlers === "object"
          ? ((entry as Record<string, unknown>).Handlers as Record<string, Record<string, unknown>>)
          : {};
      const targets: string[] = [];
      for (const h of Object.values(handlers)) {
        if (typeof h?.Proxy === "string" && h.Proxy.trim()) {
          targets.push(h.Proxy.trim().replace(/\/+$/, ""));
        }
      }
      const isPublic = allowFunnel[hostPort] === true;
      out.set(port, { mode: isPublic ? "public" : "private", targets });
    }
  } catch {
    // Non-JSON or empty serve config
  }
  return out;
}

export function isLoopbackTargetForPort(target: string, port: number): boolean {
  const normalized = target.trim().replace(/\/+$/, "");
  return (
    normalized === `http://127.0.0.1:${port}` ||
    normalized === `http://localhost:${port}` ||
    normalized === `http://[::1]:${port}`
  );
}

export function isMappingOwnedByUs(
  targets: string[],
  localPort: number,
  recordedLocalPort?: number,
): boolean {
  if (targets.length === 0) return false;
  return targets.every(
    (t) =>
      isLoopbackTargetForPort(t, localPort) ||
      (recordedLocalPort !== undefined && isLoopbackTargetForPort(t, recordedLocalPort)),
  );
}

function isPermissionError(text: string): boolean {
  return /permission denied|access denied|must be run as root|use sudo|set --operator/i.test(text);
}

function loadConfigFile(filePath: string): TailscaleConfigFile {
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf-8")) as Partial<TailscaleConfigFile>;
    const mode = normalizeTailscaleMode(raw.mode) ?? "off";
    const httpsPort = normalizeHttpsPort(raw.httpsPort) ?? 8443;
    const mapping =
      raw.mapping &&
      (raw.mapping.mode === "private" || raw.mapping.mode === "public") &&
      normalizeHttpsPort(raw.mapping.httpsPort) !== null &&
      typeof raw.mapping.localPort === "number"
        ? {
            mode: raw.mapping.mode,
            httpsPort: normalizeHttpsPort(raw.mapping.httpsPort)!,
            localPort: raw.mapping.localPort,
          }
        : undefined;
    return { mode, httpsPort, ...(mapping ? { mapping } : {}) };
  } catch {
    return { mode: "off", httpsPort: 8443 };
  }
}

function saveConfigFile(filePath: string, data: TailscaleConfigFile): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf-8");
  renameSync(tmp, filePath);
}

export interface CreateTailscaleServiceOptions {
  configFile: string;
  getLocalPort: () => number;
  hasAuth: () => boolean;
  run?: TailscaleRunner;
}

export function createTailscaleService(opts: CreateTailscaleServiceOptions) {
  const run = opts.run ?? defaultTailscaleRunner;
  let lastApprovalUrl: string | null = null;
  let lastErrorCode: string | null = null;
  let lastErrorMessage: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  async function queryHost() {
    const res = await run(["status", "--json"], 5_000);
    if (res.reason === "not_found") {
      return {
        installed: false,
        running: false,
        loggedIn: false,
        magicDnsName: null,
        tailscaleIp: null,
        httpsCertsAvailable: null,
      };
    }
    const parsed = parseTailscaleStatusJson(res.stdout);
    // Tailscale CLI can exit non-zero when logged out / stopped while still returning JSON
    if (!res.ok && !res.stdout.trim().startsWith("{")) {
      return {
        installed: true,
        running: false,
        loggedIn: false,
        magicDnsName: null,
        tailscaleIp: null,
        httpsCertsAvailable: null,
      };
    }
    return { installed: true, ...parsed };
  }

  async function queryMappings(): Promise<Map<number, ParsedServeMapping> | null> {
    const res = await run(["serve", "status", "--json"], 5_000);
    if (!res.ok) {
      // No serve config yet prints empty/notice on some versions; treat "not found" as null
      if (res.reason === "not_found" || res.reason === "timeout") return null;
      if (/no serve config|foreground/i.test(res.stdout + res.stderr)) return new Map();
      return null;
    }
    return parseServeMappings(res.stdout);
  }

  async function removeMappingIfOurs(
    cfg: TailscaleConfigFile,
    localPort: number,
    timeoutMs = 8_000,
  ): Promise<{ ok: boolean; errorCode?: string; errorMessage?: string }> {
    const rec = cfg.mapping;
    if (!rec) return { ok: true };
    const mappings = await queryMappings();
    if (mappings === null) {
      return { ok: false, errorCode: "status_query_failed", errorMessage: "Could not read existing Tailscale mappings." };
    }
    const live = mappings.get(rec.httpsPort);
    if (!live || !isMappingOwnedByUs(live.targets, localPort, rec.localPort)) {
      // Gone or replaced externally — forget stale record safely
      saveConfigFile(opts.configFile, { mode: cfg.mode, httpsPort: cfg.httpsPort });
      return { ok: true };
    }
    const cmd = rec.mode === "public" ? "funnel" : "serve";
    const res = await run([cmd, `--https=${rec.httpsPort}`, "off"], timeoutMs);
    if (!res.ok) {
      const combined = `${res.stderr}\n${res.stdout}`.trim();
      return {
        ok: false,
        errorCode: isPermissionError(combined) ? "permission_denied" : "remove_failed",
        errorMessage: isPermissionError(combined)
          ? "Permission denied. Run: sudo tailscale set --operator=$USER"
          : combined || "Failed to remove Tailscale mapping.",
      };
    }
    saveConfigFile(opts.configFile, { mode: cfg.mode, httpsPort: cfg.httpsPort });
    return { ok: true };
  }

  async function buildStatus(cfg: TailscaleConfigFile): Promise<TailscaleStatusResponse> {
    const localPort = opts.getLocalPort();
    const publicAllowed = opts.hasAuth();
    const host = await queryHost();
    const localUrl = host.tailscaleIp ? `http://${host.tailscaleIp}:${localPort}` : null;
    const base: TailscaleStatusResponse = {
      ...host,
      mode: cfg.mode,
      httpsPort: cfg.httpsPort,
      url: null,
      localUrl,
      state: "off",
      approvalUrl: lastApprovalUrl,
      errorCode: lastErrorCode,
      errorMessage: lastErrorMessage,
      managedByUs: Boolean(cfg.mapping),
      publicAllowed,
    };

    if (!host.installed) {
      return {
        ...base,
        state: cfg.mode === "off" ? "off" : "unavailable",
        errorCode: cfg.mode === "off" ? null : "not_installed",
        errorMessage: cfg.mode === "off" ? null : "Tailscale is not installed on this machine.",
      };
    }
    if (!host.running || !host.loggedIn) {
      return {
        ...base,
        state: cfg.mode === "off" ? "off" : "unavailable",
        errorCode: cfg.mode === "off" ? null : "not_logged_in",
        errorMessage: cfg.mode === "off" ? null : "Start Tailscale and sign in first.",
      };
    }

    if (cfg.mode === "off") {
      return {
        ...base,
        state: lastErrorCode ? "error" : "off",
      };
    }

    if (lastApprovalUrl) {
      return {
        ...base,
        state: "needs-approval",
        errorCode: "needs_approval",
        errorMessage: "Approve Tailscale Serve/Funnel in your browser, then click Retry.",
      };
    }

    if (lastErrorCode) {
      return {
        ...base,
        state: lastErrorCode === "conflict" ? "conflict" : "error",
      };
    }

    const mappings = await queryMappings();
    const live = mappings?.get(cfg.httpsPort);
    if (
      live &&
      host.magicDnsName &&
      isMappingOwnedByUs(live.targets, localPort, cfg.mapping?.localPort) &&
      live.mode === cfg.mode
    ) {
      return {
        ...base,
        state: "active",
        url: buildTailscaleUrl(host.magicDnsName, cfg.httpsPort),
        managedByUs: true,
        errorCode: null,
        errorMessage: null,
        approvalUrl: null,
      };
    }

    if (live && !isMappingOwnedByUs(live.targets, localPort, cfg.mapping?.localPort)) {
      return {
        ...base,
        state: "conflict",
        errorCode: "conflict",
        errorMessage: `Port ${cfg.httpsPort} is already mapped to another service. Pick another HTTPS port.`,
      };
    }

    return {
      ...base,
      state: "off",
    };
  }

  async function reconcile(): Promise<TailscaleStatusResponse> {
    const cfg = loadConfigFile(opts.configFile);
    const localPort = opts.getLocalPort();
    lastApprovalUrl = null;
    lastErrorCode = null;
    lastErrorMessage = null;

    if (cfg.mode === "off") {
      const removed = await removeMappingIfOurs(cfg, localPort);
      if (!removed.ok) {
        lastErrorCode = removed.errorCode ?? "remove_failed";
        lastErrorMessage = removed.errorMessage ?? "Failed to remove Tailscale mapping.";
      }
      return buildStatus(loadConfigFile(opts.configFile));
    }

    // Security gate: public Funnel requires auth
    if (cfg.mode === "public" && !opts.hasAuth()) {
      await removeMappingIfOurs(cfg, localPort);
      lastErrorCode = "auth_required";
      lastErrorMessage = "Set UI_PASSWORD or API_KEY before exposing pi-kot to the public internet.";
      saveConfigFile(opts.configFile, { mode: "off", httpsPort: cfg.httpsPort });
      return buildStatus(loadConfigFile(opts.configFile));
    }

    const host = await queryHost();
    if (!host.installed) {
      lastErrorCode = "not_installed";
      lastErrorMessage = "Tailscale is not installed on this machine.";
      return buildStatus(cfg);
    }
    if (!host.running || !host.loggedIn || !host.magicDnsName) {
      lastErrorCode = "not_logged_in";
      lastErrorMessage = "Start Tailscale, sign in, and enable MagicDNS.";
      return buildStatus(cfg);
    }

    // If our previous mapping was on a different port or mode, remove it first
    if (cfg.mapping && (cfg.mapping.httpsPort !== cfg.httpsPort || cfg.mapping.mode !== cfg.mode)) {
      const removed = await removeMappingIfOurs(cfg, localPort);
      if (!removed.ok) {
        lastErrorCode = removed.errorCode ?? "remove_failed";
        lastErrorMessage = removed.errorMessage ?? "Failed to remove previous Tailscale mapping.";
        return buildStatus(loadConfigFile(opts.configFile));
      }
    }

    // Verify we won't overwrite another service's mapping on the target port
    const mappings = await queryMappings();
    const existing = mappings?.get(cfg.httpsPort);
    if (existing && !isMappingOwnedByUs(existing.targets, localPort, cfg.mapping?.localPort)) {
      lastErrorCode = "conflict";
      lastErrorMessage = `Port ${cfg.httpsPort} is already mapped to another service. Pick another HTTPS port (443, 8443, or 10000).`;
      return buildStatus(loadConfigFile(opts.configFile));
    }

    // Apply `tailscale serve` or `tailscale funnel`
    const subcmd = cfg.mode === "public" ? "funnel" : "serve";
    const target = `http://127.0.0.1:${localPort}`;
    const res = await run([subcmd, "--bg", `--https=${cfg.httpsPort}`, target], 15_000);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const approval = extractApprovalUrl(combined);

    if (approval) {
      lastApprovalUrl = approval;
      lastErrorCode = "needs_approval";
      lastErrorMessage = "Approve Tailscale Serve/Funnel in your browser, then click Retry.";
      return buildStatus(loadConfigFile(opts.configFile));
    }

    if (!res.ok) {
      if (isPermissionError(combined)) {
        lastErrorCode = "permission_denied";
        lastErrorMessage = "Permission denied. Run: sudo tailscale set --operator=$USER";
      } else if (res.reason === "timeout") {
        lastErrorCode = "timeout";
        lastErrorMessage = "Tailscale command timed out. Check MagicDNS & HTTPS certificates in Tailscale Admin.";
      } else {
        lastErrorCode = "apply_failed";
        lastErrorMessage = combined || "Failed to enable Tailscale mapping.";
      }
      return buildStatus(loadConfigFile(opts.configFile));
    }

    const updated: TailscaleConfigFile = {
      mode: cfg.mode,
      httpsPort: cfg.httpsPort,
      mapping: { mode: cfg.mode, httpsPort: cfg.httpsPort, localPort },
    };
    saveConfigFile(opts.configFile, updated);
    return buildStatus(updated);
  }

  return {
    getStatus: () => serialize(() => buildStatus(loadConfigFile(opts.configFile))),
    setConfig: (mode: TailscaleMode, httpsPort: TailscaleHttpsPort) =>
      serialize(async () => {
        const prev = loadConfigFile(opts.configFile);
        if (mode === "public" && !opts.hasAuth()) {
          lastErrorCode = "auth_required";
          lastErrorMessage = "Set UI_PASSWORD or API_KEY before exposing pi-kot to the public internet.";
          return buildStatus(prev);
        }
        saveConfigFile(opts.configFile, {
          mode,
          httpsPort,
          ...(prev.mapping ? { mapping: prev.mapping } : {}),
        });
        return reconcile();
      }),
    retry: () => serialize(reconcile),
    reconcileOnBoot: () =>
      serialize(async () => {
        const cfg = loadConfigFile(opts.configFile);
        if (cfg.mode === "off" && !cfg.mapping) return;
        await reconcile();
      }),
    stopOnShutdown: () =>
      serialize(async () => {
        const cfg = loadConfigFile(opts.configFile);
        if (!cfg.mapping) return;
        await removeMappingIfOurs(cfg, opts.getLocalPort(), 4_000);
      }),
  };
}

// Default server singleton
export const tailscaleService = createTailscaleService({
  configFile: join(config.forgeDataDir, "tailscale.json"),
  getLocalPort: () => config.port,
  hasAuth: () => Boolean(config.uiPassword || config.apiKey),
});
