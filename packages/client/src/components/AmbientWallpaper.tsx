import { useEffect, useRef } from "react";

export type WallpaperPattern =
	| "none"
	| "dither"
	| "ascii"
	| "halftone"
	| "strands"
	| "grain";

export const WALLPAPER_STORAGE_KEY = "pi-kot/welcome-wallpaper";
export const WALLPAPER_OPTIONS: { id: WallpaperPattern; label: string }[] = [
	{ id: "dither", label: "Dither" },
	{ id: "ascii", label: "ASCII" },
	{ id: "halftone", label: "Halftone" },
	{ id: "strands", label: "Strands" },
	{ id: "grain", label: "Grain" },
	{ id: "none", label: "Off" },
];

export function loadWallpaperPattern(): WallpaperPattern {
	try {
		const raw = localStorage.getItem(WALLPAPER_STORAGE_KEY);
		if (WALLPAPER_OPTIONS.some((o) => o.id === raw)) {
			return raw as WallpaperPattern;
		}
	} catch {}
	return "halftone";
}

export function saveWallpaperPattern(pattern: WallpaperPattern): void {
	try {
		localStorage.setItem(WALLPAPER_STORAGE_KEY, pattern);
	} catch {}
}

interface AmbientWallpaperProps {
	pattern: WallpaperPattern;
	className?: string;
}

const FRAME_MS = 1000 / 6;
const BAYER_4 = [
	0, 8, 2, 10,
	12, 4, 14, 6,
	3, 11, 1, 9,
	15, 7, 13, 5,
];
const ASCII_RAMP = " .:-=+*#%@";

// Shared clock keeps ambient drift continuous across mounts/session switches.
let sharedDriftSeconds = 0;

function isLightTheme(): boolean {
	const theme = document.documentElement.getAttribute("data-theme") ?? "";
	return theme.startsWith("light");
}

function readInkColor(): string {
	const raw = getComputedStyle(document.documentElement)
		.getPropertyValue("--text-primary")
		.trim();
	return raw || (isLightTheme() ? "#18181b" : "#fafafa");
}

function fieldValue(nx: number, ny: number, t: number): number {
	const a = Math.sin(nx * 3.1 + t * 0.45) * Math.cos(ny * 2.4 - t * 0.35);
	const b = Math.sin((nx * 1.9 - ny * 2.7) + t * 0.28);
	const c = Math.cos(Math.hypot(nx - 0.5, ny - 0.5) * 4.2 - t * 0.38);
	return Math.max(0, Math.min(1, 0.5 + (a * 0.38 + b * 0.34 + c * 0.28) * 0.52));
}

