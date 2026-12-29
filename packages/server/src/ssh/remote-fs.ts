import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import {
  DirectoryNotEmptyError,
  FileTooLargeError,
  InvalidNameError,
  MAX_READ_BYTES,
  NotAFileError,
  NotFoundError,
  PathOutsideRootError,
  TREE_SKIP_DIRS,
  TargetExistsError,
  detectLanguage,
  looksBinary,
  type ReadResult,
  type TreeNode,
} from "../file-manager.js";
import type { SearchMatch } from "../file-searcher.js";
import { shellQuote, type SshRemoteConfig } from "./config.js";
import { sshExec } from "./transport.js";

export const MAX_REMOTE_BINARY_BYTES = 25 * 1024 * 1024;
export const MAX_REMOTE_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const REMOTE_FILE_MARKER = "__PIKOT_FILE__\n";
const REMOTE_SEARCH_ENGINE_MARKER = "__PIKOT_ENGINE__:";

/** Validate a single directory/file basename for remote create/rename/upload operations. */
export function validateRemoteEntryName(name: string): string {
  const trimmed = name.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes("\n") ||
    trimmed.includes("\r")
  ) {
    throw new InvalidNameError(`Invalid file or folder name: ${name}`);
  }
  return trimmed;
}

/**
 * Resolve a client-supplied path against `remoteRoot` and verify it stays inside `remoteRoot`.
 * Rejects NUL bytes, newlines, `..` traversal, and sibling-prefix escapes (`/srv/app2` vs `/srv/app`).
 */
export function assertRemoteInsideRoot(remoteRoot: string, inputPath: string): string {
  if (inputPath.includes("\0") || inputPath.includes("\n") || inputPath.includes("\r")) {
    throw new PathOutsideRootError(inputPath, remoteRoot);
  }
  const root = remoteRoot === "/" ? "/" : posix.normalize(remoteRoot).replace(/\/+$/, "");
  const resolved = inputPath.startsWith("/")
    ? posix.normalize(inputPath)
    : posix.resolve(root, inputPath);
  if (root === "/") return resolved;
  if (resolved === root || resolved.startsWith(`${root}/`)) {
    return resolved;
  }
  throw new PathOutsideRootError(inputPath, remoteRoot);
}

/**
 * Resolve a UI-supplied project-relative path (matching local `join(project.path, p)`),
 * which may carry a leading `/` from FileExplorer (e.g. `"/"` or `"/newfile.txt"`),
 * OR an absolute path already inside `remoteRoot`. Still rejects any `..` traversal.
 */
export function resolveRemoteProjectPath(remoteRoot: string, inputPath: string): string {
  if (inputPath.includes("\0") || inputPath.includes("\n") || inputPath.includes("\r")) {
    throw new PathOutsideRootError(inputPath, remoteRoot);
  }
  const root = remoteRoot === "/" ? "/" : posix.normalize(remoteRoot).replace(/\/+$/, "");
  if (inputPath === "" || inputPath === "/" || inputPath === ".") {
    return root;
  }
  if (inputPath === root || inputPath.startsWith(`${root}/`)) {
    return assertRemoteInsideRoot(root, inputPath);
  }
  const stripped = inputPath.replace(/^\/+/, "");
  return assertRemoteInsideRoot(root, stripped);
}

function buildFindPruneExpr(): string {
  const dirs = Array.from(TREE_SKIP_DIRS).map((d) => `-name ${shellQuote(d)}`);
  return `\\( -type d \\( ${dirs.join(" -o ")} \\) -prune \\)`;
}

