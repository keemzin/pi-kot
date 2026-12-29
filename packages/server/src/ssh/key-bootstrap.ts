import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir, hostname as osHostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { Client } from "ssh2";
import {
  isSafeSshToken,
  listSshConfigHosts,
  shellQuote,
  type SshRemoteConfig,
} from "./config.js";
import { resolveConnectTarget } from "./ssh2-pool.js";

const execFileAsync = promisify(execFile);
const CONNECT_TIMEOUT_MS = 15_000;
const MAX_PASSWORD_LENGTH = 1024;

export interface BootstrapSshKeyInput {
  host: string;
  user: string;
  port?: number;
  password: string;
  /** Optional key path override; defaults to ~/.ssh/id_ed25519_pikot_<user>_<host>. */
  keyPath?: string;
  /** Optional ~/.ssh/config alias to append (only written when explicitly provided). */
  sshConfigAlias?: string;
}

export interface BootstrapSshKeyResult {
  ok: boolean;
  keyPath?: string;
  keyCreated?: boolean;
  alreadyAuthorized?: boolean;
  hostname?: string;
  sshConfigAdded?: boolean;
  sshConfigReason?: string;
  error?: string;
}

function sanitizeKeySegment(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "host";
}

/** Deterministic per-user/host ed25519 key path inside ~/.ssh/. */
export function deriveBootstrapKeyPath(host: string, user: string, baseDir = join(homedir(), ".ssh")): string {
  const u = sanitizeKeySegment(user);
  const h = sanitizeKeySegment(host);
  return join(baseDir, `id_ed25519_pikot_${u}_${h}`);
}

/** Redact any accidental occurrence of a secret from error messages. */
export function redactSecret(message: string, secret: string): string {
  if (!secret) return message;
  return message.split(secret).join("[REDACTED]");
}

/**
 * Build an idempotent POSIX shell script that installs a public key into
 * ~/.ssh/authorized_keys with safe permissions (700 dir / 600 file).
 * Prints __PIKOT_KEY_EXISTS__ or __PIKOT_KEY_ADDED__, plus hostname.
 */
export function buildAuthorizedKeysInstallScript(pubKey: string): string {
  const trimmed = pubKey.trim();
  if (
    !trimmed.startsWith("ssh-ed25519 ") ||
    trimmed.includes("\n") ||
    trimmed.includes("\r") ||
    trimmed.includes("\0")
  ) {
    throw new Error("Invalid SSH ed25519 public key");
  }
  const qKey = shellQuote(trimmed);
  return [
    "set -e",
    "umask 077",
    'mkdir -p "$HOME/.ssh"',
    'chmod 700 "$HOME/.ssh"',
    'AK="$HOME/.ssh/authorized_keys"',
    'touch "$AK"',
    'chmod 600 "$AK"',
    `KEY=${qKey}`,
    'if grep -qxF -- "$KEY" "$AK"; then',
    "  printf '__PIKOT_KEY_EXISTS__\\n'",
    "else",
    '  if [ -s "$AK" ] && [ "$(tail -c1 "$AK" | wc -l)" -eq 0 ]; then printf "\\n" >> "$AK"; fi',
    '  printf "%s\\n" "$KEY" >> "$AK"',
    "  printf '__PIKOT_KEY_ADDED__\\n'",
    "fi",
    "hostname 2>/dev/null || uname -n 2>/dev/null || true",
  ].join("\n");
}

function isSafeConfigAlias(alias: string): boolean {
  const trimmed = alias.trim();
  if (!isSafeSshToken(trimmed)) return false;
  if (trimmed.includes("*") || trimmed.includes("?") || trimmed.includes("!")) return false;
  return true;
}

/**
 * Optionally append a `Host <alias>` block to ~/.ssh/config if the alias does not already exist.
 * Never modifies or overwrites existing entries.
 */
