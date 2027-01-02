/**
 * UI Settings Store — persists frontend preferences server-side.
 *
 * Like pi-web's server/settings.ts pattern: typed schema, atomic writes,
 * cached reads, patch with validation.
 *
 * Settings survive browser cache clears and can be shared across devices.
 */
import { readFileSync } from "node:fs";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { config } from "./config.js";

// ── Types ─────────────────────────────────────────────────────────────────

export type UiSettings = {
	version: 1;
	theme?: string;
	accent?: string;
	stickyUserHeader: boolean;
	flyToTop: boolean;
	showTokenUsage: boolean;
	compressImages: boolean;
	showThinking: boolean;
	/** openkot-style tool trail grouping (one Trail card per turn, interstitial
	 *  text collapsed into justification previews). */
	groupedToolDisplay: boolean;
	/** Trail card resting view for finished turns: "justify" (collapsed
	 *  per-step previews) or "full" (everything expanded). Streaming turns
	 *  always show Full regardless. */
	trailDefaultView: "full" | "justify";
	/** Turn-written-file chips under each reply. */
	showTurnFiles: boolean;
	/** Per-turn elapsed duration beside the Trail header (default off). */
	showTurnDuration: boolean;
	/** Horizontal swipe on touch screens opens/collapses the sidebar. */
	swipeToOpenSidebar: boolean;
	viewerWidth: number;
	artifactViewerWidth: number;
	// User bubble customization (null = use accent default)
	userBubbleColor?: string | null;
	userBubbleTextColor?: string | null;
	userBubbleBorderColor?: string | null;
	/** Color inline code snippets with the theme accent color. */
	accentInlineCode: boolean;
	/** Chat prose font size (12–22px). */
	chatFontSize: number;
	/** File editor & rendered viewer font size (11–22px). */
	viewerFontSize: number;
	/** Mode extensions see when binding (`tui` hosts interactive custom UI;
	 *  `rpc` falls back to standard dialogs). */
	extensionUiMode: "tui" | "rpc";
	/** Intercept destructive shell commands and ask for confirmation before running. */
	permissionGuardEnabled: boolean;
	/** Starred / favorited session IDs. */
	favoriteSessions: string[];
};

// ── Defaults ──────────────────────────────────────────────────────────────

const DEFAULTS: UiSettings = {
	version: 1,
	theme: undefined,
	accent: undefined,
	stickyUserHeader: true,
	flyToTop: true,
	showTokenUsage: false,
	compressImages: true,
	showThinking: false,
	groupedToolDisplay: true,
	trailDefaultView: "justify",
	showTurnFiles: true,
	showTurnDuration: true,
	swipeToOpenSidebar: true,
	viewerWidth: 480,
	artifactViewerWidth: 480,
	userBubbleColor: null,
	userBubbleTextColor: null,
	userBubbleBorderColor: null,
	accentInlineCode: false,
	chatFontSize: 16,
	viewerFontSize: 14,
	extensionUiMode: "tui",
	permissionGuardEnabled: true,
	favoriteSessions: [],
};

// ── Path ──────────────────────────────────────────────────────────────────

function uiSettingsPath(): string {
	return join(config.piConfigDir, "ui-settings.json");
}

// ── Normalization ─────────────────────────────────────────────────────────

