import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useMemo,
	useCallback,
	memo,
} from "react";
import {
	Copy,
	Check,
	CornerUpLeft,
	GitFork,
	ImageDown,
	FileText,
	XCircle,
	Paperclip,
	ChevronDown,
} from "lucide-react";
import { useImagePreviewStore } from "../stores/image-preview-store";
import { useExtensions } from "../hooks/use-extensions";
import { invokeExtensionCommand, cancelExec } from "../lib/api-client";
import type { CompactionEvent } from "../lib/api-client";
import { toPng } from "html-to-image";
import { parseRefChips, type RefChip } from "../lib/ref-chips";
import { extractTurnFileSummaries } from "../lib/turn-file-chips";
import { ChatMarkdown } from "./ChatMarkdown";
import { CompactionCard } from "./CompactionCard";
import { TurnFileChips } from "./TurnFileChips";
import { CompactionNotice } from "./CompactionNotice";
import type { ActiveCompaction } from "../stores/session-store";
import { ChatDiffViewProvider } from "./ChatEditDiff";
import { toolRegistry } from "../lib/tool-registry";
import { ReplSandbox } from "./ReplSandbox";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { ThinkingBlock } from "./ThinkingBlock";
import { ShimmerGlint } from "./ShimmerGlint";
import { ElapsedTimer } from "./ElapsedTimer";
import { AmbientWallpaper, type WallpaperPattern } from "./AmbientWallpaper";
import { useSelectionBridge } from "../stores/selection-bridge";
import { ChatSelectionPopover } from "./ChatSelectionPopover";
import { useScrollShadow } from "./ScrollShadow";
import { ScrollToBottomButton } from "./ScrollToBottomButton";
import { PromptNavigatorRail, type PromptNavItem } from "./PromptNavigatorRail";
import {
	ToolCallEntry,
	ToolGroupCard,
	buildGroupedTurn,
	type GroupedTurn,
	type PairableMessage,
} from "./ToolGroupCard";
import { useI18n } from "../hooks/useI18n";
import { formatModelDisplayName } from "../lib/model-name";

import { PlanSubmittedCard } from "./PlanSubmittedCard";
import { ChatInlineInteraction } from "./ChatInlineInteraction";
import { CustomMessageCard } from "./OrchestrationNotifyCard";

// Register custom tool renderers
toolRegistry.register(
	"javascript_repl",
	({ part }) => (
		<ReplSandbox
			code={(part.args?.code as string) ?? ""}
			title={(part.args?.title as string) ?? ""}
			serverOutput={
				part.state !== "input-available" && part.state !== "running"
					? (part.output ?? "")
					: undefined
			}
			isRunning={part.state === "running"}
			isError={part.state === "error"}
		/>
	),
	{ placement: "inline" },
);
toolRegistry.register("submit_plan", PlanSubmittedCard, { placement: "pin" });

const INLINE_LIFECYCLE_TYPES = new Set([
	"process_alert",
	"process_watch",
	"orchestration-notify",
]);

function isInlineLifecycleEvent(msg: Record<string, unknown>): boolean {
	if (msg.role !== "custom") return false;
	return typeof msg.customType === "string" && INLINE_LIFECYCLE_TYPES.has(msg.customType);
}
import { useLayoutStore } from "../stores/layout-store";
import { useSessionStore, EMPTY_COMPACTIONS } from "../stores/session-store";
import { usePreferencesStore } from "../stores/preferences-store";

// ── Tool batch expand/collapse preference (shared across all batch cards) ──
import { createContext, useContext } from "react";
const BATCH_OPEN_KEY = "pi.toolBatch.open";
const ToolBatchOpenContext = createContext<{
	open: boolean;
	toggle: () => void;
}>({ open: false, toggle: () => undefined });
function ToolBatchOpenProvider({ children }: { children: React.ReactNode }) {
	const [open, setOpen] = useState<boolean>(() => {
		try {
			return localStorage.getItem(BATCH_OPEN_KEY) === "true";
		} catch {
			return false;
		}
	});
	const toggle = () =>
		setOpen((o) => {
			const next = !o;
			try {
				localStorage.setItem(BATCH_OPEN_KEY, String(next));
			} catch {
				/* ignore */
			}
			return next;
		});
	return (
		<ToolBatchOpenContext.Provider value={{ open, toggle }}>
			{children}
		</ToolBatchOpenContext.Provider>
	);
}
/** Shape of a tool-call part derived from paired SDK ToolCall + ToolResultMessage. */
interface ToolCallPart {
	type: "tool-call";
	toolName: string;
	toolCallId: string;
	args: Record<string, unknown>;
	state: "input-available" | "running" | "success" | "error";
	output?: string;
	errorText?: string;
	details?: unknown;
}

/** Shape passed to custom tool renderers (tool-registry.tsx). */
export type { ToolCallPart as ToolCallPartExport } from "../lib/tool-registry";

/** Local mirror of tool-call-pairing types (for ToolCallEntry/ToolCallBatchCard compat). */
interface ToolBatchEntry {
	kind: "tool" | "thinking";
	block: Record<string, unknown>;
	result?: PairableMessage | undefined;
}

/** Shape of a bash execution message from the SDK. */
interface BashExecMessage {
	role: "bashExecution";
	command: string;
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	excludeFromContext?: boolean;
	timestamp: number;
}

interface Props {
	sessionId: string;
	modelName?: string;
	providerName?: string;
}

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((block: Record<string, unknown>) => {
				const t = block.type as string;
				if (t === "text") return (block.text as string) ?? "";
				if (t === "thinking" || t === "reasoning") return "";
				return "";
			})
			.join("");
	}
	return String(content ?? "");
}

/** Extract image blocks from an SDK content array, returning { mimeType, data } for rendering. */
/** Extract text from an SDK content array, concatenating text blocks. */
function extractContentText(content: unknown): string {
	if (!Array.isArray(content))
		return typeof content === "string" ? content : "";
	return content
		.filter((c: Record<string, unknown>) => c.type === "text")
		.map((c: Record<string, unknown>) => String(c.text ?? ""))
		.join("\n\n");
}

function extractImages(
	content: unknown,
): { mimeType: string; data: string; __blobUrl?: boolean }[] {
	if (!Array.isArray(content)) return [];
	return content
		.filter((block: Record<string, unknown>) => block.type === "image")
		.map((block: Record<string, unknown>) => ({
			mimeType: (block.mimeType as string) ?? "image/png",
			data: (block.data as string) ?? "",
			__blobUrl: (block as { __blobUrl?: boolean }).__blobUrl,
		}));
}

