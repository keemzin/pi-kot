import { useState, useEffect, useCallback, useRef } from "react";
import {
	getSavedTheme,
	getSavedAccent,
	applyTheme,
	themes,
	accents,
	THEME_MIGRATIONS,
	type ThemeMode,
} from "../../lib/theme";
import { getUiSettings, updateUiSettings } from "../../lib/api-client";
import { usePreferencesStore } from "../../stores/preferences-store";
import { useI18n } from "../../hooks/useI18n";
import { MessageSquare, Palette, RotateCcw, Type } from "lucide-react";
import { SettingCard, SettingRow, SettingToggle, SettingDivider } from "./shared";

type UiSettings = {
	theme?: string;
	accent?: string;
	userBubbleColor?: string | null;
	userBubbleTextColor?: string | null;
	userBubbleBorderColor?: string | null;
	accentInlineCode?: boolean;
	chatFontSize?: number;
	viewerFontSize?: number;
};

// ── Apply user bubble overrides to CSS :root ──
function applyBubbleOverrides(
	bg: string | null | undefined,
	text: string | null | undefined,
	border: string | null | undefined,
) {
	const root = document.documentElement;
	if (bg) root.style.setProperty("--user-bubble", bg);
	else root.style.removeProperty("--user-bubble");
	if (text) root.style.setProperty("--user-bubble-text", text);
	else root.style.removeProperty("--user-bubble-text");
	if (border) root.style.setProperty("--user-bubble-border", border);
	else root.style.removeProperty("--user-bubble-border");
}

// ── localStorage keys for bubble color fallback ──
const LS_BUBBLE_BG = "pi-kot/user-bubble-bg";
const LS_BUBBLE_TEXT = "pi-kot/user-bubble-text";
const LS_BUBBLE_BORDER = "pi-kot/user-bubble-border";

function loadLocalBubble(key: string): string | null {
	try {
		const v = localStorage.getItem(key);
		return v !== null ? v : null;
	} catch {
		return null;
	}
}

function saveLocalBubble(key: string, value: string | null | undefined): void {
	try {
		if (value) localStorage.setItem(key, value);
		else localStorage.removeItem(key);
	} catch {
		/* private mode */
	}
}

// ── Preset bubble colors ──
const BUBBLE_PRESETS = [
	{ name: "Accent", bg: null, text: null, border: null },
	{ name: "Blue", bg: "#1e40af", text: "#dbeafe", border: "#3b82f6" },
	{ name: "Violet", bg: "#5b21b6", text: "#ede9fe", border: "#8b5cf6" },
	{ name: "Emerald", bg: "#065f46", text: "#d1fae5", border: "#10b981" },
	{ name: "Amber", bg: "#92400e", text: "#fef3c7", border: "#f59e0b" },
	{ name: "Rose", bg: "#9f1239", text: "#ffe4e6", border: "#f43f5e" },
	{ name: "Teal", bg: "#115e59", text: "#ccfbf1", border: "#14b8a8" },
	{ name: "Orange", bg: "#9a3412", text: "#ffedd5", border: "#f97316" },
	{ name: "Slate", bg: "#334155", text: "#f1f5f9", border: "#64748b" },
	{ name: "White", bg: "#ffffff", text: "#000000", border: "#64748b" },
	{ name: "Black", bg: "#000000", text: "#ffffff", border: "#000000" },
	{
		name: "Custom",
		bg: "__custom__",
		text: "__custom__",
		border: "__custom__",
	},
];

// Module-level flag so revisiting Appearance doesn't flash "Local only" → "Saved".
let _appearanceSyncedOnce = false;

