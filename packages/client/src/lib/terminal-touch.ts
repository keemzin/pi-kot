import type { Terminal } from "@xterm/xterm";

const HOLD_MS = 350;
const MOVE_PX = 8;

function wordBoundsAt(terminal: Terminal, position: number): [number, number] {
	const cols = Math.max(1, terminal.cols);
	const rowStart = Math.floor(position / cols) * cols;
	const line = terminal.buffer.active.getLine(rowStart / cols);
	const isWordChar = (col: number) =>
		Boolean(line?.getCell(col)?.getChars().trim());

	let from = position - rowStart;
	let to = from;
	if (isWordChar(from)) {
		while (from > 0 && isWordChar(from - 1)) from -= 1;
		while (to < cols - 1 && isWordChar(to + 1)) to += 1;
	}
	return [rowStart + from, rowStart + to];
}

/**
 * Native-feeling touch gestures for xterm.js:
 * - Tap focuses the terminal without losing the soft keyboard.
 * - Single-finger vertical drag scrolls the buffer line-by-line.
 * - Hold (350ms) selects a word; continuing to drag extends the selection,
 *   and lifting opens the context/copy action without wiping selection.
 */
export function attachTerminalTouchGestures(
	container: HTMLElement,
	terminal: Terminal,
): () => void {
	let activeTouch: {
		id: number;
		startX: number;
		startY: number;
		scrolledY: number;
	} | null = null;
	let isScrolling = false;
	let wordSelection: [number, number] | null = null;
	let holdTimer: ReturnType<typeof setTimeout> | undefined;

	const getScreenRect = () =>
		container.querySelector(".xterm-screen")?.getBoundingClientRect();

	const positionAt = (clientX: number, clientY: number): number | null => {
		const rect = getScreenRect();
		if (!rect || rect.width <= 0 || rect.height <= 0) return null;
		const clamp = (offset: number, size: number, count: number) =>
			Math.max(0, Math.min(count - 1, Math.floor((offset / size) * count)));
		const row =
			terminal.buffer.active.viewportY +
			clamp(clientY - rect.top, rect.height, terminal.rows);
		const col = clamp(clientX - rect.left, rect.width, terminal.cols);
		return row * terminal.cols + col;
	};

	const extendSelectionTo = (pos: number) => {
		if (!wordSelection) return;
		const from = Math.min(wordSelection[0], pos);
		const to = Math.max(wordSelection[1], pos);
		const cols = Math.max(1, terminal.cols);
		terminal.select(from % cols, Math.floor(from / cols), to - from + 1);
	};

	const onPointerDown = (event: PointerEvent) => {
		if (event.pointerType !== "touch" || activeTouch) return;
		activeTouch = {
			id: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			scrolledY: event.clientY,
		};
		isScrolling = false;
		wordSelection = null;
		try {
			container.setPointerCapture(event.pointerId);
		} catch {
			// ignore if pointer capture unsupported
		}
		const downX = event.clientX;
		const downY = event.clientY;
		holdTimer = setTimeout(() => {
			const pos = positionAt(downX, downY);
			if (pos === null) return;
			wordSelection = wordBoundsAt(terminal, pos);
			extendSelectionTo(pos);
		}, HOLD_MS);
	};

	const onPointerMove = (event: PointerEvent) => {
		if (activeTouch?.id !== event.pointerId) return;
		if (wordSelection) {
			const pos = positionAt(event.clientX, event.clientY);
			if (pos !== null) extendSelectionTo(pos);
		} else {
			if (
				!isScrolling &&
				Math.hypot(
					event.clientX - activeTouch.startX,
					event.clientY - activeTouch.startY,
				) < MOVE_PX
			) {
				return;
			}
			clearTimeout(holdTimer);
			isScrolling = true;
			const rect = getScreenRect();
			if (rect && terminal.rows > 0) {
				const lineHeight = rect.height / terminal.rows;
				const deltaLines = Math.trunc(
					(activeTouch.scrolledY - event.clientY) / lineHeight,
				);
				if (deltaLines !== 0) {
					activeTouch.scrolledY -= deltaLines * lineHeight;
					terminal.scrollLines(deltaLines);
				}
			}
		}
		if (event.cancelable) event.preventDefault();
	};

	const onPointerEnd = (event: PointerEvent) => {
		if (activeTouch?.id !== event.pointerId) return;
		clearTimeout(holdTimer);
		activeTouch = null;
		const hadWordSelection = wordSelection !== null;
		wordSelection = null;
		if (event.type === "pointercancel") return;
		if (hadWordSelection) {
			container.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: event.clientX,
					clientY: event.clientY,
				}),
			);
		} else if (!isScrolling) {
			terminal.focus();
		}
	};

	// Prevent the synthetic mouse click following touch from clearing word selection.
	const onTouchEnd = (event: TouchEvent) => {
		if (wordSelection && event.cancelable) event.preventDefault();
	};

	container.addEventListener("pointerdown", onPointerDown);
	container.addEventListener("pointermove", onPointerMove, { passive: false });
	container.addEventListener("pointerup", onPointerEnd);
	container.addEventListener("pointercancel", onPointerEnd);
	container.addEventListener("touchend", onTouchEnd, { passive: false });

	return () => {
		clearTimeout(holdTimer);
		container.removeEventListener("pointerdown", onPointerDown);
		container.removeEventListener("pointermove", onPointerMove);
		container.removeEventListener("pointerup", onPointerEnd);
		container.removeEventListener("pointercancel", onPointerEnd);
		container.removeEventListener("touchend", onTouchEnd);
	};
}