function normalize(value: unknown): UiSettings {
	const settings = structuredClone(DEFAULTS);
	if (!value || typeof value !== "object" || Array.isArray(value))
		return settings;

	const v = value as Record<string, unknown>;

	if (typeof v.theme === "string") settings.theme = v.theme;
	if (typeof v.accent === "string") settings.accent = v.accent;
	if (typeof v.stickyUserHeader === "boolean")
		settings.stickyUserHeader = v.stickyUserHeader;
	if (typeof v.flyToTop === "boolean")
		settings.flyToTop = v.flyToTop;
	if (typeof v.showTokenUsage === "boolean")
		settings.showTokenUsage = v.showTokenUsage;
	if (typeof v.compressImages === "boolean")
		settings.compressImages = v.compressImages;
	if (typeof v.showThinking === "boolean")
		settings.showThinking = v.showThinking;
	if (typeof v.groupedToolDisplay === "boolean")
		settings.groupedToolDisplay = v.groupedToolDisplay;
	if (v.trailDefaultView === "full" || v.trailDefaultView === "justify")
		settings.trailDefaultView = v.trailDefaultView;
	if (typeof v.showTurnFiles === "boolean")
		settings.showTurnFiles = v.showTurnFiles;
	if (typeof v.showTurnDuration === "boolean")
		settings.showTurnDuration = v.showTurnDuration;
	if (typeof v.swipeToOpenSidebar === "boolean")
		settings.swipeToOpenSidebar = v.swipeToOpenSidebar;
	if (typeof v.viewerWidth === "number") settings.viewerWidth = v.viewerWidth;
	if (typeof v.artifactViewerWidth === "number")
		settings.artifactViewerWidth = v.artifactViewerWidth;
	// User bubble: null = use accent default, string = custom hex
	if (v.userBubbleColor === null || typeof v.userBubbleColor === "string")
		settings.userBubbleColor = v.userBubbleColor;
	if (
		v.userBubbleTextColor === null ||
		typeof v.userBubbleTextColor === "string"
	)
		settings.userBubbleTextColor = v.userBubbleTextColor;
	if (
		v.userBubbleBorderColor === null ||
		typeof v.userBubbleBorderColor === "string"
	)
		settings.userBubbleBorderColor = v.userBubbleBorderColor;
	if (typeof v.accentInlineCode === "boolean")
		settings.accentInlineCode = v.accentInlineCode;
	if (typeof v.chatFontSize === "number" && Number.isFinite(v.chatFontSize)) {
		settings.chatFontSize = Math.min(22, Math.max(12, Math.round(v.chatFontSize)));
	}
	if (typeof v.viewerFontSize === "number" && Number.isFinite(v.viewerFontSize)) {
		settings.viewerFontSize = Math.min(22, Math.max(11, Math.round(v.viewerFontSize)));
	}
	if (v.extensionUiMode === "tui" || v.extensionUiMode === "rpc")
		settings.extensionUiMode = v.extensionUiMode;
	if (typeof v.permissionGuardEnabled === "boolean")
		settings.permissionGuardEnabled = v.permissionGuardEnabled;
	if (Array.isArray(v.favoriteSessions)) {
		settings.favoriteSessions = v.favoriteSessions
			.map((id) => (typeof id === "string" ? id.trim() : ""))
			.filter((id) => id.length > 0)
			.slice(0, 1000);
	}

	return settings;
}

// ── Store ─────────────────────────────────────────────────────────────────

let cached: UiSettings | undefined;

export function createUiSettingsStore() {
	return { read, write, patch, reset };
}

async function ensureDir(): Promise<void> {
	await mkdir(dirname(uiSettingsPath()), { recursive: true });
}

async function read(): Promise<UiSettings> {
	if (cached) return structuredClone(cached);
	try {
		const raw = await readFile(uiSettingsPath(), "utf-8");
		cached = normalize(JSON.parse(raw));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
			console.warn(`ui-settings: could not read — ${(err as Error).message}`);
		}
		cached = structuredClone(DEFAULTS);
	}
	return structuredClone(cached);
}

async function write(settings: UiSettings): Promise<UiSettings> {
	cached = normalize(settings);
	await ensureDir();
	const file = uiSettingsPath();
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(tmp, `${JSON.stringify(cached, null, 2)}\n`, "utf-8");
	await rename(tmp, file);
	return structuredClone(cached);
}

async function patch(patch: Partial<UiSettings>): Promise<UiSettings> {
	const current = await read();
	console.log("[ui-settings] patch received:", JSON.stringify(patch));
	const merged: UiSettings = {
		...current,
		...Object.fromEntries(
			Object.entries(patch).filter(([_, v]) => v !== undefined),
		),
	};
	console.log("[ui-settings] merged:", JSON.stringify(merged));
	return write(merged);
}

async function reset(): Promise<UiSettings> {
	cached = structuredClone(DEFAULTS);
	await ensureDir();
	const file = uiSettingsPath();
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(tmp, `${JSON.stringify(DEFAULTS, null, 2)}\n`, "utf-8");
	await rename(tmp, file);
	return structuredClone(DEFAULTS);
}

// ── Singleton ─────────────────────────────────────────────────────────────

export function getExtensionUiModeSync(): "tui" | "rpc" {
	if (cached) return cached.extensionUiMode;
	try {
		const raw = readFileSync(uiSettingsPath(), "utf-8");
		const parsed = JSON.parse(raw) as { extensionUiMode?: unknown };
		return parsed.extensionUiMode === "rpc" ? "rpc" : "tui";
	} catch {
		return "tui";
	}
}

export function getPermissionGuardEnabledSync(): boolean {
	if (cached) return cached.permissionGuardEnabled;
	try {
		const raw = readFileSync(uiSettingsPath(), "utf-8");
		const parsed = JSON.parse(raw) as { permissionGuardEnabled?: unknown };
		return typeof parsed.permissionGuardEnabled === "boolean"
			? parsed.permissionGuardEnabled
			: true;
	} catch {
		return true;
	}
}

export const uiSettings = { read, write, patch, reset };
