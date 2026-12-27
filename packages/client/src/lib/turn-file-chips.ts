/**
 * Extract the distinct files a turn actually wrote, straight from SDK
 * messages — never from reply text.
 *
 * A turn's assistant messages contain `toolCall` content blocks. A file
 * counts as "written by this turn" when:
 *   - the tool is `write` or `edit` (the SDK's file-writing tools), and
 *   - its paired `toolResult` arrived and did not error.
 *
 * The paired result lives in a separate `toolResult` message and is
 * resolved via a per-turn `getResult(toolCallId)` callback — ChatView
 * already builds that map for tool-call rendering.
 *
 * Paths are taken from the tool call arguments (`path`), deduped and
 * kept in first-seen order. Paths the agent merely *mentions* in prose
 * are never a source here; the tool call is the record of what happened.
 */

export type ToolResultLike = {
  isError?: unknown;
};

export type GetToolResult = (toolCallId: string | undefined) => ToolResultLike | undefined;

export interface TurnFileSummary {
  path: string;
  additions: number;
  deletions: number;
  /** True when the turn wrote the file via `write` (may be new or overwritten). */
  isWrite: boolean;
}

const FILE_WRITING_TOOLS = new Set(["write", "edit"]);

function countLines(text: string): number {
  if (text.length === 0) return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\r?\n/).length;
}

function diffLineCounts(oldText: string, newText: string): { additions: number; deletions: number } {
  if (oldText === newText) return { additions: 0, deletions: 0 };
  const oldLines = oldText.length === 0 ? [] : oldText.replace(/\r?\n$/, "").split(/\r?\n/);
  const newLines = newText.length === 0 ? [] : newText.replace(/\r?\n$/, "").split(/\r?\n/);

  let start = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (start < minLen && oldLines[start] === newLines[start]) {
    start++;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  return {
    additions: newEnd - start,
    deletions: oldEnd - start,
  };
}

/**
 * Extract distinct files written by a turn along with lightweight local
 * `+additions / -deletions` estimates derived from successful `write`/`edit`
 * tool-call arguments. When the user expands the diff card, the server's
 * `/turn-diff` response provides authoritative counts.
 */
export function extractTurnFileSummaries(
  assistants: readonly Record<string, unknown>[],
  getResult: GetToolResult,
): TurnFileSummary[] {
  const byPath = new Map<string, TurnFileSummary>();
  const order: string[] = [];

  for (const m of assistants) {
    const content = m.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      const b = block as Record<string, unknown> | undefined;
      if (b?.type !== "toolCall") continue;
      const name = b.name;
      if (typeof name !== "string" || !FILE_WRITING_TOOLS.has(name)) continue;

      const id = typeof b.id === "string" ? b.id : undefined;
      const result = id === undefined ? undefined : getResult(id);
      if (result === undefined || result.isError === true) continue;

      const args = b.arguments as Record<string, unknown> | undefined;
      const path = typeof args?.path === "string" ? args.path : undefined;
      if (path === undefined || path.length === 0) continue;

      let entry = byPath.get(path);
      if (!entry) {
        entry = { path, additions: 0, deletions: 0, isWrite: name === "write" };
        byPath.set(path, entry);
        order.push(path);
      }

      if (name === "write") {
        const text = typeof args?.content === "string" ? args.content : "";
        entry.isWrite = true;
        entry.additions = countLines(text);
        entry.deletions = 0;
      } else {
        const edits = Array.isArray(args?.edits)
          ? (args.edits as Array<{ oldText?: unknown; newText?: unknown }>)
          : [
              {
                oldText: args?.oldText,
                newText: args?.newText,
              },
            ];
        for (const edit of edits) {
          const oldText = typeof edit?.oldText === "string" ? edit.oldText : "";
          const newText = typeof edit?.newText === "string" ? edit.newText : "";
          const delta = diffLineCounts(oldText, newText);
          entry.additions += delta.additions;
          entry.deletions += delta.deletions;
        }
      }
    }
  }

  return order.map((path) => byPath.get(path)!);
}

export function extractTurnFilePaths(
  assistants: readonly Record<string, unknown>[],
  getResult: GetToolResult,
): string[] {
  return extractTurnFileSummaries(assistants, getResult).map((s) => s.path);
}

/** Basename helper shared by chip rendering. */
export function fileBasename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}