function estimateImageBytes(img: { data: string; __blobUrl?: boolean }): string {
	if (img.__blobUrl) return "";
	const bytes = Math.round((img.data.length * 3) / 4);
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Render sent user images cleanly: 1 image shows a clickable thumbnail;
 *  2+ images collapse into an anchored popover pill with lazy hover previews
 *  and full-screen lightbox stepping. */
function UserImages({
	images,
	compact = false,
}: {
	images: { mimeType: string; data: string; __blobUrl?: boolean }[];
	/** When true (e.g. collapsed sticky header), render even 1 image as a compact pill. */
	compact?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
	const wrapRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!open) return;
		const onDocClick = (e: MouseEvent) => {
			if (!wrapRef.current?.contains(e.target as Node)) {
				setOpen(false);
				setHoveredIdx(null);
			}
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				setOpen(false);
				setHoveredIdx(null);
			}
		};
		document.addEventListener("mousedown", onDocClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDocClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	if (images.length === 0) return null;

	const previewItems = images.map((img, i) => {
		const url = img.__blobUrl
			? img.data
			: `data:${img.mimeType};base64,${img.data}`;
		const ext = img.mimeType.split("/")[1]?.toUpperCase() || "IMG";
		const size = estimateImageBytes(img);
		return {
			url,
			filename: `Image ${i + 1}`,
			meta: [ext, size].filter(Boolean).join(" · "),
		};
	});

	if (images.length === 1 && !compact) {
		const item = previewItems[0]!;
		return (
			<div className="user-images-row">
				<button
					type="button"
					className="user-image-btn"
					aria-label={`Preview ${item.filename}`}
					onClick={() => useImagePreviewStore.getState().open(previewItems, 0)}
				>
					<img
						src={item.url}
						alt={item.filename}
						className="user-image-thumb"
						loading="lazy"
						decoding="async"
						onError={(e) => {
							(e.target as HTMLImageElement).style.display = "none";
						}}
					/>
				</button>
			</div>
		);
	}

	const pillLabel =
		images.length === 1
			? `1 image${previewItems[0]?.meta ? ` · ${previewItems[0].meta}` : ""}`
			: `${images.length} attachments`;

	if (images.length === 1 && compact) {
		const item = previewItems[0]!;
		return (
			<div className="user-attach-wrap" ref={wrapRef}>
				<button
					type="button"
					className="user-attach-pill"
					title={`Preview ${item.filename}`}
					onClick={(e) => {
						e.stopPropagation();
						useImagePreviewStore.getState().open(previewItems, 0);
					}}
				>
					<Paperclip size={11} />
					<span>{pillLabel}</span>
				</button>
			</div>
		);
	}

	return (
		<div className="user-attach-wrap" ref={wrapRef}>
			<button
				type="button"
				className="user-attach-pill"
				aria-expanded={open}
				onClick={(e) => {
					e.stopPropagation();
					setOpen((o) => !o);
				}}
			>
				<Paperclip size={12} />
				<span>{pillLabel}</span>
				<ChevronDown size={12} className={`user-attach-chevron${open ? " is-open" : ""}`} />
			</button>

			{open && (
				<div className="user-attach-popover" role="dialog" aria-label="Message attachments">
					<div className="user-attach-popover-title">
						Attachments ({images.length})
					</div>
					<div className="user-attach-list">
						{previewItems.map((item, i) => (
							<div
								key={i}
								className="user-attach-item-wrap"
								onMouseEnter={() => setHoveredIdx(i)}
								onMouseLeave={() => setHoveredIdx((cur) => (cur === i ? null : cur))}
							>
								<button
									type="button"
									className="user-attach-item"
									onClick={() => {
										setOpen(false);
										setHoveredIdx(null);
										useImagePreviewStore.getState().open(previewItems, i);
									}}
								>
									<span className="user-attach-item-badge">IMG</span>
									<span className="user-attach-item-info">
										<span className="user-attach-item-name">{item.filename}</span>
										<span className="user-attach-item-meta">{item.meta}</span>
									</span>
								</button>
								{hoveredIdx === i && (
									<div className="user-attach-hover-preview" role="tooltip">
										<img
											src={item.url}
											alt={item.filename}
											loading="lazy"
											decoding="async"
											className="user-attach-hover-img"
										/>
									</div>
								)}
							</div>
						))}
					</div>
				</div>
			)}
		</div>
	);
}

/* ── Tool Call Components ── */

/**
 * Wrapper that keeps the standalone running card mounted during its exit
 * animation. When `running` goes undefined, it plays the collapse-up animation
 * for EXIT_MS before unmounting.
 */
const EXIT_MS = 320;
function RunningToolCard({
	running,
}: {
	running: { block: Record<string, unknown> } | undefined;
}) {
	const [displayed, setDisplayed] = useState(running);
	const [exiting, setExiting] = useState(false);
	const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		if (running) {
			if (exitTimer.current) clearTimeout(exitTimer.current);
			setDisplayed(running);
			setExiting(false);
		} else if (displayed) {
			setExiting(true);
			exitTimer.current = setTimeout(() => {
				setDisplayed(undefined);
				setExiting(false);
			}, EXIT_MS);
		}
		return () => {
			if (exitTimer.current) clearTimeout(exitTimer.current);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [running]);

	if (!displayed) return null;

	return (
		<div className={`tool-running-standalone${exiting ? " exiting" : ""}`}>
			<ToolCallEntry
				block={displayed.block}
				result={undefined}
				initialExpanded={false}
				isActive={true}
				isLastInTurn={true}
			/>
		</div>
	);
}

/** Render a batch of tool calls as a collapsible timeline group. */
const ToolCallBatchCard = memo(function ToolCallBatchCard({
	entries,
}: {
	entries: ToolBatchEntry[];
}) {
	const { open: sharedOpen, toggle: sharedToggle } =
		useContext(ToolBatchOpenContext);
	const [open, setOpen] = useState(() => sharedOpen);
	const toggle = () => {
		const next = !open;
		setOpen(next);
		sharedToggle();
	};
	const toolEntries = entries.filter((entry) => entry.kind === "tool");
	const toolCount = toolEntries.length;
	const completedCount = toolEntries.filter(
		(e) => e.result !== undefined && !e.result?.isError,
	).length;
	const erroredCount = toolEntries.filter(
		(e) => e.result?.isError === true,
	).length;
	const errored = erroredCount > 0;
	const runningCount = toolEntries.filter((e) => e.result === undefined).length;
	const allDone = runningCount === 0 && toolCount > 0;

	// Unique tool names for the inline preview
	const names = [
		...new Set(toolEntries.map((e) => String(e.block.name ?? "tool"))),
	];
	const previewText =
		names.slice(0, 4).join(" · ") + (names.length > 4 ? " · …" : "");

	return (
		<details
			open={open}
			className="tool-timeline"
			style={{ marginLeft: 0 }}
			onToggle={(e) => e.preventDefault()}
		>
			<summary
				className="tool-timeline-header"
				onClick={(e) => {
					e.preventDefault();
					toggle();
				}}
				aria-label={`${toolCount} tool ${toolCount === 1 ? "call" : "calls"}: ${previewText}`}
			>
				<span className="tool-timeline-chevron" aria-hidden="true">
					{open ? "▾" : "▸"}
				</span>
				<span className="tool-timeline-batch-label">
					↳ {toolCount} {toolCount === 1 ? "tool" : "tools"}
				</span>
				{toolCount > 1 && (
					<span className="tool-timeline-batch-count">
						{allDone ? (
							<>
								{completedCount > 0 && (
									<span className="done">✓ {completedCount}</span>
								)}
								{erroredCount > 0 && (
									<span className="tool-timeline-badge error">
										✖ {erroredCount}
									</span>
								)}
							</>
						) : (
							<>
								{completedCount > 0 && (
									<span className="done">✓ {completedCount}</span>
								)}
								{erroredCount > 0 && (
									<span
										className="tool-timeline-badge error"
										style={{ marginLeft: "4px" }}
									>
										✖ {erroredCount}
									</span>
								)}
								{runningCount > 0 && (
									<span className="pending"> ⟳ {runningCount}</span>
								)}
							</>
						)}
					</span>
				)}
				<span className="tool-timeline-batch-preview">{previewText}</span>
				{errored && toolCount === 1 && (
					<span className="tool-timeline-badge error" aria-label="error">
						error
					</span>
				)}
			</summary>
			<div className="tool-timeline-track">
				{entries.map((entry, j) =>
					entry.kind === "thinking" ? (
						<ThinkingBlock
							key={j}
							text={(entry.block.thinking as string) ?? ""}
						/>
					) : (
						<ToolCallEntry key={j} block={entry.block} result={entry.result} isActive={false} isLastInTurn={j === entries.length - 1} />
					),
				)}
			</div>
		</details>
	);
});

/** Render an assistant prose/thinking block. */

/* ── Sticky user message component ── */

/**
 * Render `@file` / `@file#L5-12` references and server "not included"
 * failure markers inside a user message as inline chips, instead of raw
 * bracketed text like `[@x.ts not included: file not found]`.
 */
function renderUserRefs(text: string): React.ReactNode {
	interface Seg {
		start: number;
		end: number;
		kind: "fail" | "ref";
		raw: string;
		ref?: RefChip;
	}
	const segs: Seg[] = [];

	// Server failure markers: `[@path#L5-6 not included: reason]`
	const failRe = /\[@?[^\]]+? not included: [^\]]+\]/g;
	let fm: RegExpExecArray | null;
	failRe.lastIndex = 0;
	while ((fm = failRe.exec(text)) !== null) {
		segs.push({
			start: fm.index,
			end: fm.index + fm[0].length,
			kind: "fail",
			raw: fm[0],
		});
	}

	// Leftover `@path` markers (large files / deferred refs) still in the text.
	// parseRefChips intentionally ignores `@` inside `[...]`, so no overlap.
	for (const c of parseRefChips(text)) {
		segs.push({ start: c.start, end: c.end, kind: "ref", raw: c.raw, ref: c });
	}

	segs.sort((a, b) => a.start - b.start);
	const kept: Seg[] = [];
	for (const g of segs) {
		if (kept.length > 0 && g.start < kept[kept.length - 1].end) continue;
		kept.push(g);
	}

	const nodes: React.ReactNode[] = [];
	let cur = 0;
	kept.forEach((g, i) => {
		if (g.start > cur) nodes.push(text.slice(cur, g.start));
		if (g.kind === "fail") {
			const mm = g.raw.match(
				/\[@?(.+?)(?:#L\d+(?:-L?\d+)?)? not included: ([^\]]+)\]$/,
			);
			const path = mm?.[1] ?? g.raw.replace(/^\[/, "").replace(/\]$/, "");
			const reason = mm?.[2] ?? "not included";
			nodes.push(
				<span
					key={`f${i}`}
					className="msg-ref-chip msg-ref-missing"
					title={reason}
				>
					<XCircle size={12} />
					<span className="msg-ref-name">{path}</span>
					<span className="msg-ref-reason">not found</span>
				</span>,
			);
		} else {
			const c = g.ref as RefChip;
			const range =
				c.startLine !== undefined
					? c.endLine !== undefined && c.endLine !== c.startLine
						? `:L${c.startLine}-${c.endLine}`
						: `:L${c.startLine}`
					: "";
			nodes.push(
				<span key={`r${i}`} className="msg-ref-chip msg-ref-ok">
					<FileText size={12} />
					<span className="msg-ref-name">{c.path}</span>
					{range !== "" && <span className="msg-ref-range">{range}</span>}
				</span>,
			);
		}
		cur = g.end;
	});
	if (cur < text.length) nodes.push(text.slice(cur));
	return nodes;
}

export interface UserTextSegment {
	kind: "text" | "quote";
	text: string;
}

/**
 * Split user message text into plain segments and contiguous Markdown `>` quote
 * blocks (e.g. inserted by "Add to chat") without mutating raw SDK text.
 */
export function splitUserQuoteSegments(text: string): UserTextSegment[] {
	const lines = text.split(/\r?\n/);
	const segments: UserTextSegment[] = [];
	let mode: "text" | "quote" | null = null;
	let buf: string[] = [];

	const flush = (): void => {
		if (!mode || buf.length === 0) return;
		if (mode === "quote") {
			// Trim empty outer lines inside the quote block
			let start = 0;
			let end = buf.length;
			while (start < end && buf[start]!.trim() === "") start++;
			while (end > start && buf[end - 1]!.trim() === "") end--;
			const joined = buf.slice(start, end).join("\n");
			if (joined.length > 0) {
				segments.push({ kind: "quote", text: joined });
			}
		} else {
			// Drop leading/trailing blank separator lines adjacent to quote blocks
			let start = 0;
			let end = buf.length;
			if (segments.length > 0) {
				while (start < end && buf[start]!.trim() === "") start++;
			}
			const joined = buf.slice(start, end).join("\n");
			if (joined.trim().length > 0) {
				segments.push({ kind: "text", text: joined.replace(/\n+$/, "") });
			}
		}
		buf = [];
	};

	for (const line of lines) {
		const isQuote = /^\s*>/.test(line);
		const nextMode: "text" | "quote" = isQuote ? "quote" : "text";
		if (mode !== null && mode !== nextMode) {
			flush();
		}
		mode = nextMode;
		buf.push(isQuote ? line.replace(/^\s*>\s?/, "") : line);
	}
	flush();
	return segments;
}

function renderUserTextWithQuotes(text: string): React.ReactNode {
	const segs = splitUserQuoteSegments(text);
	if (segs.length === 0) return null;
	if (segs.length === 1 && segs[0]!.kind === "text") {
		return renderUserRefs(text);
	}
	return segs.map((seg, i) =>
		seg.kind === "quote" ? (
			<blockquote key={`q${i}`} className="user-msg-quote">
				{renderUserRefs(seg.text)}
			</blockquote>
		) : (
			<span key={`t${i}`} className="user-msg-plain">
				{renderUserRefs(seg.text)}
			</span>
		),
	);
}

function renderStopReasonNotice(
	lastAssistant: Record<string, unknown> | undefined,
	isLiveStreamingTurn: boolean,
): React.ReactNode {
	if (!lastAssistant || isLiveStreamingTurn) return null;
	const reason = lastAssistant.stopReason;
	const errMsg = typeof lastAssistant.errorMessage === "string" ? lastAssistant.errorMessage.trim() : "";
	if (reason === "aborted") {
		return (
			<div className="assistant-stop-notice is-warn" role="status">
				Stopped — {errMsg || "Request was aborted"}
			</div>
		);
	}
	if (reason === "error") {
		return (
			<div className="assistant-stop-notice is-error" role="alert">
				Error — {errMsg || "Request failed"}
			</div>
		);
	}
	if (reason === "length") {
		return (
			<div className="assistant-stop-notice is-warn" role="status">
				Stopped — max output tokens reached
			</div>
		);
	}
	return null;
}

const UserMessageBubble = memo(function UserMessageBubble({
	text,
	isSteer,
	isFollowUp,
	images,
	animated,
}: {
	text: string;
	isSteer?: boolean;
	isFollowUp?: boolean;
	images?: { mimeType: string; data: string; __blobUrl?: boolean }[];
	animated?: boolean;
}) {
	const { t } = useI18n();
	const [expanded, setExpanded] = useState(false);
	const [isLong, setIsLong] = useState(false);
	const textRef = useRef<HTMLDivElement>(null);

	const segs = useMemo(() => splitUserQuoteSegments(text), [text]);
	const hasMultilineQuote = segs.some(
		(s) => s.kind === "quote" && s.text.includes("\n"),
	);
	const hasQuote = segs.some((s) => s.kind === "quote");
	const hasPlain = segs.some((s) => s.kind === "text");

	useEffect(() => {
		const el = textRef.current;
		if (!el) return;
		const check = () => {
			if (!expanded) {
				const quoteEl = el.querySelector<HTMLElement>(".user-msg-quote");
				const quoteOverflow =
					quoteEl !== null && quoteEl.scrollWidth > quoteEl.clientWidth + 1;
				setIsLong(el.scrollHeight > el.clientHeight || quoteOverflow);
			}
		};
		check();
		const ro = new ResizeObserver(check);
		ro.observe(el);
		return () => ro.disconnect();
	}, [text, expanded]);

	const hasImages = images !== undefined && images.length > 0;
	const canToggle = isLong || hasImages || hasMultilineQuote;

	return (
		<div className={`message-row user${animated ? " msg-enter" : ""}`}>
			<div className="message-bubble user">
				{isSteer && <span className="steer-tag">{t("chat.steer")}</span>}
				{isFollowUp && <span className="steer-tag">{t("chat.followUp")}</span>}
				<div
					ref={textRef}
					className={`user-bubble-text${expanded ? " is-expanded" : ""}${hasPlain ? " has-plain" : ""}`}
					style={
						{
							overflow: "hidden",
							transition: "max-height 0.25s ease",
							maxHeight: !expanded
								? hasQuote
									? "calc(2.66em + 7px)"
									: "2.64em"
								: "4000px",
							...(!expanded
								? {
										display: "-webkit-box",
										WebkitLineClamp: 2,
										WebkitBoxOrient: "vertical",
									}
								: {}),
						} as React.CSSProperties
					}
				>
					{renderUserTextWithQuotes(text)}
				</div>
				{hasImages && expanded && (
					<div className="user-images-below">
						<UserImages images={images} />
					</div>
				)}
				{(canToggle || hasImages) && (
					<div className="user-bubble-footer-row">
						{hasImages && !expanded && <UserImages images={images} compact />}
						{canToggle && (
							<button
								type="button"
								className="user-show-more-btn"
								onClick={() => setExpanded((e) => !e)}
							>
								{expanded ? "▲ Show less" : "▼ Show more"}
							</button>
						)}
					</div>
				)}
			</div>
		</div>
	);
});

/* ── Copy button for assistant messages ── */

function CopyMsgButton({ getText }: { getText: () => string }) {
	const [copied, setCopied] = useState(false);
	const onClick = (): void => {
		const text = getText();
		if (text.length === 0) return;
		const writeAsync = navigator.clipboard?.writeText?.bind(
			navigator.clipboard,
		);
		if (writeAsync !== undefined) {
			void writeAsync(text)
				.then(() => {
					setCopied(true);
					window.setTimeout(() => setCopied(false), 1200);
				})
				.catch(() => fallback(text));
		} else {
			fallback(text);
		}
	};
	const fallback = (text: string): void => {
		try {
			const ta = document.createElement("textarea");
			ta.value = text;
			ta.style.position = "fixed";
			ta.style.opacity = "0";
			document.body.appendChild(ta);
			ta.select();
			document.execCommand("copy");
			document.body.removeChild(ta);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1200);
		} catch {
			// Clipboard unavailable — user can still select + Ctrl+C.
		}
	};

	return (
		<button
			type="button"
			onClick={(e) => {
				e.preventDefault();
				e.stopPropagation();
				onClick();
			}}
			className="copy-msg-btn"
			title="Copy message"
			aria-label="Copy message"
		>
			{copied ? <Check size={12} /> : <Copy size={12} />}
		</button>
	);
}

