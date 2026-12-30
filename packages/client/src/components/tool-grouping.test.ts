import { describe, it, expect } from "vitest";
import {
	buildGroupedTurn,
	computeToolDurationMs,
	extractCodemodeCalls,
	formatCodemodePreview,
	formatToolInputForDisplay,
	formatToolOutputForDisplay,
	getToolDisplayName,
	getToolDescription,
	getSyntheticChunkTitle,
	groupChunks,
	formatToolOutputPreview,
	nextOpenChunks,
	type PairableMessage,
} from "./ToolGroupCard.js";

const result = (isError = false): PairableMessage => ({
	role: "toolResult",
	isError,
	content: [{ type: "text", text: "ok" }],
});

const getResult = (id: string): PairableMessage | undefined =>
	id === "call-1" || id === "call-2" ? result() : undefined;
const noCustom = (): boolean => false;

/* ── buildGroupedTurn ── */

describe("buildGroupedTurn", () => {
	it("puts text between tool calls into the trail as justifications", () => {
		const msgs = [
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Let me check the file." },
					{
						type: "toolCall",
						id: "call-1",
						name: "read",
						arguments: { path: "a.ts" },
					},
					{ type: "text", text: "Now I will edit it." },
					{
						type: "toolCall",
						id: "call-2",
						name: "edit",
						arguments: { path: "a.ts" },
					},
					{ type: "text", text: "Edit applied." },
				],
			},
		];

		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		expect(turn.segments).toHaveLength(1);
		const entries = turn.segments[0]!.entries;
		expect(entries.map((e) => e.kind)).toEqual([
			"justification",
			"tool",
			"justification",
			"tool",
		]);
		expect(entries[0]).toMatchObject({
			kind: "justification",
			text: "Let me check the file.",
		});
		expect(entries[1]).toMatchObject({
			kind: "tool",
			block: { name: "read", id: "call-1" },
		});
		// Text after the LAST tool call is the answer, not a justification
		expect(turn.finalParts).toEqual([{ type: "text", text: "Edit applied." }]);
	});

	it("keeps text after the last tool call as the final answer", () => {
		const msgs = [
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call-1",
						name: "bash",
						arguments: { command: "ls" },
					},
					{ type: "text", text: "Done. Here is the summary." },
				],
			},
		];

		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		expect(turn.segments[0]!.entries.map((e) => e.kind)).toEqual(["tool"]);
		expect(turn.finalParts).toEqual([
			{ type: "text", text: "Done. Here is the summary." },
		]);
	});

	it("accumulates tool calls and interstitial text across multiple messages", () => {
		const msgs = [
			{ role: "assistant", content: [{ type: "text", text: "First note." }] },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
				],
			},
			{ role: "assistant", content: [{ type: "text", text: "Second note." }] },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "call-2", name: "write", arguments: {} },
				],
			},
			{ role: "assistant", content: [{ type: "text", text: "Final answer." }] },
		];

		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		expect(turn.segments[0]!.entries.map((e) => e.kind)).toEqual([
			"justification",
			"tool",
			"justification",
			"tool",
		]);
		expect(turn.finalParts).toEqual([{ type: "text", text: "Final answer." }]);
	});

	it("renders a tool-only turn with no final text", () => {
		const msgs = [
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call-1",
						name: "grep",
						arguments: { pattern: "foo" },
					},
				],
			},
		];
		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		expect(turn.segments[0]!.entries).toHaveLength(1);
		expect(turn.finalParts).toEqual([]);
	});

	it("returns a pure-text turn (no tools) entirely as final parts", () => {
		const msgs = [
			{ role: "assistant", content: [{ type: "text", text: "Just talking." }] },
		];
		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		expect(turn.segments).toHaveLength(0);
		expect(turn.finalParts).toEqual([{ type: "text", text: "Just talking." }]);
	});

	it("skips noise tools (step-start, thinking) but keeps surrounding prose", () => {
		const msgs = [
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Planning…" },
					{ type: "toolCall", id: "s1", name: "step-start", arguments: {} },
					{ type: "text", text: "Now the real tool." },
					{ type: "toolCall", id: "call-1", name: "bash", arguments: {} },
				],
			},
		];
		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		const entries = turn.segments[0]!.entries;
		expect(entries.filter((e) => e.kind === "tool")).toHaveLength(1);
		expect(entries.filter((e) => e.kind === "justification")).toHaveLength(2);
	});

	it("breaks the trail at custom-rendered tools", () => {
		const isCustom = (name: string): boolean => name === "javascript_repl";
		const msgs = [
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
					{
						type: "toolCall",
						id: "call-2",
						name: "javascript_repl",
						arguments: { code: "1+1" },
					},
					{ type: "toolCall", id: "call-3", name: "edit", arguments: {} },
				],
			},
		];
		const turn = buildGroupedTurn(msgs, getResult, isCustom);
		expect(turn.segments).toHaveLength(2);
		expect(
			turn.segments[0]!.entries.map((e) =>
				e.kind === "tool" ? e.block.name : e.kind,
			),
		).toEqual(["read"]);
		expect(
			turn.segments[1]!.entries.map((e) =>
				e.kind === "tool" ? e.block.name : e.kind,
			),
		).toEqual(["edit"]);
		expect(turn.customTools).toHaveLength(1);
		expect(turn.customTools[0]!.name).toBe("javascript_repl");
		expect(turn.items).toHaveLength(3);
		expect(turn.items[0]?.kind).toBe("segment");
		expect(turn.items[1]?.kind).toBe("customTool");
		expect(turn.items[2]?.kind).toBe("segment");
	});

	it("collects non-assistant role messages as specials", () => {
		const msgs = [
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "call-1", name: "bash", arguments: {} },
				],
			},
			{ role: "branchSummary", summary: "sum", fromId: "abc" },
		];
		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		expect(turn.specials).toHaveLength(1);
		expect(turn.specials[0]).toMatchObject({ role: "branchSummary" });
		expect(turn.segments[0]!.entries).toHaveLength(1);
	});

	it("tracks thinking blocks as trail entries", () => {
		const msgs = [
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "deep thought" },
					{ type: "toolCall", id: "call-1", name: "bash", arguments: {} },
				],
			},
		];
		const turn = buildGroupedTurn(msgs, getResult, noCustom);
		expect(turn.segments[0]!.entries.map((e) => e.kind)).toEqual([
			"thinking",
			"tool",
		]);
	});
});

