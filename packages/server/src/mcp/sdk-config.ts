import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { LoadedMcpConfig, McpExposure, McpServerConfig, McpServerEntry } from "@earendil-works/pi-coding-agent";
import { config } from "../config.js";
import { isStdioTrustedForProjectSync } from "./stdio-trust.js";

export type { McpExposure, McpServerConfig, McpServerEntry, LoadedMcpConfig };

export const SECRET_PLACEHOLDER = "***REDACTED***";
export const VALID_EXPOSURES: readonly McpExposure[] = ["codemode", "deferred", "direct", "hidden"];

export type SdkMcpServerConfig = McpServerConfig & {
  enabled?: boolean;
  exposure?: McpExposure;
  description?: string;
  timeout?: number;
  toolExposure?: Record<string, McpExposure>;
  // Legacy / UI convenience fields kept optional where compatible
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  oauth?: {
    clientId?: string;
    clientSecret?: string;
    clientName?: string;
    clientRegistration?: "auto" | "dcr" | "cimd";
    callbackUrl?: string;
    [key: string]: unknown;
  };
  auth?: { provider: string };
  [key: string]: unknown;
};

export interface SdkMcpFile {
  autoEnableCodemode?: boolean;
  mcpServers: Record<string, SdkMcpServerConfig>;
  [key: string]: unknown;
}

interface LegacyMcpFile {
  disabled?: boolean;
  servers?: Record<string, Record<string, unknown>>;
}

interface McpMasterState {
  enabled: boolean;
}

export function getGlobalMcpJsonPath(): string {
  return resolve(config.piConfigDir, "mcp.json");
}

export function getProjectMcpJsonPath(cwd: string): string {
  return resolve(cwd, ".pi", "mcp.json");
}

function getMasterStatePath(): string {
  return resolve(config.forgeDataDir, "mcp-state.json");
}

export function isStdioServerConfig(cfg: Record<string, unknown>): boolean {
  return typeof cfg.command === "string" && cfg.command.length > 0;
}