/* ── Save as PNG button for assistant messages ── */

const FALLBACK_IMG_PLACEHOLDER =
	"data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='60' viewBox='0 0 120 60'%3E%3Crect width='120' height='60' fill='%23262626' rx='4'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='middle' text-anchor='middle' fill='%23888888' font-size='12' font-family='sans-serif'%3EImage%3C/text%3E%3C/svg%3E";

function dataUrlToBlob(dataUrl: string): Blob {
	const parts = dataUrl.split(",");
	const mime = parts[0].match(/:(.*?);/)?.[1] || "image/png";
	const binary = atob(parts[1]);
	const array = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		array[i] = binary.charCodeAt(i);
	}
	return new Blob([array], { type: mime });
}

function ForkMsgButton({
	sessionId,
	entryId,
}: {
	sessionId: string;
	entryId?: string;
}) {
	const [forking, setForking] = useState(false);

	const onClick = async (e: React.MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		if (forking) return;
		setForking(true);
		try {
			const { forkSession, getSessionTree } = await import("../lib/api-client");
			let targetId = entryId;
			if (!targetId) {
				const tree = await getSessionTree(sessionId);
				targetId = tree.leafId ?? tree.entries[tree.entries.length - 1]?.id;
			}
			if (!targetId) return;
			const forked = await forkSession(sessionId, targetId);
			const store = useSessionStore.getState();
			await store.refreshSessions();
			await store.setActiveSession(forked.sessionId);
		} catch (err) {
			console.error("Failed to fork session:", err);
		} finally {
			setForking(false);
		}
	};

	return (
		<button
			type="button"
			className="copy-msg-btn"
			onClick={onClick}
			disabled={forking}
			title="Fork session from here"
			aria-label="Fork session from here"
		>
			<GitFork size={13} strokeWidth={2} />
		</button>
	);
}

function SaveAsPngButton({ getText: _getText }: { getText: () => string }) {
	const [saving, setSaving] = useState(false);

	const onClick = async (e: React.MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		if (saving) return;

		// Find the .message-row.assistant siblings before the footer
		const btn = e.currentTarget as HTMLElement;
		const footer = btn.closest(".assistant-msg-footer") as HTMLElement | null;
		if (!footer) return;
		const turnContainer = footer.parentElement;
		if (!turnContainer) return;

		const sourceBubbles: HTMLElement[] = [];
		let pastFooter = false;
		for (let i = turnContainer.children.length - 1; i >= 0; i--) {
			const child = turnContainer.children[i] as HTMLElement;
			if (child === footer) {
				pastFooter = true;
				continue;
			}
			if (!pastFooter) continue;
			if (child.classList.contains("message-row")) {
				const bubble = child.querySelector<HTMLElement>(
					".message-bubble.assistant",
				);
				if (bubble) {
					// Only take the last assistant bubble (closest to footer) — tool calls come before
					sourceBubbles.push(bubble);
					break;
				}
				continue;
			}
			if (
				child.classList.contains("message-row") &&
				child.classList.contains("user")
			) {
				break;
			}
		}
		if (sourceBubbles.length === 0) return;

		setSaving(true);
		let wrapper: HTMLElement | null = null;
		try {
			const rootStyle = window.getComputedStyle(document.documentElement);
			const bgColor =
				rootStyle.getPropertyValue("--bg-solid").trim() ||
				rootStyle.getPropertyValue("--surface-background").trim() ||
				window.getComputedStyle(document.body).backgroundColor ||
				"#1a1a1a";
			const paddingSize = 40;

			wrapper = document.createElement("div");
			wrapper.style.cssText = `
        padding: ${paddingSize}px;
        background-color: ${bgColor};
        display: inline-block;
        width: 680px;
      `;

			for (const originalBubble of sourceBubbles) {
				const computedStyle = window.getComputedStyle(originalBubble);
				const clone = originalBubble.cloneNode(true) as HTMLElement;
				// Inline the root element's computed styles + disable transform/contain that interfere with SVG
				clone.style.cssText = `
          ${computedStyle.cssText}
          transform: none;
          contain: none;
          overflow: visible;
          scrollbar-width: none;
          -ms-overflow-style: none;
        `;

				// Strip scrollbars from all child elements too (Firefox + legacy Edge)
				clone.querySelectorAll<HTMLElement>("*").forEach((el) => {
					el.style.scrollbarWidth = "none";
					const bg = el.style.backgroundImage;
					if (bg && (bg.includes("http://") || bg.includes("https://"))) {
						el.style.backgroundImage = "none";
					}
				});

				// Inject a tiny style to suppress WebKit scrollbars (Chrome, Safari)
				const webkitStyle = document.createElement("style");
				webkitStyle.textContent = `
          .png-clone::-webkit-scrollbar,
          .png-clone *::-webkit-scrollbar {
            display: none;
          }
        `;
				clone.classList.add("png-clone");
				clone.insertBefore(webkitStyle, clone.firstChild);

				// In the PNG, code blocks must wrap text (no scrolling in a still image)
				clone.querySelectorAll<HTMLElement>("pre, pre code").forEach((el) => {
					el.style.whiteSpace = "pre-wrap";
					el.style.wordBreak = "break-word";
					el.style.overflowWrap = "break-word";
					el.style.overflow = "visible";
				});

				// Pre-convert / sanitize all images in the clone to avoid html-to-image fetch errors (CORS, offline, tailscale, broken URLs)
				const originalImages = originalBubble.querySelectorAll<HTMLImageElement>("img");
				const clonedImages = clone.querySelectorAll<HTMLImageElement>("img");
				clonedImages.forEach((img, idx) => {
					const origImg = originalImages[idx];
					img.removeAttribute("srcset");
					try {
						if (origImg && origImg.complete && origImg.naturalWidth > 0 && origImg.naturalHeight > 0) {
							const canvas = document.createElement("canvas");
							canvas.width = origImg.naturalWidth;
							canvas.height = origImg.naturalHeight;
							const ctx = canvas.getContext("2d");
							if (ctx) {
								ctx.drawImage(origImg, 0, 0);
								img.src = canvas.toDataURL("image/png");
								return;
							}
						}
					} catch {
						// Tainted canvas or draw failure
					}
					// If already data URL, keep it
					if (img.src.startsWith("data:")) return;
					// Fallback for failed / cross-origin / dead external images (e.g. via.placeholder.com)
					img.src = FALLBACK_IMG_PLACEHOLDER;
				});

				// Hide interactive elements by data-attr or class
				clone
					.querySelectorAll<HTMLElement>(
						".copy-msg-btn, .rewind-btn, .code-copy-btn, .tool-timeline-details-btn",
					)
					.forEach((el) => {
						el.style.display = "none";
					});

				wrapper.appendChild(clone);
			}

			document.body.appendChild(wrapper);

			// Adaptive pixelRatio to prevent exceeding browser canvas dimension/memory limits on very long messages
			const wrapperHeight = wrapper.offsetHeight || 800;
			const pixelRatio = wrapperHeight > 3000 ? 1.5 : 2;

			const dataUrl = await toPng(wrapper, {
				quality: 0.95,
				pixelRatio,
				backgroundColor: bgColor,
				// Skip web font embedding — html-to-image can't read CSS rules
				// from cross-origin stylesheets (Google Fonts via fonts.googleapis.com).
				// The PNG will use system fallback fonts, which is fine for screenshots.
				skipFonts: true,
				imagePlaceholder: FALLBACK_IMG_PLACEHOLDER,
			});

			const blob = dataUrlToBlob(dataUrl);
			const blobUrl = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.download = `message-${Date.now()}.png`;
			link.href = blobUrl;
			document.body.appendChild(link);
			link.click();
			document.body.removeChild(link);
			setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
		} catch (err) {
			console.error("Failed to save message as PNG:", err);
		} finally {
			if (wrapper && wrapper.parentNode) {
				wrapper.parentNode.removeChild(wrapper);
			}
			setSaving(false);
		}
	};

	return (
		<button
			type="button"
			onClick={onClick}
			className="copy-msg-btn save-png-btn"
			title="Save message as PNG"
			aria-label="Save message as PNG"
			disabled={saving}
		>
			<ImageDown size={12} />
		</button>
	);
}

/* ── Bash execution bubble ── */

