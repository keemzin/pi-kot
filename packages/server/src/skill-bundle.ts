import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const SKILL_BUNDLE_FORMAT = "pi-kot-skills";
export const SKILL_BUNDLE_VERSION = 1;
const MAX_COMPANION_FILE_BYTES = 256 * 1024;
const MAX_COMPANION_FILES = 50;
const SKILL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export interface SkillCompanionFile {
  path: string;
  content: string;
}

export interface ExportedSkill {
  name: string;
  content: string;
  files?: SkillCompanionFile[];
}

export interface SkillExportBundle {
  format: typeof SKILL_BUNDLE_FORMAT;
  version: typeof SKILL_BUNDLE_VERSION;
  exportedAt: string;
  skills: ExportedSkill[];
}

export interface SkillImportResult {
  imported: string[];
  skipped: string[];
  errors: Array<{ name: string; reason: string }>;
}

export function isValidSkillName(name: string): boolean {
  return SKILL_NAME_RE.test(name) && !name.includes("..");
}

export function sanitizeSkillSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.(skill\.)?(md|markdown)$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .replace(/[-._]+$/, "")
    .slice(0, 64);
  return isValidSkillName(cleaned) ? cleaned : "imported-skill";
}

export function resolveSafeChildPath(baseDir: string, relPath: string): string | null {
  if (!relPath || isAbsolute(relPath) || relPath.includes("\0")) return null;
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.split("/").some((part) => part === "" || part === "." || part === "..")) {
    return null;
  }
  const base = resolve(baseDir);
  const full = resolve(base, normalized);
  if (!full.startsWith(base + sep)) return null;
  return full;
}

function looksBinary(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Collect small UTF-8 companion files alongside a SKILL.md inside its folder.
 */
export async function readSkillCompanionFiles(skillFilePath: string): Promise<SkillCompanionFile[]> {
  const baseDir = dirname(skillFilePath);
  const files: SkillCompanionFile[] = [];

  async function walk(dir: string): Promise<void> {
    if (files.length >= MAX_COMPANION_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= MAX_COMPANION_FILES) return;
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (resolve(full) === resolve(skillFilePath)) continue;
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const info = await stat(full);
        if (info.size > MAX_COMPANION_FILE_BYTES) continue;
        const buf = await readFile(full);
        if (looksBinary(buf)) continue;
        const rel = relative(baseDir, full).replace(/\\/g, "/");
        files.push({ path: rel, content: buf.toString("utf8") });
      } catch {
        // skip unreadable file
      }
    }
  }

  // Only walk companion files when the skill sits in its own directory (SKILL.md convention)
  const fileName = relative(baseDir, skillFilePath).toLowerCase();
  if (fileName === "skill.md") {
    await walk(baseDir);
  }
  return files;
}

/**
 * Import exported skills into `globalSkillsDir` (`<piConfigDir>/skills/`).
 */
export async function importSkillsToDir(
  globalSkillsDir: string,
  skills: ExportedSkill[],
  overwrite: boolean,
): Promise<SkillImportResult> {
  const result: SkillImportResult = { imported: [], skipped: [], errors: [] };
  const root = resolve(globalSkillsDir);
  await mkdir(root, { recursive: true });

  for (const item of skills) {
    const rawName = typeof item?.name === "string" ? item.name.trim() : "";
    if (!isValidSkillName(rawName)) {
      result.errors.push({
        name: rawName || "(empty)",
        reason: "Invalid skill name (use letters, numbers, '.', '-', or '_').",
      });
      continue;
    }
    if (typeof item.content !== "string" || item.content.trim().length === 0) {
      result.errors.push({ name: rawName, reason: "Skill content is empty." });
      continue;
    }

    const skillDir = resolveSafeChildPath(root, rawName);
    if (!skillDir) {
      result.errors.push({ name: rawName, reason: "Unsafe skill path." });
      continue;
    }

    const skillMdPath = join(skillDir, "SKILL.md");
    let exists = false;
    try {
      await stat(skillMdPath);
      exists = true;
    } catch {
      exists = false;
    }

    if (exists && !overwrite) {
      result.skipped.push(rawName);
      continue;
    }

    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(skillMdPath, item.content, "utf8");

      if (Array.isArray(item.files)) {
        for (const f of item.files.slice(0, MAX_COMPANION_FILES)) {
          if (typeof f?.path !== "string" || typeof f?.content !== "string") continue;
          if (f.path.toLowerCase() === "skill.md") continue;
          const target = resolveSafeChildPath(skillDir, f.path);
          if (!target) {
            result.errors.push({
              name: `${rawName}/${f.path}`,
              reason: "Skipped unsafe companion file path.",
            });
            continue;
          }
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, f.content, "utf8");
        }
      }

      result.imported.push(rawName);
    } catch (err) {
      result.errors.push({
        name: rawName,
        reason: err instanceof Error ? err.message : "Failed to write skill files.",
      });
    }
  }

  return result;
}
