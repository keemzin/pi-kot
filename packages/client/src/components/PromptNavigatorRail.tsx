import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface PromptNavItem {
	key: string;
	index: number;
	preview: string;
}

interface PromptNavigatorRailProps {
	items: PromptNavItem[];
	scrollRef: React.RefObject<HTMLDivElement | null>;
}

const MAX_VISIBLE_TICKS = 28;
const PANEL_MAX_ROWS = 8;
const MAGNIFY_FALLOFF = [1, 0.62, 0.34, 0.14] as const;

function sanitizePreview(text: string): string {
	const oneLine = text.replace(/\s+/g, " ").trim();
	if (!oneLine) return "(attachment)";
	return oneLine.length > 96 ? `${oneLine.slice(0, 95)}…` : oneLine;
}

/**
 * Subtle right-gutter tick rail for jumping between user prompts in long
 * conversations. Features pointer-proximity magnification, scroll-tracked
 * active marker, and a hover preview popover.
 */
export function PromptNavigatorRail({
	items,
	scrollRef,
}: PromptNavigatorRailProps) {
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
	const [panelOpen, setPanelOpen] = useState(false);
	const [windowStart, setWindowStart] = useState(0);
	const hideTimerRef = useRef<number | null>(null);
	const popoverListRef = useRef<HTMLDivElement | null>(null);

	const normalizedItems = useMemo(
		() =>
			items.map((item) => ({
				...item,
				preview: sanitizePreview(item.preview),
			})),
		[items],
	);

	// Keep the sliding tick window anchored toward the end when new prompts arrive.
	useEffect(() => {
		if (normalizedItems.length <= MAX_VISIBLE_TICKS) {
			setWindowStart(0);
		} else {
			setWindowStart((prev) =>
				Math.min(prev, Math.max(0, normalizedItems.length - MAX_VISIBLE_TICKS)),
			);
		}
	}, [normalizedItems.length]);

	// Track which prompt anchor is currently nearest the top of the scroll viewport.
	useEffect(() => {
		const container = scrollRef.current;
		if (!container || normalizedItems.length < 2) return;

		let rafId: number | null = null;
		const computeActive = () => {
			rafId = null;
			const anchors = container.querySelectorAll<HTMLElement>(
				"[data-prompt-anchor]",
			);
			if (anchors.length === 0) return;

			const containerRect = container.getBoundingClientRect();
			const targetY = containerRect.top + 88;
			let bestKey = anchors[0]!.getAttribute("data-prompt-anchor");
			for (let i = 0; i < anchors.length; i++) {
				const el = anchors[i]!;
				const rect = el.getBoundingClientRect();
				if (rect.top <= targetY) {
					bestKey = el.getAttribute("data-prompt-anchor");
				} else {
					break;
				}
			}
			if (bestKey) {
				setActiveKey((prev) => (prev === bestKey ? prev : bestKey));
			}
		};

		const schedule = () => {
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(computeActive);
		};

		computeActive();
		container.addEventListener("scroll", schedule, { passive: true });
		const ro = new ResizeObserver(schedule);
		ro.observe(container);

		return () => {
			if (rafId !== null) window.cancelAnimationFrame(rafId);
			container.removeEventListener("scroll", schedule);
			ro.disconnect();
		};
	}, [scrollRef, normalizedItems]);

	// Keep the active prompt inside the visible tick window when scrolling.
	useEffect(() => {
		if (!activeKey || normalizedItems.length <= MAX_VISIBLE_TICKS) return;
		const activeIdx = normalizedItems.findIndex((i) => i.key === activeKey);
		if (activeIdx < 0) return;
		setWindowStart((prev) => {
			if (activeIdx < prev) return activeIdx;
			if (activeIdx >= prev + MAX_VISIBLE_TICKS) {
				return activeIdx - MAX_VISIBLE_TICKS + 1;
			}
			return prev;
		});
	}, [activeKey, normalizedItems]);

	useEffect(() => {
		return () => {
			if (hideTimerRef.current !== null) {
				window.clearTimeout(hideTimerRef.current);
			}
		};
	}, []);

	const clearHideTimer = useCallback(() => {
		if (hideTimerRef.current !== null) {
			window.clearTimeout(hideTimerRef.current);
			hideTimerRef.current = null;
		}
	}, []);

	const scheduleHide = useCallback(() => {
		clearHideTimer();
		hideTimerRef.current = window.setTimeout(() => {
			setPanelOpen(false);
			setHoveredIdx(null);
		}, 160);
	}, [clearHideTimer]);

	const scrollToPrompt = useCallback(
		(key: string) => {
			const container = scrollRef.current;
			if (!container) return;
			const target = Array.from(
				container.querySelectorAll<HTMLElement>("[data-prompt-anchor]"),
			).find((el) => el.getAttribute("data-prompt-anchor") === key);
			if (!target) return;

			const containerRect = container.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const nextTop =
				container.scrollTop + (targetRect.top - containerRect.top) - 16;
			container.scrollTo({
				top: Math.max(0, nextTop),
				behavior: "smooth",
			});
			setActiveKey(key);
		},
		[scrollRef],
	);

	// Keep active row in view inside the popover when opened.
	useEffect(() => {
		if (!panelOpen || !activeKey || !popoverListRef.current) return;
		const row = Array.from(
			popoverListRef.current.querySelectorAll<HTMLElement>("[data-nav-key]"),
		).find((el) => el.getAttribute("data-nav-key") === activeKey);
		row?.scrollIntoView({ block: "nearest" });
	}, [panelOpen, activeKey]);

	if (normalizedItems.length < 2) return null;

	const visibleItems = normalizedItems.slice(
		windowStart,
		windowStart + MAX_VISIBLE_TICKS,
	);
	const hasMoreAbove = windowStart > 0;
	const hasMoreBelow = windowStart + MAX_VISIBLE_TICKS < normalizedItems.length;

	return (
		<nav
			className="prompt-nav-rail"
			aria-label="Prompt navigator"
			onMouseEnter={() => {
				clearHideTimer();
				setPanelOpen(true);
			}}
			onMouseLeave={scheduleHide}
		>
			{panelOpen && (
				<div
					className="prompt-nav-popover"
					onMouseEnter={clearHideTimer}
					onMouseLeave={scheduleHide}
				>
					<div className="prompt-nav-popover-header">
						<span>Prompts</span>
						<span className="prompt-nav-count">{normalizedItems.length}</span>
					</div>
					<div
						className="prompt-nav-popover-list"
						ref={popoverListRef}
						style={{ maxHeight: PANEL_MAX_ROWS * 40 }}
					>
						{normalizedItems.map((item) => {
							const isActive = item.key === activeKey;
							return (
								<button
									key={item.key}
									type="button"
									data-nav-key={item.key}
									className={`prompt-nav-popover-item${isActive ? " is-active" : ""}`}
									onClick={() => scrollToPrompt(item.key)}
									onMouseEnter={() => setHoveredIdx(item.index)}
								>
									<span className="prompt-nav-item-index">
										{item.index + 1}
									</span>
									<span className="prompt-nav-item-text">{item.preview}</span>
								</button>
							);
						})}
					</div>
				</div>
			)}

			<div
				className="prompt-nav-ticks"
				onWheel={(e) => {
					if (normalizedItems.length <= MAX_VISIBLE_TICKS) return;
					e.preventDefault();
					const delta = e.deltaY > 0 ? 1 : -1;
					setWindowStart((prev) =>
						Math.max(
							0,
							Math.min(
								normalizedItems.length - MAX_VISIBLE_TICKS,
								prev + delta,
							),
						),
					);
				}}
			>
				{hasMoreAbove && (
					<span className="prompt-nav-more" aria-hidden="true" />
				)}
				{visibleItems.map((item) => {
					const isActive = item.key === activeKey;
					const distance =
						hoveredIdx === null ? 99 : Math.abs(hoveredIdx - item.index);
					const boost =
						distance < MAGNIFY_FALLOFF.length ? MAGNIFY_FALLOFF[distance] : 0;
					const scaleX = isActive
						? 1 + Math.max(0.35, boost * 0.65)
						: 0.45 + boost * 1.15;

					return (
						<button
							key={item.key}
							type="button"
							className={`prompt-nav-tick${isActive ? " is-active" : ""}`}
							aria-label={`Jump to prompt ${item.index + 1}: ${item.preview}`}
							title={item.preview}
							onMouseEnter={() => setHoveredIdx(item.index)}
							onFocus={() => {
								clearHideTimer();
								setHoveredIdx(item.index);
								setPanelOpen(true);
							}}
							onClick={() => scrollToPrompt(item.key)}
						>
							<span
								className="prompt-nav-tick-bar"
								style={{ transform: `scaleX(${scaleX.toFixed(3)})` }}
							/>
						</button>
					);
				})}
				{hasMoreBelow && (
					<span className="prompt-nav-more" aria-hidden="true" />
				)}
			</div>
		</nav>
	);
}
