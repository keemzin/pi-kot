import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import {
  buildSshBaseArgs,
  buildSshControlArgs,
  buildSshMasterStartArgs,
  getControlSocketPath,
  shellQuote,
  supportsControlMaster,
  type SshRemoteConfig,
} from "./config.js";
import { closeSsh2Client, ssh2Exec, ssh2ExecStream } from "./ssh2-pool.js";

/** Maximum concurrent multiplexed SSH channels per remote host (safely below sshd default MaxSessions=10). */
export const MAX_CONCURRENT_CHANNELS_PER_HOST = 4;

interface Waiter {
  resolve: () => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/** Simple FIFO semaphore with AbortSignal support for bounding per-host SSH channels. */
export function createSemaphore(limit: number) {
  let active = 0;
  const queue: Waiter[] = [];

  const release = () => {
    active = Math.max(0, active - 1);
    while (queue.length > 0 && active < limit) {
      const next = queue.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener("abort", next.onAbort);
      }
      if (next.signal?.aborted) {
        continue;
      }
      active += 1;
      next.resolve();
      return;
    }
  };

  const acquire = (signal?: AbortSignal): Promise<() => void> => {
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      return Promise.reject(err);
    }
    if (active < limit) {
      active += 1;
      let released = false;
      return Promise.resolve(() => {
        if (released) return;
        released = true;
        release();
      });
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: () => {
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            release();
          });
        },
        reject,
        signal,
      };
      if (signal) {
        waiter.onAbort = () => {
          const idx = queue.indexOf(waiter);
          if (idx !== -1) queue.splice(idx, 1);
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      queue.push(waiter);
    });
  };

  return {
    acquire,
    getActiveCount: () => active,
    getQueuedCount: () => queue.length,
  };
}

const hostSemaphores = new Map<string, ReturnType<typeof createSemaphore>>();
const masterInflight = new Map<string, Promise<void>>();

function getHostSemaphore(socketPath: string) {
  let sem = hostSemaphores.get(socketPath);
  if (!sem) {
    sem = createSemaphore(MAX_CONCURRENT_CHANNELS_PER_HOST);
    hostSemaphores.set(socketPath, sem);
  }
  return sem;
}

function runSshSimple(
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ exitCode: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let sigkillTimer: NodeJS.Timeout | undefined;
    let exitDrainTimer: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (sigkillTimer) clearTimeout(sigkillTimer);
      if (exitDrainTimer) clearTimeout(exitDrainTimer);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ exitCode: code, stderr: Buffer.concat(stderrChunks).toString("utf8").trim() });
    };
    const kill = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      if (!sigkillTimer) {
        sigkillTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          finish(137);
        }, 2000);
        sigkillTimer.unref();
      }
    };
    const onAbort = () => kill();

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    if (timeoutMs > 0) {
      timer = setTimeout(kill, timeoutMs);
      timer.unref();
    }

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 32) stderrChunks.push(chunk);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    child.on("exit", (code) => {
      if (settled || exitDrainTimer) return;
      exitDrainTimer = setTimeout(() => finish(code), 250);
      exitDrainTimer.unref();
    });
    child.on("close", (code) => finish(code));
  });
}

/** Check whether the host's multiplexed ControlMaster socket is alive. */
async function isControlMasterAlive(remote: SshRemoteConfig, socketPath: string): Promise<boolean> {
  if (!existsSync(socketPath)) return false;
  try {
    const res = await runSshSimple(buildSshControlArgs(remote, "check"), 5_000);
    return res.exitCode === 0;
  } catch {
    return false;
  }
}

/**
 * Single-flight ControlMaster bootstrap per remote host.
 * Ensures concurrent tool calls and terminal opens share exactly ONE TCP/SSH handshake
 * and cleans up stale socket files if the host dropped or rebooted.
 */
