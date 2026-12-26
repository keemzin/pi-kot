import { useEffect, useState, type RefObject } from "react";
import { ArrowDown } from "lucide-react";

interface ScrollToBottomButtonProps {
	scrollRef: RefObject<HTMLDivElement | null>;
	/** Suppress button while a short new turn is intentionally anchored near the top. */
	suppressed?: boolean;
	/** Called on click before scrolling so auto-follow can re-engage. */
	onClick?: () => void;
	threshold?: number;
}

/**
 * Floating circular scroll-to-bottom button shown above the composer when
 * scrolled away from the latest message. Self-tracks scroll position via rAF
 * so ChatView does not re-render on every scroll event.
 */
export function ScrollToBottomButton({
	scrollRef,
	suppressed = false,
	onClick,
	threshold = 140,
}: ScrollToBottomButtonProps) {
	const [scrolledUp, setScrolledUp] = useState(false);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) {
			setScrolledUp(false);
			return;
		}

		let rafId: number | null = null;
		const update = () => {
			rafId = null;
			const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
			const next = distance > threshold;
			setScrolledUp((prev) => (prev === next ? prev : next));
		};

		const schedule = () => {
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(update);
		};

		update();
		el.addEventListener("scroll", schedule, { passive: true });
		const ro = new ResizeObserver(schedule);
		ro.observe(el);
		const firstChild = el.firstElementChild;
		if (firstChild) ro.observe(firstChild);

		return () => {
			if (rafId !== null) window.cancelAnimationFrame(rafId);
			el.removeEventListener("scroll", schedule);
			ro.disconnect();
		};
	}, [scrollRef, threshold]);

	const visible = scrolledUp && !suppressed;

	const handleClick = () => {
		const el = scrollRef.current;
		if (!el) return;
		onClick?.();
		el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
	};

	return (
		<button
			type="button"
			className={`scroll-to-bottom-btn${visible ? " is-visible" : ""}`}
			aria-label="Scroll to bottom"
			title="Scroll to bottom"
			aria-hidden={!visible}
			tabIndex={visible ? 0 : -1}
			onClick={handleClick}
		>
			<ArrowDown size={15} strokeWidth={2} />
		</button>
	);
}