function BashExecBubble({
	msg,
	sessionId,
}: {
	msg: BashExecMessage;
	sessionId: string;
}) {
	const [expanded, setExpanded] = useState(false);
	const [cancelling, setCancelling] = useState(false);
	const [cancelFailed, setCancelFailed] = useState(false);

	const isPending =
		(msg as unknown as Record<string, unknown>)._pendingExec === true;
	const isRunning = isPending && msg.exitCode === undefined;
	const hasOutput = msg.output.length > 0;

	// Auto-expand when command transitions from running → finished.
	// On fresh mount (page refresh/reloadMessages), stays collapsed.
	const wasRunning = useRef(isRunning);
	useEffect(() => {
		if (wasRunning.current && !isRunning) {
			setExpanded(true);
		}
		wasRunning.current = isRunning;
	}, [isRunning]);

	// Safety timeout: if we've been in cancelling state for 3s without
	// the command actually stopping (no exec_end SSE), force-show an
	// error so the user isn't stuck forever.
	useEffect(() => {
		if (!cancelling) return;
		const timeout = setTimeout(() => {
			setCancelling(false);
			setCancelFailed(true);
		}, 3000);
		return () => clearTimeout(timeout);
	}, [cancelling]);

	let icon: string;
	let status: string;
	if (msg.cancelled) {
		icon = "⛔";
		status = "cancelled";
	} else if (cancelFailed) {
		icon = "⚠️";
		status = "cancel timed out";
	} else if (cancelling) {
		icon = "⏳";
		status = "cancelling…";
	} else if (isRunning) {
		icon = "⟳";
		status = "running";
	} else if (msg.exitCode === 0) {
		icon = "✅";
		status = "success";
	} else {
		icon = "❌";
		status = `exit ${msg.exitCode ?? "?"}`;
	}

	return (
		<div className="message-row user" style={{ width: "100%", margin: "8px 0" }}>
			<div
				className="message-bubble user"
				style={{
					borderLeft: "3px solid var(--accent-text)",
					maxWidth: "100%",
					width: "100%",
					borderRadius: "var(--radius-lg)",
					whiteSpace: "normal",
					boxSizing: "border-box",
				}}
			>
				<div
					role={hasOutput ? "button" : undefined}
					tabIndex={hasOutput ? 0 : undefined}
					onClick={() => {
						if (!isRunning && hasOutput) setExpanded((v) => !v);
					}}
					onKeyDown={(e) => {
						if (
							(e.key === "Enter" || e.key === " ") &&
							!isRunning &&
							hasOutput
						) {
							e.preventDefault();
							setExpanded((v) => !v);
						}
					}}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 6,
						fontSize: 12,
						cursor: hasOutput && !isRunning ? "pointer" : "default",
						userSelect: "none",
					}}
				>
					{hasOutput && !isRunning && (
						<span
							style={{
								fontSize: 9,
								opacity: 0.5,
								width: 12,
								textAlign: "center",
								flexShrink: 0,
							}}
						>
							{expanded ? "▾" : "▸"}
						</span>
					)}
					<span style={{ fontFamily: "monospace", fontWeight: 600 }}>
						$ {msg.command}
					</span>
					<span style={{ fontSize: 10, opacity: 0.65 }}>
						{icon} {status}
					</span>
					{msg.excludeFromContext && (
						<span
							style={{
								fontSize: 9,
								padding: "0 4px",
								borderRadius: 3,
								background: "var(--bg-subtle)",
								opacity: 0.5,
							}}
						>
							local only
						</span>
					)}
					{/* Cancel button on running exec */}
					{isPending && isRunning && !cancelling && (
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								setCancelling(true);
								cancelExec(sessionId);
							}}
							style={{
								marginLeft: "auto",
								background: "var(--bg-glass-active)",
								border: "1px solid var(--border)",
								borderRadius: "var(--radius-sm)",
								padding: "1px 6px",
								fontSize: 10,
								cursor: "pointer",
								color: "var(--text-secondary)",
							}}
						>
							cancel
						</button>
					)}
					{/* Cancelling feedback while server shortens the timeout */}
					{cancelling && isPending && (
						<span style={{ fontSize: 9, opacity: 0.5, marginLeft: "auto" }}>
							cancelling…
						</span>
					)}
					{/* Byte size when collapsed */}
					{hasOutput && !expanded && !isRunning && (
						<span style={{ fontSize: 9, opacity: 0.4, marginLeft: "auto" }}>
							{msg.output.length < 1024
								? `${msg.output.length} B`
								: `${(msg.output.length / 1024).toFixed(1)} KB`}
						</span>
					)}
				</div>
				{/* Live output — always visible when running */}
				{isRunning && (
					<pre
						style={{
							fontSize: 11,
							fontFamily: "monospace",
							whiteSpace: "pre-wrap",
							wordBreak: "break-all",
							margin: "6px 0 0",
							maxHeight: 400,
							overflow: "auto",
							opacity: 0.85,
						}}
					>
						{msg.output || ""}
						<span style={{ animation: "blink 1s step-end infinite" }}>█</span>
					</pre>
				)}
				{/* Final output — collapsible */}
				{!isRunning && hasOutput && expanded && (
					<pre
						style={{
							fontSize: 11,
							fontFamily: "monospace",
							whiteSpace: "pre-wrap",
							wordBreak: "break-all",
							margin: "6px 0 0",
							maxHeight: 400,
							overflow: "auto",
						}}
					>
						{msg.truncated ? msg.output + "\n…(truncated)" : msg.output}
					</pre>
				)}
			</div>
		</div>
	);
}

/* ── Token usage badge ── */

function TokenUsageBadge({ msg }: { msg?: Record<string, unknown> }) {
	const usage = msg?.usage as
		| { input?: number; output?: number; cacheRead?: number }
		| undefined;
	const input = usage?.input;
	const output = usage?.output;
	if (input == null && output == null) return null;

	return (
		<span style={{ display: "flex", alignItems: "center", gap: 6 }}>
			{input != null && (
				<span style={{ fontSize: 10, color: "var(--text-secondary)" }}>
					↑{input.toLocaleString()}
				</span>
			)}
			{output != null && (
				<span style={{ fontSize: 10, color: "var(--text-secondary)" }}>
					↓{output.toLocaleString()}
				</span>
			)}
		</span>
	);
}

/* ── Rewind button ── */

function RewindMsgButton({ sessionId }: { sessionId: string }) {
	const [invoking, setInvoking] = useState(false);
	return (
		<button
			type="button"
			disabled={invoking}
			onClick={async (e) => {
				e.preventDefault();
				e.stopPropagation();
				setInvoking(true);
				try {
					await invokeExtensionCommand(sessionId, "rewind");
				} catch {
					// error handled
				} finally {
					setInvoking(false);
				}
			}}
			className="copy-msg-btn rewind-btn"
			title="Rewind to checkpoint (requires pi-rewind)"
			aria-label="Rewind"
		>
			<CornerUpLeft size={12} />
		</button>
	);
}

/* ── Model badge for assistant messages ──
     Reads model/provider from the message object so each response
     shows the model that actually generated it, even after switching. */

function ModelBadge({
	msg,
	fallbackModel,
	fallbackProvider,
}: {
	msg?: Record<string, unknown>;
	fallbackModel?: string;
	fallbackProvider?: string;
}) {
	const rawModel =
		(typeof msg?.model === "string" ? msg.model : undefined) ?? fallbackModel;
	const providerName =
		(typeof msg?.provider === "string" ? msg.provider : undefined) ??
		fallbackProvider;
	if (!rawModel) return null;

	const displayModel = formatModelDisplayName(rawModel);
	const fullTitle = providerName
		? `${providerName} / ${rawModel}`
		: rawModel;

	return (
		<span className="assistant-msg-model" title={fullTitle}>
			<svg
				width="11"
				height="11"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				className="assistant-msg-model-icon"
				aria-hidden="true"
			>
				<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z" />
			</svg>
			{providerName && (
				<>
					<span className="assistant-msg-model-provider">{providerName}</span>
					<span className="assistant-msg-model-sep">·</span>
				</>
			)}
			<span className="assistant-msg-model-name">{displayModel}</span>
		</span>
	);
}

/** The "thinking…" placeholder shown while a part streams in. */
function StreamingHint({ label }: { label?: string }) {
	const { t } = useI18n();
	const text = label ?? t("chat.waitingForModel");
	return (
		<span className="streaming-hint">
			<ThinkingIndicator style={{ width: "14px", height: "14px", color: "var(--text-primary)" }} />
			<span key={text} className="phase-label-enter">
				<ShimmerGlint text={text} style={{ fontSize: "14px" }} />
			</span>
			<ElapsedTimer running className="streaming-hint-timer" />
		</span>
	);
}

/** Render content blocks from a raw SDK streaming message (no tool-call parts — those go in ToolCallBatchCard). */
function renderStreamingContent(msg: Record<string, unknown>): React.ReactNode {
	const content = msg.content;
	if (!Array.isArray(content)) {
		const text = typeof content === "string" ? content : "";
		return text ? <ChatMarkdown text={text} /> : <StreamingHint />;
	}
	
	const hasVisibleText = content.some(chunk => chunk.type === "text" && typeof chunk.text === "string" && chunk.text.trim().length > 0);
	
	return (
		<>
			{content.length === 0 && <StreamingHint />}
			{content.map((chunk: Record<string, unknown>, i: number) => {
				if (chunk.type === "text" && typeof chunk.text === "string") {
					if (chunk.text.length === 0) {
						return <StreamingHint key={i} label="waiting for model…" />;
					}
					return <ChatMarkdown key={i} text={chunk.text} />;
				}
				if (
					(chunk.type === "thinking" || chunk.type === "reasoning") &&
					typeof chunk.thinking === "string"
				) {
					return <ThinkingBlock key={i} text={chunk.thinking} isStreaming />;
				}
				return null;
			})}
			{!hasVisibleText && content.length > 0 && !content.some(c => c.type === "thinking" || c.type === "reasoning" || (c.type === "text" && (c.text as string).length === 0)) && (
				<StreamingHint />
			)}
		</>
	);
}

/* ── Main ChatView ── */

const MAX_TOOL_BATCH_TOOLS = 100;

const WALLPAPER_STORAGE_KEY = "pi-kot/welcome-wallpaper";
const WALLPAPER_OPTIONS: { id: WallpaperPattern; label: string }[] = [
	{ id: "dither", label: "Dither" },
	{ id: "ascii", label: "ASCII" },
	{ id: "halftone", label: "Halftone" },
	{ id: "strands", label: "Strands" },
	{ id: "grain", label: "Grain" },
	{ id: "none", label: "Off" },
];

const STARTER_PROMPTS: { label: string; prompt: string }[] = [
	{ label: "Explain this repo", prompt: "Give me a concise architectural overview of this repository." },
	{ label: "Review git diff", prompt: "Review my current uncommitted git changes and flag any risks or bugs." },
	{ label: "Find likely bugs", prompt: "Scan the main source files for subtle bugs or edge cases." },
	{ label: "Plan a feature", prompt: "Help me design a plan before editing any code for: " },
];

function loadWallpaperPattern(): WallpaperPattern {
	try {
		const raw = localStorage.getItem(WALLPAPER_STORAGE_KEY);
		if (WALLPAPER_OPTIONS.some((o) => o.id === raw)) {
			return raw as WallpaperPattern;
		}
	} catch {}
	return "halftone";
}

