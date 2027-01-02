import { create } from "zustand";

const LS_STICKY_USER_HEADER = "pi-kot/sticky-user-header";
const LS_FLY_TO_TOP = "pi-kot/fly-to-top";
const LS_SHOW_TOKEN_USAGE = "pi-kot/show-token-usage";
const LS_COMPRESS_IMAGES = "pi-kot/compress-images";
const LS_SHOW_THINKING = "pi-kot/show-thinking";
const LS_GROUPED_TOOL_DISPLAY = "pi-kot/grouped-tool-display";
const LS_TRAIL_DEFAULT_VIEW = "pi-kot/trail-default-view";
const LS_SHOW_TURN_FILES = "pi-kot/show-turn-files";
const LS_SHOW_TURN_DURATION = "pi-kot/show-turn-duration";
const LS_SWIPE_TO_OPEN_SIDEBAR = "pi-kot/swipe-to-open-sidebar";
const LS_ACCENT_INLINE_CODE = "pi-kot/accent-inline-code";
const LS_CHAT_FONT_SIZE = "pi-kot/chat-font-size";
const LS_VIEWER_FONT_SIZE = "pi-kot/viewer-font-size";

export function clampChatFontSize(size: number): number {
	return Math.min(22, Math.max(12, Math.round(size)));
}

export function clampViewerFontSize(size: number): number {
	return Math.min(22, Math.max(11, Math.round(size)));
}

export function applyChatFontSizeCss(size: number): void {
	if (typeof document === "undefined") return;
	document.documentElement.style.setProperty("--chat-font-size", `${clampChatFontSize(size)}px`);
}

export function applyViewerFontSizeCss(size: number): void {
	if (typeof document === "undefined") return;
	document.documentElement.style.setProperty("--viewer-font-size", `${clampViewerFontSize(size)}px`);
}

function loadChatFontSize(): number {
	if (typeof window === "undefined") return 16;
	try {
		const raw = Number(localStorage.getItem(LS_CHAT_FONT_SIZE));
		return Number.isFinite(raw) && raw >= 12 && raw <= 22 ? Math.round(raw) : 16;
	} catch {
		return 16;
	}
}

function loadViewerFontSize(): number {
	if (typeof window === "undefined") return 14;
	try {
		const raw = Number(localStorage.getItem(LS_VIEWER_FONT_SIZE));
		return Number.isFinite(raw) && raw >= 11 && raw <= 22 ? Math.round(raw) : 14;
	} catch {
		return 14;
	}
}

function loadAccentInlineCode(): boolean {
	if (typeof window === "undefined") return false;
	try {
		return localStorage.getItem(LS_ACCENT_INLINE_CODE) === "true";
	} catch {
		return false;
	}
}

function loadGroupedToolDisplay(): boolean {
	if (typeof window === "undefined") return true;
	try {
		const v = localStorage.getItem(LS_GROUPED_TOOL_DISPLAY);
		return v === null ? true : v === "true";
	} catch {
		return true;
	}
}

/** Trail card resting view: "justify" (collapsed per-step previews) or
 *  "full" (everything expanded). While a turn streams, trails always show
 *  Full regardless; this decides what they settle on afterwards. */
export type TrailViewMode = "full" | "justify";

function loadTrailDefaultView(): TrailViewMode {
	if (typeof window === "undefined") return "justify";
	try {
		const v = localStorage.getItem(LS_TRAIL_DEFAULT_VIEW);
		return v === "full" || v === "justify" ? v : "justify";
	} catch {
		return "justify";
	}
}

function loadStickyUserHeader(): boolean {
	if (typeof window === "undefined") return true;
	try {
		const v = localStorage.getItem(LS_STICKY_USER_HEADER);
		return v === null ? true : v === "true";
	} catch {
		return true;
	}
}

/** ChatGPT-style positioning: anchoring the newest user message near the top
 *  of the viewport when you send, with a dynamic spacer that shrinks as the
 *  reply streams in and normal bottom auto-scroll once it fills the screen. */
