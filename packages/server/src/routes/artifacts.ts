import type { FastifyPluginAsync } from "fastify";
import { existsSync, statSync, realpathSync, readdirSync, createReadStream } from "node:fs";
import { join, extname, resolve, relative, sep } from "node:path";
import { config } from "../config.js";
import { authEnabled } from "./auth.js";

// Track all CWDs where the agent has worked, so we can find artifacts anywhere
const knownCwds = new Set<string>([config.workspacePath]);

export function registerArtifactCwd(cwd: string): void {
  knownCwds.add(cwd);
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export function safeArtifactPath(raw: string): string | undefined {
  if (!raw) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0")) return undefined;
  const normalized = decoded.replace(/\\/g, "/").replace(/\/+/g, "/");

  const segments = normalized.split("/");
  for (const seg of segments) {
    if (seg === ".." || seg === ".") {
      return undefined;
    }
  }

  const clean = normalized.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!clean) return undefined;

  return clean;
}

export interface ArtifactFileInfo {
  name: string;
  type: string;
  size: number;
  modified: string;
  source: string;
}

function isInsideRealDir(baseDir: string, candidatePath: string): string | undefined {
  try {
    const realBase = realpathSync(baseDir);
    const realTarget = realpathSync(candidatePath);
    const prefix = realBase.endsWith(sep) ? realBase : realBase + sep;
    if (realTarget === realBase || realTarget.startsWith(prefix)) {
      return realTarget;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isAllowedQueryCwd(rawCwd: string): boolean {
  if (!authEnabled()) return true;
  const resolved = resolve(rawCwd);
  const ws = resolve(config.workspacePath);
  const wsPrefix = ws.endsWith(sep) ? ws : ws + sep;
  if (resolved === ws || resolved.startsWith(wsPrefix)) return true;
  for (const known of knownCwds) {
    const k = resolve(known);
    const kp = k.endsWith(sep) ? k : k + sep;
    if (resolved === k || resolved.startsWith(kp)) return true;
  }
  return false;
}

const SANDBOXED_EXTS = new Set([".html", ".htm", ".svg", ".js", ".mjs"]);

export function walkArtifactDir(baseDir: string, currentDir: string = baseDir, maxDepth = 10): ArtifactFileInfo[] {
  if (maxDepth <= 0) return [];
  const results: ArtifactFileInfo[] = [];
  try {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = join(currentDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile()) {
        try {
          if (!isInsideRealDir(baseDir, fullPath)) continue;
          const stat = statSync(fullPath);
          const relPath = relative(baseDir, fullPath).replace(/\\/g, "/");
          results.push({
            name: relPath,
            type: extname(entry.name).toLowerCase().slice(1) || "unknown",
            size: stat.size,
            modified: stat.mtime.toISOString(),
            source: baseDir,
          });
        } catch {
          // ignore stat error
        }
      } else if (entry.isDirectory()) {
        results.push(...walkArtifactDir(baseDir, fullPath, maxDepth - 1));
      }
    }
  } catch {
    // ignore readdir error
  }
  return results;
}

export function getArtifactDirs(cwd?: string): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();

  const addDir = (dir: string) => {
    const resolved = resolve(dir);
    if (!seen.has(resolved) && existsSync(resolved)) {
      seen.add(resolved);
      dirs.push(resolved);
    }
  };

  if (cwd) {
    addDir(join(cwd, ".pi", "artifacts"));
    addDir(join(cwd, ".pi", "artifact"));
    addDir(join(cwd, ".artifacts"));
    addDir(join(cwd, ".artifact"));
  }

  for (const known of knownCwds) {
    addDir(join(known, ".pi", "artifacts"));
    addDir(join(known, ".pi", "artifact"));
    addDir(join(known, ".artifacts"));
    addDir(join(known, ".artifact"));
  }

  addDir(join(config.workspacePath, ".pi", "artifacts"));
  addDir(join(config.workspacePath, ".pi", "artifact"));
  addDir(join(config.workspacePath, ".artifacts"));
  addDir(join(config.workspacePath, ".artifact"));

  try {
    const entries = readdirSync(config.workspacePath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        addDir(join(config.workspacePath, entry.name, ".pi", "artifacts"));
        addDir(join(config.workspacePath, entry.name, ".pi", "artifact"));
      }
    }
  } catch {
    // ignore
  }

  return dirs;
}

