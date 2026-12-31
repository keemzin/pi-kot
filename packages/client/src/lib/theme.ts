/**
 * Theme system — 2 layers:
 *   Theme: surface identity (dark, dark-warm, light, light-warm)
 *   Accent: a single primary color (everything else derives from it)
 */

export interface ThemeInfo {
  id: string;
  name: string;
  icon: string;
}

export interface AccentInfo {
  id: string;
  name: string;
  color: string;
}

export const themes: ThemeInfo[] = [
  { id: "dark",      name: "Dark",      icon: "🌙" },
  { id: "dusk",      name: "Dusk",      icon: "🌆" },
  { id: "dark-warm", name: "Dark Warm", icon: "🟤" },
  { id: "light",     name: "Light",     icon: "☀️" },
  { id: "light-warm",name: "Light Warm",icon: "📜" },
];

// ── Old theme name → new theme name migration ──
export const THEME_MIGRATIONS: Record<string, ThemeMode> = {
  "night": "dusk",
  "midnight": "dark",
  "dawn": "dark-warm",
  "flexoki-dark": "dark-warm",
  "monokai": "dark",
  "dracula": "dark",
  "nord": "dark",
  "bourbon": "dark-warm",
  "clean": "light",
  "terracotta": "light-warm",
  "sage": "light-warm",
  "flexoki-light": "light-warm",
};

export const accents: AccentInfo[] = [
  { id: "slate",   name: "Slate",   color: "#64748b" },
  { id: "blue",    name: "Blue",    color: "#2563eb" },
  { id: "violet",  name: "Violet",  color: "#7c3aed" },
  { id: "emerald", name: "Emerald", color: "#059669" },
  { id: "amber",   name: "Amber",   color: "#d97706" },
  { id: "rose",    name: "Rose",    color: "#e11d48" },
  { id: "teal",    name: "Teal",    color: "#0d9488" },
  { id: "orange",  name: "Orange",  color: "#ea580c" },
  { id: "flexoki", name: "Flexoki", color: "#da702c" },
];

export type ThemeMode = "dark" | "dusk" | "dark-warm" | "light" | "light-warm";

const THEME_BG_COLORS: Record<ThemeMode, string> = {
  dark: "#0a0a0a",
  dusk: "#212121",
  "dark-warm": "#171515",
  light: "#ffffff",
  "light-warm": "#fffdf4",
};

function syncThemeMeta(theme: ThemeMode): void {
  const color = THEME_BG_COLORS[theme];
  const isDark = theme === "dark" || theme === "dusk" || theme === "dark-warm";

  document.documentElement.style.colorScheme = isDark ? "dark" : "light";

  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas.length === 0) {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = color;
    document.head.appendChild(meta);
  } else {
    metas.forEach((m) => {
      m.content = color;
    });
  }

  let schemeMeta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!schemeMeta) {
    schemeMeta = document.createElement("meta");
    schemeMeta.name = "color-scheme";
    document.head.appendChild(schemeMeta);
  }
  schemeMeta.content = isDark ? "dark" : "light";

  const appleMeta = document.querySelector<HTMLMetaElement>(
    'meta[name="apple-mobile-web-app-status-bar-style"]',
  );
  if (appleMeta) {
    appleMeta.content = isDark ? "black-translucent" : "default";
  }
}

const STORAGE_KEY = "pi-kot-theme";
const STORAGE_ACCENT = "pi-kot-accent";

function defaults(): { theme: ThemeMode; accent: string } {
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  return { theme: prefersDark ? "dark" : "light", accent: "blue" };
}

export function getSavedTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (themes.some((t) => t.id === v)) return v as ThemeMode;
    // Check for old theme names
    if (v && v in THEME_MIGRATIONS) {
      const migrated = THEME_MIGRATIONS[v];
      // Immediately save the migrated value so next load is clean
      try { localStorage.setItem(STORAGE_KEY, migrated); } catch {}
      return migrated;
    }
  } catch {}
  return defaults().theme;
}

export function getSavedAccent(): string {
  try {
    const v = localStorage.getItem(STORAGE_ACCENT);
    if (v && accents.some((a) => a.id === v)) return v;
  } catch {}
  return defaults().accent;
}

let _themeSwitchRaf1 = 0;
let _themeSwitchRaf2 = 0;

export function applyTheme(theme: ThemeMode, accent?: string): void {
  const root = document.documentElement;
  const sameTheme = root.getAttribute("data-theme") === theme;
  const sameAccent = !accent || root.getAttribute("data-accent") === accent;

  try {
    localStorage.setItem(STORAGE_KEY, theme);
    if (accent) localStorage.setItem(STORAGE_ACCENT, accent);
  } catch {}

  // Always keep PWA theme-color / status bar in sync with the active theme.
  syncThemeMeta(theme);

  // Skip toggling `.theme-switching` and mutating attributes when nothing changed
  // so opening Appearance doesn't flash the whole page.
  if (sameTheme && sameAccent) return;

  root.classList.add("theme-switching");
  if (_themeSwitchRaf1) window.cancelAnimationFrame(_themeSwitchRaf1);
  if (_themeSwitchRaf2) window.cancelAnimationFrame(_themeSwitchRaf2);

  root.setAttribute("data-theme", theme);
  if (accent) {
    root.setAttribute("data-accent", accent);
  }

  _themeSwitchRaf1 = window.requestAnimationFrame(() => {
    _themeSwitchRaf1 = 0;
    _themeSwitchRaf2 = window.requestAnimationFrame(() => {
      _themeSwitchRaf2 = 0;
      root.classList.remove("theme-switching");
    });
  });
}
