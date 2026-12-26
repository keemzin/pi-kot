import * as React from "react";

interface ToolPathProps {
	value: string;
	className?: string;
}

const URL_RE = /^[a-z]+:\/\//i;
const COMMAND_HINT_RE = /\s--?[a-zA-Z]|\s[|&;<>]/;

function splitFilePath(value: string): { dir: string; name: string } | null {
	if (!value || value.includes("\n")) return null;
	if (URL_RE.test(value)) return null;
	if (COMMAND_HINT_RE.test(value)) return null;

	const lastSlash = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
	if (lastSlash <= 0 || lastSlash >= value.length - 1) return null;

	// Avoid treating plain prose containing a slash like "yes / no" as a path.
	if (value[lastSlash - 1] === " " || value[lastSlash + 1] === " ") return null;

	return {
		dir: value.slice(0, lastSlash + 1),
		name: value.slice(lastSlash + 1),
	};
}

/**
 * Truncates long filesystem paths from the leading directory segments so the
 * filename stays visible even inside narrow tool rows or mobile panes.
 */
export function ToolPath({ value, className = "" }: ToolPathProps) {
	const split = splitFilePath(value);
	if (!split) {
		return <span className={className}>{value}</span>;
	}

	return (
		<span className={`tool-path ${className}`.trim()} title={value}>
			<span className="tool-path-dir">{split.dir}</span>
			<span className="tool-path-name">{split.name}</span>
		</span>
	);
}
