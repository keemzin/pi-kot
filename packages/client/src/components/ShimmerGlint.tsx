import * as React from "react";

interface ShimmerGlintProps {
	text: string;
	active?: boolean;
	className?: string;
	style?: React.CSSProperties;
}

/**
 * Compositor-only text shimmer.
 * Renders the dimmed text once in the host element and slides a CSS-masked
 * bright copy across it using `transform` only, avoiding per-frame
 * `background-position` repaints while keeping selection/copy/a11y clean.
 */
export function ShimmerGlint({
	text,
	active = true,
	className = "",
	style,
}: ShimmerGlintProps) {
	return (
		<span
			className={`shimmer-glint-host ${active ? "is-active" : ""} ${className}`.trim()}
			style={style}
		>
			<span className="shimmer-glint-base">{text}</span>
			{active && (
				<span className="shimmer-glint-clip" aria-hidden="true">
					<span
						className="shimmer-glint-band"
						data-shimmer-text={text}
					/>
				</span>
			)}
		</span>
	);
}
