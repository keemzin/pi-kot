import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type BashOperations,
  type EditOperations,
  type FindOperations,
  type LsOperations,
  type ReadOperations,
  type ToolDefinition,
  type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { resolveRemotePath, shellQuote, type SshRemoteConfig } from "./config.js";
import { sshExec, sshExecStream } from "./transport.js";

function enoentError(path: string, message?: string): NodeJS.ErrnoException {
  const err = new Error(message || `ENOENT: no such file or directory: ${path}`) as NodeJS.ErrnoException;
  err.code = "ENOENT";
  return err;
}

async function remoteReadFile(remote: SshRemoteConfig, absolutePath: string): Promise<Buffer> {
  const res = await sshExec(remote, `cat -- ${shellQuote(absolutePath)}`);
  if (res.exitCode !== 0) {
    const stderr = res.stderr.toString("utf8").trim();
    if (/No such file or directory/i.test(stderr)) {
      throw enoentError(absolutePath, stderr);
    }
    throw new Error(stderr || `Failed to read remote file: ${absolutePath}`);
  }
  return res.stdout;
}

async function remoteWriteFile(
  remote: SshRemoteConfig,
  absolutePath: string,
  content: string,
): Promise<void> {
  const res = await sshExec(remote, `cat > ${shellQuote(absolutePath)}`, {
    stdin: Buffer.from(content, "utf8"),
  });
  if (res.exitCode !== 0) {
    const stderr = res.stderr.toString("utf8").trim();
    throw new Error(stderr || `Failed to write remote file: ${absolutePath}`);
  }
}

async function remoteAccess(remote: SshRemoteConfig, absolutePath: string, writable = false): Promise<void> {
  const q = shellQuote(absolutePath);
  const check = writable
    ? `if [ ! -e ${q} ]; then exit 2; fi; if [ ! -r ${q} ] || [ ! -w ${q} ]; then exit 3; fi`
    : `if [ ! -e ${q} ]; then exit 2; fi; if [ ! -r ${q} ]; then exit 3; fi`;
  const res = await sshExec(remote, check);
  if (res.exitCode === 2) throw enoentError(absolutePath);
  if (res.exitCode !== 0) {
    throw new Error(`Permission denied or inaccessible remote path: ${absolutePath}`);
  }
}

async function remoteExists(remote: SshRemoteConfig, absolutePath: string): Promise<boolean> {
  const res = await sshExec(remote, `test -e ${shellQuote(absolutePath)}`);
  return res.exitCode === 0;
}

async function remoteMkdir(remote: SshRemoteConfig, dir: string): Promise<void> {
  const res = await sshExec(remote, `mkdir -p -- ${shellQuote(dir)}`);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.toString("utf8").trim() || `Failed to mkdir: ${dir}`);
  }
}

async function remoteStatIsDir(remote: SshRemoteConfig, absolutePath: string): Promise<boolean> {
  const res = await sshExec(
    remote,
    `if [ ! -e ${shellQuote(absolutePath)} ]; then exit 2; elif [ -d ${shellQuote(absolutePath)} ]; then exit 0; else exit 1; fi`,
  );
  if (res.exitCode === 2) throw enoentError(absolutePath);
  return res.exitCode === 0;
}

const remoteGrepSchema = Type.Object({
  pattern: Type.String({ description: "Search pattern (regex by default, or literal when literal=true)" }),
  path: Type.Optional(Type.String({ description: "Directory or file to search (defaults to project root)" })),
  glob: Type.Optional(Type.String({ description: "Optional glob filter (e.g. '*.ts')" })),
  ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive search" })),
  literal: Type.Optional(Type.Boolean({ description: "Treat pattern as a literal string" })),
  context: Type.Optional(Type.Number({ description: "Lines of context around each match" })),
  limit: Type.Optional(Type.Number({ description: "Maximum number of matching lines" })),
});

function createRemoteGrepToolDefinition(remote: SshRemoteConfig): ToolDefinition {
  return {
    name: "grep",
    label: "grep",
    description: "Search file contents for patterns on the remote SSH workspace.",
    parameters: remoteGrepSchema,
    async execute(_toolCallId, params, signal) {
      const p = params as {
        pattern: string;
        path?: string;
        glob?: string;
        ignoreCase?: boolean;
        literal?: boolean;
        context?: number;
        limit?: number;
      };
      const searchTarget = p.path ? resolveRemotePath(remote.remotePath, p.path) : remote.remotePath;
      const limit = Math.max(1, Math.min(p.limit ?? 100, 1000));
      const ctx = p.context !== undefined ? Math.max(0, Math.min(Math.floor(p.context), 20)) : 0;

      const rgFlags: string[] = ["--line-number", "--no-heading", "--color=never"];
      if (p.ignoreCase) rgFlags.push("-i");
      if (p.literal) rgFlags.push("-F");
      if (ctx > 0) rgFlags.push(`-C`, String(ctx));
      if (p.glob) rgFlags.push("--glob", shellQuote(p.glob));

      const grepFlags: string[] = ["-rnI", "--exclude-dir=node_modules", "--exclude-dir=.git"];
      if (p.ignoreCase) grepFlags.push("-i");
      if (p.literal) grepFlags.push("-F");
      if (ctx > 0) grepFlags.push(`-C`, String(ctx));
      if (p.glob) grepFlags.push(`--include=${shellQuote(p.glob)}`);

      const qPat = shellQuote(p.pattern);
      const qTarget = shellQuote(searchTarget);
      const cmd = `if command -v rg >/dev/null 2>&1; then rg ${rgFlags.join(" ")} -- ${qPat} ${qTarget} | head -n ${limit}; else grep ${grepFlags.join(" ")} -- ${qPat} ${qTarget} | head -n ${limit}; fi`;

      const res = await sshExec(remote, cmd, { signal, timeoutMs: 30_000 });
      const output = res.stdout.toString("utf8").trim();
      if (!output) {
        return { content: [{ type: "text", text: "No matches found" }], details: undefined };
      }
      return { content: [{ type: "text", text: output }], details: undefined };
    },
  };
}