export function AppearanceTab() {
	const { t } = useI18n();
	const [theme, setTheme] = useState<ThemeMode>(() => getSavedTheme());
	const [accent, setAccent] = useState(() => getSavedAccent());
	const [serverSynced, setServerSynced] = useState(_appearanceSyncedOnce);

	// ── Visual toggle state ──
	const zAccentInline = usePreferencesStore((s) => s.accentInlineCode);
	const zSetAccentInline = usePreferencesStore((s) => s.setAccentInlineCode);
	const [accentInlineCode, setAccentInlineCode] = useState(zAccentInline);

	// ── Font sizes state ──
	const chatFontSize = usePreferencesStore((s) => s.chatFontSize);
	const setChatFontSize = usePreferencesStore((s) => s.setChatFontSize);
	const viewerFontSize = usePreferencesStore((s) => s.viewerFontSize);
	const setViewerFontSize = usePreferencesStore((s) => s.setViewerFontSize);
	const typoPersistTimerRef = useRef<number | null>(null);
	const pendingTypoPatchRef = useRef<UiSettings | null>(null);

	const flushTypoPersist = useCallback(() => {
		if (typoPersistTimerRef.current !== null) {
			window.clearTimeout(typoPersistTimerRef.current);
			typoPersistTimerRef.current = null;
		}
		const patch = pendingTypoPatchRef.current;
		if (patch) {
			pendingTypoPatchRef.current = null;
			updateUiSettings(patch).catch(() => {});
		}
	}, []);

	useEffect(() => flushTypoPersist, [flushTypoPersist]);

	// ── User bubble (use ref to avoid stale closure in updateBubbleColor) ──
	const [bubbleBg, setBubbleBg] = useState<string | null>(() =>
		loadLocalBubble(LS_BUBBLE_BG),
	);
	const [bubbleText, setBubbleText] = useState<string | null>(() =>
		loadLocalBubble(LS_BUBBLE_TEXT),
	);
	const [bubbleBorder, setBubbleBorder] = useState<string | null>(() =>
		loadLocalBubble(LS_BUBBLE_BORDER),
	);
	const [selectedPreset, setSelectedPreset] = useState(() => {
		const bg = loadLocalBubble(LS_BUBBLE_BG);
		const text = loadLocalBubble(LS_BUBBLE_TEXT);
		const border = loadLocalBubble(LS_BUBBLE_BORDER);
		const idx = BUBBLE_PRESETS.findIndex(
			(p) => p.bg === bg && p.text === text && p.border === border,
		);
		return idx >= 0 ? idx : BUBBLE_PRESETS.length - 1;
	});
	const bubbleRef = useRef({
		bg: bubbleBg,
		text: bubbleText,
		border: bubbleBorder,
	});
	const bubblePersistTimerRef = useRef<number | null>(null);
	const pendingBubblePatchRef = useRef<UiSettings | null>(null);

	const flushBubblePersist = useCallback(() => {
		if (bubblePersistTimerRef.current !== null) {
			window.clearTimeout(bubblePersistTimerRef.current);
			bubblePersistTimerRef.current = null;
		}
		const patch = pendingBubblePatchRef.current;
		if (patch) {
			pendingBubblePatchRef.current = null;
			updateUiSettings(patch).catch(() => {});
		}
	}, []);

	useEffect(() => flushBubblePersist, [flushBubblePersist]);

	// ── Load server settings on mount ──
	useEffect(() => {
		let cancelled = false;
		getUiSettings()
			.then((server: UiSettings) => {
				if (cancelled) return;
				_appearanceSyncedOnce = true;
				setServerSynced(true);

				// Theme + accent (save both together)
				const rawTheme = server.theme;
				// Handle old theme names from server
				const migratedTheme =
					rawTheme && THEME_MIGRATIONS[rawTheme]
						? THEME_MIGRATIONS[rawTheme]
						: rawTheme;
				const t =
					migratedTheme && themes.some((t) => t.id === migratedTheme)
						? (migratedTheme as ThemeMode)
						: getSavedTheme();
				const a =
					server.accent && accents.some((a) => a.id === server.accent)
						? server.accent
						: getSavedAccent();
				setTheme((prev) => (prev === t ? prev : t));
				setAccent((prev) => (prev === a ? prev : a));
				applyTheme(t, a);

				// Also persist theme+accent to server if they don't exist yet
				if (!server.theme || !server.accent) {
					persist({ theme: t, accent: a });
				}

				if (typeof server.accentInlineCode === "boolean") {
					setAccentInlineCode((prev) =>
						prev === server.accentInlineCode ? prev : server.accentInlineCode!,
					);
					if (usePreferencesStore.getState().accentInlineCode !== server.accentInlineCode) {
						zSetAccentInline(server.accentInlineCode);
					}
				}

				if (typeof server.chatFontSize === "number" && Number.isFinite(server.chatFontSize)) {
					if (usePreferencesStore.getState().chatFontSize !== server.chatFontSize) {
						setChatFontSize(server.chatFontSize);
					}
				}
				if (typeof server.viewerFontSize === "number" && Number.isFinite(server.viewerFontSize)) {
					if (usePreferencesStore.getState().viewerFontSize !== server.viewerFontSize) {
						setViewerFontSize(server.viewerFontSize);
					}
				}

				// Bubble overrides — use server value, or fallback to localStorage, or null
				const bg =
					server.userBubbleColor !== undefined
						? server.userBubbleColor
						: loadLocalBubble(LS_BUBBLE_BG);
				const text =
					server.userBubbleTextColor !== undefined
						? server.userBubbleTextColor
						: loadLocalBubble(LS_BUBBLE_TEXT);
				const border =
					server.userBubbleBorderColor !== undefined
						? server.userBubbleBorderColor
						: loadLocalBubble(LS_BUBBLE_BORDER);
				const curBg = loadLocalBubble(LS_BUBBLE_BG);
				const curText = loadLocalBubble(LS_BUBBLE_TEXT);
				const curBorder = loadLocalBubble(LS_BUBBLE_BORDER);
				bubbleRef.current = { bg, text, border };
				setBubbleBg((prev) => (prev === bg ? prev : bg));
				setBubbleText((prev) => (prev === text ? prev : text));
				setBubbleBorder((prev) => (prev === border ? prev : border));
				if (bg !== curBg || text !== curText || border !== curBorder) {
					applyBubbleOverrides(bg, text, border);
				}

				// Sync server values to localStorage for future fallback
				saveLocalBubble(LS_BUBBLE_BG, bg);
				saveLocalBubble(LS_BUBBLE_TEXT, text);
				saveLocalBubble(LS_BUBBLE_BORDER, border);

				const matchIdx = BUBBLE_PRESETS.findIndex(
					(p) => p.bg === bg && p.text === text && p.border === border,
				);
				const nextPreset = matchIdx >= 0 ? matchIdx : BUBBLE_PRESETS.length - 1;
				setSelectedPreset((prev) => (prev === nextPreset ? prev : nextPreset));
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []); // eslint-disable-line react-hooks/exhaustive-deps

	// Keep ref synced with latest rendered state
	useEffect(() => {
		bubbleRef.current = { bg: bubbleBg, text: bubbleText, border: bubbleBorder };
	}, [bubbleBg, bubbleText, bubbleBorder]);

	const persist = useCallback((patch: UiSettings) => {
		updateUiSettings(patch).catch(() => {});
	}, []);

	const selectTheme = (t: ThemeMode) => {
		setTheme(t);
		applyTheme(t, accent);
		// Save theme + accent together so both are persisted
		persist({ theme: t, accent });
	};

	const selectAccent = (id: string) => {
		setAccent(id);
		applyTheme(theme, id);
		persist({ accent: id, theme });
	};

	const toggleAccentInlineCode = (val: boolean) => {
		setAccentInlineCode(val);
		zSetAccentInline(val);
		persist({ accentInlineCode: val });
	};

	const updateChatFontSize = (next: number) => {
		setChatFontSize(next);
		pendingTypoPatchRef.current = { ...pendingTypoPatchRef.current, chatFontSize: next };
		if (typoPersistTimerRef.current !== null) {
			window.clearTimeout(typoPersistTimerRef.current);
		}
		typoPersistTimerRef.current = window.setTimeout(flushTypoPersist, 250);
	};

	const updateViewerFontSize = (next: number) => {
		setViewerFontSize(next);
		pendingTypoPatchRef.current = { ...pendingTypoPatchRef.current, viewerFontSize: next };
		if (typoPersistTimerRef.current !== null) {
			window.clearTimeout(typoPersistTimerRef.current);
		}
		typoPersistTimerRef.current = window.setTimeout(flushTypoPersist, 250);
	};

	const resetFontSizes = () => {
		setChatFontSize(16);
		setViewerFontSize(14);
		if (typoPersistTimerRef.current !== null) {
			window.clearTimeout(typoPersistTimerRef.current);
			typoPersistTimerRef.current = null;
		}
		pendingTypoPatchRef.current = null;
		persist({ chatFontSize: 16, viewerFontSize: 14 });
	};

	const isDefaultFontSizes = chatFontSize === 16 && viewerFontSize === 14;

	const selectBubblePreset = (idx: number) => {
		const p = BUBBLE_PRESETS[idx];
		setSelectedPreset(idx);
		if (p.bg === "__custom__") return;
		if (bubblePersistTimerRef.current !== null) {
			window.clearTimeout(bubblePersistTimerRef.current);
			bubblePersistTimerRef.current = null;
		}
		pendingBubblePatchRef.current = null;
		bubbleRef.current = { bg: p.bg, text: p.text, border: p.border };
		setBubbleBg(p.bg);
		setBubbleText(p.text);
		setBubbleBorder(p.border);
		applyBubbleOverrides(p.bg, p.text, p.border);
		saveLocalBubble(LS_BUBBLE_BG, p.bg);
		saveLocalBubble(LS_BUBBLE_TEXT, p.text);
		saveLocalBubble(LS_BUBBLE_BORDER, p.border);
		persist({
			userBubbleColor: p.bg,
			userBubbleTextColor: p.text,
			userBubbleBorderColor: p.border,
		});
	};

	const updateBubbleColor = (
		field: "bg" | "text" | "border",
		value: string,
	) => {
		const normalized = value.trim() === "" ? null : value;
		// Update ref synchronously so rapid edits never read stale state.
		const cur = bubbleRef.current;
		const bg = field === "bg" ? normalized : cur.bg;
		const text = field === "text" ? normalized : cur.text;
		const border = field === "border" ? normalized : cur.border;
		bubbleRef.current = { bg, text, border };
		if (field === "bg") setBubbleBg(bg);
		if (field === "text") setBubbleText(text);
		if (field === "border") setBubbleBorder(border);
		setSelectedPreset(BUBBLE_PRESETS.length - 1);
		applyBubbleOverrides(bg, text, border);
		saveLocalBubble(LS_BUBBLE_BG, bg);
		saveLocalBubble(LS_BUBBLE_TEXT, text);
		saveLocalBubble(LS_BUBBLE_BORDER, border);
		// Debounce server writes while dragging the native color picker.
		pendingBubblePatchRef.current = {
			userBubbleColor: bg,
			userBubbleTextColor: text,
			userBubbleBorderColor: border,
		};
		if (bubblePersistTimerRef.current !== null) {
			window.clearTimeout(bubblePersistTimerRef.current);
		}
		bubblePersistTimerRef.current = window.setTimeout(flushBubblePersist, 150);
	};

	const resetBubble = () => {
		if (bubblePersistTimerRef.current !== null) {
			window.clearTimeout(bubblePersistTimerRef.current);
			bubblePersistTimerRef.current = null;
		}
		pendingBubblePatchRef.current = null;
		bubbleRef.current = { bg: null, text: null, border: null };
		setBubbleBg(null);
		setBubbleText(null);
		setBubbleBorder(null);
		setSelectedPreset(0);
		applyBubbleOverrides(null, null, null);
		saveLocalBubble(LS_BUBBLE_BG, null);
		saveLocalBubble(LS_BUBBLE_TEXT, null);
		saveLocalBubble(LS_BUBBLE_BORDER, null);
		persist({
			userBubbleColor: null,
			userBubbleTextColor: null,
			userBubbleBorderColor: null,
		});
	};

	return (
		<div className="settings-fields">
			{/* Server sync status banner */}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					padding: "8px 12px",
					borderRadius: "var(--radius-sm)",
					background: "var(--bg-glass)",
					border: "1px solid var(--border)",
					fontSize: 12,
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
					<span
						style={{
							width: 8,
							height: 8,
							borderRadius: "50%",
							background: serverSynced
								? "var(--success, #34d399)"
								: "var(--warning, #fbbf24)",
						}}
					/>
					<span style={{ color: "var(--text-secondary)" }}>
						{serverSynced
							? t("settings.appearance.preferencesSaved")
							: t("settings.appearance.preferencesLocal")}
					</span>
				</div>
			</div>

			{/* Card 1: Theme & Palette */}
			<SettingCard
				icon={<Palette size={15} />}
				title={`${t("settings.appearance.theme")} & ${t("settings.appearance.accent")}`}
				subtitle="Customize theme modes and system accent highlights"
			>
				<div className="settings-item-row stacked">
					<div className="settings-item-info">
						<div className="settings-item-label">{t("settings.appearance.theme")}</div>
						<div className="settings-item-desc">
							Select dark, light, or warm editor color palettes
						</div>
					</div>
					<div className="settings-theme-grid">
						{themes.map((th) => (
							<button
								key={th.id}
								type="button"
								className={`settings-theme-card ${theme === th.id ? "active" : ""}`}
								onClick={() => selectTheme(th.id as ThemeMode)}
							>
								<span className="settings-theme-icon">{th.icon}</span>
								<span>{th.name}</span>
							</button>
						))}
					</div>
				</div>

				<SettingDivider />

				<div className="settings-item-row stacked">
					<div className="settings-item-info">
						<div className="settings-item-label">{t("settings.appearance.accent")}</div>
						<div className="settings-item-desc">
							Focus rings, active tabs, buttons, and highlighted indicators
						</div>
					</div>
					<div className="settings-accents-row">
						{accents.map((a) => (
							<button
								key={a.id}
								type="button"
								onClick={() => selectAccent(a.id)}
								title={a.name}
								className={`settings-accent-dot ${accent === a.id ? "active" : ""}`}
								style={{ backgroundColor: a.color }}
							/>
						))}
					</div>
				</div>
			</SettingCard>

			{/* Card 2: Message Bubble Style */}
			<SettingCard
				icon={<MessageSquare size={15} />}
				title={t("settings.appearance.yourMessageBubble")}
				subtitle="Customize the color scheme and appearance of your user prompts"
				action={
					selectedPreset !== 0 ? (
						<button
							type="button"
							onClick={resetBubble}
							className="settings-btn settings-btn-xs"
							title={t("settings.appearance.resetDefaults")}
						>
							<RotateCcw size={11} />
							<span>{t("settings.appearance.resetDefaults")}</span>
						</button>
					) : undefined
				}
			>
				{/* Presets */}
				<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
					{BUBBLE_PRESETS.map((p, i) => (
						<button
							key={p.name}
							type="button"
							onClick={() => selectBubblePreset(i)}
							className={`providers-filter-tab ${selectedPreset === i ? "active" : ""}`}
							style={{
								display: "inline-flex",
								alignItems: "center",
								gap: 6,
								border: `1px solid ${selectedPreset === i ? "var(--accent)" : "var(--border)"}`,
							}}
						>
							{p.bg !== "__custom__" && p.bg !== null && (
								<span
									style={{
										width: 10,
										height: 10,
										borderRadius: 2,
										background: p.bg,
										border: `1px solid ${p.border ?? "transparent"}`,
										flexShrink: 0,
									}}
								/>
							)}
							{p.name}
						</button>
					))}
				</div>

				{/* Live Preview & Custom Editor */}
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 12,
						padding: 12,
						borderRadius: "var(--radius-sm)",
						background: "var(--bg-glass-strong)",
						border: "1px solid var(--border)",
					}}
				>
					<div
						style={{
							display: "flex",
							justifyContent: "space-between",
							alignItems: "center",
						}}
					>
						<span
							style={{
								fontSize: 11,
								fontWeight: 600,
								color: "var(--text-dim)",
								textTransform: "uppercase",
								letterSpacing: "0.05em",
							}}
						>
							{t("settings.appearance.preview")}
						</span>
					</div>

					<div className="message-row user" style={{ padding: 0 }}>
						<div className="message-bubble user">
							{t("settings.appearance.previewUser")}
						</div>
					</div>
					<div className="message-row assistant" style={{ padding: 0 }}>
						<div
							className="message-bubble assistant"
							style={{ fontSize: 13, color: "var(--text-secondary)" }}
						>
							{t("settings.appearance.previewAssistant")}
						</div>
					</div>

					{selectedPreset === BUBBLE_PRESETS.length - 1 && (
						<div
							style={{
								display: "grid",
								gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
								gap: 10,
								marginTop: 6,
								paddingTop: 10,
								borderTop: "1px solid var(--border)",
							}}
						>
							{/* Background color */}
							<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
								<label
									style={{
										fontSize: 11,
										color: "var(--text-secondary)",
										fontWeight: 500,
									}}
								>
									{t("settings.appearance.background")}
								</label>
								<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
									<input
										type="color"
										value={bubbleBg ?? "#1e40af"}
										onChange={(e) => updateBubbleColor("bg", e.target.value)}
										style={{
											width: 28,
											height: 28,
											padding: 0,
											border: "1px solid var(--border)",
											borderRadius: 4,
											cursor: "pointer",
										}}
									/>
									<input
										type="text"
										value={bubbleBg ?? ""}
										onChange={(e) =>
											updateBubbleColor("bg", e.target.value || "")
										}
										placeholder="accent default"
										className="settings-input"
										style={{
											fontSize: 11,
											padding: "4px 8px",
											fontFamily: "var(--font-mono)",
										}}
									/>
								</div>
							</div>

							{/* Text color */}
							<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
								<label
									style={{
										fontSize: 11,
										color: "var(--text-secondary)",
										fontWeight: 500,
									}}
								>
									{t("settings.appearance.text")}
								</label>
								<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
									<input
										type="color"
										value={bubbleText ?? "#ffffff"}
										onChange={(e) => updateBubbleColor("text", e.target.value)}
										style={{
											width: 28,
											height: 28,
											padding: 0,
											border: "1px solid var(--border)",
											borderRadius: 4,
											cursor: "pointer",
										}}
									/>
									<input
										type="text"
										value={bubbleText ?? ""}
										onChange={(e) =>
											updateBubbleColor("text", e.target.value || "")
										}
										placeholder="accent default"
										className="settings-input"
										style={{
											fontSize: 11,
											padding: "4px 8px",
											fontFamily: "var(--font-mono)",
										}}
									/>
								</div>
							</div>

							{/* Border color */}
							<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
								<label
									style={{
										fontSize: 11,
										color: "var(--text-secondary)",
										fontWeight: 500,
									}}
								>
									{t("settings.appearance.border")}
								</label>
								<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
									<input
										type="color"
										value={bubbleBorder ?? "#3b82f6"}
										onChange={(e) =>
											updateBubbleColor("border", e.target.value)
										}
										style={{
											width: 28,
											height: 28,
											padding: 0,
											border: "1px solid var(--border)",
											borderRadius: 4,
											cursor: "pointer",
										}}
									/>
									<input
										type="text"
										value={bubbleBorder ?? ""}
										onChange={(e) =>
											updateBubbleColor("border", e.target.value || "")
										}
										placeholder="accent default"
										className="settings-input"
										style={{
											fontSize: 11,
											padding: "4px 8px",
											fontFamily: "var(--font-mono)",
										}}
									/>
								</div>
							</div>
						</div>
					)}
				</div>
			</SettingCard>

			{/* Card 3: Font Sizes */}
			<SettingCard
				icon={<Type size={15} />}
				title="Font Sizes"
				subtitle="Adjust text size for chat messages, code editor, and file viewer"
				action={
					!isDefaultFontSizes ? (
						<button
							type="button"
							className="settings-btn-subtle"
							onClick={resetFontSizes}
							title="Reset font sizes to default"
							style={{
								display: "inline-flex",
								alignItems: "center",
								gap: 4,
								fontSize: 11,
								padding: "4px 8px",
							}}
						>
							<RotateCcw size={12} />
							Reset
						</button>
					) : undefined
				}
			>
				<SettingRow
					label="Chat"
					hint="User bubbles & assistant replies (12px–22px)"
				>
					<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
						<input
							type="range"
							min={12}
							max={22}
							step={1}
							value={chatFontSize}
							onChange={(e) => updateChatFontSize(Number(e.target.value))}
							aria-label="Chat font size"
							style={{ width: 110, accentColor: "var(--accent)", cursor: "pointer" }}
						/>
						<span
							style={{
								fontSize: 12,
								fontFamily: "var(--font-mono)",
								color: "var(--text-primary)",
								minWidth: 34,
								textAlign: "right",
							}}
						>
							{chatFontSize}px
						</span>
					</div>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label="Editor & Viewer"
					hint="Raw code editor & rendered markdown (11px–22px)"
				>
					<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
						<input
							type="range"
							min={11}
							max={22}
							step={1}
							value={viewerFontSize}
							onChange={(e) => updateViewerFontSize(Number(e.target.value))}
							aria-label="Editor and viewer font size"
							style={{ width: 110, accentColor: "var(--accent)", cursor: "pointer" }}
						/>
						<span
							style={{
								fontSize: 12,
								fontFamily: "var(--font-mono)",
								color: "var(--text-primary)",
								minWidth: 34,
								textAlign: "right",
							}}
						>
							{viewerFontSize}px
						</span>
					</div>
				</SettingRow>

				<div
					style={{
						marginTop: 12,
						padding: "10px 12px",
						borderRadius: 10,
						border: "1px solid var(--border)",
						background: "var(--bg-solid)",
						display: "flex",
						flexDirection: "column",
						gap: 6,
					}}
				>
					<div style={{ display: "flex", justifyContent: "flex-end" }}>
						<div
							className="message-bubble user"
							style={{ maxWidth: "85%" }}
						>
							How does this look?
						</div>
					</div>
					<div className="message-bubble assistant">
						<p className="md-p" style={{ margin: 0 }}>
							Clean, readable prose synced across desktop and phone.
						</p>
					</div>
					<div
						style={{
							marginTop: 4,
							paddingTop: 6,
							borderTop: "1px solid var(--border)",
							fontFamily: "var(--font-mono)",
							fontSize: "calc(var(--viewer-font-size, 14px) - 1px)",
							color: "var(--text-secondary)",
						}}
					>
						const greeting = &quot;editor preview&quot;;
					</div>
				</div>
			</SettingCard>

			{/* Card 4: Typography & Code */}
			<SettingCard
				icon={<Palette size={15} />}
				title="Code Styling"
				subtitle="Visual accents for inline code inside messages"
			>
				<SettingRow
					label="Accent-colored inline code"
					hint="Color inline code snippets with your theme accent color"
				>
					<SettingToggle
						checked={accentInlineCode}
						onChange={toggleAccentInlineCode}
						ariaLabel="Accent-colored inline code"
					/>
				</SettingRow>
			</SettingCard>
		</div>
	);
}
