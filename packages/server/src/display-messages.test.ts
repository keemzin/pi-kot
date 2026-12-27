import { describe, expect, it } from "vitest";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  buildDisplayMessages,
  buildDisplayMessagesFromEntries,
  estimateKeptTokensAtCompaction,
} from "./display-messages.js";

function userEntry(id: string, text: string, parentId: string | null = null): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: {
      role: "user",
      content: [{ type: "text", text }],
      timestamp: 1,
    },
  } as unknown as SessionEntry;
}

function assistantEntry(id: string, text: string, parentId: string): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-01-01T00:00:01.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      timestamp: 2,
    },
  } as unknown as SessionEntry;
}

function systemEntry(id: string, text: string, parentId: string | null): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: {
      role: "system",
      content: text,
      timestamp: 0,
    },
  } as unknown as SessionEntry;
}

function compactionEntry(
  id: string,
  firstKeptEntryId: string,
  summary: string,
  tokensBefore: number,
  parentId: string,
): SessionEntry {
  return {
    type: "compaction",
    id,
    parentId,
    timestamp: "2026-01-01T00:05:00.000Z",
    summary,
    firstKeptEntryId,
    tokensBefore,
  } as unknown as SessionEntry;
}

describe("display-messages", () => {
  it("keeps all pre-compaction, kept-window, and post-compaction messages inline with marker in place", () => {
    const entries: SessionEntry[] = [
      systemEntry("sys", "secret system prompt", null),
      userEntry("u1", "first question", "sys"),
      assistantEntry("a1", "first answer", "u1"),
      userEntry("u2", "kept question", "a1"),
      assistantEntry("a2", "kept answer", "u2"),
      compactionEntry("c1", "u2", "Summary text", 12000, "a2"),
      userEntry("u3", "post question", "c1"),
      assistantEntry("a3", "post answer", "u3"),
    ];

    const msgs = buildDisplayMessages({ getBranch: () => entries }) as Array<
      Record<string, unknown>
    >;

    expect(msgs.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "compactionMarker",
      "user",
      "assistant",
    ]);
    expect(msgs[4]).toMatchObject({
      role: "compactionMarker",
      id: "c1",
      summary: "Summary text",
      tokensBefore: 12000,
    });
    expect(typeof msgs[4]!.estimatedTokensAfter).toBe("number");
  });

  it("stops estimatedTokensAfter at the compaction entry so later messages do not inflate it", () => {
    const base: SessionEntry[] = [
      userEntry("u1", "a".repeat(400), null),
      assistantEntry("a1", "b".repeat(400), "u1"),
      compactionEntry("c1", "u1", "s".repeat(80), 5000, "a1"),
    ];
    const afterBase = estimateKeptTokensAtCompaction(base, "u1", "c1");
    // 400/4 + 400/4 + 80/4 = 220
    expect(afterBase).toBe(220);

    const withLater: SessionEntry[] = [
      ...base,
      userEntry("u2", "z".repeat(4000), "c1"),
      assistantEntry("a2", "w".repeat(4000), "u2"),
    ];
    expect(estimateKeptTokensAtCompaction(withLater, "u1", "c1")).toBe(220);
  });

  it("preserves multiple compaction markers chronologically", () => {
    const entries: SessionEntry[] = [
      userEntry("u1", "one", null),
      compactionEntry("c1", "u1", "first summary", 1000, "u1"),
      userEntry("u2", "two", "c1"),
      compactionEntry("c2", "u2", "second summary", 2000, "u2"),
      userEntry("u3", "three", "c2"),
    ];

    const msgs = buildDisplayMessagesFromEntries(entries) as Array<
      Record<string, unknown>
    >;
    expect(msgs.map((m) => m.role)).toEqual([
      "user",
      "compactionMarker",
      "user",
      "compactionMarker",
      "user",
    ]);
    expect(msgs[1]!.id).toBe("c1");
    expect(msgs[3]!.id).toBe("c2");
  });
});
