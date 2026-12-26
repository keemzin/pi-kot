import { useEffect, type RefObject } from "react";

/**
 * Maintains `data-scroll-shadow`, `data-top-scroll`, and `data-bottom-scroll`
 * attributes on a scroll container so CSS `mask-image` can fade edges cleanly
 * against any surface color or transparency without overlay divs.
 */
export function useScrollShadow(
	ref: RefObject<HTMLElement | null>,
	enabled = true,
	threshold = 2,
): void {
	useEffect(() => {
		const el = ref.current;
		if (!el || !enabled) {
			if (el) {
				el.removeAttribute("data-scroll-shadow");
				el.removeAttribute("data-top-scroll");
				el.removeAttribute("data-bottom-scroll");
			}
			return;
		}

		el.setAttribute("data-scroll-shadow", "true");
		let rafId: number | null = null;

		const update = () => {
			rafId = null;
			const hasTop = el.scrollTop > threshold;
			const hasBottom =
				el.scrollHeight - el.clientHeight - el.scrollTop > threshold;

			if (hasTop) {
				el.setAttribute("data-top-scroll", "true");
			} else {
				el.removeAttribute("data-top-scroll");
			}
			if (hasBottom) {
				el.setAttribute("data-bottom-scroll", "true");
			} else {
				el.removeAttribute("data-bottom-scroll");
			}
		};

		const schedule = () => {
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(update);
		};

		update();
		el.addEventListener("scroll", schedule, { passive: true });
		const ro = new ResizeObserver(schedule);
		ro.observe(el);
		// Also observe the direct content wrapper when present so streaming growth
		// updates bottom shadow without needing a heavy MutationObserver.
		const firstChild = el.firstElementChild;
		if (firstChild) ro.observe(firstChild);

		return () => {
			if (rafId !== null) window.cancelAnimationFrame(rafId);
			el.removeEventListener("scroll", schedule);
			ro.disconnect();
		};
	}, [ref, enabled, threshold]);
}