/**
 * Override `ctx.cwd` to the remote workspace path because the SDK's built-in
 * tool definitions prefer `ctx?.cwd` (the local server cwd) over the `cwd`
 * passed to `create*ToolDefinition()`.
 */
function withRemoteCwd(tool: ToolDefinition, remoteCwd: string): ToolDefinition {
  const originalExecute = tool.execute.bind(tool);
  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate, ctx) => {
      const proxiedCtx = ctx
        ? new Proxy(ctx, {
            get(target, prop, receiver) {
              if (prop === "cwd") return remoteCwd;
              const val = Reflect.get(target, prop, receiver);
              return typeof val === "function" ? val.bind(target) : val;
            },
          })
        : ({ cwd: remoteCwd } as typeof ctx);
      return originalExecute(toolCallId, params, signal, onUpdate, proxiedCtx);
    },
  };
}

/**
 * Build remote SSH-backed definitions for all 7 built-in SDK coding tools
 * (`bash`, `read`, `write`, `edit`, `ls`, `find`, `grep`).
 */
export function createRemoteCodingToolDefinitions(remote: SshRemoteConfig): ToolDefinition[] {
  const cwd = remote.remotePath;

  const bashOps: BashOperations = {
    exec: (command, _execCwd, options) =>
      sshExecStream(remote, command, cwd, {
        onData: options.onData,
        signal: options.signal,
        timeout: options.timeout,
      }),
  };

  const readOps: ReadOperations = {
    readFile: (p) => remoteReadFile(remote, p),
    access: (p) => remoteAccess(remote, p, false),
  };

  const writeOps: WriteOperations = {
    writeFile: (p, content) => remoteWriteFile(remote, p, content),
    mkdir: (dir) => remoteMkdir(remote, dir),
  };

  const editOps: EditOperations = {
    readFile: (p) => remoteReadFile(remote, p),
    writeFile: (p, content) => remoteWriteFile(remote, p, content),
    access: (p) => remoteAccess(remote, p, true),
  };

  const lsOps: LsOperations = {
    exists: (p) => remoteExists(remote, p),
    stat: async (p) => {
      const isDir = await remoteStatIsDir(remote, p);
      return { isDirectory: () => isDir };
    },
    readdir: async (p) => {
      const res = await sshExec(remote, `ls -1A -- ${shellQuote(p)}`);
      if (res.exitCode !== 0) {
        throw new Error(res.stderr.toString("utf8").trim() || `Failed to list directory: ${p}`);
      }
      const out = res.stdout.toString("utf8");
      return out.length === 0 ? [] : out.split(/\r?\n/).filter((l) => l.length > 0);
    },
  };

  const findOps: FindOperations = {
    exists: (p) => remoteExists(remote, p),
    glob: async (pattern, searchCwd, options) => {
      const limit = Math.max(1, Math.min(options.limit || 500, 5000));
      const root = searchCwd || cwd;
      const ignoreArgs = (options.ignore ?? []).map((ig) => `-not -path ${shellQuote(`*/${ig}/*`)}`);
      // Prefer fd/fdfind for .gitignore awareness; fall back to POSIX find.
      const cmd =
        `cd ${shellQuote(root)} && ` +
        `if command -v fd >/dev/null 2>&1; then fd --glob --hidden --exclude .git ${shellQuote(pattern)} . | head -n ${limit}; ` +
        `elif command -v fdfind >/dev/null 2>&1; then fdfind --glob --hidden --exclude .git ${shellQuote(pattern)} . | head -n ${limit}; ` +
        `else find . -name ${shellQuote(pattern)} -not -path '*/.git/*' ${ignoreArgs.join(" ")} | sed 's|^\\./||' | head -n ${limit}; fi`;
      const res = await sshExec(remote, cmd, { timeoutMs: 30_000 });
      const out = res.stdout.toString("utf8").trim();
      return out.length === 0 ? [] : out.split(/\r?\n/).filter((l) => l.length > 0);
    },
  };

  return [
    withRemoteCwd(createReadToolDefinition(cwd, { operations: readOps }) as ToolDefinition, cwd),
    withRemoteCwd(createBashToolDefinition(cwd, { operations: bashOps }) as ToolDefinition, cwd),
    withRemoteCwd(createEditToolDefinition(cwd, { operations: editOps }) as ToolDefinition, cwd),
    withRemoteCwd(createWriteToolDefinition(cwd, { operations: writeOps }) as ToolDefinition, cwd),
    withRemoteCwd(createLsToolDefinition(cwd, { operations: lsOps }) as ToolDefinition, cwd),
    withRemoteCwd(createFindToolDefinition(cwd, { operations: findOps }) as ToolDefinition, cwd),
    createRemoteGrepToolDefinition(remote),
  ];
}