/** Build a `TreeNode` tree from lines emitted as `d\t<relPath>` or `f\t<relPath>`. */
export function buildRemoteTreeFromLines(lines: string[], maxDepth = 32): TreeNode {
  const root: TreeNode = {
    name: "",
    path: "",
    type: "directory",
    children: [],
  };
  const dirMap = new Map<string, TreeNode>([["", root]]);

  const ensureDir = (relPath: string): TreeNode => {
    const existing = dirMap.get(relPath);
    if (existing) return existing;
    const parts = relPath.split("/").filter(Boolean);
    let current = "";
    let parent = root;
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i];
      current = current ? `${current}/${name}` : name;
      let node = dirMap.get(current);
      if (!node) {
        node = {
          name,
          path: current,
          type: "directory",
          children: [],
        };
        if (i + 1 >= maxDepth) {
          node.truncated = true;
          delete node.children;
        }
        dirMap.set(current, node);
        if (!parent.children) parent.children = [];
        parent.children.push(node);
      }
      parent = node;
    }
    return parent;
  };

  const seenFiles = new Set<string>();
  for (const raw of lines) {
    if (!raw) continue;
    const tab = raw.indexOf("\t");
    if (tab === -1) continue;
    const kind = raw.slice(0, tab);
    let rel = raw.slice(tab + 1).replace(/^\.\//, "").replace(/\/+$/, "");
    if (!rel || rel === ".") continue;
    const parts = rel.split("/").filter(Boolean);
    if (parts.some((p) => p === "..")) continue;
    if (parts.length > maxDepth) {
      const ancestorRel = parts.slice(0, maxDepth).join("/");
      const anc = ensureDir(ancestorRel);
      anc.truncated = true;
      delete anc.children;
      continue;
    }

    if (kind === "d") {
      ensureDir(rel);
    } else if (kind === "f") {
      if (seenFiles.has(rel)) continue;
      seenFiles.add(rel);
      const lastSlash = rel.lastIndexOf("/");
      const parentRel = lastSlash === -1 ? "" : rel.slice(0, lastSlash);
      const name = lastSlash === -1 ? rel : rel.slice(lastSlash + 1);
      const parent = ensureDir(parentRel);
      if (!parent.children) parent.children = [];
      parent.children.push({
        name,
        path: rel,
        type: "file",
      });
    }
  }

  const sortNode = (node: TreeNode): void => {
    if (!node.children) return;
    node.children.sort((a, b) => {
      const da = a.type === "directory" ? 0 : 1;
      const db = b.type === "directory" ? 0 : 1;
      if (da !== db) return da - db;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
    for (const child of node.children) {
      if (child.type === "directory") sortNode(child);
    }
  };
  sortNode(root);
  return root;
}

/** Walk the remote project tree in a single multiplexed SSH command. */
export async function getRemoteTree(
  remote: SshRemoteConfig,
  opts: { maxDepth?: number } = {},
): Promise<TreeNode> {
  const maxDepth = Math.min(Math.max(opts.maxDepth ?? 32, 1), 32);
  const prune = buildFindPruneExpr();
  // Walk one level deeper to mark directories truncated at maxDepth? No, just cap at maxDepth cleanly.
  const cmd =
    `cd ${shellQuote(remote.remotePath)} && ` +
    `find . -maxdepth ${maxDepth} ${prune} -o \\( -type d -printf 'd\\t%P\\n' \\) -o \\( -type f -printf 'f\\t%P\\n' \\) 2>/dev/null || ` +
    `find . -maxdepth ${maxDepth} ${prune} -o \\( -type d -exec printf 'd\\t%s\\n' {} + \\) -o \\( -type f -exec printf 'f\\t%s\\n' {} + \\)`;
  const res = await sshExec(remote, cmd, {
    timeoutMs: 20_000,
    maxBytes: 10 * 1024 * 1024,
  });
  if (res.exitCode !== 0 && res.stdout.length === 0) {
    const err = res.stderr.toString("utf8").trim();
    throw new Error(err || `Failed to read remote directory tree: ${remote.remotePath}`);
  }
  const lines = res.stdout.toString("utf8").split(/\r?\n/);
  return buildRemoteTreeFromLines(lines, maxDepth);
}

/** Flat list of relative file paths on the remote host (for `@` autocomplete). */
export async function listRemoteAllFiles(remote: SshRemoteConfig): Promise<string[]> {
  const prune = buildFindPruneExpr();
  const cmd =
    `cd ${shellQuote(remote.remotePath)} && ` +
    `find . ${prune} -o -type f -print 2>/dev/null`;
  const res = await sshExec(remote, cmd, {
    timeoutMs: 20_000,
    maxBytes: 10 * 1024 * 1024,
  });
  if (res.exitCode !== 0 && res.stdout.length === 0) {
    throw new Error(res.stderr.toString("utf8").trim() || "Failed to list remote files");
  }
  return res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\.\//, "").trim())
    .filter((l) => l.length > 0 && !l.startsWith(".."));
}

export type ParsedRemoteFileProbe =
  | { ok: true; size: number; data: Buffer }
  | { ok: false; code: "NOT_FOUND" | "NOT_FILE" | "TOO_LARGE" | "UNKNOWN"; size?: number; error?: string };

/** Parse the binary-safe response buffer emitted by the remote file probe script. */
export function parseRemoteFileProbe(stdout: Buffer, stderrText = ""): ParsedRemoteFileProbe {
  const markerBuf = Buffer.from(REMOTE_FILE_MARKER, "utf8");
  const idx = stdout.indexOf(markerBuf);
  if (idx !== -1) {
    const afterMarker = idx + markerBuf.length;
    const nl = stdout.indexOf(0x0a, afterMarker);
    if (nl !== -1) {
      const sizeStr = stdout.subarray(afterMarker, nl).toString("utf8").trim();
      const size = Number.parseInt(sizeStr, 10);
      const data = stdout.subarray(nl + 1);
      return {
        ok: true,
        size: Number.isFinite(size) && size >= 0 ? size : data.length,
        data,
      };
    }
  }
  const text = stdout.toString("utf8");
  if (text.includes("__PIKOT_ERR__:NOT_FOUND")) {
    return { ok: false, code: "NOT_FOUND" };
  }
  if (text.includes("__PIKOT_ERR__:NOT_FILE")) {
    return { ok: false, code: "NOT_FILE" };
  }
  const largeMatch = /__PIKOT_ERR__:TOO_LARGE:(\d+)/.exec(text);
  if (largeMatch) {
    return { ok: false, code: "TOO_LARGE", size: Number.parseInt(largeMatch[1], 10) };
  }
  return { ok: false, code: "UNKNOWN", error: stderrText || "Unexpected remote file response" };
}

async function fetchRemoteFileBuffer(
  remote: SshRemoteConfig,
  absPath: string,
  maxBytes: number,
): Promise<{ size: number; data: Buffer }> {
  const q = shellQuote(absPath);
  const script = [
    `if [ ! -e ${q} ]; then echo "__PIKOT_ERR__:NOT_FOUND"; exit 2; fi`,
    `if [ ! -f ${q} ]; then echo "__PIKOT_ERR__:NOT_FILE"; exit 3; fi`,
    `sz=$(wc -c < ${q} | tr -d '[:space:]')`,
    `if [ "$sz" -gt ${maxBytes} ]; then printf '__PIKOT_ERR__:TOO_LARGE:%s\\n' "$sz"; exit 4; fi`,
    `printf '__PIKOT_FILE__\\n%s\\n' "$sz"`,
    `cat -- ${q}`,
  ].join("\n");

  const res = await sshExec(remote, script, {
    timeoutMs: 30_000,
    maxBytes: maxBytes + 1024,
  });
  const parsed = parseRemoteFileProbe(res.stdout, res.stderr.toString("utf8").trim());
  if (!parsed.ok) {
    if (parsed.code === "NOT_FOUND") throw new NotFoundError(absPath);
    if (parsed.code === "NOT_FILE") throw new NotAFileError(absPath);
    if (parsed.code === "TOO_LARGE") {
      throw new FileTooLargeError(absPath, parsed.size ?? maxBytes + 1, maxBytes);
    }
    throw new Error(parsed.error || `Failed to read remote file: ${absPath}`);
  }
  return { size: parsed.size, data: parsed.data };
}

/** Read a text file from the remote SSH workspace (binary files return `binary: true, content: ""`). */
export async function readRemoteFile(
  remote: SshRemoteConfig,
  inputPath: string,
): Promise<ReadResult> {
  const absPath = assertRemoteInsideRoot(remote.remotePath, inputPath);
  const { size, data } = await fetchRemoteFileBuffer(remote, absPath, MAX_READ_BYTES);
  const binary = looksBinary(data);
  return {
    path: absPath,
    content: binary ? "" : data.toString("utf8"),
    size,
    language: detectLanguage(absPath),
    binary,
  };
}

/** Read a binary file (image/audio/PDF/DOCX) from the remote SSH workspace for inline preview. */
export async function readRemoteBinaryFile(
  remote: SshRemoteConfig,
  inputPath: string,
): Promise<{ absPath: string; size: number; data: Buffer }> {
  const absPath = assertRemoteInsideRoot(remote.remotePath, inputPath);
  const { size, data } = await fetchRemoteFileBuffer(remote, absPath, MAX_REMOTE_BINARY_BYTES);
  return { absPath, size, data };
}

/** Atomically write a text file on the remote SSH host (mkdir -p + tmp file + mv -f). */
export async function writeRemoteFileAtomic(
  remote: SshRemoteConfig,
  inputPath: string,
  content: string,
): Promise<string> {
  const absPath = resolveRemoteProjectPath(remote.remotePath, inputPath);
  const dir = posix.dirname(absPath);
  const tmpPath = `${absPath}.pikot.${randomUUID().slice(0, 8)}.tmp`;
  const script = [
    `mkdir -p -- ${shellQuote(dir)}`,
    `tmp=${shellQuote(tmpPath)}`,
    `dst=${shellQuote(absPath)}`,
    `cat > "$tmp" || { rm -f -- "$tmp"; exit 1; }`,
    `mv -f -- "$tmp" "$dst" || { rm -f -- "$tmp"; exit 1; }`,
  ].join("\n");

  const res = await sshExec(remote, script, {
    stdin: Buffer.from(content, "utf8"),
    timeoutMs: 30_000,
  });
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.toString("utf8").trim() || `Failed to write remote file: ${absPath}`);
  }
  return absPath;
}

