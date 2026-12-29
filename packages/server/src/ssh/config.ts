import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import { config } from "../config.js";

export interface SshRemoteConfig {
  type: "ssh";
  /** Hostname, IP address, or ~/.ssh/config alias. */
  host: string;
  /** Optional SSH username (defaults to ~/.ssh/config or local user). */
  user?: string;
  /** Optional SSH port (1..65535). */
  port?: number;
  /** Optional private key path (defaults to ssh-agent / ~/.ssh/config). */
  keyPath?: string;
  /** Absolute POSIX path on the remote host used as project root. */
  remotePath: string;
}

export interface SshConfigHost {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  identityFile?: string;
}

/** POSIX single-quote escaping safe for any UTF-8 string. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function isValidSshRemoteConfig(v: unknown): v is SshRemoteConfig {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  if (r.type !== "ssh") return false;
  if (typeof r.host !== "string" || !isSafeSshToken(r.host)) return false;
  if (typeof r.remotePath !== "string" || !isValidRemotePath(r.remotePath)) return false;
  if (r.user !== undefined && (typeof r.user !== "string" || !isSafeSshToken(r.user))) return false;
  if (
    r.port !== undefined &&
    (typeof r.port !== "number" || !Number.isInteger(r.port) || r.port < 1 || r.port > 65535)
  ) {
    return false;
  }
  if (
    r.keyPath !== undefined &&
    (typeof r.keyPath !== "string" || r.keyPath.length === 0 || r.keyPath.includes("\0"))
  ) {
    return false;
  }
  return true;
}

/** Reject empty strings, leading dashes (SSH flag injection), whitespace, and control chars. */
export function isSafeSshToken(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 255) return false;
  if (trimmed.startsWith("-")) return false;
  return /^[A-Za-z0-9._:@\[\]-]+$/.test(trimmed);
}

export function isValidRemotePath(value: string): boolean {
  if (value.length === 0 || value.length > 1024) return false;
  if (value.includes("\0") || value.includes("\n") || value.includes("\r")) return false;
  return value.startsWith("/");
}

