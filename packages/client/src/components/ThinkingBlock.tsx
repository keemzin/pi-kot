import { useState, useMemo, type MouseEvent } from "react";
import { Brain, ChevronRight, Copy, Check } from "lucide-react";
import { useI18n } from "../hooks/useI18n";
import { usePreferencesStore } from "../stores/preferences-store";

interface Props {
	text: string;
	initialOpen?: boolean;
	className?: string;
	showThinking?: boolean;
	/** When true, caps expanded text to the trailing window for smooth streaming. */
	isStreaming?: boolean;
}

const MAX_PREVIEW_CHARS = 80;
const STREAM_MAX_LINES = 40;
const STREAM_MAX_CHARS = 4000;

function extractLatestPreview(raw: string): string {
	const lines = raw.split(/\r?\n/);
	let candidate = "";
	for (let i = lines.length - 1; i >= 0; i--) {
		const cleaned = lines[i]!
			.replace(/^#+\s*/, "")
			.replace(/^[-*+]\s+/, "")
			.replace(/[`*_~]+/g, "")
			.replace(/\s+/g, " ")
			.trim();
		if (cleaned.length > 0) {
			candidate = cleaned;
			break;
		}
	}
	if (!candidate) return "";
	if (candidate.length <= MAX_PREVIEW_CHARS) return candidate;
	const cut = candidate.slice(0, MAX_PREVIEW_CHARS);
	const lastSpace = cut.lastIndexOf(" ");
	return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

function tailWindow(text: string): { display: string; truncated: boolean } {
	let truncated = false;
	let out = text;
	const lines = out.split(/\r?\n/);
	if (lines.length > STREAM_MAX_LINES) {
		out = lines.slice(-STREAM_MAX_LINES).join("\n");
		truncated = true;
	}
	if (out.length > STREAM_MAX_CHARS) {
		out = out.slice(-STREAM_MAX_CHARS);
		truncated = true;
	}
	return { display: out, truncated };
}

/**
 * Minimalist collapsible thinking/reasoning block.
 * Features brain-to-chevron icon cross-fade on hover/expand, a single-line
 * trailing preview when collapsed, smooth grid-row expand animation, and a
 * bounded tail window while streaming long reasoning traces.
 */
export function ThinkingBlock({
	text,
	initialOpen = false,
	className = "",
	showThinking: propShowThinking,
	isStreaming = false,
}: Props) {
	const { t } = useI18n();
	const storeShowThinking = usePreferencesStore((s) => s.showThinking);
	const showThinking = propShowThinking ?? storeShowThinking;
	const [open, setOpen] = useState(initialOpen);
	const [copied, setCopied] = useState(false);

	const wordCount = useMemo(() => {
		const trimmed = text.trim();
		if (!trimmed) return 0;
		return trimmed.split(/\s+/).length;
	}, [text]);

	const preview = useMemo(() => extractLatestPreview(text), [text]);

	const bodyWindow = useMemo(
		() => (isStreaming ? tailWindow(text) : { display: text, truncated: false }),
		[text, isStreaming],
	);

	if (!showThinking || !text.trim()) return null;

	const handleCopy = (e: MouseEvent) => {
		e.stopPropagation();
		if (!text) return;
		void navigator.clipboard?.writeText(text).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		});
	};

	return (
		<div
			className={`thinking-block ${open ? "open" : "collapsed"} ${isStreaming ? "streaming" : ""} ${className}`.trim()}
		>
			<div
				className="thinking-header"
				onClick={() => setOpen((o) => !o)}
				role="button"
				tabIndex={0}
				aria-expanded={open}
				onKeyDown={(e) => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault();
						setOpen((o) => !o);
					}
				}}
			>
				<div className="thinking-header-left">
					<span className="thinking-icon-box">
						<Brain size={13} className="thinking-icon" />
						<ChevronRight
							size={13}
							className={`thinking-chevron ${open ? "rotated" : ""}`}
						/>
					</span>
					<span className="thinking-label">
						{t("chat.thinking") || "Thinking"}
					</span>
					{wordCount > 0 && (
						<span className="thinking-badge">
							{wordCount} {wordCount === 1 ? "word" : "words"}
						</span>
					)}
					{!open && preview && (
						<span className="thinking-preview" title={preview}>
							{preview}
						</span>
					)}
				</div>

				{open && (
					<button
						type="button"
						className="thinking-copy-btn"
						onClick={handleCopy}
						title="Copy thought process"
						aria-label="Copy thought process"
					>
						{copied ? (
							<>
								<Check size={11} className="thinking-copy-check" />
								<span>Copied</span>
							</>
						) : (
							<>
								<Copy size={11} />
								<span>Copy</span>
							</>
						)}
					</button>
				)}
			</div>

			{open && (
				<div className="thinking-body">
					<div className="thinking-body-inner">
						{bodyWindow.truncated && (
							<div className="thinking-stream-cap">
								… showing latest reasoning while streaming
							</div>
						)}
						<div className="thinking-text">{bodyWindow.display}</div>
					</div>
				</div>
			)}
		</div>
	);
}