/* ── Tool presentation helpers ── */

describe("getToolDisplayName", () => {
	it("maps known tools to friendly verbs", () => {
		expect(getToolDisplayName("edit")).toBe("Edited");
		expect(getToolDisplayName("write")).toBe("Wrote");
		expect(getToolDisplayName("read")).toBe("Read");
		expect(getToolDisplayName("bash")).toBe("Shell Command");
		expect(getToolDisplayName("web_search")).toBe("Searched Web");
		expect(getToolDisplayName("ask_user_question")).toBe("Asked");
	});

	it("falls back to title-cased snake_case for unknown tools", () => {
		expect(getToolDisplayName("mcp_fetch_page")).toBe("Mcp Fetch Page");
		expect(getToolDisplayName("ctx_execute")).toBe("Ctx Execute");
	});
});

describe("getToolDescription", () => {
	it("derives a one-line description from args", () => {
		expect(getToolDescription("bash", { command: "ls -la\necho hi" })).toBe(
			"ls -la",
		);
		expect(getToolDescription("read", { path: "/home/u/src/app.ts" })).toBe(
			"app.ts",
		);
		expect(getToolDescription("grep", { pattern: "TODO" })).toBe('"TODO"');
		expect(getToolDescription("web_search", { query: "react hooks" })).toBe(
			'"react hooks"',
		);
	});

	it("returns empty string when no args match", () => {
		expect(getToolDescription("bash", {})).toBe("");
	});
});

describe("nextOpenChunks", () => {
	it("streaming + Justify: only the newest chunk stays expanded", () => {
		const result = nextOpenChunks(new Set([0, 1]), 3, true, "justify");
		expect([...result]).toEqual([2]);
	});

	it("streaming + Justify, single chunk: that chunk stays expanded", () => {
		const result = nextOpenChunks(new Set(), 1, true, "justify");
		expect([...result]).toEqual([0]);
	});

	it("not streaming: manual selections untouched", () => {
		const cur = new Set([1]);
		expect(nextOpenChunks(cur, 3, false, "justify")).toBe(cur);
	});

	it("streaming + Full view: untouched", () => {
		const cur = new Set([1]);
		expect(nextOpenChunks(cur, 3, true, "full")).toBe(cur);
	});

	it("streaming + Justify, tool-only turn (0 chunks): untouched", () => {
		const cur = new Set<number>();
		expect(nextOpenChunks(cur, 0, true, "justify")).toBe(cur);
	});
});

