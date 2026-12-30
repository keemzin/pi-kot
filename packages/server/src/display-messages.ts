/**
 * Full-branch display message projection for the chat UI.
 *
 * Unlike `session.messages` / `sessionManager.buildSessionContext()` (which
 * drops messages prior to the latest compaction's `firstKeptEntryId` to build
 * the LLM's context window), this walks the full branch from root to the
 * current leaf so users can scroll back and inspect every pre-compaction
 * message, tool call, diff, and compaction boundary inline.
 *
 * Never mutates `session.messages` or `sessionManager` — the LLM continues
 * to receive only the SDK's compacted context window.
 */
import {
  sessionEntryToContextMessages,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

export interface CompactionMarkerMessage {
  role: "compactionMarker";
  id: string;
  timestamp: string;
  summary: string;
  tokensBefore: number;
  estimatedTokensAfter?: number;
}

/**
 * Estimate token count for a single message using the char/4 heuristic
 * (mirrors the SDK's estimateTokens in core/compaction/compaction.ts).
 */
export function estimateMessageTokens(msg: AgentMessage): number {
  const m = msg as unknown as Record<string, unknown>;
  let chars = 0;

  if (typeof m.content === "string") {
    chars = m.content.length;
  } else if (Array.isArray(m.content)) {
    for (const block of m.content) {
      if (block && typeof block === "object") {
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string") {
          chars += b.text.length;
        } else if (b.type === "thinking" && typeof b.thinking === "string") {
          chars += b.thinking.length;
        } else if (b.type === "toolCall") {
          if (typeof b.name === "string") chars += b.name.length;
          if (b.arguments !== undefined) {
            try {
              chars +=
                typeof b.arguments === "string"
                  ? b.arguments.length
                  : JSON.stringify(b.arguments).length;
            } catch {
              /* skip unstringifiable */
            }
          }
        } else if (b.type === "image") {
          chars += 4800; // ~1200 tokens heuristic
        }
      }
    }
  } else if (typeof m.summary === "string") {
    chars = m.summary.length;
  }
  if (typeof m.command === "string") chars += m.command.length;
  if (typeof m.output === "string") chars += m.output.length;

  return Math.ceil(chars / 4);
}

/**
 * Estimate kept context tokens at the exact moment a compaction occurred
 * (from `firstKeptEntryId` up to and excluding `compactionEntryId`, plus
 * the compaction summary itself). Stopping at `compactionEntryId` ensures
 * the number does not grow as post-compaction messages arrive.
 */
export function estimateKeptTokensAtCompaction(
  entries: readonly SessionEntry[],
  firstKeptEntryId: string,
  compactionEntryId: string,
): number {
  let inKeptWindow = false;
  let total = 0;
  for (const entry of entries) {
    if (entry.id === compactionEntryId) {
      if (entry.type === "compaction" && typeof entry.summary === "string") {
        total += Math.ceil(entry.summary.length / 4);
      }
      break;
    }
    if (entry.id === firstKeptEntryId) {
      inKeptWindow = true;
    }
    if (!inKeptWindow) continue;
    if (entry.type === "message") {
      if (entry.message.role === "system") continue;
      total += estimateMessageTokens(entry.message);
    }
  }
  return total;
}

/**
 * Project a chronological list of SessionEntries (typically `getBranch()`)
 * into UI display messages, preserving all pre-compaction messages and
 * converting `compaction` entries into lightweight inline markers.
 */
export function buildDisplayMessagesFromEntries(
  entries: readonly SessionEntry[],
): unknown[] {
  const out: unknown[] = [];

  for (const entry of entries) {
    if (entry.type === "compaction") {
      const estimatedTokensAfter = estimateKeptTokensAtCompaction(
        entries,
        entry.firstKeptEntryId,
        entry.id,
      );
      const marker: CompactionMarkerMessage = {
        role: "compactionMarker",
        id: entry.id,
        timestamp: entry.timestamp,
        summary: entry.summary,
        tokensBefore: entry.tokensBefore,
        ...(estimatedTokensAfter > 0 ? { estimatedTokensAfter } : {}),
      };
      out.push(marker);
      continue;
    }

    const projected = sessionEntryToContextMessages(entry);
    for (const msg of projected) {
      if ((msg as { role?: unknown }).role === "system") continue;
      if (typeof msg === "object" && msg !== null && !("entryId" in msg)) {
        out.push({ ...msg, entryId: entry.id });
      } else {
        out.push(msg);
      }
    }
  }

  return out;
}

/**
 * Build full-branch UI display messages from a SessionManager.
 */
export function buildDisplayMessages(sessionManager: {
  getBranch: () => SessionEntry[];
}): unknown[] {
  return buildDisplayMessagesFromEntries(sessionManager.getBranch());
}