export function normalizeSshRemoteConfig(input: SshRemoteConfig): SshRemoteConfig {
  const host = input.host.trim();
  const user = input.user?.trim() || undefined;
  const keyPath = input.keyPath?.trim() || undefined;
  const port = input.port;
  const rawPath = input.remotePath.trim();
  const remotePath = rawPath === "/" ? "/" : posix.normalize(rawPath).replace(/\/+$/, "");

  const normalized: SshRemoteConfig = {
    type: "ssh",
    host,
    remotePath,
    ...(user !== undefined ? { user } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(keyPath !== undefined ? { keyPath } : {}),
  };
  if (!isValidSshRemoteConfig(normalized)) {
    throw new Error("Invalid SSH remote configuration");
  }
  return normalized;
}

export function formatSshTarget(remote: SshRemoteConfig): string {
  return remote.user ? `${remote.user}@${remote.host}` : remote.host;
}

export function formatRemoteDisplayPath(remote: SshRemoteConfig): string {
  const portPart = remote.port && remote.port !== 22 ? `:${remote.port}` : "";
  return `ssh://${formatSshTarget(remote)}${portPart}${remote.remotePath}`;
}

export function getControlSocketDir(): string {
  const dir = join(config.forgeDataDir, "ssh");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function getControlSocketPath(remote: SshRemoteConfig): string {
  const key = `${remote.user ?? ""}@${remote.host}:${remote.port ?? ""}:${remote.keyPath ?? ""}`;
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
  // Keep path short for Unix socket length limits (~104 bytes on macOS).
  return join(getControlSocketDir(), `${hash}.sock`);
}

function expandLocalHome(p: string): string {
  return p.startsWith("~/") || p.startsWith("~\\") ? join(homedir(), p.slice(2)) : p;
}

/**
 * Windows' built-in OpenSSH does not support ControlMaster/ControlPath Unix sockets
 * (it fails with `getsockname failed: Not a socket`).
 */
export function supportsControlMaster(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

/** Common OpenSSH arguments for multiplexed commands and PTYs. */
export function buildSshBaseArgs(
  remote: SshRemoteConfig,
  opts: {
    interactive?: boolean;
    controlMaster?: boolean | "auto" | "yes" | "no";
    platform?: NodeJS.Platform;
  } = {},
): string[] {
  const args: string[] = [];
  if (opts.interactive) {
    args.push("-t");
  } else {
    args.push("-o", "BatchMode=yes");
  }
  args.push(
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=3",
    "-o", "StrictHostKeyChecking=accept-new",
  );
  const cm = opts.controlMaster;
  if (cm !== false && supportsControlMaster(opts.platform)) {
    const mode = cm === true || cm === undefined ? "auto" : cm;
    args.push(
      "-o", `ControlMaster=${mode}`,
      "-o", "ControlPersist=5m",
      "-o", `ControlPath=${getControlSocketPath(remote)}`,
    );
  }
  if (remote.port !== undefined) {
    args.push("-p", String(remote.port));
  }
  if (remote.keyPath !== undefined) {
    args.push("-o", "IdentitiesOnly=yes");
    args.push("-i", expandLocalHome(remote.keyPath));
  }
  args.push("--", formatSshTarget(remote));
  return args;
}

/** Args to establish a single background ControlMaster socket for a remote host. */
export function buildSshMasterStartArgs(remote: SshRemoteConfig): string[] {
  return [...buildSshBaseArgs(remote, { controlMaster: "yes" }), "true"];
}

/** Args for OpenSSH control commands (`-O check` / `-O exit`) on a host's ControlPath. */
export function buildSshControlArgs(
  remote: SshRemoteConfig,
  action: "check" | "exit",
): string[] {
  return [
    "-O", action,
    "-o", `ControlPath=${getControlSocketPath(remote)}`,
    "--",
    formatSshTarget(remote),
  ];
}

/** Build args for spawning an interactive SSH PTY rooted in `remote.remotePath` (reuses the single master socket on POSIX). */
export function buildSshPtyArgs(
  remote: SshRemoteConfig,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const remoteCmd = `cd ${shellQuote(remote.remotePath)} && exec "\${SHELL:-/bin/sh}" -l`;
  return [...buildSshBaseArgs(remote, { interactive: true, controlMaster: "no", platform }), remoteCmd];
}

/**
 * Parse concrete Host aliases from OpenSSH config text (skips wildcards like `*` or `*.internal`).
 */
export function parseSshConfigHosts(text: string): SshConfigHost[] {
  const hosts: SshConfigHost[] = [];
  let current: SshConfigHost[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z][A-Za-z0-9]*)\s+(.+)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim();

    if (key === "match") {
      current = [];
      continue;
    }
    if (key === "host") {
      const aliases = val
        .split(/\s+/)
        .filter((a) => a.length > 0 && !a.includes("*") && !a.includes("?") && !a.startsWith("!"));
      current = aliases.map((alias) => {
        const entry: SshConfigHost = { alias };
        hosts.push(entry);
        return entry;
      });
      continue;
    }
    for (const entry of current) {
      if (key === "hostname") entry.hostName = val;
      else if (key === "user") entry.user = val;
      else if (key === "port") {
        const p = Number.parseInt(val, 10);
        if (Number.isInteger(p) && p >= 1 && p <= 65535) entry.port = p;
      } else if (key === "identityfile") {
        entry.identityFile = val;
      }
    }
  }

  return hosts;
}

export async function listSshConfigHosts(): Promise<SshConfigHost[]> {
  try {
    const raw = await readFile(join(homedir(), ".ssh", "config"), "utf8");
    return parseSshConfigHosts(raw);
  } catch {
    return [];
  }
}

/** Resolve a POSIX path on the remote host relative to `remote.remotePath`. */
export function resolveRemotePath(remotePath: string, inputPath: string): string {
  const normalized = inputPath.startsWith("/")
    ? posix.normalize(inputPath)
    : posix.resolve(remotePath, inputPath);
  return normalized;
}