export interface RemoteSearchOptions {
  query: string;
  regex?: boolean;
  caseSensitive?: boolean;
  includeGitignored?: boolean;
  include?: string;
  exclude?: string;
  limit?: number;
  timeoutMs?: number;
}

/** Parse output from the remote ripgrep/grep search script into `SearchMatch[]`. */
export function parseRemoteSearchOutput(
  stdout: string,
  query: string,
  limit: number,
  caseSensitive = false,
): { engine: "ripgrep" | "node"; matches: SearchMatch[]; truncated: boolean } {
  const lines = stdout.split(/\r?\n/);
  let engine: "ripgrep" | "node" = "node";
  const matches: SearchMatch[] = [];
  let truncated = false;
  const needle = caseSensitive ? query : query.toLowerCase();

  for (const raw of lines) {
    if (!raw) continue;
    if (raw.startsWith(REMOTE_SEARCH_ENGINE_MARKER)) {
      const val = raw.slice(REMOTE_SEARCH_ENGINE_MARKER.length).trim();
      engine = val === "ripgrep" ? "ripgrep" : "node";
      continue;
    }
    if (matches.length >= limit) {
      truncated = true;
      break;
    }
    // vimgrep format (rg): path:line:col:snippet
    // grep format: path:line:snippet
    let filePath = "";
    let lineNum = 0;
    let col = 1;
    let snippet = "";

    if (engine === "ripgrep") {
      const m = /^(.+?):(\d+):(\d+):(.*)$/.exec(raw);
      if (!m) continue;
      filePath = m[1];
      lineNum = Number.parseInt(m[2], 10);
      col = Number.parseInt(m[3], 10);
      snippet = m[4];
    } else {
      const m = /^(.+?):(\d+):(.*)$/.exec(raw);
      if (!m) continue;
      filePath = m[1];
      lineNum = Number.parseInt(m[2], 10);
      snippet = m[3];
      const hay = caseSensitive ? snippet : snippet.toLowerCase();
      const idx = needle ? hay.indexOf(needle) : -1;
      col = idx >= 0 ? idx + 1 : 1;
    }

    const cleanPath = filePath.replace(/^\.\//, "");
    if (!cleanPath || !Number.isFinite(lineNum) || lineNum < 1) continue;
    matches.push({
      path: cleanPath,
      line: lineNum,
      column: Math.max(1, col),
      length: Math.max(0, query.length),
      lineSnippet: snippet.length > 400 ? `${snippet.slice(0, 400)}…` : snippet,
    });
  }

  return { engine, matches, truncated };
}

/** Search text/regex across the remote SSH workspace (prefers `rg`, falls back to `grep`). */
export async function searchRemoteFiles(
  remote: SshRemoteConfig,
  opts: RemoteSearchOptions,
): Promise<{ engine: "ripgrep" | "node"; matches: SearchMatch[]; truncated: boolean }> {
  const limit = Math.min(1000, Math.max(1, opts.limit ?? 200));
  const fetchLimit = limit + 1;
  const rgFlags = ["--vimgrep", "--no-heading", "--color=never"];
  if (!opts.caseSensitive) rgFlags.push("-i");
  if (!opts.regex) rgFlags.push("-F");
  if (opts.includeGitignored) rgFlags.push("--no-ignore");
  if (opts.include) rgFlags.push("--glob", shellQuote(opts.include));
  if (opts.exclude) rgFlags.push("--glob", shellQuote(`!${opts.exclude}`));

  const grepFlags = ["-rnI", "--exclude-dir=node_modules", "--exclude-dir=.git"];
  if (!opts.caseSensitive) grepFlags.push("-i");
  if (!opts.regex) grepFlags.push("-F");
  if (opts.include) grepFlags.push(`--include=${shellQuote(opts.include)}`);
  if (opts.exclude) grepFlags.push(`--exclude=${shellQuote(opts.exclude)}`);

  const qQuery = shellQuote(opts.query);
  const script = [
    `cd ${shellQuote(remote.remotePath)}`,
    `if command -v rg >/dev/null 2>&1; then`,
    `  echo '${REMOTE_SEARCH_ENGINE_MARKER}ripgrep'`,
    `  rg ${rgFlags.join(" ")} -- ${qQuery} . | head -n ${fetchLimit}`,
    `else`,
    `  echo '${REMOTE_SEARCH_ENGINE_MARKER}node'`,
    `  grep ${grepFlags.join(" ")} -- ${qQuery} . | head -n ${fetchLimit}`,
    `fi`,
  ].join("\n");

  const res = await sshExec(remote, script, {
    timeoutMs: opts.timeoutMs ?? 30_000,
    maxBytes: 5 * 1024 * 1024,
  });
  return parseRemoteSearchOutput(
    res.stdout.toString("utf8"),
    opts.query,
    limit,
    Boolean(opts.caseSensitive),
  );
}

/** Create a single directory under `parentPath` inside `remote.remotePath`. */
export async function makeRemoteDirectory(
  remote: SshRemoteConfig,
  parentPath: string,
  name: string,
): Promise<string> {
  const trimmed = validateRemoteEntryName(name);
  const parentAbs = resolveRemoteProjectPath(remote.remotePath, parentPath);
  const targetAbs = assertRemoteInsideRoot(remote.remotePath, posix.join(parentAbs, trimmed));
  const qp = shellQuote(parentAbs);
  const qt = shellQuote(targetAbs);
  const script = [
    `if [ ! -d ${qp} ]; then echo "__PIKOT_ERR__:PARENT_MISSING"; exit 2; fi`,
    `if [ -e ${qt} ] || [ -L ${qt} ]; then echo "__PIKOT_ERR__:EXISTS"; exit 3; fi`,
    `mkdir -- ${qt}`,
  ].join("\n");
  const res = await sshExec(remote, script, { timeoutMs: 15_000 });
  const out = res.stdout.toString("utf8");
  if (out.includes("__PIKOT_ERR__:PARENT_MISSING")) throw new NotFoundError(parentAbs);
  if (out.includes("__PIKOT_ERR__:EXISTS")) throw new TargetExistsError(targetAbs);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.toString("utf8").trim() || `Failed to create directory: ${targetAbs}`);
  }
  return targetAbs;
}

