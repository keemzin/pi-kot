import { chmodSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "../config.js";

interface TrustState {
  projects: Record<string, { trustedAt: string }>;
}

async function ensureDir(): Promise<void> {
  await mkdir(dirname(config.mcpStdioTrustFile), { recursive: true });
}

async function atomicWrite(data: TrustState): Promise<void> {
  await ensureDir();
  const path = config.mcpStdioTrustFile;
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // best-effort
  }
  try {
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

async function readAll(): Promise<TrustState> {
  try {
    const raw = await readFile(config.mcpStdioTrustFile, "utf8");
    if (raw.trim().length === 0) return { projects: {} };
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || !("projects" in parsed)) {
      return { projects: {} };
    }
    const projects = (parsed as { projects?: unknown }).projects;
    if (typeof projects !== "object" || projects === null) return { projects: {} };
    const out: TrustState = { projects: {} };
    for (const [pid, val] of Object.entries(projects as Record<string, unknown>)) {
      if (typeof val !== "object" || val === null) continue;
      const trustedAt = (val as { trustedAt?: unknown }).trustedAt;
      if (typeof trustedAt !== "string") continue;
      out.projects[pid] = { trustedAt };
    }
    return out;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { projects: {} };
    throw err;
  }
}

export function isStdioTrustedForProjectSync(projectId: string): boolean {
  try {
    const raw = readFileSync(config.mcpStdioTrustFile, "utf8");
    if (raw.trim().length === 0) return false;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || !("projects" in parsed)) return false;
    const projects = (parsed as { projects?: unknown }).projects;
    if (typeof projects !== "object" || projects === null) return false;
    const entry = (projects as Record<string, unknown>)[projectId];
    return typeof entry === "object" && entry !== null && typeof (entry as { trustedAt?: unknown }).trustedAt === "string";
  } catch {
    return false;
  }
}

const FORBIDDEN_TRUST_KEYS = new Set(["__proto__", "constructor", "prototype"]);
let trustWriteChain: Promise<void> = Promise.resolve();
function withTrustLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = trustWriteChain.then(fn, fn);
  trustWriteChain = next.then(() => undefined, () => undefined);
  return next;
}

export async function isStdioTrustedForProject(projectId: string): Promise<boolean> {
  if (FORBIDDEN_TRUST_KEYS.has(projectId)) return false;
  const cur = await readAll();
  return Object.prototype.hasOwnProperty.call(cur.projects, projectId);
}

export async function grantStdioTrust(projectId: string): Promise<void> {
  if (FORBIDDEN_TRUST_KEYS.has(projectId)) return;
  return withTrustLock(async () => {
    const cur = await readAll();
    if (Object.prototype.hasOwnProperty.call(cur.projects, projectId)) return;
    cur.projects[projectId] = { trustedAt: new Date().toISOString() };
    await atomicWrite(cur);
  });
}

export async function revokeStdioTrust(projectId: string): Promise<void> {
  if (FORBIDDEN_TRUST_KEYS.has(projectId)) return;
  return withTrustLock(async () => {
    const cur = await readAll();
    if (!Object.prototype.hasOwnProperty.call(cur.projects, projectId)) return;
    delete cur.projects[projectId];
    await atomicWrite(cur);
  });
}

export async function clearProjectStdioTrust(projectId: string): Promise<void> {
  await revokeStdioTrust(projectId);
}