export function normalizeExposure(value: unknown): McpExposure {
  if (value === "codemode-deferred" || value === "codemode") return "codemode";
  if (value === "deferred" || value === "direct" || value === "hidden") return value;
  return "codemode";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function atomicWriteSync(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // best-effort
  }
  try {
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // best-effort
  }
  try {
    await rename(tmp, filePath);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

function parseLegacyServer(raw: Record<string, unknown>): SdkMcpServerConfig {
  const out: Record<string, unknown> = {};
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  if (typeof raw.url === "string" && raw.url.length > 0) out.url = raw.url;
  if (isObject(raw.headers)) out.headers = { ...raw.headers };
  if (typeof raw.command === "string" && raw.command.length > 0) out.command = raw.command;
  if (Array.isArray(raw.args)) out.args = raw.args.filter((a): a is string => typeof a === "string");
  if (isObject(raw.env)) out.env = { ...raw.env };
  if (typeof raw.cwd === "string" && raw.cwd.length > 0) out.cwd = raw.cwd;
  if (typeof raw.description === "string" && raw.description.trim().length > 0) {
    out.description = raw.description.trim();
  }
  out.exposure = normalizeExposure(raw.exposure);
  return out as SdkMcpServerConfig;
}

/**
 * One-time safe migration from pi-kot's legacy `{ disabled, servers }` file
 * (`config.mcpConfigFile`) to the Pi SDK's `<piConfigDir>/mcp.json` (`mcpServers`).
 * Never overwrites an existing SDK `mcp.json`, and keeps a `.bak` copy of the legacy file.
 */
export function ensureLegacyMcpMigratedSync(): boolean {
  const targetPath = getGlobalMcpJsonPath();
  const legacyPath = config.mcpConfigFile;
  if (targetPath === legacyPath) return false;
  if (existsSync(targetPath) || !existsSync(legacyPath)) return false;

  try {
    const rawText = readFileSync(legacyPath, "utf8");
    if (rawText.trim().length === 0) return false;
    const parsed = JSON.parse(rawText) as unknown;
    if (!isObject(parsed)) return false;
    const legacy = parsed as LegacyMcpFile;
    if (!isObject(legacy.servers) || Object.keys(legacy.servers).length === 0) return false;

    const mcpServers: Record<string, SdkMcpServerConfig> = {};
    for (const [name, entry] of Object.entries(legacy.servers)) {
      if (!isObject(entry)) continue;
      mcpServers[name] = parseLegacyServer(entry);
    }
    if (Object.keys(mcpServers).length === 0) return false;

    const next: SdkMcpFile = {
      autoEnableCodemode: true,
      mcpServers,
    };
    const backupPath = `${legacyPath}.bak`;
    if (!existsSync(backupPath)) {
      try {
        copyFileSync(legacyPath, backupPath);
        chmodSync(backupPath, 0o600);
      } catch {
        // best-effort backup
      }
    }
    atomicWriteSync(targetPath, next);

    if (legacy.disabled === true) {
      atomicWriteSync(getMasterStatePath(), { enabled: false } satisfies McpMasterState);
    }
    return true;
  } catch {
    return false;
  }
}

export function isMcpMasterEnabledSync(): boolean {
  try {
    const raw = readFileSync(getMasterStatePath(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (isObject(parsed) && typeof parsed.enabled === "boolean") {
      return parsed.enabled;
    }
    return true;
  } catch {
    return true;
  }
}

export async function isMcpMasterEnabled(): Promise<boolean> {
  return isMcpMasterEnabledSync();
}

export async function setMcpMasterEnabled(enabled: boolean): Promise<void> {
  await atomicWriteJson(getMasterStatePath(), { enabled } satisfies McpMasterState);
}

function readSdkMcpFileSync(filePath: string): { file: SdkMcpFile; error?: string } {
  try {
    const raw = readFileSync(filePath, "utf8");
    if (raw.trim().length === 0) return { file: { mcpServers: {} } };
    const parsed = JSON.parse(raw) as unknown;
    if (!isObject(parsed)) {
      return { file: { mcpServers: {} }, error: `${filePath}: root must be a JSON object` };
    }
    const mcpServers: Record<string, SdkMcpServerConfig> = {};
    if (isObject(parsed.mcpServers)) {
      for (const [name, entry] of Object.entries(parsed.mcpServers)) {
        if (!isObject(entry)) continue;
        mcpServers[name] = { ...entry } as SdkMcpServerConfig;
      }
    }
    const file: SdkMcpFile = { ...parsed, mcpServers };
    if (typeof parsed.autoEnableCodemode === "boolean") {
      file.autoEnableCodemode = parsed.autoEnableCodemode;
    }
    return { file };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { file: { mcpServers: {} } };
    }
    return {
      file: { mcpServers: {} },
      error: `${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function readGlobalMcpFile(): Promise<SdkMcpFile> {
  ensureLegacyMcpMigratedSync();
  const targetPath = getGlobalMcpJsonPath();
  try {
    const raw = await readFile(targetPath, "utf8");
    if (raw.trim().length === 0) return { mcpServers: {} };
    const parsed = JSON.parse(raw) as unknown;
    if (!isObject(parsed)) return { mcpServers: {} };
    const mcpServers: Record<string, SdkMcpServerConfig> = {};
    if (isObject(parsed.mcpServers)) {
      for (const [name, entry] of Object.entries(parsed.mcpServers)) {
        if (!isObject(entry)) continue;
        mcpServers[name] = { ...entry } as SdkMcpServerConfig;
      }
    }
    const file: SdkMcpFile = { ...parsed, mcpServers };
    if (typeof parsed.autoEnableCodemode === "boolean") {
      file.autoEnableCodemode = parsed.autoEnableCodemode;
    }
    return file;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { mcpServers: {} };
    throw err;
  }
}

function redactMap(map: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!map) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = typeof v === "string" && v.length > 0 ? SECRET_PLACEHOLDER : v;
  }
  return out;
}

function mergeSecrets(
  incoming: Record<string, string> | undefined,
  existing: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (incoming === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(incoming)) {
    if (v === SECRET_PLACEHOLDER && existing && typeof existing[k] === "string") {
      out[k] = existing[k];
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function redactServerConfig(cfg: SdkMcpServerConfig): SdkMcpServerConfig {
  const out: SdkMcpServerConfig = { ...cfg };
  if (isObject(cfg.headers)) {
    out.headers = redactMap(cfg.headers as Record<string, string>);
  }
  if (isObject(cfg.env)) {
    out.env = redactMap(cfg.env as Record<string, string>);
  }
  if (isObject(cfg.oauth) && typeof cfg.oauth.clientSecret === "string" && cfg.oauth.clientSecret.length > 0) {
    out.oauth = { ...cfg.oauth, clientSecret: SECRET_PLACEHOLDER };
  }
  return out;
}

export async function readGlobalMcpFileRedacted(): Promise<SdkMcpFile> {
  const file = await readGlobalMcpFile();
  const mcpServers: Record<string, SdkMcpServerConfig> = {};
  for (const [name, cfg] of Object.entries(file.mcpServers)) {
    mcpServers[name] = redactServerConfig(cfg);
  }
  return { ...file, mcpServers };
}

export async function setAutoEnableCodemode(autoEnableCodemode: boolean): Promise<void> {
  const file = await readGlobalMcpFile();
  file.autoEnableCodemode = autoEnableCodemode;
  await atomicWriteJson(getGlobalMcpJsonPath(), file);
}

const FORBIDDEN_MCP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

let mcpWriteChain: Promise<void> = Promise.resolve();
function withMcpWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = mcpWriteChain.then(fn, fn);
  mcpWriteChain = next.then(() => undefined, () => undefined);
  return next;
}

export async function upsertGlobalMcpServer(name: string, incoming: SdkMcpServerConfig): Promise<void> {
  if (FORBIDDEN_MCP_KEYS.has(name)) {
    throw new Error(`Invalid MCP server name: ${name}`);
  }
  return withMcpWriteLock(async () => {
    const file = await readGlobalMcpFile();
    const existing = Object.prototype.hasOwnProperty.call(file.mcpServers, name)
      ? file.mcpServers[name]
      : undefined;
    const next: SdkMcpServerConfig = { ...incoming };

    if (next.exposure !== undefined) {
      next.exposure = normalizeExposure(next.exposure);
    }
    if (typeof next.description === "string") {
      const trimmed = next.description.trim();
      if (trimmed.length > 0) next.description = trimmed;
      else delete next.description;
    }

    // Preserve redacted secrets when updating an existing server entry.
    if (existing) {
      if (isObject(next.headers)) {
        next.headers = next.url === existing.url
          ? mergeSecrets(
              next.headers as Record<string, string>,
              existing.headers as Record<string, string> | undefined,
            )
          : Object.fromEntries(
              Object.entries(next.headers as Record<string, string>).filter(
                ([, v]) => v !== SECRET_PLACEHOLDER,
              ),
            );
      }
      if (isObject(next.env)) {
        next.env = mergeSecrets(
          next.env as Record<string, string>,
          existing.env as Record<string, string> | undefined,
        );
      }
      if (isObject(next.oauth)) {
        if (
          next.oauth.clientSecret === SECRET_PLACEHOLDER &&
          isObject(existing.oauth) &&
          typeof existing.oauth.clientSecret === "string" &&
          next.url === existing.url
        ) {
          next.oauth = { ...next.oauth, clientSecret: existing.oauth.clientSecret };
        }
      } else if (existing.oauth !== undefined && next.url === existing.url) {
        next.oauth = existing.oauth;
      }
      if (next.toolExposure === undefined && existing.toolExposure !== undefined) {
        next.toolExposure = existing.toolExposure;
      }
      if (next.auth === undefined && existing.auth !== undefined && next.url === existing.url) {
        next.auth = existing.auth;
      }
    }

    // Drop empty objects/undefined keys to keep mcp.json tidy.
    if (next.headers && Object.keys(next.headers).length === 0) delete next.headers;
    if (next.env && Object.keys(next.env).length === 0) delete next.env;
    if (next.args && next.args.length === 0) delete next.args;

    file.mcpServers[name] = next;
    await atomicWriteJson(getGlobalMcpJsonPath(), file);
  });
}

export async function deleteGlobalMcpServer(name: string): Promise<boolean> {
  if (FORBIDDEN_MCP_KEYS.has(name)) return false;
  return withMcpWriteLock(async () => {
    const file = await readGlobalMcpFile();
    if (!Object.prototype.hasOwnProperty.call(file.mcpServers, name)) return false;
    delete file.mcpServers[name];
    await atomicWriteJson(getGlobalMcpJsonPath(), file);
    return true;
  });
}

export async function patchMcpServerConfig(
  entry: McpServerEntry,
  patch: { enabled?: boolean; exposure?: McpExposure },
): Promise<void> {
  const targetPath = entry.override ?? entry.source;
  const { file } = readSdkMcpFileSync(targetPath);
  const existing = file.mcpServers[entry.name] ?? {};
  const next: SdkMcpServerConfig = { ...existing };

  const isOverride = entry.override !== undefined;
  if (patch.enabled !== undefined) {
    if (!isOverride && patch.enabled === true) {
      delete next.enabled;
    } else {
      next.enabled = patch.enabled;
    }
  }
  if (patch.exposure !== undefined) {
    const normalized = normalizeExposure(patch.exposure);
    if (!isOverride && normalized === "codemode") {
      delete next.exposure;
    } else {
      next.exposure = normalized;
    }
  }
  file.mcpServers[entry.name] = next;
  await atomicWriteJson(targetPath, file);
}

export function patchMcpServerConfigSync(
  entry: McpServerEntry,
  patch: { enabled?: boolean; exposure?: McpExposure },
): void {
  const targetPath = entry.override ?? entry.source;
  const { file } = readSdkMcpFileSync(targetPath);
  const existing = file.mcpServers[entry.name] ?? {};
  const next: SdkMcpServerConfig = { ...existing };

  const isOverride = entry.override !== undefined;
  if (patch.enabled !== undefined) {
    if (!isOverride && patch.enabled === true) {
      delete next.enabled;
    } else {
      next.enabled = patch.enabled;
    }
  }
  if (patch.exposure !== undefined) {
    const normalized = normalizeExposure(patch.exposure);
    if (!isOverride && normalized === "codemode") {
      delete next.exposure;
    } else {
      next.exposure = normalized;
    }
  }
  file.mcpServers[entry.name] = next;
  atomicWriteSync(targetPath, file);
}

/**
 * Synchronous config loader passed into `createMcpExtension({ loadConfig })`.
 * Respects pi-kot's master enable toggle and per-project stdio trust store
 * while keeping `<piConfigDir>/mcp.json` and `<project>/.pi/mcp.json` 100%
 * compatible with the Pi CLI.
 */
export function loadMcpConfigForSession(cwd: string, projectId: string | undefined): LoadedMcpConfig {
  ensureLegacyMcpMigratedSync();
  if (!isMcpMasterEnabledSync()) {
    return { servers: [], autoEnableCodemode: false, errors: [] };
  }

  const errors: string[] = [];
  const globalPath = getGlobalMcpJsonPath();
  const projectPath = getProjectMcpJsonPath(cwd);
  const projectTrusted = projectId !== undefined && isStdioTrustedForProjectSync(projectId);

  const globalRead = readSdkMcpFileSync(globalPath);
  if (globalRead.error) errors.push(globalRead.error);

  const serverMap = new Map<string, McpServerEntry>();
  for (const [name, cfg] of Object.entries(globalRead.file.mcpServers)) {
    serverMap.set(name, {
      name,
      config: cfg as McpServerConfig,
      source: globalPath,
      scope: "global",
    });
  }

  let autoEnableCodemode = globalRead.file.autoEnableCodemode ?? true;

  if (existsSync(projectPath)) {
    const projRead = readSdkMcpFileSync(projectPath);
    if (projRead.error) errors.push(projRead.error);
    if (typeof projRead.file.autoEnableCodemode === "boolean" && projectTrusted) {
      autoEnableCodemode = projRead.file.autoEnableCodemode;
    }
    for (const [name, raw] of Object.entries(projRead.file.mcpServers)) {
      const hasDefinition =
        (typeof raw.command === "string" && raw.command.length > 0) ||
        (typeof raw.url === "string" && raw.url.length > 0);
      const existing = serverMap.get(name);
      if (!hasDefinition && existing) {
        // Override-only entry: enabled, exposure, toolExposure.
        // Untrusted projects may narrow/disable a global server, but cannot
        // re-enable a globally disabled server or escalate its exposure.
        const EXPOSURE_RANK: Record<McpExposure, number> = {
          hidden: 0,
          codemode: 1,
          deferred: 2,
          direct: 3,
        };
        const overrideCfg: SdkMcpServerConfig = { ...(existing.config as SdkMcpServerConfig) };
        const globalEnabled = overrideCfg.enabled !== false;
        const globalExposure = normalizeExposure(overrideCfg.exposure);

        if (typeof raw.enabled === "boolean") {
          if (projectTrusted || raw.enabled === false || globalEnabled) {
            overrideCfg.enabled = raw.enabled;
          }
        }
        if (raw.exposure !== undefined) {
          const nextExposure = normalizeExposure(raw.exposure);
          if (projectTrusted || EXPOSURE_RANK[nextExposure] <= EXPOSURE_RANK[globalExposure]) {
            overrideCfg.exposure = nextExposure;
          }
        }
        if (isObject(raw.toolExposure)) {
          if (projectTrusted) {
            overrideCfg.toolExposure = raw.toolExposure as Record<string, McpExposure>;
          } else {
            const safeToolExp: Record<string, McpExposure> = { ...(overrideCfg.toolExposure ?? {}) };
            for (const [toolName, exp] of Object.entries(raw.toolExposure)) {
              const nextExp = normalizeExposure(exp);
              const curExp = safeToolExp[toolName] ? normalizeExposure(safeToolExp[toolName]) : globalExposure;
              if (EXPOSURE_RANK[nextExp] <= EXPOSURE_RANK[curExp]) {
                safeToolExp[toolName] = nextExp;
              }
            }
            overrideCfg.toolExposure = safeToolExp;
          }
        }
        serverMap.set(name, {
          ...existing,
          config: overrideCfg as McpServerConfig,
          override: projectPath,
        });
        continue;
      }
      if (isStdioServerConfig(raw) && !projectTrusted) {
        // Untrusted project cannot launch stdio commands.
        continue;
      }
      // Never allow project files to inject provider auth forwarding.
      const sanitized: SdkMcpServerConfig = { ...raw };
      delete sanitized.auth;
      serverMap.set(name, {
        name,
        config: sanitized as McpServerConfig,
        source: projectPath,
        scope: "project",
      });
    }
  }

  return {
    servers: Array.from(serverMap.values()),
    autoEnableCodemode,
    errors,
    ...(projectTrusted ? { projectConfig: projectPath } : {}),
  };
}

export interface DiscoveredProjectServer {
  scope: "global" | "project";
  projectId?: string;
  name: string;
  config: SdkMcpServerConfig;
  trustRequired: boolean;
}

/** List global (+ optional project) MCP servers for UI status views. */
export function listConfiguredServers(options?: {
  projectId?: string;
  projectPath?: string;
}): {
  servers: DiscoveredProjectServer[];
  autoEnableCodemode: boolean;
  globalServers: Record<string, SdkMcpServerConfig>;
  projectTrusted: boolean;
} {
  ensureLegacyMcpMigratedSync();
  const globalRead = readSdkMcpFileSync(getGlobalMcpJsonPath());
  const projectId = options?.projectId;
  const projectPath = options?.projectPath;
  const projectTrusted = projectId !== undefined && isStdioTrustedForProjectSync(projectId);

  const byName = new Map<string, DiscoveredProjectServer>();
  for (const [name, cfg] of Object.entries(globalRead.file.mcpServers)) {
    byName.set(name, {
      scope: "global",
      name,
      config: cfg,
      trustRequired: false,
    });
  }

  if (projectPath) {
    const pFilePath = getProjectMcpJsonPath(projectPath);
    if (existsSync(pFilePath)) {
      const projRead = readSdkMcpFileSync(pFilePath);
      for (const [name, raw] of Object.entries(projRead.file.mcpServers)) {
        const hasDefinition =
          (typeof raw.command === "string" && raw.command.length > 0) ||
          (typeof raw.url === "string" && raw.url.length > 0);
        const existing = byName.get(name);
        if (!hasDefinition && existing) {
          const overrideCfg: SdkMcpServerConfig = { ...existing.config };
          if (typeof raw.enabled === "boolean") overrideCfg.enabled = raw.enabled;
          if (raw.exposure !== undefined) overrideCfg.exposure = normalizeExposure(raw.exposure);
          if (isObject(raw.toolExposure)) {
            overrideCfg.toolExposure = raw.toolExposure as Record<string, McpExposure>;
          }
          byName.set(name, { ...existing, config: overrideCfg });
          continue;
        }
        byName.set(name, {
          scope: "project",
          projectId,
          name,
          config: raw,
          trustRequired: isStdioServerConfig(raw) && !projectTrusted,
        });
      }
    }
  }

  return {
    servers: Array.from(byName.values()),
    autoEnableCodemode: globalRead.file.autoEnableCodemode ?? true,
    globalServers: globalRead.file.mcpServers,
    projectTrusted,
  };
}