describe("formatToolOutputPreview", () => {
	it("returns empty string for empty output", () => {
		expect(formatToolOutputPreview("")).toBe("");
		expect(formatToolOutputPreview("   \n\n  ")).toBe("");
	});

	it("cleans [meta] headers and surfaces actual content lines", () => {
		const output = `[meta] {"degraded":true,"failed":["qwant"]}
1. Bandar Utama stabbing LCH recall murder case
2. Second story here`;
		expect(formatToolOutputPreview(output)).toBe(
			"[degraded] 1. Bandar Utama stabbing LCH recall murder case",
		);
	});

	it("skips [Focus: ...] wrapper blocks to find real human text", () => {
		const output = `[meta] {"changed":"new","content_length":152812}
[Focus: 'viral news Malaysia this week top stories'; showing 1 of 4 blocks]
Voice Note From Siti Nurhaliza Helps Malaysian Man Wake From 5-Day Coma`;
		expect(formatToolOutputPreview(output)).toBe(
			"Voice Note From Siti Nurhaliza Helps Malaysian Man Wake From 5-Day Coma",
		);
	});

	it("extracts summary from raw JSON responses", () => {
		const jsonOutput = JSON.stringify({
			summary: "200 OK · 149.2KB markdown · http",
			status: 200,
		});
		expect(formatToolOutputPreview(jsonOutput)).toBe(
			"200 OK · 149.2KB markdown · http",
		);
	});

	it("extracts count from results array in JSON responses", () => {
		const jsonOutput = JSON.stringify({
			results: [{ url: "https://a.com" }, { url: "https://b.com" }],
			total: 2,
		});
		expect(formatToolOutputPreview(jsonOutput)).toBe("2 results");
	});

	it("returns standard plain text output untouched", () => {
		expect(
			formatToolOutputPreview("Successfully compiled 14 files in 220ms"),
		).toBe("Successfully compiled 14 files in 220ms");
	});
});

/* ── getSyntheticChunkTitle ── */

describe("getSyntheticChunkTitle", () => {
	it("derives title for single tool with description", () => {
		const tools = [
			{
				kind: "tool" as const,
				block: { name: "hound", arguments: { query: "test query" } },
			},
		];
		expect(getSyntheticChunkTitle(tools, false)).toBe("Hound — test query");
	});

	it("shows running state when streaming and tool is not finished", () => {
		const tools = [
			{
				kind: "tool" as const,
				block: { name: "hound", arguments: { query: "test query" } },
			},
		];
		expect(getSyntheticChunkTitle(tools, true)).toBe("Running Hound — test query…");
	});

	it("derives title for multiple identical tools", () => {
		const tools = [
			{
				kind: "tool" as const,
				block: { name: "read", arguments: { path: "a.ts" } },
			},
			{
				kind: "tool" as const,
				block: { name: "read", arguments: { path: "b.ts" } },
			},
		];
		expect(getSyntheticChunkTitle(tools, false)).toBe("2 × Read — a.ts, b.ts");
	});

	it("derives title for multiple different tools", () => {
		const tools = [
			{
				kind: "tool" as const,
				block: { name: "read", arguments: { path: "a.ts" } },
			},
			{
				kind: "tool" as const,
				block: { name: "bash", arguments: { command: "npm test" } },
			},
		];
		expect(getSyntheticChunkTitle(tools, false)).toBe("2 tools (Read, Shell Command)");
	});

	it("handles empty tools safely", () => {
		expect(getSyntheticChunkTitle([], false)).toBe("Completed");
		expect(getSyntheticChunkTitle([], true)).toBe("Working...");
	});
});

/* ── groupChunks ── */

