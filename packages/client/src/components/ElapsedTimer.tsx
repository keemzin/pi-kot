import { useEffect, useRef, useState } from "react";

interface ElapsedTimerProps {
	running: boolean;
	/** Authoritative start timestamp (ms). Defaults to mount time while running. */
	startedAt?: number | null;
	/** Optional settled duration (ms) to display once finished. */
	durationMs?: number;
	/** Update interval while running (default 100ms). */
	intervalMs?: number;
	/** Whole-second display (e.g. `5s`, `1m 02s`) for compact sidebar indicators. */
	compact?: boolean;
	className?: string;
}

function formatSeconds(ms: number, compact = false): string {
	const clamped = Math.max(compact ? 0 : 100, ms);
	const sec = clamped / 1000;
	if (sec < 60) return compact ? `${Math.floor(sec)}s` : `${sec.toFixed(1)}s`;
	const mins = Math.floor(sec / 60);
	const rem = Math.floor(sec % 60);
	return `${mins}m ${String(rem).padStart(2, "0")}s`;
}

/**
 * Self-contained tabular-nums elapsed duration ticker.
 * Manages its own interval so parent message/tool rows do not re-render.
 */
export function ElapsedTimer({
	running,
	startedAt,
	durationMs,
	intervalMs = 100,
	compact = false,
	className = "",
}: ElapsedTimerProps) {
	const fallbackStartRef = useRef<number | null>(null);
	if (running && fallbackStartRef.current === null && startedAt === undefined) {
		fallbackStartRef.current = Date.now();
	}

	const origin = startedAt ?? fallbackStartRef.current;
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		if (!running || origin === null) return;
		setNow(Date.now());
		const id = window.setInterval(() => setNow(Date.now()), intervalMs);
		return () => window.clearInterval(id);
	}, [running, origin, intervalMs]);

	if (running) {
		if (origin === null) return null;
		return (
			<span className={`elapsed-timer is-running ${className}`.trim()}>
				{formatSeconds(Math.max(0, now - origin), compact)}
			</span>
		);
	}

	if (durationMs === undefined || durationMs <= 0) return null;
	return (
		<span className={`elapsed-timer ${className}`.trim()}>
			{formatSeconds(durationMs, compact)}
		</span>
	);
}