export async function appendSshConfigAlias(opts: {
  alias: string;
  hostName: string;
  user: string;
  port?: number;
  identityFile: string;
  configPath?: string;
}): Promise<{ added: boolean; reason?: string }> {
  const alias = opts.alias.trim();
  if (!isSafeConfigAlias(alias)) {
    throw new Error("Invalid SSH config alias");
  }
  const configPath = opts.configPath ?? join(homedir(), ".ssh", "config");
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });

  let existing = "";
  try {
    existing = await readFile(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  // Check for an existing exact `Host <alias>` entry (case-insensitive keyword, token match).
  const hostLineRe = /^\s*Host\s+(.+)$/gim;
  for (const match of existing.matchAll(hostLineRe)) {
    const tokens = match[1].trim().split(/\s+/);
    if (tokens.includes(alias)) {
      return { added: false, reason: "already_exists" };
    }
  }

  const lines = [
    `Host ${alias}`,
    `  HostName ${opts.hostName}`,
    `  User ${opts.user}`,
    ...(opts.port && opts.port !== 22 ? [`  Port ${opts.port}`] : []),
    `  IdentityFile ${opts.identityFile}`,
    `  IdentitiesOnly yes`,
  ];
  const sep = existing.length === 0 ? "" : existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  await writeFile(configPath, `${existing}${sep}${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try {
      await chmod(configPath, 0o600);
    } catch {
      // ignore chmod errors on restricted filesystems
    }
  }
  return { added: true };
}

function expandHome(p: string): string {
  return p.startsWith("~/") || p.startsWith("~\\") ? join(homedir(), p.slice(2)) : p;
}

async function ensureEd25519KeyPair(
  keyPath: string,
  comment: string,
): Promise<{ pubKey: string; created: boolean }> {
  const pubPath = `${keyPath}.pub`;
  if (existsSync(keyPath) && existsSync(pubPath)) {
    const pubKey = (await readFile(pubPath, "utf8")).trim();
    if (pubKey.startsWith("ssh-ed25519 ")) {
      return { pubKey, created: false };
    }
    throw new Error(`Existing key at ${pubPath} is not an ed25519 public key`);
  }

  await mkdir(dirname(keyPath), { recursive: true, mode: 0o700 });
  await execFileAsync("ssh-keygen", ["-t", "ed25519", "-N", "", "-C", comment, "-f", keyPath], {
    timeout: 15_000,
    windowsHide: true,
  });
  if (process.platform !== "win32") {
    try {
      await chmod(keyPath, 0o600);
      await chmod(pubPath, 0o644);
    } catch {
      // ignore
    }
  }
  const pubKey = (await readFile(pubPath, "utf8")).trim();
  return { pubKey, created: true };
}

function runOneShotPasswordExec(
  target: { host: string; port: number; username: string },
  password: string,
  command: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      try {
        client.end();
      } catch {
        // ignore
      }
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error("SSH connection timed out")));
    }, CONNECT_TIMEOUT_MS);

    client.once("ready", () => {
      client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          finish(() => reject(err));
          return;
        }
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        let exitCode = 0;

        stream.on("data", (chunk: Buffer) => outChunks.push(chunk));
        stream.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
        stream.on("close", (code: number | null) => {
          clearTimeout(timer);
          exitCode = typeof code === "number" ? code : 0;
          finish(() =>
            resolve({
              stdout: Buffer.concat(outChunks).toString("utf8"),
              stderr: Buffer.concat(errChunks).toString("utf8"),
              exitCode,
            }),
          );
        });
      });
    });

    client.once("error", (err) => {
      clearTimeout(timer);
      finish(() => reject(err));
    });

    client.connect({
      host: target.host,
      port: target.port,
      username: target.username,
      password,
      readyTimeout: CONNECT_TIMEOUT_MS,
      tryKeyboard: false,
    });
  });
}

/**
 * Bootstrap a passwordless ed25519 SSH key for pi-kot using a one-time password.
 * The password is used strictly in memory to install the public key into the
 * remote's ~/.ssh/authorized_keys and is never logged or persisted.
 */
export async function bootstrapSshKey(input: BootstrapSshKeyInput): Promise<BootstrapSshKeyResult> {
  const password = input.password;
  if (typeof password !== "string" || password.length === 0) {
    return { ok: false, error: "Password is required" };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: "Password is too long" };
  }

  const hostRaw = input.host?.trim() ?? "";
  const userRaw = input.user?.trim() ?? "";
  if (!isSafeSshToken(hostRaw)) {
    return { ok: false, error: "Invalid SSH host" };
  }
  if (!isSafeSshToken(userRaw)) {
    return { ok: false, error: "Username is required for password key setup" };
  }
  if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) {
    return { ok: false, error: "Invalid SSH port" };
  }

  try {
    const configHosts = await listSshConfigHosts().catch(() => []);
    const fallbackUser = (() => {
      try {
        return userInfo().username;
      } catch {
        return userRaw;
      }
    })();
    const remoteStub: SshRemoteConfig = {
      type: "ssh",
      host: hostRaw,
      user: userRaw,
      ...(input.port !== undefined ? { port: input.port } : {}),
      remotePath: "/",
    };
    const target = resolveConnectTarget(remoteStub, configHosts, fallbackUser);

    const keyPath = input.keyPath?.trim()
      ? expandHome(input.keyPath.trim())
      : deriveBootstrapKeyPath(target.host, target.username);
    const comment = `pi-kot:${target.username}@${target.host} (from ${osHostname()})`;

    const { pubKey, created } = await ensureEd25519KeyPair(keyPath, comment);
    const script = buildAuthorizedKeysInstallScript(pubKey);

    const res = await runOneShotPasswordExec(
      { host: target.host, port: target.port, username: target.username },
      password,
      script,
    );

    if (res.exitCode !== 0) {
      const detail = redactSecret(res.stderr.trim() || res.stdout.trim() || `Exit code ${res.exitCode}`, password);
      return { ok: false, error: `Failed to install public key on remote: ${detail}` };
    }

    const alreadyAuthorized = res.stdout.includes("__PIKOT_KEY_EXISTS__");
    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("__PIKOT_KEY_"));
    const remoteHostname = lines[0] || target.host;

    let sshConfigAdded: boolean | undefined;
    let sshConfigReason: string | undefined;
    if (input.sshConfigAlias?.trim()) {
      try {
        const cfgRes = await appendSshConfigAlias({
          alias: input.sshConfigAlias,
          hostName: target.host,
          user: target.username,
          port: target.port,
          identityFile: keyPath,
        });
        sshConfigAdded = cfgRes.added;
        sshConfigReason = cfgRes.reason;
      } catch (err) {
        sshConfigAdded = false;
        sshConfigReason = redactSecret(err instanceof Error ? err.message : String(err), password);
      }
    }

    return {
      ok: true,
      keyPath,
      keyCreated: created,
      alreadyAuthorized,
      hostname: remoteHostname,
      ...(sshConfigAdded !== undefined ? { sshConfigAdded } : {}),
      ...(sshConfigReason !== undefined ? { sshConfigReason } : {}),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: redactSecret(msg, password) };
  }
}