describe("groupChunks", () => {
	it("keeps real justifications intact", () => {
		const entries = [
			{ kind: "justification" as const, text: "Searching docs" },
			{ kind: "tool" as const, block: { name: "hound", arguments: {} } },
		];
		const { chunks } = groupChunks(entries, false);
		expect(chunks).toHaveLength(1);
		expect(chunks[0]!.just.text).toBe("Searching docs");
		expect(chunks[0]!.just.isSynthetic).toBeFalsy();
	});

	it("derives synthetic title for leading tools without justification", () => {
		const entries = [
			{
				kind: "tool" as const,
				block: { name: "hound", arguments: { query: "test hound" } },
			},
		];
		const { chunks } = groupChunks(entries, false);
		expect(chunks).toHaveLength(1);
		expect(chunks[0]!.just.text).toBe("Hound — test hound");
		expect(chunks[0]!.just.isSynthetic).toBe(true);
	});

	it("attaches interstitial thinking to the next chunk instead of the previous one", () => {
		const entries = [
			{ kind: "tool" as const, block: { name: "codemode", arguments: {} } },
			{ kind: "thinking" as const, text: "Three pages failed, retrying sequentially." },
			{ kind: "justification" as const, text: "Retrying sequentially." },
			{ kind: "tool" as const, block: { name: "codemode", arguments: {} } },
		];
		const { chunks } = groupChunks(entries, false);
		expect(chunks).toHaveLength(2);
		expect(chunks[0]!.tools.map((e) => e.kind)).toEqual(["tool"]);
		expect(chunks[1]!.just.text).toBe("Retrying sequentially.");
		expect(chunks[1]!.tools.map((e) => e.kind)).toEqual(["thinking", "tool"]);
	});
});

describe("formatCodemodePreview", () => {
	it("deduplicates identical nested call names", () => {
		expect(
			formatCodemodePreview([
				{ id: "1", name: "mcp__crawl4ai__md", args: "", status: "ok" },
				{ id: "2", name: "mcp__crawl4ai__md", args: "", status: "ok" },
				{ id: "3", name: "mcp__crawl4ai__md", args: "", status: "ok" },
			]),
		).toBe("3 calls: crawl4ai.md");
	});

	it("shows counts for mixed nested call names", () => {
		expect(
			formatCodemodePreview([
				{ id: "1", name: "mcp__crawl4ai__md", args: "", status: "ok" },
				{ id: "2", name: "mcp__crawl4ai__md", args: "", status: "ok" },
				{ id: "3", name: "mcp__hound__search", args: "", status: "ok" },
			]),
		).toBe("3 calls: 2× crawl4ai.md, hound.search");
	});
});

describe("computeToolDurationMs", () => {
	it("prefers SDK result.timestamp - startedAt over nested durations", () => {
		expect(
			computeToolDurationMs(
				1000,
				{ role: "toolResult", timestamp: 4100 },
				[
					{ id: "1", name: "a", args: "", status: "ok", durationMs: 1100 },
					{ id: "2", name: "b", args: "", status: "ok", durationMs: 980 },
				],
			),
		).toBe(3100);
	});

	it("falls back to codemode nested call durationMs when SDK timestamps are missing", () => {
		expect(
			computeToolDurationMs(
				undefined,
				{ role: "toolResult" },
				[
					{ id: "1", name: "a", args: "", status: "ok", durationMs: 1200 },
					{ id: "2", name: "b", args: "", status: "ok", durationMs: 3400 },
				],
			),
		).toBe(3400);
	});

	it("uses SDK result.timestamp - startedAt otherwise", () => {
		expect(computeToolDurationMs(1000, { role: "toolResult", timestamp: 3500 })).toBe(2500);
	});

	it("returns undefined when no SDK timestamps exist", () => {
		expect(computeToolDurationMs(undefined, { role: "toolResult" })).toBeUndefined();
		expect(computeToolDurationMs(5000, { role: "toolResult", timestamp: 4000 })).toBeUndefined();
	});
});

describe("formatToolInputForDisplay", () => {
	it("unwraps codemode code as javascript", () => {
		expect(
			formatToolInputForDisplay("codemode", { code: "const x = 1;\nreturn x;" }),
		).toEqual({ code: "const x = 1;\nreturn x;", language: "javascript" });
	});

	it("unwraps bash command as bash", () => {
		expect(
			formatToolInputForDisplay("bash", { command: "ls -la\necho hi" }),
		).toEqual({ code: "ls -la\necho hi", language: "bash" });
	});

	it("unwraps write content and infers language from path", () => {
		expect(
			formatToolInputForDisplay("write", { path: "src/app.ts", content: "export const a = 1;" }),
		).toEqual({ code: "export const a = 1;", language: "typescript" });
	});

	it("pretty-prints other tool args as json", () => {
		expect(
			formatToolInputForDisplay("read", { path: "a.ts" }),
		).toEqual({ code: '{\n  "path": "a.ts"\n}', language: "json" });
	});
});

