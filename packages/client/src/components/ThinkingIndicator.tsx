import * as React from "react";

/**
 * Pure-CSS 3×3 circular pixel-grid "thinking" indicator.
 * Animates only `opacity` with staggered chevron wavefront delays so the
 * animation runs entirely on the compositor with zero React re-renders.
 */
const SIZE = 3;
const STEP_MS = 90;

const CELLS = Array.from({ length: SIZE * SIZE }, (_, idx) => {
	const row = Math.floor(idx / SIZE);
	const col = idx % SIZE;
	return { idx, delayMs: (col + Math.abs(row - 1)) * STEP_MS };
});

export function ThinkingIndicator({
	className = "",
	style = {},
}: {
	className?: string;
	style?: React.CSSProperties;
}) {
	return (
		<div
			aria-hidden="true"
			className={`thinking-indicator ${className}`.trim()}
			style={style}
		>
			{CELLS.map(({ idx, delayMs }) => (
				<span
					key={idx}
					className="thinking-indicator-cell"
					style={{ animationDelay: `${delayMs}ms` }}
				/>
			))}
		</div>
	);
}