export async function ensureControlMaster(
  remote: SshRemoteConfig,
  signal?: AbortSignal,
): Promise<void> {
  if (!supportsControlMaster()) {
    return;
  }
  const socketPath = getControlSocketPath(remote);
  if (await isControlMasterAlive(remote, socketPath)) {
    return;
  }

  let inflight = masterInflight.get(socketPath);
  if (!inflight) {
    inflight = (async () => {
      // Remove any dead/stale socket file before creating a fresh master.
      if (existsSync(socketPath)) {
        await unlink(socketPath).catch(() => undefined);
      }
      const res = await runSshSimple(buildSshMasterStartArgs(remote), 15_000);
      if (res.exitCode !== 0) {
        await unlink(socketPath).catch(() => undefined);
        throw new Error(res.stderr || `SSH connection failed (exit code ${String(res.exitCode)})`);
      }
    })().finally(() => {
      masterInflight.delete(socketPath);
    });
    masterInflight.set(socketPath, inflight);
  }

  if (!signal) {
    await inflight;
    return;
  }
  if (signal.aborted) {
    const err = new Error("Aborted");
    err.name = "AbortError";
    throw err;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      reject(err);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    inflight!.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export interface SshExecResult {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number | null;
}

export interface SshExecOptions {
  stdin?: Buffer | string;
  cwd?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
}

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

function buildRemoteCommand(command: string, cwd?: string): string {
  if (!cwd) return command;
  return `cd ${shellQuote(cwd)} && ${command}`;
}

/** Run a command over the host's single multiplexed SSH connection (bounded per host). */
export async function sshExec(
  remote: SshRemoteConfig,
  command: string,
  options: SshExecOptions = {},
): Promise<SshExecResult> {
  const socketPath = getControlSocketPath(remote);
  const release = await getHostSemaphore(socketPath).acquire(options.signal);
  try {
    if (!supportsControlMaster()) {
      return await ssh2Exec(remote, command, options);
    }
    await ensureControlMaster(remote, options.signal);
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const remoteCmd = buildRemoteCommand(command, options.cwd);
    const args = [...buildSshBaseArgs(remote, { controlMaster: "no" }), remoteCmd];

    return await new Promise<SshExecResult>((resolve, reject) => {
      const child = spawn("ssh", args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutLen = 0;
    let stderrLen = 0;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let sigkillTimer: NodeJS.Timeout | undefined;
    let exitDrainTimer: NodeJS.Timeout | undefined;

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

    const kill = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      if (!sigkillTimer) {
        sigkillTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          finish(137);
        }, 2000);
        sigkillTimer.unref();
      }
    };

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (sigkillTimer) {
        clearTimeout(sigkillTimer);
        sigkillTimer = undefined;
      }
      if (exitDrainTimer) {
        clearTimeout(exitDrainTimer);
        exitDrainTimer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => kill();

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(kill, options.timeoutMs);
      timer.unref();
    }

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutLen < maxBytes) {
        const remaining = maxBytes - stdoutLen;
        stdoutChunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        stdoutLen += Math.min(chunk.length, remaining);
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrLen < maxBytes) {
        const remaining = maxBytes - stderrLen;
        stderrChunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        stderrLen += Math.min(chunk.length, remaining);
      }
    });

    child.stdin.on("error", () => {
      // remote may exit before consuming stdin
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    // Guard against SSH ControlMaster / remote background processes keeping stdio open after exit.
    child.on("exit", (code) => {
      if (settled || exitDrainTimer) return;
      exitDrainTimer = setTimeout(() => finish(code), 250);
      exitDrainTimer.unref();
    });

    child.on("close", (code) => {
      finish(code);
    });

    if (options.stdin !== undefined) {
      child.stdin.end(options.stdin);
    } else {
      child.stdin.end();
    }
    });
  } finally {
    release();
  }
}