function loadFlyToTop(): boolean {
	if (typeof window === "undefined") return true;
	try {
		const v = localStorage.getItem(LS_FLY_TO_TOP);
		return v === null ? true : v === "true";
	} catch {
		return true;
	}
}

function loadShowTokenUsage(): boolean {
	if (typeof window === "undefined") return false;
	try {
		const v = localStorage.getItem(LS_SHOW_TOKEN_USAGE);
		return v === null ? false : v === "true";
	} catch {
		return false;
	}
}

function loadCompressImages(): boolean {
	if (typeof window === "undefined") return true;
	try {
		const v = localStorage.getItem(LS_COMPRESS_IMAGES);
		return v === null ? true : v === "true";
	} catch {
		return true;
	}
}

function loadShowThinking(): boolean {
	if (typeof window === "undefined") return false;
	try {
		const v = localStorage.getItem(LS_SHOW_THINKING);
		return v === null ? false : v === "true";
	} catch {
		return false;
	}
}

function loadShowTurnFiles(): boolean {
	if (typeof window === "undefined") return true;
	try {
		const v = localStorage.getItem(LS_SHOW_TURN_FILES);
		return v === null ? true : v === "true";
	} catch {
		return true;
	}
}

function loadShowTurnDuration(): boolean {
	if (typeof window === "undefined") return true;
	try {
		const v = localStorage.getItem(LS_SHOW_TURN_DURATION);
		return v === null ? true : v === "true";
	} catch {
		return true;
	}
}

function loadSwipeToOpenSidebar(): boolean {
	if (typeof window === "undefined") return true;
	try {
		const v = localStorage.getItem(LS_SWIPE_TO_OPEN_SIDEBAR);
		return v === null ? true : v === "true";
	} catch {
		return true;
	}
}

export interface PreferencesState {
	stickyUserHeader: boolean;
	setStickyUserHeader: (enabled: boolean) => void;
	flyToTop: boolean;
	setFlyToTop: (enabled: boolean) => void;
	showTokenUsage: boolean;
	setShowTokenUsage: (enabled: boolean) => void;
	compressImages: boolean;
	setCompressImages: (enabled: boolean) => void;
	showThinking: boolean;
	setShowThinking: (enabled: boolean) => void;
	/** openkot-style tool trail grouping (one Trail card per turn, interstitial
	 *  text collapsed into justification previews). */
	groupedToolDisplay: boolean;
	setGroupedToolDisplay: (enabled: boolean) => void;
	/** Trail card resting view (Justify = collapsed per-step previews, Full =
	 *  everything expanded). Streaming turns always show Full regardless. */
	trailDefaultView: TrailViewMode;
	setTrailDefaultView: (view: TrailViewMode) => void;
	/** Turn-written-file chips under each reply. */
	showTurnFiles: boolean;
	setShowTurnFiles: (enabled: boolean) => void;
	/** Per-turn elapsed duration beside the Trail header (default off). */
	showTurnDuration: boolean;
	setShowTurnDuration: (enabled: boolean) => void;
	/** Horizontal swipe (left/right) on touch screens opens/collapses the sidebar. */
	swipeToOpenSidebar: boolean;
	setSwipeToOpenSidebar: (enabled: boolean) => void;
	/** Color inline code snippets with the theme accent color. */
	accentInlineCode: boolean;
	setAccentInlineCode: (enabled: boolean) => void;
	/** Chat prose font size (12–22px). */
	chatFontSize: number;
	setChatFontSize: (size: number) => void;
	/** File editor & rendered viewer font size (11–22px). */
	viewerFontSize: number;
	setViewerFontSize: (size: number) => void;
	/** Live server-backed permission guard toggle (ask before destructive shell commands). */
	permissionGuardEnabled: boolean;
	setPermissionGuardEnabled: (enabled: boolean) => void;
}