function paintPattern(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	pattern: Exclude<WallpaperPattern, "none">,
	t: number,
	light: boolean,
	ink: string,
): void {
	ctx.clearRect(0, 0, w, h);
	ctx.fillStyle = ink;
	ctx.strokeStyle = ink;

	if (pattern === "dither") {
		const cell = 8;
		ctx.globalAlpha = light ? 0.055 : 0.1;
		for (let y = 0; y < h; y += cell) {
			const ny = y / Math.max(1, h);
			const by = ((y / cell) | 0) & 3;
			for (let x = 0; x < w; x += cell) {
				const nx = x / Math.max(1, w);
				const bx = ((x / cell) | 0) & 3;
				const threshold = (BAYER_4[by * 4 + bx]! + 0.5) / 16;
				if (fieldValue(nx, ny, t) > threshold + 0.12) {
					ctx.fillRect(x, y, cell - 2, cell - 2);
				}
			}
		}
		return;
	}

	if (pattern === "ascii") {
		const cellX = 14;
		const cellY = 18;
		ctx.globalAlpha = light ? 0.07 : 0.12;
		ctx.font = "11px var(--font-mono, monospace)";
		ctx.textBaseline = "middle";
		ctx.textAlign = "center";
		for (let y = cellY / 2; y < h; y += cellY) {
			const ny = y / Math.max(1, h);
			for (let x = cellX / 2; x < w; x += cellX) {
				const v = fieldValue(x / Math.max(1, w), ny, t);
				const idx = Math.floor(v * (ASCII_RAMP.length - 1));
				const ch = ASCII_RAMP[idx];
				if (ch && ch !== " ") ctx.fillText(ch, x, y);
			}
		}
		return;
	}

	if (pattern === "halftone") {
		const step = 18;
		ctx.globalAlpha = light ? 0.06 : 0.11;
		for (let y = step / 2; y < h; y += step) {
			const ny = y / Math.max(1, h);
			for (let x = step / 2; x < w; x += step) {
				const v = fieldValue(x / Math.max(1, w), ny, t);
				const level = Math.round(v * 7) / 7;
				const radius = 0.6 + level * 3.1;
				if (radius < 0.9) continue;
				ctx.beginPath();
				ctx.arc(x, y, radius, 0, Math.PI * 2);
				ctx.fill();
			}
		}
		return;
	}

	if (pattern === "strands") {
		const rows = 14;
		ctx.globalAlpha = light ? 0.08 : 0.14;
		ctx.lineWidth = 1;
		for (let r = 0; r < rows; r++) {
			const baseY = ((r + 0.5) / rows) * h;
			ctx.beginPath();
			for (let x = 0; x <= w; x += 24) {
				const nx = x / Math.max(1, w);
				const ny = (r + 0.5) / rows;
				const wave = (fieldValue(nx, ny, t) - 0.5) * 44;
				const y = baseY + wave;
				if (x === 0) ctx.moveTo(x, y);
				else ctx.lineTo(x, y);
			}
			ctx.stroke();
		}
		return;
	}

	// grain
	const step = 6;
	ctx.globalAlpha = light ? 0.045 : 0.075;
	let seed = Math.floor(t * 10) + 17;
	const rand = () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 4294967296;
	};
	for (let y = 0; y < h; y += step) {
		for (let x = 0; x < w; x += step) {
			if (rand() > 0.78) {
				const sz = rand() > 0.5 ? 2 : 1;
				ctx.fillRect(x, y, sz, sz);
			}
		}
	}
}

/**
 * Subtle procedural canvas backdrop for empty-session welcome screens.
 * Runs at 6 FPS with a shared drift clock, softer ink on light themes,
 * radial edge fade baked into CSS mask, and automatic reduced-motion freeze.
 */
export function AmbientWallpaper({
	pattern,
	className = "",
}: AmbientWallpaperProps) {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || pattern === "none") return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;

		const reduced =
			window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
		let width = 0;
		let height = 0;
		let rafId = 0;
		let lastDraw = 0;
		let lastClock = performance.now();
		let light = isLightTheme();
		let ink = readInkColor();

		const resize = () => {
			const parent = canvas.parentElement;
			const rect = parent?.getBoundingClientRect();
			const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
			width = Math.max(1, Math.ceil((rect?.width ?? window.innerWidth) / 16) * 16);
			height = Math.max(1, Math.ceil((rect?.height ?? window.innerHeight) / 16) * 16);
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(height * dpr);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			paintPattern(ctx, width, height, pattern, sharedDriftSeconds, light, ink);
		};

		const ro = new ResizeObserver(resize);
		if (canvas.parentElement) ro.observe(canvas.parentElement);

		const themeObserver = new MutationObserver(() => {
			light = isLightTheme();
			ink = readInkColor();
			paintPattern(ctx, width, height, pattern, sharedDriftSeconds, light, ink);
		});
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "data-accent"],
		});

		resize();

		if (reduced) {
			return () => {
				ro.disconnect();
				themeObserver.disconnect();
			};
		}

		const tick = (now: number) => {
			rafId = window.requestAnimationFrame(tick);
			if (document.hidden) {
				lastClock = now;
				return;
			}
			if (now - lastDraw < FRAME_MS) return;
			const delta = Math.min(250, Math.max(0, now - lastClock));
			lastClock = now;
			lastDraw = now;
			sharedDriftSeconds += delta / 1000;
			paintPattern(ctx, width, height, pattern, sharedDriftSeconds, light, ink);
		};

		rafId = window.requestAnimationFrame(tick);

		return () => {
			window.cancelAnimationFrame(rafId);
			ro.disconnect();
			themeObserver.disconnect();
		};
	}, [pattern]);

	if (pattern === "none") return null;

	return (
		<canvas
			ref={canvasRef}
			aria-hidden="true"
			className={`ambient-wallpaper ${className}`.trim()}
		/>
	);
}
