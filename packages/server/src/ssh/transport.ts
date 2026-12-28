import { spawn } from "node:child_process";
import {
  buildSshBaseArgs,
  formatSshTarget,
  getControlSocketPath,
  shellQuote,
  type SshRemoteConfig,
} from "./config.js";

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

/** Run a command over multiplexed SSH and capture stdout/stderr buffers. */
export function sshExec(
  remote: SshRemoteConfig,
  command: string,
  options: SshExecOptions = {},
): Promise<SshExecResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const remoteCmd = buildRemoteCommand(command, options.cwd);
  const args = [...buildSshBaseArgs(remote), remoteCmd];

  return new Promise<SshExecResult>((resolve, reject) => {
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
}

/** Stream a command's stdout+stderr over SSH (used by SDK BashOperations). */
export function sshExecStream(
  remote: SshRemoteConfig,
  command: string,
  cwd: string,
  options: {
    onData: (data: Buffer) => void;
    signal?: AbortSignal;
    timeout?: number;
  },
): Promise<{ exitCode: number | null }> {
  const remoteCmd = buildRemoteCommand(command, cwd);
  const args = [...buildSshBaseArgs(remote), remoteCmd];

  return new Promise<{ exitCode: number | null }>((resolve, reject) => {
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

/** Close a multiplexed SSH control socket if active (best-effort). */
export async function closeControlSocket(remote: SshRemoteConfig): Promise<void> {
  const args = [
    "-O", "exit",
    "-o", `ControlPath=${getControlSocketPath(remote)}`,
    "--",
    formatSshTarget(remote),
  ];
  await new Promise<void>((resolve) => {
    const child = spawn("ssh", args, { stdio: "ignore", windowsHide: true });
    child.on("error", () => resolve());
    child.on("close", () => resolve());
  });
}