export const usePreferencesStore = create<PreferencesState>((set) => ({
	stickyUserHeader: loadStickyUserHeader(),
	flyToTop: loadFlyToTop(),
	showTokenUsage: loadShowTokenUsage(),

	setStickyUserHeader: (enabled) => {
		try {
			localStorage.setItem(LS_STICKY_USER_HEADER, String(enabled));
		} catch {
			// private mode
		}
		set({ stickyUserHeader: enabled });
	},

	setFlyToTop: (enabled) => {
		try {
			localStorage.setItem(LS_FLY_TO_TOP, String(enabled));
		} catch {
			// private mode
		}
		set({ flyToTop: enabled });
	},

	setShowTokenUsage: (enabled) => {
		try {
			localStorage.setItem(LS_SHOW_TOKEN_USAGE, String(enabled));
		} catch {
			// private mode
		}
		set({ showTokenUsage: enabled });
	},

	compressImages: loadCompressImages(),

	setCompressImages: (enabled) => {
		try {
			localStorage.setItem(LS_COMPRESS_IMAGES, String(enabled));
		} catch {
			// private mode
		}
		set({ compressImages: enabled });
	},

	showThinking: loadShowThinking(),
	groupedToolDisplay: loadGroupedToolDisplay(),

	setShowThinking: (enabled) => {
		try {
			localStorage.setItem(LS_SHOW_THINKING, String(enabled));
		} catch {
			// private mode
		}
		set({ showThinking: enabled });
	},

	setGroupedToolDisplay: (enabled) => {
		try {
			localStorage.setItem(LS_GROUPED_TOOL_DISPLAY, String(enabled));
		} catch {
			// private mode
		}
		set({ groupedToolDisplay: enabled });
	},

	trailDefaultView: loadTrailDefaultView(),

	setTrailDefaultView: (view) => {
		const v: TrailViewMode = view === "full" ? "full" : "justify";
		try {
			localStorage.setItem(LS_TRAIL_DEFAULT_VIEW, v);
		} catch {
			// private mode
		}
		set({ trailDefaultView: v });
	},

	showTurnFiles: loadShowTurnFiles(),

	setShowTurnFiles: (enabled) => {
		try {
			localStorage.setItem(LS_SHOW_TURN_FILES, String(enabled));
		} catch {
			// private mode
		}
		set({ showTurnFiles: enabled });
	},

	showTurnDuration: loadShowTurnDuration(),

	setShowTurnDuration: (enabled) => {
		try {
			localStorage.setItem(LS_SHOW_TURN_DURATION, String(enabled));
		} catch {
			// private mode
		}
		set({ showTurnDuration: enabled });
	},

	swipeToOpenSidebar: loadSwipeToOpenSidebar(),

	setSwipeToOpenSidebar: (enabled) => {
		try {
			localStorage.setItem(LS_SWIPE_TO_OPEN_SIDEBAR, String(enabled));
		} catch {
			// private mode
		}
		set({ swipeToOpenSidebar: enabled });
	},

	accentInlineCode: loadAccentInlineCode(),

	setAccentInlineCode: (enabled) => {
		try {
			localStorage.setItem(LS_ACCENT_INLINE_CODE, String(enabled));
		} catch {
			// private mode
		}
		if (typeof document !== "undefined") {
			document.documentElement.setAttribute(
				"data-accent-inline-code",
				String(enabled),
			);
		}
		set({ accentInlineCode: enabled });
	},

	chatFontSize: loadChatFontSize(),

	setChatFontSize: (size) => {
		const clamped = clampChatFontSize(size);
		try {
			localStorage.setItem(LS_CHAT_FONT_SIZE, String(clamped));
		} catch {
			// private mode
		}
		applyChatFontSizeCss(clamped);
		set({ chatFontSize: clamped });
	},

	viewerFontSize: loadViewerFontSize(),

	setViewerFontSize: (size) => {
		const clamped = clampViewerFontSize(size);
		try {
			localStorage.setItem(LS_VIEWER_FONT_SIZE, String(clamped));
		} catch {
			// private mode
		}
		applyViewerFontSizeCss(clamped);
		set({ viewerFontSize: clamped });
	},

	permissionGuardEnabled: true,

	setPermissionGuardEnabled: (enabled) => {
		set({ permissionGuardEnabled: enabled });
	},
}));