/**
 * Serve agent-created artifacts from .pi/artifacts/.
 * These are files the agent writes for user-visible output
 * (screenshots, diagrams, HTML reports, etc.).
 */
export const artifactRoutes: FastifyPluginAsync = async (fastify) => {
  // List all artifacts. Optional ?cwd=<path> filters to that directory only.
  fastify.get<{ Querystring: { cwd?: string } }>(
    "/artifacts",
    { config: { public: true } },
    async (req, reply) => {
      const files: ArtifactFileInfo[] = [];
      const seenNames = new Set<string>();

      // If cwd is provided, only search that directory
      const dirs: string[] = [];
      if (req.query.cwd) {
        if (!isAllowedQueryCwd(req.query.cwd)) {
          return reply.code(403).send({ error: "Forbidden cwd" });
        }
        const candidates = [
          join(req.query.cwd, ".pi", "artifacts"),
          join(req.query.cwd, ".pi", "artifact"),
          join(req.query.cwd, ".artifacts"),
          join(req.query.cwd, ".artifact"),
        ];
        for (const cand of candidates) {
          if (existsSync(cand)) {
            dirs.push(cand);
          }
        }
        if (dirs.length === 0) {
          return reply.send({ files: [] });
        }
      } else {
        dirs.push(...getArtifactDirs());
      }

      for (const dir of dirs) {
        const found = walkArtifactDir(dir);
        for (const file of found) {
          if (!seenNames.has(file.name)) {
            seenNames.add(file.name);
            files.push(file);
          }
        }
      }

      // Sort by modified time (newest first)
      files.sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime());

      return reply.send({ files });
    },
  );

  // Serve artifact file (supports nested subpaths e.g. /artifacts/folder/html.html)
  fastify.get<{ Params: { "*": string }; Querystring: { cwd?: string } }>(
    "/artifacts/*",
    {
      config: { public: true },
    },
    async (req, reply) => {
      const raw = (req.params as Record<string, string>)["*"] || "";
      const name = safeArtifactPath(raw);
      if (!name) {
        return reply.code(400).send({ error: "Invalid artifact name" });
      }

      if (req.query.cwd && !isAllowedQueryCwd(req.query.cwd)) {
        return reply.code(403).send({ error: "Forbidden cwd" });
      }
      const artifactDirs = getArtifactDirs(req.query.cwd);

      let resolvedFile = "";
      for (const artifactDir of artifactDirs) {
        const resolvedDir = resolve(artifactDir);
        const prefix = resolvedDir.endsWith(sep) ? resolvedDir : resolvedDir + sep;
        const candidate = resolve(resolvedDir, name);
        if ((candidate === resolvedDir || candidate.startsWith(prefix) || candidate.startsWith(resolvedDir + "/")) && existsSync(candidate)) {
          const realCandidate = isInsideRealDir(resolvedDir, candidate);
          if (!realCandidate) continue;
          try {
            if (statSync(realCandidate).isFile()) {
              resolvedFile = realCandidate;
              break;
            }
          } catch {
            // ignore
          }
        }
      }

      if (!resolvedFile) {
        return reply.code(404).send({ error: "Artifact not found" });
      }

      const ext = extname(resolvedFile).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";

      const stream = createReadStream(resolvedFile);
      reply
        .header("content-type", contentType)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-store");
      if (SANDBOXED_EXTS.has(ext)) {
        reply.header(
          "content-security-policy",
          "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none';",
        );
      }
      return reply.send(stream);
    },
  );
};