/** Rename a file or directory in place (basename only). */
export async function renameRemoteEntry(
  remote: SshRemoteConfig,
  targetPath: string,
  newName: string,
): Promise<string> {
  const trimmed = validateRemoteEntryName(newName);
  const root = remote.remotePath === "/" ? "/" : posix.normalize(remote.remotePath).replace(/\/+$/, "");
  const srcAbs = resolveRemoteProjectPath(root, targetPath);
  if (srcAbs === root) throw new InvalidNameError("Cannot rename the project root");
  const dstAbs = assertRemoteInsideRoot(root, posix.join(posix.dirname(srcAbs), trimmed));
  if (srcAbs === dstAbs) return dstAbs;

  const qs = shellQuote(srcAbs);
  const qd = shellQuote(dstAbs);
  const script = [
    `if [ ! -e ${qs} ] && [ ! -L ${qs} ]; then echo "__PIKOT_ERR__:NOT_FOUND"; exit 2; fi`,
    `if [ -e ${qd} ] || [ -L ${qd} ]; then echo "__PIKOT_ERR__:EXISTS"; exit 3; fi`,
    `mv -- ${qs} ${qd}`,
  ].join("\n");
  const res = await sshExec(remote, script, { timeoutMs: 15_000 });
  const out = res.stdout.toString("utf8");
  if (out.includes("__PIKOT_ERR__:NOT_FOUND")) throw new NotFoundError(srcAbs);
  if (out.includes("__PIKOT_ERR__:EXISTS")) throw new TargetExistsError(dstAbs);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.toString("utf8").trim() || `Failed to rename: ${srcAbs}`);
  }
  return dstAbs;
}