/** Stream a command's stdout+stderr over the host's single multiplexed SSH connection (used by SDK BashOperations). */
export async function sshExecStream(
  remote: SshRemoteConfig,
  command: string,
  cwd: string,
  options: {
    onData: (data: Buffer) => void;
    signal?: AbortSignal;
    timeout?: number;
  },
): Promise<{ exitCode: number | null }> {
  const socketPath = getControlSocketPath(remote);
  const release = await getHostSemaphore(socketPath).acquire(options.signal);
  try {
    if (!supportsControlMaster()) {
      return await ssh2ExecStream(remote, command, cwd, options);
    }
    await ensureControlMaster(remote, options.signal);
    const remoteCmd = buildRemoteCommand(command, cwd);
    const args = [...buildSshBaseArgs(remote, { controlMaster: "no" }), remoteCmd];

    return await new Promise<{ exitCode: number | null }>((resolve, reject) => {
      const child = spawn("ssh", args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let sigkillTimer: NodeJS.Timeout | undefined;
    let exitDrainTimer: NodeJS.Timeout | undefined;

    const finish = (code: number | null, sig?: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === null && sig) {
        const sigNum = sig === "SIGKILL" ? 9 : sig === "SIGTERM" ? 15 : 1;
        resolve({ exitCode: 128 + sigNum });
      } else {
        resolve({ exitCode: code });
      }
    };

    const kill = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      if (!sigkillTimer) {
        sigkillTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          finish(null, "SIGKILL");
        }, 2000);
        sigkillTimer.unref();
      }
    };

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (sigkillTimer) {
        clearTimeout(sigkillTimer);
        sigkillTimer = undefined;
      }
      if (exitDrainTimer) {
        clearTimeout(exitDrainTimer);
        exitDrainTimer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => kill();

    if (options.signal) {
      if (options.signal.aborted) {
        kill();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    if (options.timeout && options.timeout > 0) {
      timer = setTimeout(kill, options.timeout * 1000);
      timer.unref();
    }

    child.stdout.on("data", (data: Buffer) => {
      if (!settled) options.onData(data);
    });
    child.stderr.on("data", (data: Buffer) => {
      if (!settled) options.onData(data);
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    // Guard against SSH ControlMaster / remote background processes keeping stdio open after exit.
    child.on("exit", (code, sig) => {
      if (settled || exitDrainTimer) return;
      exitDrainTimer = setTimeout(() => finish(code, sig), 250);
      exitDrainTimer.unref();
    });

    child.on("close", (code, sig) => {
      finish(code, sig);
    });
    });
  } finally {
    release();
  }
}

export interface SshTestResult {
  ok: boolean;
  error?: string;
  hostname?: string;
  home?: string;
  resolvedPath?: string;
  shell?: string;
  isGitRepo?: boolean;
}

export interface RemoteDirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isGitRepo: boolean;
}

export interface RemoteDirListResult {
  ok: boolean;
  error?: string;
  path: string;
  home: string;
  entries: RemoteDirEntry[];
}

/** Build the POSIX probe command for `testSshConnection`. Defaults to `remote.remotePath`; pass `""` to check remote `$HOME`. */
export function buildSshTestProbe(remote: SshRemoteConfig, checkPath?: string): string {
  const target = checkPath !== undefined ? checkPath.trim() : remote.remotePath;
  return [
    `hm="$HOME"`,
    `p=${target ? shellQuote(target) : '"$HOME"'}`,
    `if [ ! -d "$p" ]; then echo "__PIKOT_ERR__:NOT_DIR"; exit 2; fi`,
    `rp=$(cd "$p" && pwd -P)`,
    `hn=$(hostname)`,
    `sh="\${SHELL:-/bin/sh}"`,
    `gr=$(if [ -e "$rp/.git" ]; then echo 1; else echo 0; fi)`,
    `printf '__PIKOT_OK__\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$hn" "$hm" "$rp" "$sh" "$gr"`,
  ].join("; ");
}

/** Verify SSH key/agent access and confirm `checkPath` (defaults to `remote.remotePath`; pass `""` for remote `$HOME`) is a directory. */
export async function testSshConnection(
  remote: SshRemoteConfig,
  checkPath?: string,
): Promise<SshTestResult> {
  const target = checkPath !== undefined ? checkPath.trim() : remote.remotePath;
  const probe = buildSshTestProbe(remote, checkPath);

  try {
    const res = await sshExec(remote, probe, { timeoutMs: 15_000 });
    const out = res.stdout.toString("utf8");
    const errText = res.stderr.toString("utf8").trim();

    if (out.includes("__PIKOT_ERR__:NOT_DIR")) {
      return {
        ok: false,
        error: `Remote directory does not exist: ${target || "$HOME"}`,
      };
    }
    if (res.exitCode !== 0) {
      return {
        ok: false,
        error: errText || `SSH exited with code ${String(res.exitCode)}`,
      };
    }

    const lines = out.split(/\r?\n/);
    const marker = lines.indexOf("__PIKOT_OK__");
    if (marker === -1) {
      return { ok: false, error: errText || "Unexpected response from remote host" };
    }

    return {
      ok: true,
      hostname: lines[marker + 1] || remote.host,
      home: lines[marker + 2] || "/",
      resolvedPath: lines[marker + 3] || target || "/",
      shell: lines[marker + 4] || "/bin/sh",
      isGitRepo: lines[marker + 5] === "1",
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** List subdirectories inside `dirPath` (or remote `$HOME` if omitted/empty). */
export async function listRemoteDirs(
  remote: SshRemoteConfig,
  dirPath?: string,
): Promise<RemoteDirListResult> {
  const target = dirPath?.trim() || "";
  // Safe POSIX script: prints marker, home, resolved path, then `gitFlag\tname` lines for subdirs.
  const script = [
    `hm="$HOME"`,
    `p=${target ? shellQuote(target) : '"$HOME"'}`,
    `if [ "$p" = "~" ]; then p="$HOME"; fi`,
    `case "$p" in ~/*) p="$HOME/\${p#~/}";; esac`,
    `if [ ! -d "$p" ]; then echo "__PIKOT_ERR__:NOT_DIR"; exit 2; fi`,
    `rp=$(cd "$p" && pwd -P)`,
    `printf '__PIKOT_OK__\\n%s\\n%s\\n' "$hm" "$rp"`,
    `for entry in "$rp"/* "$rp"/.[!.]* "$rp"/..?*; do`,
    `  [ -d "$entry" ] || continue`,
    `  name=\${entry##*/}`,
    `  if [ -e "$entry/.git" ]; then g=1; else g=0; fi`,
    `  printf '%s\\t%s\\n' "$g" "$name"`,
    `done`,
  ].join("\n");

  try {
    const res = await sshExec(remote, script, { timeoutMs: 15_000 });
    const out = res.stdout.toString("utf8");
    const errText = res.stderr.toString("utf8").trim();

    if (out.includes("__PIKOT_ERR__:NOT_DIR")) {
      return {
        ok: false,
        error: `Remote directory does not exist: ${target || "$HOME"}`,
        path: target || "/",
        home: "/",
        entries: [],
      };
    }
    if (res.exitCode !== 0) {
      return {
        ok: false,
        error: errText || `SSH exited with code ${String(res.exitCode)}`,
        path: target || "/",
        home: "/",
        entries: [],
      };
    }

    const lines = out.split(/\r?\n/);
    const marker = lines.indexOf("__PIKOT_OK__");
    if (marker === -1) {
      return {
        ok: false,
        error: errText || "Unexpected response from remote host",
        path: target || "/",
        home: "/",
        entries: [],
      };
    }

    const home = lines[marker + 1] || "/";
    const resolvedPath = lines[marker + 2] || "/";
    const entries: RemoteDirEntry[] = [];
    for (let i = marker + 3; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const tab = line.indexOf("\t");
      if (tab === -1) continue;
      const gitFlag = line.slice(0, tab);
      const name = line.slice(tab + 1);
      if (!name || name === "." || name === "..") continue;
      const fullPath = resolvedPath === "/" ? `/${name}` : `${resolvedPath.replace(/\/+$/, "")}/${name}`;
      entries.push({
        name,
        path: fullPath,
        isDirectory: true,
        isGitRepo: gitFlag === "1",
      });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return { ok: true, path: resolvedPath, home, entries };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      path: target || "/",
      home: "/",
      entries: [],
    };
  }
}

export interface RemoteAgentsFile {
  path: string;
  content: string;
}

const MAX_REMOTE_AGENTS_BYTES = 64 * 1024;
const REMOTE_AGENTS_MARKER = "__PIKOT_AGENTS__";

/** Parse stdout from the remote AGENTS.md probe script. */
export function parseRemoteAgentsOutput(stdout: string): RemoteAgentsFile[] {
  const idx = stdout.indexOf(`${REMOTE_AGENTS_MARKER}\n`);
  if (idx === -1) return [];
  const rest = stdout.slice(idx + REMOTE_AGENTS_MARKER.length + 1);
  const nl = rest.indexOf("\n");
  if (nl === -1) return [];
  const path = rest.slice(0, nl).trim();
  const content = rest.slice(nl + 1);
  if (!path || content.trim().length === 0) return [];
  return [{ path, content }];
}

/**
 * Read `<remotePath>/AGENTS.md` (falling back to `CLAUDE.md`) over multiplexed SSH.
 * Best-effort: returns `[]` when missing or unreachable (never throws during session boot).
 */
export async function readRemoteAgentsFiles(remote: SshRemoteConfig): Promise<RemoteAgentsFile[]> {
  const root = remote.remotePath.replace(/\/+$/, "");
  const agentsPath = `${root}/AGENTS.md`;
  const claudePath = `${root}/CLAUDE.md`;
  const script = [
    `if [ -f ${shellQuote(agentsPath)} ] && [ -r ${shellQuote(agentsPath)} ]; then`,
    `  printf '${REMOTE_AGENTS_MARKER}\\n%s\\n' ${shellQuote(agentsPath)}`,
    `  cat -- ${shellQuote(agentsPath)}`,
    `elif [ -f ${shellQuote(claudePath)} ] && [ -r ${shellQuote(claudePath)} ]; then`,
    `  printf '${REMOTE_AGENTS_MARKER}\\n%s\\n' ${shellQuote(claudePath)}`,
    `  cat -- ${shellQuote(claudePath)}`,
    `fi`,
  ].join("\n");

  try {
    const res = await sshExec(remote, script, {
      timeoutMs: 10_000,
      maxBytes: MAX_REMOTE_AGENTS_BYTES,
    });
    if (res.exitCode !== 0) return [];
    return parseRemoteAgentsOutput(res.stdout.toString("utf8"));
  } catch {
    return [];
  }
}

/** Close a multiplexed SSH connection (ControlMaster socket on POSIX, pooled SSH2 client on Windows). */
export async function closeControlSocket(remote: SshRemoteConfig): Promise<void> {
  if (!supportsControlMaster()) {
    closeSsh2Client(remote);
    return;
  }
  const socketPath = getControlSocketPath(remote);
  if (!existsSync(socketPath)) return;
  try {
    await runSshSimple(buildSshControlArgs(remote, "exit"), 5_000);
  } catch {
    // ignore
  }
  await unlink(socketPath).catch(() => undefined);
}