export function ChatView({ sessionId, modelName, providerName }: Props) {
	const [wallpaper, setWallpaper] = useState<WallpaperPattern>(loadWallpaperPattern);
	const handleSelectWallpaper = useCallback((next: WallpaperPattern) => {
		setWallpaper(next);
		try {
			localStorage.setItem(WALLPAPER_STORAGE_KEY, next);
		} catch {}
	}, []);
	const { t } = useI18n();
	const messages = useSessionStore((s) => s.messages);
	const streamingMessage = useSessionStore((s) => s.streamingMessage);
	const isStreaming = useSessionStore((s) => s.isStreaming);
	const activeCompaction = useSessionStore((s) => s.activeCompaction);
	const rawMessages = useSessionStore((s) => s.messages);
	const queued = useSessionStore((s) => s.queuedBySession[sessionId]);
	const error = useSessionStore((s) => s.error);
	const clearError = useSessionStore((s) => s.clearError);
	const sendPrompt = useSessionStore((s) => s.sendPrompt);
	const { rewind: rewindAvailable } = useExtensions();

	const stickyUserHeader = usePreferencesStore((s) => s.stickyUserHeader);
	const chatFlyToTop = usePreferencesStore((s) => s.flyToTop);
	const showTokenUsage = usePreferencesStore((s) => s.showTokenUsage);
	const groupedToolDisplay = usePreferencesStore((s) => s.groupedToolDisplay);
	const showTurnFiles = usePreferencesStore((s) => s.showTurnFiles);

	// Build tool-result lookup at render time from messages (SDK has separate toolResult messages)
	const buildToolResultMap = (
		msgs: unknown[],
	): Map<string, Record<string, unknown>> => {
		const map = new Map<string, Record<string, unknown>>();
		for (const m of msgs) {
			const msg = m as Record<string, unknown>;
			if (msg.role === "toolResult" && typeof msg.toolCallId === "string") {
				map.set(msg.toolCallId, msg);
			}
		}
		return map;
	};

	function extractArtifactSmartTitle(type: string, content: string, hint?: string): string {
		if (hint && hint.trim().length > 0) {
			const cleanHint = hint.trim().replace(/^["']|["']$/g, "");
			if (cleanHint) return cleanHint;
		}
		const trimmed = content.trim();
		if (type === "html") {
			const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(trimmed);
			if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
			const h1Match = /<h1[^>]*>([^<]+)<\/h1>/i.exec(trimmed);
			if (h1Match?.[1]?.trim()) return h1Match[1].trim();
			return "HTML Preview";
		}
		if (type === "svg") {
			const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(trimmed);
			if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
			const ariaMatch = /aria-label=["']([^"']+)["']/i.exec(trimmed);
			if (ariaMatch?.[1]?.trim()) return ariaMatch[1].trim();
			return "SVG Graphic";
		}
		if (type === "markdown") {
			const hMatch = /^#+\s+(.+)$/m.exec(trimmed);
			if (hMatch?.[1]?.trim()) return hMatch[1].trim();
			return "Markdown Doc";
		}
		if (type === "json") {
			try {
				const parsed = JSON.parse(trimmed);
				if (parsed && typeof parsed === "object") {
					if (typeof parsed.title === "string" && parsed.title) return parsed.title;
					if (typeof parsed.name === "string" && parsed.name) return parsed.name;
				}
			} catch {
				// ignore
			}
			return "JSON Data";
		}
		if (type === "image") {
			return "Image";
		}
		return "Text Document";
	}

	// Push artifacts to the Artifacts Panel
	const pushArtifact = useLayoutStore((s) => s.pushArtifact);
	const openFileViewer = useLayoutStore((s) => s.openFileViewer);
	const seenArtifactIds = useRef(new Set<string>());

	// Clear seen artifacts on session switch
	useEffect(() => {
		seenArtifactIds.current.clear();
	}, [sessionId]);

	useEffect(() => {
		// Scan finalized messages only — decoupled from streamingMessage to maintain
		// 60fps streaming and eliminate redundant multi-turn regex scans on every token.
		const resultMap = buildToolResultMap(messages);
		for (const msg of messages) {
			const m = msg as Record<string, unknown>;
			const contents = m.content;
			if (!Array.isArray(contents)) continue;

			for (const chunk of contents) {
				const c = chunk as Record<string, unknown>;
				// ── Tool outputs ──
				if (c.type === "toolCall") {
					const toolCallId = typeof c.id === "string" ? c.id : "";
					if (!toolCallId || seenArtifactIds.current.has(toolCallId)) continue;

					// Find the paired result for output
					const result = resultMap.get(toolCallId);
					if (!result) continue; // Wait until tool result is finalized

					seenArtifactIds.current.add(toolCallId);
					const outputText = extractContentText(result.content);
					const trimmed = outputText.trim();

					let artType: string | undefined;

					if (
						/^\s*<!doctype\s+html/i.test(trimmed) ||
						/^\s*<html/i.test(trimmed)
					) {
						artType = "html";
					} else if (/^\s*<svg/i.test(trimmed) && trimmed.includes("</svg>")) {
						artType = "svg";
					} else if (/^data:image\//.test(trimmed)) {
						artType = "image";
					} else if (/^\s*[[{]/.test(trimmed)) {
						try {
							JSON.parse(trimmed);
							artType = "json";
						} catch {
							// Not JSON — leave artType as-is and render as text.
						}
					}

					if (artType) {
						const smartTitle = typeof c.name === "string" && c.name !== "Tool Output"
							? `${c.name}: ${extractArtifactSmartTitle(artType, trimmed)}`
							: extractArtifactSmartTitle(artType, trimmed);
						pushArtifact({
							id: toolCallId,
							title: smartTitle,
							type: artType as any,
							content: outputText,
							sessionId,
						});
					}
				}
				// ── Assistant text — extract fenced code blocks ──
				if (c.type === "text" && typeof c.text === "string") {
					const fenceRe =
						/```(svg|html|json|markdown|md|text|plain|txt|image)\s*([^\n]*)\n([\s\S]*?)```/gi;
					let match: RegExpExecArray | null;
					while ((match = fenceRe.exec(c.text)) !== null) {
						const rawLang = match[1].toLowerCase();
						const fenceHint = match[2].trim();
						const content = match[3].trim();
						// Use message id + text position as stable artifact key
						const artifactId = `${(m.id as string) ?? ""}-text-${match.index}`;
						if (seenArtifactIds.current.has(artifactId)) continue;
						seenArtifactIds.current.add(artifactId);

						let type: "html" | "svg" | "json" | "markdown" | "text" | "image";
						switch (rawLang) {
							case "svg":
								type = "svg";
								break;
							case "html":
								type = "html";
								break;
							case "json":
								type = "json";
								break;
							case "markdown":
							case "md":
								type = "markdown";
								break;
							case "image":
								type = "image";
								break;
							default:
								type = "text";
						}
						const title = extractArtifactSmartTitle(type, content, fenceHint);
						pushArtifact({ id: artifactId, title, type, content, sessionId });
					}
				}
			}
		}
	}, [messages, pushArtifact, sessionId]);

	const scrollRef = useRef<HTMLDivElement>(null);

	const promptNavItems = useMemo<PromptNavItem[]>(() => {
		const items: PromptNavItem[] = [];
		let idxCounter = 0;
		for (let i = 0; i < rawMessages.length; i++) {
			const msg = rawMessages[i] as Record<string, unknown>;
			const role = msg.role;
			if (role === "user" || role === "user-with-attachments") {
				const key = typeof msg.id === "string" ? msg.id : `turn-${idxCounter}`;
				items.push({
					key,
					index: idxCounter,
					preview: extractContentText(msg.content),
				});
				idxCounter++;
			}
		}
		return items;
	}, [rawMessages]);
	const isFollowingBottomRef = useRef(true);
	const lastScrollTopRef = useRef(0);
	const prevStreamingRef = useRef<Record<string, unknown> | undefined>(
		undefined,
	);

	// ── ChatGPT-style "fly to top": when you send, the newest turn anchors
	// near the top of the viewport via a dynamic bottom spacer that shrinks as
	// the reply streams in, then hands off to normal bottom auto-scroll once
	// the reply fills the screen. ──
	const lastUserTurnElRef = useRef<HTMLDivElement | null>(null);
	const flyAnchorRef = useRef(false);
	const [flyAnchor, setFlyAnchor] = useState(false);
	const flySpacerRef = useRef(0);
	const [flySpacer, setFlySpacer] = useState(0);
	const flyPendingScrollRef = useRef(false);
	const flyInitialScrollDoneRef = useRef(false);
	const prevMsgLenRef = useRef(0);
	const sessionReadyRef = useRef(false);
	const prevSessionIdRef = useRef<string | undefined>(sessionId);

	useScrollShadow(scrollRef, {
		enabled: rawMessages.length > 0 || isStreaming,
		top: !stickyUserHeader && !(chatFlyToTop && flyAnchor),
		bottom: true,
	});

	const NEAR_BOTTOM_PX = 24;

	// onScroll: releases auto-follow when user scrolls up past the
	// bottom zone, and re-engages when they scroll back down into it.
	// The ResizeObserver corrects scrollTop before the scroll event
	// fires, so content growth never falsely reads as "scrolled up".
	const onScroll = (): void => {
		const el = scrollRef.current;
		if (el === null) return;
		const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
		const scrolledUp = el.scrollTop < lastScrollTopRef.current - 1;
		const nearBottom = distance <= NEAR_BOTTOM_PX;
		if (scrolledUp && !nearBottom) {
			isFollowingBottomRef.current = false;
		} else if (!scrolledUp && nearBottom) {
			isFollowingBottomRef.current = true;
		}
		lastScrollTopRef.current = el.scrollTop;
	};

	// Smooth-scroll the newest user turn flush to the top of the viewport
	// — the "fly to top" moment when you hit send. Aligns with the sticky
	// header behavior (position: sticky; top: 0).
	const scrollUserMsgToTop = useCallback(() => {
		const el = scrollRef.current;
		const userEl = lastUserTurnElRef.current;
		if (el === null || userEl === null) return;
		const absTop =
			userEl.getBoundingClientRect().top -
			el.getBoundingClientRect().top +
			el.scrollTop;
		const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
		el.scrollTo({
			top: Math.min(Math.max(0, absTop), maxScrollTop),
			behavior: "smooth",
		});
	}, []);

	// ResizeObserver: fires after layout and before paint on EVERY content
	// size change — streaming text growth, tool results expanding, code
	// highlighting landing, etc. This makes auto-follow truly sticky.
	// Unlike useLayoutEffect (which only fires when the deps change), this
	// catches layout changes from any source, even inside memo'd children.
	useEffect(() => {
		const el = scrollRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;

		const streamingJustEnded =
			prevStreamingRef.current !== undefined && streamingMessage === undefined;
		prevStreamingRef.current = streamingMessage;

		// When streaming just ended, skip the first ResizeObserver callback
		// (the finalized messages replace streaming content at same height).
		let settled = false;
		let active = true;
		const ro = new ResizeObserver(() => {
			if (!active) return; // stale callback after cleanup
			if (streamingJustEnded && !settled) {
				settled = true;
				return;
			}
			if (
				isFollowingBottomRef.current &&
				!(flyAnchorRef.current && flySpacerRef.current > 0)
			) {
				el.scrollTop = el.scrollHeight;
				lastScrollTopRef.current = el.scrollTop;
			}
		});
		ro.observe(el);
		const inner = el.firstElementChild;
		if (inner instanceof Element) ro.observe(inner);

		return () => {
			active = false;
			ro.disconnect();
		};
	}, [rawMessages, streamingMessage]);

	// On session change (project switch, initial load), pin to bottom.
	useEffect(() => {
		if (rawMessages.length === 0 && streamingMessage === undefined) return;
		isFollowingBottomRef.current = true;
	}, [sessionId]);

	// ── Fly-to-top state machine ──

	// Single layout effect handles session reset + hydration guard + new-turn
	// arming in strict order, preventing cross-session races before paint.
	useLayoutEffect(() => {
		if (prevSessionIdRef.current !== sessionId) {
			prevSessionIdRef.current = sessionId;
			sessionReadyRef.current = false;
			prevMsgLenRef.current = 0;
			lastUserTurnElRef.current = null;
			flyAnchorRef.current = false;
			setFlyAnchor(false);
			flySpacerRef.current = 0;
			setFlySpacer(0);
			flyPendingScrollRef.current = false;
			flyInitialScrollDoneRef.current = false;
		}

		const prevLen = prevMsgLenRef.current;
		prevMsgLenRef.current = rawMessages.length;

		// Session hydration guard: if the session just mounted or switched,
		// mark it ready. If it arrived with existing history (messages > 0),
		// record length and skip fly-to-top. If empty (0 messages), it is now
		// primed and ready so message #1 will anchor and fly!
		if (!sessionReadyRef.current) {
			sessionReadyRef.current = true;
			if (rawMessages.length > 0) return;
		}

		// Also guard against asynchronous multi-message history hydration
		if (rawMessages.length - prevLen > 1) return;

		if (!chatFlyToTop) return;
		if (rawMessages.length <= prevLen) return;
		const last = rawMessages[rawMessages.length - 1] as
			| Record<string, unknown>
			| undefined;
		const role = last?.role;
		if (role === "user" || role === "user-with-attachments") {
			flyAnchorRef.current = true;
			isFollowingBottomRef.current = false; // the anchor owns the scroll now
			flyPendingScrollRef.current = true;
			flyInitialScrollDoneRef.current = false;
			setFlyAnchor(true);
		}
	}, [sessionId, rawMessages, chatFlyToTop]);

	// The anchor spacer: while the reply is shorter than the viewport, a
	// bottom spacer keeps the newest turn near the top; as the reply grows the
	// spacer shrinks; at zero the reply fills the screen and normal
	// bottom-follow resumes for the rest of the stream.
	// Once the initial fly-to-top scroll fires, subsequent collapses or window
	// resizes will adjust the spacer silently without yanking scroll back up.
	useLayoutEffect(() => {
		if (!chatFlyToTop || !flyAnchor) {
			if (flySpacerRef.current !== 0) {
				flySpacerRef.current = 0;
				setFlySpacer(0);
			}
			return;
		}

		const container = scrollRef.current;
		const userEl = lastUserTurnElRef.current;
		if (container === null || userEl === null) return;

		let active = true;
		const update = () => {
			if (!active) return;
			// Needed spacer is viewport height minus the turn's current height.
			// This guarantees (turnHeight + spacer) >= container.clientHeight at all times,
			// so the turn can sit flush at the top with zero scroll clamping.
			const turnHeight = userEl.offsetHeight;
			const next = Math.max(0, Math.ceil(container.clientHeight - turnHeight));

			if (next !== flySpacerRef.current) {
				const needsInitialScroll =
					flySpacerRef.current === 0 &&
					next > 0 &&
					!flyInitialScrollDoneRef.current;
				flySpacerRef.current = next;
				if (needsInitialScroll) flyPendingScrollRef.current = true;
				if (next === 0) {
					// Turn filled the screen — tail-follow takes over.
					isFollowingBottomRef.current = true;
					if (!isStreaming) {
						flyAnchorRef.current = false;
						setFlyAnchor(false);
					}
				}
				setFlySpacer(next);
			}
		};

		update();
		const ro = new ResizeObserver(update);
		ro.observe(container);
		ro.observe(userEl);
		return () => {
			active = false;
			ro.disconnect();
		};
	}, [chatFlyToTop, flyAnchor, isStreaming, rawMessages.length]);

	useLayoutEffect(() => {
		if (flyPendingScrollRef.current && flySpacer > 0) {
			flyPendingScrollRef.current = false;
			flyInitialScrollDoneRef.current = true;
			scrollUserMsgToTop();
		}
	}, [flySpacer, scrollUserMsgToTop]);

	// Derive active tool name from the streaming message's tool call content blocks
	// paired with pendingToolCalls from state.
	const activeToolName = useMemo(() => {
		if (!streamingMessage) return undefined;
		const content = (streamingMessage as Record<string, unknown>).content;
		if (!Array.isArray(content)) return undefined;
		// Any toolCall in the streaming message that has no result yet = running
		const toolCall = content.find(
			(c: Record<string, unknown>) => c.type === "toolCall",
		);
		return toolCall ? String(toolCall.name ?? "tool") : undefined;
	}, [streamingMessage]);

	// Render loop: iterate messages by flat index so
	// Build tool-result map at render time for pairing tool calls with results
	const toolResults = useMemo(() => {
		const map = new Map<string, Record<string, unknown>>();
		for (const m of messages) {
			const msg = m as Record<string, unknown>;
			if (msg.role === "toolResult" && typeof msg.toolCallId === "string") {
				map.set(msg.toolCallId, msg);
			}
		}
		return map;
	}, [messages]);

	// Per-turn cache for buildGroupedTurn results.
	// Key = stable join of assistant message IDs in the turn + turn-local result count.
	// When the streaming turn finishes (all results arrive) it becomes a past
	// turn and is served from cache on subsequent SSE events.
	// The cache is intentionally unbounded per session (turns don't grow without
	// bound in a single conversation, and we want the full history to stay fast).
	const groupedTurnCache = useRef(new Map<string, GroupedTurn>());
	// Clear cache on session switch — guards against ChatView being reused
	// across sessions without unmounting (different sessionId, same instance).
	useEffect(() => {
		groupedTurnCache.current.clear();
	}, [sessionId]);

	const renderedRows = useMemo(() => {
		const out: React.ReactNode[] = [];

		// Extract images from raw SDK message content
		const userImagesFromMsg = (
			msg: Record<string, unknown>,
		): { mimeType: string; data: string; __blobUrl?: boolean }[] =>
			extractImages(msg.content);

		// Combine text from raw SDK message content
		const combineTextFromMsg = (msg: Record<string, unknown>): string =>
			extractContentText(msg.content);

		// Render a list of assistant messages by their SDK content blocks.
		// - text blocks   → ChatMarkdown (accumulated in prose, then flushed)
		// - thinking      → ThinkingBlock (trailing thinking bundled INTO tool batch)
		// - toolCall      → ToolCallBatchCard (paired with toolResults map)
		const renderAssistantParts = (
			msgs: Record<string, unknown>[],
		): React.ReactNode[] => {
			const elements: React.ReactNode[] = [];
			const toolEntries: ToolBatchEntry[] = [];
			let contentSerial = 0;

			const flushToolBatch = (key: string) => {
				if (toolEntries.length === 0) return;

				// Separate the currently-running tool from completed ones
				const completed = toolEntries.filter(
					(e) => e.kind !== "tool" || e.result !== undefined,
				);
				const running = toolEntries.find(
					(e) => e.kind === "tool" && e.result === undefined,
				);
				toolEntries.length = 0;

				// Render completed tools in the collapsed batch.
				// Key is derived from the *first* tool call ID in the batch so the
				// ToolCallBatchCard component instance stays alive (no unmount/remount)
				// as more tools complete and join the group. Using a positional key like
				// `batch-${key}` caused React to remount the card every time the batch
				// grew or the contentSerial changed, producing a visible flash.
				if (completed.length > 0) {
					const firstToolId = completed.find((e) => e.kind === "tool")?.block
						?.id as string | undefined;
					const stableKey = firstToolId
						? `batch-id-${firstToolId}`
						: `batch-${key}`;
					elements.push(
						<div key={stableKey} className="message-row assistant">
							<div className="message-bubble assistant">
								<ToolCallBatchCard entries={completed as any} />
							</div>
						</div>,
					);
				}

				// Render the running tool as a standalone expanded entry below the batch
				// Use a stable key so RunningToolCard persists across tool transitions
				// and can play its exit animation before unmounting.
				elements.push(
					<div key="running-standalone-slot" className="message-row assistant">
						<div className="message-bubble assistant">
							<RunningToolCard running={running} />
						</div>
					</div>,
				);
			};

			const flushProse = (
				msgId: string,
				parts: { type: string; text?: string }[],
			) => {
				if (parts.length === 0) return;
				flushToolBatch(`pretool-${msgId}-${contentSerial}`);
				const serial = contentSerial++;
				elements.push(
					<div
						key={`prose-${msgId}-${serial}`}
						className="message-row assistant"
					>
						<div className="message-bubble assistant">
							<div className="assistant-blocks">
								{parts.map((p, i) =>
									p.type === "text" ? (
										<ChatMarkdown key={i} text={p.text ?? ""} />
									) : (
										<ThinkingBlock key={i} text={p.text ?? ""} />
									),
								)}
							</div>
						</div>
					</div>,
				);
			};

			// Extract trailing thinking blocks from prose. Bundled INTO tool batch.
			const extractTrailingThinking = (
				prose: { type: string; text?: string }[],
			): ToolBatchEntry[] => {
				const result: ToolBatchEntry[] = [];
				while (prose.length > 0) {
					const last = prose[prose.length - 1]!;
					if (last.type !== "thinking") break;
					prose.pop();
					result.unshift({
						kind: "thinking",
						block: { type: "thinking", thinking: last.text } as Record<
							string,
							unknown
						>,
					});
				}
				return result;
			};

			for (const m of msgs) {
				// Handle non-assistant message types at the message level
				const role = m.role as string | undefined;
				if (role === "bashExecution") {
					elements.push(
						<BashExecBubble
							key={`bash-${String(m.timestamp ?? m.command ?? "")}`}
							msg={m as unknown as BashExecMessage}
							sessionId={sessionId}
						/>,
					);
					continue;
				}
				if (role === "branchSummary") {
					const summary = (m.summary as string) ?? "";
					const fromId = m.fromId as string | undefined;
					elements.push(
						<div
							key={`branch-${String(m.id ?? "")}`}
							className="message-row assistant"
						>
							<div className="message-bubble assistant">
								<div className="branch-summary-block">
									<div className="branch-summary-label">{t("chat.branchSummary")}</div>
									<ChatMarkdown text={summary} />
									{fromId && (
										<div className="branch-summary-from" title={fromId}>
											from {fromId.slice(0, 8)}...
										</div>
									)}
								</div>
							</div>
						</div>,
					);
					continue;
				}
				if (role === "custom") {
					if (m.display === false) {
						continue;
					}
					elements.push(
						<div
							key={`custom-msg-${String(m.id ?? "")}`}
							className="message-row assistant"
						>
							<div className="message-bubble assistant custom-message-bubble">
								<CustomMessageCard message={m as unknown as { role: string; [key: string]: unknown }} />
							</div>
						</div>,
					);
					continue;
				}

				// Assistant messages — render content[] blocks
				const content = m.content;
				if (!Array.isArray(content)) {
					const text = typeof content === "string" ? content : "";
					if (text)
						flushProse((m.id as string) ?? "", [{ type: "text", text }]);
					continue;
				}

				const prose: { type: string; text?: string }[] = [];

				for (const chunk of content) {
					const c = chunk as Record<string, unknown>;
					const blockType = c.type as string | undefined;

					if (blockType === "toolCall") {
						const trailing = extractTrailingThinking(prose);
						flushProse((m.id as string) ?? "", prose);
						prose.length = 0;

						const toolName = String(c.name ?? "tool");
						const toolCallId = String(c.id ?? "");
						const args = (c.arguments ?? {}) as Record<string, unknown>;
						const result = toolCallId ? toolResults.get(toolCallId) : undefined;

						// Build compat ToolCallPart for custom renderers
						const toolCallPart: ToolCallPart = {
							type: "tool-call",
							toolName,
							toolCallId,
							args,
							state: result
								? result.isError === true
									? "error"
									: "success"
								: "running",
							output: result ? extractContentText(result.content) : undefined,
							errorText:
								result && result.isError === true
									? extractContentText(result.content) || "Tool returned error"
									: undefined,
							details: result?.details,
						};

						const CustomRenderer = toolRegistry.get(toolName, toolCallPart);

						if (CustomRenderer) {
							flushToolBatch(
								`precustom-${(m.id as string) ?? ""}-${toolCallId}`,
							);
							elements.push(
								<div
									key={`custom-${(m.id as string) ?? ""}-${toolCallId}`}
									className="message-row assistant"
								>
									<div className="message-bubble assistant">
										<CustomRenderer
											part={toolCallPart}
											messageId={(m.id as string) ?? ""}
										/>
									</div>
								</div>,
							);
							continue;
						}

						toolEntries.push(...trailing);
						toolEntries.push({
							kind: "tool",
							block: {
								name: toolName,
								arguments: args,
								id: toolCallId,
							} as Record<string, unknown>,
							result: result ?? undefined,
						} as ToolBatchEntry);
					} else if (
						blockType === "text" &&
						typeof c.text === "string" &&
						c.text.trim() !== ""
					) {
						prose.push({ type: "text", text: c.text as string });
					} else if (
						(blockType === "thinking" || blockType === "reasoning") &&
						typeof c.thinking === "string" &&
						c.thinking.trim() !== ""
					) {
						prose.push({ type: "thinking", text: c.thinking as string });
					}
				}

				// Flush remaining prose at message boundary (flushes tools first)
				flushProse(String(m.id ?? ""), prose);
				// Tools are NOT flushed here — they accumulate across messages
			}

			// Flush remaining tools at end of turn
			flushToolBatch(`toolbatch-end`);
			return elements;
		};

		// ── Grouped (openkot-style) assistant turn rendering ──
		// Groups all tool calls of the turn into one "Trail" card and collapses
		// the in-between agent text into expandable justification previews.
		const getToolResult = (id: string): PairableMessage | undefined =>
			toolResults.get(id) as PairableMessage | undefined;
		const isCustomTool = (name: string): boolean =>
			toolRegistry.get(name) !== undefined;

		const renderSpecialMessage = (
			m: Record<string, unknown>,
			key: string,
		): React.ReactNode | null => {
			const role = m.role as string | undefined;
			if (role === "bashExecution") {
				return (
					<BashExecBubble
						key={key}
						msg={m as unknown as BashExecMessage}
						sessionId={sessionId}
					/>
				);
			}
			if (role === "branchSummary") {
				const summary = (m.summary as string) ?? "";
				const fromId = m.fromId as string | undefined;
				return (
					<div key={key} className="message-row assistant">
						<div className="message-bubble assistant">
							<div className="branch-summary-block">
								<div className="branch-summary-label">{t("chat.branchSummary")}</div>
								<ChatMarkdown text={summary} />
								{fromId && (
									<div className="branch-summary-from" title={fromId}>
										from {fromId.slice(0, 8)}...
									</div>
								)}
							</div>
						</div>
					</div>
				);
			}
			if (role === "custom") {
				if (m.display === false) {
					return null;
				}
				return (
					<div key={key} className="message-row assistant">
						<div className="message-bubble assistant custom-message-bubble">
							<CustomMessageCard message={m as unknown as { role: string; [key: string]: unknown }} />
						</div>
					</div>
				);
			}
			return null;
		};

		const parseTimestampMs = (ts: unknown): number | undefined => {
			if (typeof ts === "number" && Number.isFinite(ts)) return ts;
			if (typeof ts === "string") {
				const parsed = Date.parse(ts);
				return Number.isFinite(parsed) ? parsed : undefined;
			}
			return undefined;
		};

		const renderGroupedTurn = (
			turn: GroupedTurn,
			turnKey: string,
			isLive: boolean,
			timing?: { startedAt?: number; durationMs?: number },
		): React.ReactNode[] => {
			const elements: React.ReactNode[] = [];
			// Only the newest (live) turn's trail may show the streaming "full"
			// view. Older turns must NEVER re-open when a new message starts
			// streaming — that expansion sits ABOVE the fly-to-top anchor and
			// shoves the whole layout down after the one-shot fly consumed its
			// pending scroll, stranding the viewport mid-document on the trails.
			const trailIsStreaming = isLive && isStreaming;

			const buildToolCallPart = (
				ct: GroupedTurn["customTools"][number],
			): ToolCallPart => ({
				type: "tool-call",
				toolName: ct.name,
				toolCallId: ct.id,
				args: ct.args,
				state: ct.result
					? ct.result.isError === true
						? "error"
						: "success"
					: "running",
				output: ct.result ? extractContentText(ct.result.content) : undefined,
				errorText:
					ct.result && ct.result.isError === true
						? extractContentText(ct.result.content) || "Tool returned error"
						: undefined,
				details: ct.result?.details,
			});

			const renderInlineTrailCard = (
				ct: GroupedTurn["customTools"][number],
			): React.ReactNode => {
				const CustomRenderer = toolRegistry.get(ct.name);
				if (!CustomRenderer) return null;
				return (
					<CustomRenderer
						part={buildToolCallPart(ct)}
						messageId={ct.msgId ?? turnKey}
						inTrail
					/>
				);
			};

			const pushSegment = (
				seg: GroupedTurn["segments"][number],
				idx: number,
			) => {
				if (seg.entries.length === 0) return;
				const stableKey = seg.firstToolId
					? `trail-${turnKey}-${seg.firstToolId}`
					: `trail-${turnKey}-${idx}`;
				elements.push(
					<div key={stableKey} className="message-row assistant">
						<div className="message-bubble assistant">
							<ToolGroupCard
								entries={seg.entries}
								isStreaming={trailIsStreaming}
								startedAt={idx === 0 ? timing?.startedAt : undefined}
								durationMs={idx === 0 ? timing?.durationMs : undefined}
								renderInlineCard={renderInlineTrailCard}
							/>
						</div>
					</div>,
				);
			};

			const renderCustomTool = (
				ct: GroupedTurn["customTools"][number],
			) => {
				const part = buildToolCallPart(ct);
				const CustomRenderer = toolRegistry.get(ct.name, part);
				if (CustomRenderer) {
					elements.push(
						<div
							key={`custom-${turnKey}-${ct.id}`}
							className="message-row assistant"
						>
							<div className="message-bubble assistant">
								<CustomRenderer part={part} messageId={ct.msgId ?? turnKey} />
							</div>
						</div>,
					);
				} else {
					pushSegment(
						{
							entries: [
								{
									kind: "tool",
									block: { name: ct.name, arguments: ct.args, id: ct.id },
									result: ct.result,
								},
							],
							firstToolId: ct.id,
						},
						elements.length,
					);
				}
			};

			if (turn.items && turn.items.length > 0) {
				let segIdx = 0;
				for (const item of turn.items) {
					if (item.kind === "segment") {
						pushSegment(item.segment, segIdx++);
					} else if (item.kind === "customTool") {
						renderCustomTool(item.customTool);
					} else if (item.kind === "special") {
						const el = renderSpecialMessage(
							item.message,
							`special-${turnKey}-${elements.length}`,
						);
						if (el) elements.push(el);
					}
				}
			} else {
				turn.segments.forEach((seg, i) => pushSegment(seg, i));
				for (const ct of turn.customTools) {
					renderCustomTool(ct);
				}
				for (const m of turn.specials) {
					const el = renderSpecialMessage(
						m,
						`special-${turnKey}-${elements.length}`,
					);
					if (el) elements.push(el);
				}
			}

			// Pin pending action-required tools (e.g. awaiting plan review) right
			// below the unbroken Trail so users can act without expanding it.
			for (const ct of turn.pinnedTools ?? []) {
				if (ct.result !== undefined) continue;
				const CustomRenderer = toolRegistry.get(ct.name);
				if (!CustomRenderer) continue;
				elements.push(
					<div
						key={`pinned-${turnKey}-${ct.id}`}
						className="message-row assistant"
					>
						<div className="message-bubble assistant">
							<CustomRenderer
								part={buildToolCallPart(ct)}
								messageId={ct.msgId ?? turnKey}
							/>
						</div>
					</div>,
				);
			}

			// Final answer text after the last tool call
			let serial = 0;
			for (const fp of turn.finalParts) {
				if (fp.type === "text") {
					elements.push(
						<div
							key={`final-${turnKey}-${serial++}`}
							className="message-row assistant"
						>
							<div className="message-bubble assistant">
								<div className="assistant-blocks">
									<ChatMarkdown text={fp.text} />
								</div>
							</div>
						</div>,
					);
				} else {
					elements.push(
						<ThinkingBlock
							key={`final-${turnKey}-${serial++}`}
							text={fp.text}
						/>,
					);
				}
			}

			return elements;
		};

		// Turn-grouped rendering ──
		let turnIdx = 0;
		let currentUser: Record<string, unknown> | undefined;
		let currentAssistants: Record<string, unknown>[] = [];
		let currentTurnStart = -1;
		let currentOrphans: Record<string, unknown>[] = [];
		let currentOrphanStart = -1;

		// Index of the newest user message — the fly-to-top anchor attaches to
		// its turn's first element (the sticky wrapper or the user row).
		let lastUserMsgIdx = -1;
		for (let i = rawMessages.length - 1; i >= 0; i--) {
			const r = (rawMessages[i] as Record<string, unknown>).role;
			if (r === "user" || r === "user-with-attachments") {
				lastUserMsgIdx = i;
				break;
			}
		}
		const attachLastTurnRef = (el: HTMLDivElement | null) => {
			if (el !== null) lastUserTurnElRef.current = el;
		};

		const flushTurn = (): void => {
			if (currentUser === undefined) return;
			const turnEndIdx = msgIdx;
			const isLastTurn =
				lastUserMsgIdx >= 0 && currentTurnStart === lastUserMsgIdx;
			const turnSummaries = extractTurnFileSummaries(currentAssistants, (id) =>
				id === undefined ? undefined : getToolResult(id),
			);
			const turnFiles = turnSummaries.map((s) => s.path);
			const turnKey =
				typeof currentUser.id === "string" ? currentUser.id : `turn-${turnIdx}`;
			turnIdx++;
			const text = extractContentText(currentUser.content);

			// Grouped mode: interstitial text between tool calls is collapsed into
			// the trail; the copy footer uses only the final answer text.
			let combinedAssistantText: string;
			let assistantElements: React.ReactNode[];
			if (groupedToolDisplay) {
				// Build a stable cache key from the assistant message IDs in this
				// turn. For the live streaming turn the last message is the
				// streamingMessage (no stable id) so its key changes every SSE delta
				// and always misses — which is correct, we always want to recompute.
				// Past turns have stable ids and hit the cache, skipping the full
				// N×M content scan on every SSE event.
				// We count only the tool results belonging to THIS turn's tool calls
				// (not global toolResults.size) so a result arriving for turn B
				// doesn't invalidate the cache for unrelated turn A.
				const turnToolCallIds = new Set<string>();
				for (const m of currentAssistants) {
					const content = m.content;
					if (!Array.isArray(content)) continue;
					for (const chunk of content as Record<string, unknown>[]) {
						if (chunk.type === "toolCall" && typeof chunk.id === "string") {
							turnToolCallIds.add(chunk.id);
						}
					}
				}
				const turnResultCount = [...turnToolCallIds].filter(
					(id) => toolResults.has(id),
				).length;
				const cacheKey =
					currentAssistants.map((m) => String(m.id ?? "")).join(",") +
					`:tr${turnResultCount}`;
				let turn = groupedTurnCache.current.get(cacheKey);
				if (turn === undefined) {
					turn = buildGroupedTurn(
						currentAssistants,
						getToolResult,
						isCustomTool,
						{
							getToolPlacement: (name) => toolRegistry.getPlacement(name),
							isInlineEvent: isInlineLifecycleEvent,
						},
					);
					// Only cache completed turns (those whose last message has a
					// stable id). Streaming messages have no id yet.
					const lastId = String(
						currentAssistants[currentAssistants.length - 1]?.id ?? "",
					);
					if (lastId) groupedTurnCache.current.set(cacheKey, turn);
				}
				combinedAssistantText = turn.finalParts
					.filter((p) => p.type === "text")
					.map((p) => p.text)
					.join("\n\n");
				const startMs =
					parseTimestampMs(currentUser?.timestamp) ??
					parseTimestampMs(currentAssistants[0]?.timestamp);
				const lastAssistant = currentAssistants[currentAssistants.length - 1];
				let endMs = parseTimestampMs(lastAssistant?.timestamp);
				for (const id of turnToolCallIds) {
					const resTs = parseTimestampMs(toolResults.get(id)?.timestamp);
					if (resTs !== undefined && (endMs === undefined || resTs > endMs)) {
						endMs = resTs;
					}
				}
				const durationMs =
					startMs !== undefined && endMs !== undefined && endMs > startMs
						? endMs - startMs
						: undefined;
				assistantElements = renderGroupedTurn(turn, turnKey, isLastTurn, {
					startedAt: startMs,
					durationMs: isLastTurn && isStreaming ? undefined : durationMs,
				});
			} else {
				combinedAssistantText = currentAssistants
					.map((m) => extractContentText(m.content))
					.filter((t) => t.length > 0)
					.join("\n\n");
				assistantElements = renderAssistantParts(currentAssistants);
			}

			if (assistantElements.length === 0 && isLastTurn && isStreaming) {
				assistantElements.push(
					<div
						key={`streaming-${turnKey}`}
						className="message-row assistant streaming-row"
					>
						<div className="message-bubble assistant streaming-bubble">
							<StreamingHint />
						</div>
					</div>
				);
			}

			const isSteer =
				(currentUser.metadata as { steer?: boolean } | undefined)?.steer ===
				true;
			const isFollowUp =
				(currentUser.metadata as { followUp?: boolean } | undefined)
					?.followUp === true;
			const lastAssistant = currentAssistants[currentAssistants.length - 1];
			const isStickyTurn =
				(stickyUserHeader || (chatFlyToTop && isLastTurn && (isStreaming || flyAnchor))) &&
				text.length > 0;

			if (isStickyTurn) {
				out.push(
					<div
						key={`turn-${turnKey}`}
						data-prompt-anchor={turnKey}
						style={{ position: "relative" }}
						ref={isLastTurn ? attachLastTurnRef : undefined}
					>
						<div className="sticky-user-header">
							<UserMessageBubble
								text={text}
								isSteer={isSteer}
								isFollowUp={isFollowUp}
								images={extractImages(currentUser.content)}
								animated={isLastTurn && flyAnchor}
							/>
							{text.length > 0 && (
								<div className="assistant-msg-footer user">
									<CopyMsgButton getText={() => text} />
									{rewindAvailable && <RewindMsgButton sessionId={sessionId} />}
								</div>
							)}
						</div>
						{lastAssistant && (
							<div className="assistant-msg-model-header">
								<ModelBadge
									msg={lastAssistant as unknown as Record<string, unknown>}
									fallbackModel={modelName}
									fallbackProvider={providerName}
								/>
							</div>
						)}
						{assistantElements}
						{renderStopReasonNotice(
							lastAssistant as unknown as Record<string, unknown> | undefined,
							isStreaming && isLastTurn,
						)}
						{combinedAssistantText.length > 0 && (
							<div className="assistant-msg-footer">
								<CopyMsgButton getText={() => combinedAssistantText} />
								<ForkMsgButton
									sessionId={sessionId}
									entryId={
										typeof (lastAssistant as unknown as Record<string, unknown> | undefined)?.entryId === "string"
											? ((lastAssistant as unknown as Record<string, unknown>).entryId as string)
											: undefined
									}
								/>
								<SaveAsPngButton getText={() => combinedAssistantText} />
								{showTokenUsage && (
									<TokenUsageBadge
										msg={lastAssistant as unknown as Record<string, unknown>}
									/>
								)}
							</div>
						)}
						{turnFiles.length > 0 && showTurnFiles && (
							<TurnFileChips
								files={turnFiles}
								summaries={turnSummaries}
								sessionId={sessionId}
								startIndex={
									currentTurnStart >= 0 ? currentTurnStart : undefined
								}
								endIndex={turnEndIdx}
								onOpen={(path) =>
									openFileViewer(path, path.split(/[\\/]/).pop() ?? path)
								}
							/>
						)}
					</div>,
				);
			} else {
				// Non-sticky mode: wrap the entire turn so lastUserTurnElRef
				// measures user message + assistant reply together (fixes
				// image-only prompts keeping a full-viewport flySpacer).
				out.push(
					<div
						key={`turn-${turnKey}`}
						data-prompt-anchor={turnKey}
						ref={isLastTurn ? attachLastTurnRef : undefined}
					>
						<div
							className={`message-row user${isLastTurn && flyAnchor ? " msg-enter" : ""}`}
						>
							<div className="message-bubble user">
								{isSteer && <span className="steer-tag">{t("chat.steer")}</span>}
								{isFollowUp && <span className="steer-tag">{t("chat.followUp")}</span>}
								<UserImages images={extractImages(currentUser.content)} />
								{renderUserTextWithQuotes(text)}
							</div>
						</div>
						{text.length > 0 && (
							<div className="assistant-msg-footer user">
								<CopyMsgButton getText={() => text} />
								{rewindAvailable && <RewindMsgButton sessionId={sessionId} />}
							</div>
						)}
						{lastAssistant && (
							<div className="assistant-msg-model-header">
								<ModelBadge
									msg={lastAssistant as unknown as Record<string, unknown>}
									fallbackModel={modelName}
									fallbackProvider={providerName}
								/>
							</div>
						)}
						{currentAssistants.length > 0 && assistantElements}
						{renderStopReasonNotice(
							lastAssistant as unknown as Record<string, unknown> | undefined,
							isStreaming && isLastTurn,
						)}
						{combinedAssistantText.length > 0 && (
							<div className="assistant-msg-footer">
								<CopyMsgButton getText={() => combinedAssistantText} />
								<ForkMsgButton
									sessionId={sessionId}
									entryId={
										typeof (lastAssistant as unknown as Record<string, unknown> | undefined)?.entryId === "string"
											? ((lastAssistant as unknown as Record<string, unknown>).entryId as string)
											: undefined
									}
								/>
								<SaveAsPngButton getText={() => combinedAssistantText} />
								{showTokenUsage && (
									<TokenUsageBadge
										msg={lastAssistant as unknown as Record<string, unknown>}
									/>
								)}
							</div>
						)}
						{turnFiles.length > 0 && showTurnFiles && (
							<TurnFileChips
								files={turnFiles}
								summaries={turnSummaries}
								sessionId={sessionId}
								startIndex={currentTurnStart >= 0 ? currentTurnStart : undefined}
								endIndex={turnEndIdx}
								onOpen={(path) =>
									openFileViewer(path, path.split(/[\\/]/).pop() ?? path)
								}
							/>
						)}
					</div>,
				);
			}

			currentUser = undefined;
			currentAssistants = [];
		};

		const flushOrphans = (isLive: boolean) => {
			if (currentOrphans.length === 0) return;
			const key = `orphan-${currentOrphanStart >= 0 ? currentOrphanStart : turnIdx++}`;
			if (groupedToolDisplay) {
				const turn = buildGroupedTurn(
					currentOrphans,
					getToolResult,
					isCustomTool,
					{
						getToolPlacement: (name) => toolRegistry.getPlacement(name),
						isInlineEvent: isInlineLifecycleEvent,
					},
				);
				out.push(...renderGroupedTurn(turn, key, isLive));
			} else {
				out.push(...renderAssistantParts(currentOrphans));
			}
			currentOrphans = [];
			currentOrphanStart = -1;
		};

		// ── Iterate full-branch display messages (pre-compaction history stays inline) ──
		let msgIdx = 0;
		for (const msg of rawMessages as Record<string, unknown>[]) {
			const role = msg.role as string | undefined;
			const idx = msgIdx++;

			if (role === "compactionSummary") {
				continue;
			}

			if (role === "compactionMarker") {
				flushTurn();
				flushOrphans(false);
				const marker: CompactionEvent = {
					id: typeof msg.id === "string" ? msg.id : `marker-${idx}`,
					timestamp:
						typeof msg.timestamp === "string"
							? msg.timestamp
							: new Date().toISOString(),
					summary: typeof msg.summary === "string" ? msg.summary : "",
					tokensBefore:
						typeof msg.tokensBefore === "number" ? msg.tokensBefore : 0,
					estimatedTokensAfter:
						typeof msg.estimatedTokensAfter === "number"
							? msg.estimatedTokensAfter
							: undefined,
					insertBeforeIndex: idx,
					archivedMessages: [],
				};
				out.push(
					<CompactionCard key={`compaction-${marker.id}`} event={marker} />,
				);
				continue;
			}

			if (role === "user" || role === "user-with-attachments") {
				flushTurn();
				flushOrphans(false);
				currentUser = msg;
				currentTurnStart = idx;
			} else if (role === "bashExecution") {
				// User-initiated bash commands (!cmd / !!cmd) render chronologically
				// as their own rows below preceding agent responses.
				flushTurn();
				flushOrphans(false);
				out.push(
					<BashExecBubble
						key={`bash-${String((msg as unknown as BashExecMessage).timestamp ?? `${(msg as unknown as BashExecMessage).command ?? ""}-${idx}`)}`}
						msg={msg as unknown as BashExecMessage}
						sessionId={sessionId}
					/>,
				);
			} else if (role === "toolResult") {
			} else if (role === "custom" && msg.display === false) {
				// Internal system or extension message flagged as hidden — do not render
				continue;
			} else {
				// Assistant / branchSummary / custom
				if (currentUser !== undefined) {
					currentAssistants.push(msg);
				} else {
					if (currentOrphanStart === -1) currentOrphanStart = idx;
					currentOrphans.push(msg);
				}
			}
		}

		// Inject live streaming message — into currentAssistants when inside a
		// user turn, or into currentOrphans when continuing after a compaction
		// marker / bash execution where flushTurn() already cleared currentUser.
		if (streamingMessage !== undefined && isStreaming) {
			const streamMsg = streamingMessage as unknown as Record<string, unknown>;
			if (currentUser !== undefined) {
				currentAssistants.push(streamMsg);
			} else {
				if (currentOrphanStart === -1) currentOrphanStart = rawMessages.length;
				currentOrphans.push(streamMsg);
			}
		}

		flushTurn();
		flushOrphans(isStreaming);

		return out;
	}, [
		messages,
		toolResults,
		streamingMessage,
		isStreaming,
		stickyUserHeader,
		sessionId,
		rewindAvailable,
		rawMessages,
		groupedToolDisplay,
		showTurnFiles,
		flyAnchor,
		chatFlyToTop,
	]);

	return (
		<ToolBatchOpenProvider>
			<ChatDiffViewProvider>
				<div
					className="messages-container"
					style={{
						position: "relative",
						...(stickyUserHeader || chatFlyToTop ? { paddingTop: 50 } : undefined),
					}}
				>
					{error !== undefined && (
						<div onClick={clearError} className="error-banner">
							{error} — click to dismiss
						</div>
					)}

					{rawMessages.length === 0 && !isStreaming ? (
						<div className="welcome">
							<AmbientWallpaper pattern={wallpaper} />
							<div className="welcome-content">
								<div className="welcome-icon">💬</div>
								<div className="welcome-text">
									{t("chat.startChatting")}
								</div>
								<div className="welcome-hint">{t("chat.emptyState")}</div>
								<div className="welcome-starter-chips">
									{STARTER_PROMPTS.map((chip) => (
										<button
											key={chip.label}
											type="button"
											className="welcome-starter-chip"
											onClick={() => useSelectionBridge.getState().insertPrompt(chip.prompt)}
										>
											{chip.label}
										</button>
									))}
								</div>
							</div>
							<div className="welcome-wallpaper-picker" role="group" aria-label="Welcome background pattern">
								{WALLPAPER_OPTIONS.map((opt) => (
									<button
										key={opt.id}
										type="button"
										className={`welcome-wallpaper-btn${wallpaper === opt.id ? " is-active" : ""}`}
										onClick={() => handleSelectWallpaper(opt.id)}
									>
										{opt.label}
									</button>
								))}
							</div>
						</div>
					) : (
						<div
							ref={scrollRef}
							onScroll={onScroll}
							style={stickyUserHeader || chatFlyToTop ? { paddingTop: 0 } : undefined}
							className="chat-scroll"
						>
							<div className="chat-message-list">
								{renderedRows}

								<ChatInlineInteraction sessionId={sessionId} />

								{isStreaming &&
									streamingMessage === undefined &&
									activeCompaction === null &&
									(rawMessages[rawMessages.length - 1] as Record<string, unknown> | undefined)?.role === "compactionMarker" && (
										<div className="message-row assistant">
											<StreamingHint label="resuming after compaction…" />
										</div>
									)}

								{activeCompaction !== null && (
									<CompactionNotice compaction={activeCompaction} />
								)}

								{queued !== undefined &&
									(queued.steering.length > 0 ||
										queued.followUp.length > 0) && (
										<div className="queued-msgs">
											{[
												...queued.steering.map((t) => ({
													kind: "steer" as const,
													text: t,
												})),
												...queued.followUp.map((t) => ({
													kind: "followUp" as const,
													text: t,
												})),
											].map((q, i) => (
												<div key={i} className="queued-msg-item">
													<span className="steer-tag" style={{ marginLeft: 6 }}>
														{q.kind === "steer" ? t("chat.steer") : t("chat.followUp")}
													</span>
													<span className="queued-msg-text" title={q.text}>
														{q.text}
													</span>
												</div>
											))}
										</div>
									)}
							</div>
							{/* ChatGPT-style fly-to-top spacer: holds the newest turn near the
							    top of the viewport while its reply streams in. */}
							{flySpacer > 0 && (
								<div
									aria-hidden="true"
									style={{ height: flySpacer, flexShrink: 0 }}
								/>
							)}
						</div>
					)}
					{rawMessages.length > 0 && (
						<>
							<ScrollToBottomButton
								scrollRef={scrollRef}
								suppressed={flySpacer > 0 && flyAnchor}
								onClick={() => {
									isFollowingBottomRef.current = true;
									const el = scrollRef.current;
									if (el) lastScrollTopRef.current = el.scrollHeight;
								}}
							/>
							<PromptNavigatorRail items={promptNavItems} scrollRef={scrollRef} />
							<ChatSelectionPopover containerRef={scrollRef} />
						</>
					)}
				</div>
			</ChatDiffViewProvider>
		</ToolBatchOpenProvider>
	);
}