/** Move a file or directory to `destPath` inside `remote.remotePath`. */
export async function moveRemoteEntry(
  remote: SshRemoteConfig,
  srcPath: string,
  destPath: string,
): Promise<string> {
  const root = remote.remotePath === "/" ? "/" : posix.normalize(remote.remotePath).replace(/\/+$/, "");
  const srcAbs = resolveRemoteProjectPath(root, srcPath);
  const dstAbs = resolveRemoteProjectPath(root, destPath);
  if (srcAbs === root) throw new InvalidNameError("Cannot move the project root");
  if (dstAbs === srcAbs) return dstAbs;
  if (dstAbs.startsWith(`${srcAbs}/`)) {
    throw new InvalidNameError("Cannot move a directory into itself");
  }

  const qs = shellQuote(srcAbs);
  const qd = shellQuote(dstAbs);
  const qdDir = shellQuote(posix.dirname(dstAbs));
  const script = [
    `if [ ! -e ${qs} ] && [ ! -L ${qs} ]; then echo "__PIKOT_ERR__:NOT_FOUND"; exit 2; fi`,
    `if [ -e ${qd} ] || [ -L ${qd} ]; then echo "__PIKOT_ERR__:EXISTS"; exit 3; fi`,
    `mkdir -p -- ${qdDir}`,
    `mv -- ${qs} ${qd}`,
  ].join("\n");
  const res = await sshExec(remote, script, { timeoutMs: 15_000 });
  const out = res.stdout.toString("utf8");
  if (out.includes("__PIKOT_ERR__:NOT_FOUND")) throw new NotFoundError(srcAbs);
  if (out.includes("__PIKOT_ERR__:EXISTS")) throw new TargetExistsError(dstAbs);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.toString("utf8").trim() || `Failed to move ${srcAbs} to ${dstAbs}`);
  }
  return dstAbs;
}

