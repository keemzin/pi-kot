import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client, type ConnectConfig } from "ssh2";
import {
  getControlSocketPath,
  listSshConfigHosts,
  shellQuote,
  type SshRemoteConfig,
} from "./config.js";
import type { SshExecOptions, SshExecResult } from "./transport.js";

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const IDLE_CLOSE_MS = 5 * 60 * 1000;
const WIN_SSH_AGENT_PIPE = "\\\\.\\pipe\\openssh-ssh-agent";

function expandHome(p: string): string {
  return p.startsWith("~/") || p.startsWith("~\\") ? join(homedir(), p.slice(2)) : p;
}

function buildRemoteCommand(command: string, cwd?: string): string {
  if (!cwd) return command;
  return `cd ${shellQuote(cwd)} && ${command}`;
}

export interface ResolvedSshConnectOptions {
  host: string;
  port: number;
  username: string;
  keyPaths: string[];
}

/**
 * Resolve an `SshRemoteConfig` against parsed `~/.ssh/config` host aliases.
 * Pure helper exported for unit testing.
 */
export function resolveConnectTarget(
  remote: SshRemoteConfig,
  configHosts: Array<{
    alias: string;
    hostName?: string;
    user?: string;
    port?: number;
    identityFile?: string;
  }>,
  fallbackUser: string,
): ResolvedSshConnectOptions {
  const matched = configHosts.find((h) => h.alias === remote.host);
  const host = matched?.hostName || remote.host;
  const port = remote.port ?? matched?.port ?? 22;
  const username = remote.user || matched?.user || fallbackUser;
  const keyPaths: string[] = [];
  if (remote.keyPath) {
    keyPaths.push(expandHome(remote.keyPath));
  } else if (matched?.identityFile) {
    keyPaths.push(expandHome(matched.identityFile));
  } else {
    keyPaths.push(
      join(homedir(), ".ssh", "id_ed25519"),
      join(homedir(), ".ssh", "id_ecdsa"),
      join(homedir(), ".ssh", "id_rsa"),
    );
  }
  return { host, port, username, keyPaths };
}

interface PoolEntry {
  client: Client;
  activeChannels: number;
  idleTimer: NodeJS.Timeout | undefined;
  closed: boolean;
}

const pool = new Map<string, PoolEntry>();
const connecting = new Map<string, Promise<PoolEntry>>();

function clearIdle(entry: PoolEntry): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
}

function scheduleIdle(key: string, entry: PoolEntry): void {
  clearIdle(entry);
  if (entry.closed || entry.activeChannels > 0) return;
  entry.idleTimer = setTimeout(() => {
    if (entry.activeChannels === 0 && !entry.closed) {
      entry.closed = true;
      pool.delete(key);
      try {
        entry.client.end();
      } catch {
        // ignore
      }
    }
  }, IDLE_CLOSE_MS);
  entry.idleTimer.unref();
}

async function buildConnectConfig(remote: SshRemoteConfig): Promise<ConnectConfig> {
  const configHosts = await listSshConfigHosts();
  const fallbackUser = process.env.USERNAME || process.env.USER || "root";
  const target = resolveConnectTarget(remote, configHosts, fallbackUser);

  const cfg: ConnectConfig = {
    host: target.host,
    port: target.port,
    username: target.username,
    readyTimeout: 10_000,
    keepaliveInterval: 30_000,
    keepaliveCountMax: 3,
  };

  for (const keyPath of target.keyPaths) {
    if (!existsSync(keyPath)) continue;
    try {
      cfg.privateKey = await readFile(keyPath);
      break;
    } catch {
      // try next key path or agent
    }
  }

  if (process.env.SSH_AUTH_SOCK) {
    cfg.agent = process.env.SSH_AUTH_SOCK;
  } else if (process.platform === "win32" && existsSync(WIN_SSH_AGENT_PIPE)) {
    cfg.agent = WIN_SSH_AGENT_PIPE;
  }

  return cfg;
}

async function getPoolEntry(remote: SshRemoteConfig): Promise<PoolEntry> {
  const key = getControlSocketPath(remote);
  const existing = pool.get(key);
  if (existing && !existing.closed) {
    clearIdle(existing);
    return existing;
  }

  let inflight = connecting.get(key);
  if (!inflight) {
    inflight = (async () => {
      const connectCfg = await buildConnectConfig(remote);
      return await new Promise<PoolEntry>((resolve, reject) => {
        const client = new Client();
        let settled = false;

        const entry: PoolEntry = {
          client,
          activeChannels: 0,
          idleTimer: undefined,
          closed: false,
        };

        const markClosed = () => {
          entry.closed = true;
          clearIdle(entry);
          if (pool.get(key) === entry) pool.delete(key);
        };

        client.once("ready", () => {
          if (settled) return;
          settled = true;
          pool.set(key, entry);
          resolve(entry);
        });

        client.once("error", (err) => {
          markClosed();
          if (!settled) {
            settled = true;
            reject(err);
          }
        });

        client.once("close", markClosed);
        client.once("end", markClosed);

        try {
          client.connect(connectCfg);
        } catch (err) {
          markClosed();
          if (!settled) {
            settled = true;
            reject(err);
          }
        }
      });
    })().finally(() => {
      connecting.delete(key);
    });
    connecting.set(key, inflight);
  }

  return await inflight;
}

