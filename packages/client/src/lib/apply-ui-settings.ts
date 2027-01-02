import { getSavedTheme, getSavedAccent, applyTheme, THEME_MIGRATIONS, type ThemeMode } from "./theme";
import {
  usePreferencesStore,
  applyChatFontSizeCss,
  applyViewerFontSizeCss,
  clampChatFontSize,
  clampViewerFontSize,
} from "../stores/preferences-store";
import { useFavoriteStore } from "../stores/favorite-store";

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

export function applyServerUiSettings(settings: Record<string, unknown> | null | undefined): void {
  if (!settings) return;

  // Apply theme + accent (migrate old theme names)
  const rawTheme = typeof settings.theme === "string" ? settings.theme : undefined;
  const migratedTheme = (rawTheme && THEME_MIGRATIONS[rawTheme] ? THEME_MIGRATIONS[rawTheme] : rawTheme) as ThemeMode | undefined;
  const accent = typeof settings.accent === "string" ? settings.accent : undefined;
  if (migratedTheme || accent) {
    applyTheme(migratedTheme ?? getSavedTheme(), accent ?? getSavedAccent());
  }

  // Apply toggle settings to zustand (components read from here)
  const { setState } = usePreferencesStore;
  if (typeof settings.stickyUserHeader === "boolean") {
    setState({ stickyUserHeader: settings.stickyUserHeader });
  }
  if (typeof settings.flyToTop === "boolean") {
    setState({ flyToTop: settings.flyToTop });
  }
  if (typeof settings.showTokenUsage === "boolean") {
    setState({ showTokenUsage: settings.showTokenUsage });
  }
  if (typeof settings.compressImages === "boolean") {
    setState({ compressImages: settings.compressImages });
  }
  if (typeof settings.showThinking === "boolean") {
    setState({ showThinking: settings.showThinking });
  }
  if (typeof settings.groupedToolDisplay === "boolean") {
    setState({ groupedToolDisplay: settings.groupedToolDisplay });
  }
  if (
    settings.trailDefaultView === "full" ||
    settings.trailDefaultView === "justify"
  ) {
    setState({ trailDefaultView: settings.trailDefaultView });
  }
  if (typeof settings.showTurnFiles === "boolean") {
    setState({ showTurnFiles: settings.showTurnFiles });
  }
  if (typeof settings.showTurnDuration === "boolean") {
    setState({ showTurnDuration: settings.showTurnDuration });
  }
  if (typeof settings.swipeToOpenSidebar === "boolean") {
    setState({ swipeToOpenSidebar: settings.swipeToOpenSidebar });
  }
  if (typeof settings.permissionGuardEnabled === "boolean") {
    setState({ permissionGuardEnabled: settings.permissionGuardEnabled });
  }
  if (typeof settings.accentInlineCode === "boolean") {
    setState({ accentInlineCode: settings.accentInlineCode });
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-accent-inline-code", String(settings.accentInlineCode));
    }
  }
  if (typeof settings.chatFontSize === "number" && Number.isFinite(settings.chatFontSize)) {
    const clamped = clampChatFontSize(settings.chatFontSize);
    setState({ chatFontSize: clamped });
    try { localStorage.setItem("pi-kot/chat-font-size", String(clamped)); } catch {}
    applyChatFontSizeCss(clamped);
  }
  if (typeof settings.viewerFontSize === "number" && Number.isFinite(settings.viewerFontSize)) {
    const clamped = clampViewerFontSize(settings.viewerFontSize);
    setState({ viewerFontSize: clamped });
    try { localStorage.setItem("pi-kot/viewer-font-size", String(clamped)); } catch {}
    applyViewerFontSizeCss(clamped);
  }

  // Apply favorite sessions
  if (Array.isArray(settings.favoriteSessions)) {
    const MIGRATED_KEY = "pi-kot/favorite-sessions-migrated";
    let migrated = false;
    try {
      migrated = Boolean(localStorage.getItem(MIGRATED_KEY));
    } catch {
      // private mode
    }
    const localFavs = useFavoriteStore.getState().favorites;

    if (!migrated && localFavs.length > 0 && settings.favoriteSessions.length === 0) {
      // First boot after upgrade: migrate existing local favorites to server
      useFavoriteStore.getState().setFavorites(localFavs, true);
    } else {
      // Server is authoritative across devices
      useFavoriteStore.getState().setFavorites(settings.favoriteSessions as string[], false);
    }
    try {
      localStorage.setItem(MIGRATED_KEY, "1");
    } catch {
      // private mode
    }
  }

  // Apply bubble overrides to CSS (remove when cleared/null so defaults show again)
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const bubbleBg = settings.userBubbleColor !== undefined ? (settings.userBubbleColor as string | null) : loadLocalBubble(LS_BUBBLE_BG);
    const bubbleText = settings.userBubbleTextColor !== undefined ? (settings.userBubbleTextColor as string | null) : loadLocalBubble(LS_BUBBLE_TEXT);
    const bubbleBorder = settings.userBubbleBorderColor !== undefined ? (settings.userBubbleBorderColor as string | null) : loadLocalBubble(LS_BUBBLE_BORDER);
    if (bubbleBg) root.style.setProperty("--user-bubble", bubbleBg);
    else root.style.removeProperty("--user-bubble");
    if (bubbleText) root.style.setProperty("--user-bubble-text", bubbleText);
    else root.style.removeProperty("--user-bubble-text");
    if (bubbleBorder) root.style.setProperty("--user-bubble-border", bubbleBorder);
    else root.style.removeProperty("--user-bubble-border");
  }
}

export async function fetchAndApplyUiSettings(): Promise<void> {
  try {
    const headers: Record<string, string> = {};
    try {
      const token = localStorage.getItem("pi-kot/auth-token");
      if (token) headers["Authorization"] = `Bearer ${token}`;
    } catch {}
    const res = await fetch("/api/v1/config/ui-settings", { headers });
    if (!res.ok) return;
    const settings = await res.json();
    applyServerUiSettings(settings);
  } catch {
    // offline or unauthenticated
  }
}