/** Delete a remote file or directory inside `remote.remotePath`. */
export async function deleteRemoteEntry(
  remote: SshRemoteConfig,
  targetPath: string,
  opts: { recursive?: boolean } = {},
): Promise<void> {
  const root = remote.remotePath === "/" ? "/" : posix.normalize(remote.remotePath).replace(/\/+$/, "");
  const targetAbs = resolveRemoteProjectPath(root, targetPath);
  if (targetAbs === root) throw new InvalidNameError("Cannot delete the project root");

  const qt = shellQuote(targetAbs);
  const recursive = Boolean(opts.recursive);
  const script = [
    `if [ ! -e ${qt} ] && [ ! -L ${qt} ]; then echo "__PIKOT_ERR__:NOT_FOUND"; exit 2; fi`,
    `if [ -d ${qt} ] && [ ! -L ${qt} ]; then`,
    recursive
      ? `  rm -rf -- ${qt}`
      : `  if rmdir -- ${qt} 2>/dev/null; then exit 0; else echo "__PIKOT_ERR__:NOT_EMPTY"; exit 4; fi`,
    `else`,
    `  rm -f -- ${qt}`,
    `fi`,
  ].join("\n");
  const res = await sshExec(remote, script, { timeoutMs: 20_000 });
  const out = res.stdout.toString("utf8");
  if (out.includes("__PIKOT_ERR__:NOT_FOUND")) throw new NotFoundError(targetAbs);
  if (out.includes("__PIKOT_ERR__:NOT_EMPTY")) throw new DirectoryNotEmptyError(targetAbs);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.toString("utf8").trim() || `Failed to delete: ${targetAbs}`);
  }
}