/** Run a command over the pooled single SSH2 TCP connection (used on Windows). */
export async function ssh2Exec(
  remote: SshRemoteConfig,
  command: string,
  options: SshExecOptions = {},
): Promise<SshExecResult> {
  const key = getControlSocketPath(remote);
  const entry = await getPoolEntry(remote);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const remoteCmd = buildRemoteCommand(command, options.cwd);

  entry.activeChannels += 1;
  clearIdle(entry);

  try {
    return await new Promise<SshExecResult>((resolve, reject) => {
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutLen = 0;
      let stderrLen = 0;
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let activeStream: import("ssh2").ClientChannel | undefined;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        options.signal?.removeEventListener("abort", onAbort);
      };

      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          stdout: Buffer.concat(stdoutChunks),
          stderr: Buffer.concat(stderrChunks),
          exitCode: code,
        });
      };

      const abortStream = () => {
        try {
          activeStream?.close();
        } catch {
          // ignore
        }
        finish(137);
      };

      const onAbort = () => abortStream();
      if (options.signal) {
        if (options.signal.aborted) {
          finish(137);
          return;
        }
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
      if (options.timeoutMs && options.timeoutMs > 0) {
        timer = setTimeout(abortStream, options.timeoutMs);
        timer.unref();
      }

      entry.client.exec(remoteCmd, (err, stream) => {
        if (err) {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
          return;
        }
        activeStream = stream;
        if (settled) {
          try {
            stream.close();
          } catch {
            // ignore
          }
          return;
        }

        let exitCode: number | null = null;
        stream.on("data", (chunk: Buffer) => {
          if (stdoutLen < maxBytes) {
            const remaining = maxBytes - stdoutLen;
            stdoutChunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
            stdoutLen += Math.min(chunk.length, remaining);
          }
        });
        stream.stderr.on("data", (chunk: Buffer) => {
          if (stderrLen < maxBytes) {
            const remaining = maxBytes - stderrLen;
            stderrChunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
            stderrLen += Math.min(chunk.length, remaining);
          }
        });
        stream.on("exit", (code: number | null) => {
          exitCode = code;
        });
        stream.on("close", (code: number | null) => {
          finish(code ?? exitCode);
        });
        stream.on("error", (streamErr: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(streamErr);
        });

        if (options.stdin !== undefined) {
          stream.end(options.stdin);
        } else {
          stream.end();
        }
      });
    });
  } finally {
    entry.activeChannels = Math.max(0, entry.activeChannels - 1);
    scheduleIdle(key, entry);
  }
}

/** Stream a command's stdout+stderr over the pooled single SSH2 TCP connection (used on Windows). */
export async function ssh2ExecStream(
  remote: SshRemoteConfig,
  command: string,
  cwd: string,
  options: {
    onData: (data: Buffer) => void;
    signal?: AbortSignal;
    timeout?: number;
  },
): Promise<{ exitCode: number | null }> {
  const key = getControlSocketPath(remote);
  const entry = await getPoolEntry(remote);
  const remoteCmd = buildRemoteCommand(command, cwd);

  entry.activeChannels += 1;
  clearIdle(entry);

  try {
    return await new Promise<{ exitCode: number | null }>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let activeStream: import("ssh2").ClientChannel | undefined;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        options.signal?.removeEventListener("abort", onAbort);
      };

      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ exitCode: code });
      };

      const abortStream = () => {
        try {
          activeStream?.close();
        } catch {
          // ignore
        }
        finish(137);
      };

      const onAbort = () => abortStream();
      if (options.signal) {
        if (options.signal.aborted) {
          finish(137);
          return;
        }
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
      if (options.timeout && options.timeout > 0) {
        timer = setTimeout(abortStream, options.timeout * 1000);
        timer.unref();
      }

      entry.client.exec(remoteCmd, (err, stream) => {
        if (err) {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
          return;
        }
        activeStream = stream;
        if (settled) {
          try {
            stream.close();
          } catch {
            // ignore
          }
          return;
        }

        let exitCode: number | null = null;
        stream.on("data", (data: Buffer) => {
          if (!settled) options.onData(data);
        });
        stream.stderr.on("data", (data: Buffer) => {
          if (!settled) options.onData(data);
        });
        stream.on("exit", (code: number | null) => {
          exitCode = code;
        });
        stream.on("close", (code: number | null) => {
          finish(code ?? exitCode);
        });
        stream.on("error", (streamErr: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(streamErr);
        });
        stream.end();
      });
    });
  } finally {
    entry.activeChannels = Math.max(0, entry.activeChannels - 1);
    scheduleIdle(key, entry);
  }
}

/** Close and remove the pooled SSH2 client for a remote host (best-effort). */
export function closeSsh2Client(remote: SshRemoteConfig): void {
  const key = getControlSocketPath(remote);
  const entry = pool.get(key);
  if (!entry) return;
  entry.closed = true;
  clearIdle(entry);
  pool.delete(key);
  try {
    entry.client.end();
  } catch {
    // ignore
  }
}