describe("formatToolOutputForDisplay", () => {
	it("pretty-prints pure JSON output", () => {
		expect(formatToolOutputForDisplay('{"a":1,"b":2}')).toEqual({
			code: '{\n  "a": 1,\n  "b": 2\n}',
			language: "json",
		});
	});

	it("splits codemode header and pretty-prints Output JSON", () => {
		expect(
			formatToolOutputForDisplay('Script completed\nWall time 3.1 seconds\nOutput:\n{"k":1}'),
		).toEqual({
			header: "Script completed\nWall time 3.1 seconds",
			code: '{\n  "k": 1\n}',
			language: "json",
		});
	});
});

describe("unified trail milestones and lifecycle events", () => {
	it("keeps inline and pinned custom tools inside a single trail segment", () => {
		const isCustom = (name: string) =>
			name === "javascript_repl" || name === "submit_plan";
		const getPlacement = (name: string) =>
			name === "submit_plan"
				? ("pin" as const)
				: name === "javascript_repl"
					? ("inline" as const)
					: ("break" as const);
		const msgs = [
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "c1", name: "read", arguments: {} },
					{ type: "toolCall", id: "c2", name: "javascript_repl", arguments: { code: "1+1" } },
					{ type: "toolCall", id: "c3", name: "submit_plan", arguments: { filePath: "PLAN.md" } },
					{ type: "toolCall", id: "c4", name: "edit", arguments: {} },
				],
			},
		];
		const turn = buildGroupedTurn(msgs, () => undefined, isCustom, {
			getToolPlacement: getPlacement,
		});
		expect(turn.segments).toHaveLength(1);
		expect(turn.customTools).toHaveLength(0);
		expect(turn.pinnedTools).toHaveLength(1);
		expect(turn.pinnedTools[0]!.name).toBe("submit_plan");
		expect(turn.segments[0]!.entries.map((e) => e.kind)).toEqual([
			"tool",
			"card",
			"card",
			"tool",
		]);
	});

	it("keeps lifecycle custom messages inside the active trail instead of splitting", () => {
		const msgs = [
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "npm dev" } },
				],
			},
			{
				role: "custom",
				customType: "process_watch",
				content: "Server ready on :5173",
			},
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "c2", name: "read", arguments: {} },
				],
			},
		];
		const turn = buildGroupedTurn(msgs, () => undefined, () => false, {
			isInlineEvent: (m) => m.role === "custom" && m.customType === "process_watch",
		});
		expect(turn.segments).toHaveLength(1);
		expect(turn.specials).toHaveLength(0);
		expect(turn.segments[0]!.entries.map((e) => e.kind)).toEqual([
			"tool",
			"event",
			"tool",
		]);
	});
});

describe("extractCodemodeCalls", () => {
	it("extracts valid nested call records from codemode toolResult details", () => {
		const calls = extractCodemodeCalls({
			role: "toolResult",
			details: {
				calls: [
					{
						id: "call_1/1",
						name: "mcp__hound__search",
						args: '{"q":"auth"}',
						status: "ok",
						durationMs: 142,
					},
					{
						id: "call_1/2",
						name: "mcp__hound__get",
						args: '{"id":"42"}',
						status: "error",
						error: "timeout",
					},
					{ bad: true },
				],
			},
		});
		expect(calls).toHaveLength(2);
		expect(calls[0]).toEqual({
			id: "call_1/1",
			name: "mcp__hound__search",
			args: '{"q":"auth"}',
			status: "ok",
			durationMs: 142,
		});
		expect(calls[1]).toEqual({
			id: "call_1/2",
			name: "mcp__hound__get",
			args: '{"id":"42"}',
			status: "error",
			error: "timeout",
		});
	});

	it("returns empty array when details.calls is missing", () => {
		expect(extractCodemodeCalls(undefined)).toEqual([]);
		expect(extractCodemodeCalls({ role: "toolResult", details: {} })).toEqual([]);
	});
});