/** Atomically write raw uploaded bytes to a remote file inside `remote.remotePath`. */
export async function writeRemoteFileBytes(
  remote: SshRemoteConfig,
  targetPath: string,
  data: Buffer,
  opts: { overwrite?: boolean } = {},
): Promise<{ path: string; size: number; sha256: string }> {
  const absPath = resolveRemoteProjectPath(remote.remotePath, targetPath);
  const dir = posix.dirname(absPath);
  const tmpPath = `${absPath}.pikot.${randomUUID().slice(0, 8)}.tmp`;
  const overwrite = Boolean(opts.overwrite);
  const script = [
    overwrite
      ? `true`
      : `if [ -e ${shellQuote(absPath)} ] || [ -L ${shellQuote(absPath)} ]; then echo "__PIKOT_ERR__:EXISTS"; exit 3; fi`,
    `mkdir -p -- ${shellQuote(dir)}`,
    `tmp=${shellQuote(tmpPath)}`,
    `dst=${shellQuote(absPath)}`,
    `cat > "$tmp" || { rm -f -- "$tmp"; exit 1; }`,
    `mv -f -- "$tmp" "$dst" || { rm -f -- "$tmp"; exit 1; }`,
  ].join("\n");
  const res = await sshExec(remote, script, {
    stdin: data,
    timeoutMs: 60_000,
  });
  if (res.stdout.toString("utf8").includes("__PIKOT_ERR__:EXISTS")) {
    throw new TargetExistsError(absPath);
  }
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.toString("utf8").trim() || `Failed to upload file: ${absPath}`);
  }
  const sha256 = createHash("sha256").update(data).digest("hex");
  return { path: absPath, size: data.byteLength, sha256 };
}

function buildZipSkipArgs(): string {
  return Array.from(TREE_SKIP_DIRS)
    .map((d) => `-x ${shellQuote(`${d}/*`)} -x ${shellQuote(`*/${d}/*`)}`)
    .join(" ");
}

/** Download a single remote file (raw bytes) or directory (ZIP archive). */
export async function downloadRemoteEntry(
  remote: SshRemoteConfig,
  inputPath?: string,
): Promise<{ kind: "file" | "directory"; filename: string; size: number; data: Buffer }> {
  const root = remote.remotePath === "/" ? "/" : posix.normalize(remote.remotePath).replace(/\/+$/, "");
  const absPath = inputPath ? assertRemoteInsideRoot(root, inputPath) : root;
  const baseName = posix.basename(absPath) || "project";

  // Check whether target is a file or directory.
  const typeRes = await sshExec(
    remote,
    `if [ ! -e ${shellQuote(absPath)} ]; then echo MISSING; elif [ -d ${shellQuote(absPath)} ]; then echo DIR; elif [ -f ${shellQuote(absPath)} ]; then echo FILE; else echo OTHER; fi`,
    { timeoutMs: 10_000 },
  );
  const kindStr = typeRes.stdout.toString("utf8").trim();
  if (kindStr === "MISSING") throw new NotFoundError(absPath);
  if (kindStr === "FILE") {
    const { size, data } = await fetchRemoteFileBuffer(remote, absPath, MAX_REMOTE_DOWNLOAD_BYTES);
    return { kind: "file", filename: baseName, size, data };
  }
  if (kindStr !== "DIR") {
    throw new NotAFileError(absPath);
  }

  const zipSkip = buildZipSkipArgs();
  const skipJson = JSON.stringify(Array.from(TREE_SKIP_DIRS));
  const script = [
    `cd ${shellQuote(absPath)}`,
    `if command -v zip >/dev/null 2>&1; then`,
    `  zip -r -q - . ${zipSkip}`,
    `elif command -v python3 >/dev/null 2>&1; then`,
    `  python3 -c ${shellQuote(
      `import os,sys,zipfile; skip=set(${skipJson}); z=zipfile.ZipFile(sys.stdout.buffer,'w',zipfile.ZIP_DEFLATED)\nfor r,ds,fs in os.walk('.'):\n ds[:]=[d for d in ds if d not in skip]\n for f in fs:\n  p=os.path.join(r,f); z.write(p,os.path.relpath(p,'.'))\nz.close()`,
    )}`,
    `else`,
    `  echo "Neither zip nor python3 is installed on remote host" >&2; exit 127`,
    `fi`,
  ].join("\n");
  const res = await sshExec(remote, script, {
    timeoutMs: 60_000,
    maxBytes: MAX_REMOTE_DOWNLOAD_BYTES,
  });
  if (res.exitCode !== 0 && res.stdout.length === 0) {
    throw new Error(res.stderr.toString("utf8").trim() || "Failed to archive remote directory");
  }
  return {
    kind: "directory",
    filename: `${baseName}.zip`,
    size: res.stdout.byteLength,
    data: res.stdout,
  };
}

/** Batch-download multiple remote files/directories inside `remote.remotePath` as a single ZIP. */
export async function downloadRemoteBatch(
  remote: SshRemoteConfig,
  paths: string[],
  archiveBaseName: string,
): Promise<{ filename: string; data: Buffer }> {
  const root = remote.remotePath === "/" ? "/" : posix.normalize(remote.remotePath).replace(/\/+$/, "");
  const relPaths = paths.map((p) => {
    const abs = assertRemoteInsideRoot(root, p);
    const rel = posix.relative(root, abs) || ".";
    return rel;
  });
  if (relPaths.length === 0) {
    throw new InvalidNameError("No paths provided");
  }
  const qRels = relPaths.map(shellQuote).join(" ");
  const zipSkip = buildZipSkipArgs();
  const skipJson = JSON.stringify(Array.from(TREE_SKIP_DIRS));
  const pathsJson = JSON.stringify(relPaths);
  const script = [
    `cd ${shellQuote(root)}`,
    `if command -v zip >/dev/null 2>&1; then`,
    `  zip -r -q - ${qRels} ${zipSkip}`,
    `elif command -v python3 >/dev/null 2>&1; then`,
    `  python3 -c ${shellQuote(
      `import os,sys,zipfile; skip=set(${skipJson}); items=${pathsJson}; z=zipfile.ZipFile(sys.stdout.buffer,'w',zipfile.ZIP_DEFLATED)\nfor it in items:\n if os.path.isfile(it): z.write(it,it)\n elif os.path.isdir(it):\n  for r,ds,fs in os.walk(it):\n   ds[:]=[d for d in ds if d not in skip]\n   for f in fs:\n    p=os.path.join(r,f); z.write(p,p)\nz.close()`,
    )}`,
    `else`,
    `  echo "Neither zip nor python3 is installed on remote host" >&2; exit 127`,
    `fi`,
  ].join("\n");
  const res = await sshExec(remote, script, {
    timeoutMs: 60_000,
    maxBytes: MAX_REMOTE_DOWNLOAD_BYTES,
  });
  if (res.exitCode !== 0 && res.stdout.length === 0) {
    throw new Error(res.stderr.toString("utf8").trim() || "Failed to archive selected remote files");
  }
  const safeBase = posix.basename(archiveBaseName).replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "selected-files";
  return { filename: `${safeBase}.zip`, data: res.stdout };
}
