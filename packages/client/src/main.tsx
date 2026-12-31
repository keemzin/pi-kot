import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { getSavedTheme, getSavedAccent, applyTheme } from "./lib/theme";
import { fetchAndApplyUiSettings } from "./lib/apply-ui-settings";
import { usePreferencesStore, applyChatFontSizeCss, applyViewerFontSizeCss } from "./stores/preferences-store";
import { I18nProvider } from "./hooks/useI18n";
import "./styles/themes.css";

// Apply saved theme + accent + font sizes before first render (no flash)
applyTheme(getSavedTheme(), getSavedAccent());
applyChatFontSizeCss(usePreferencesStore.getState().chatFontSize);
applyViewerFontSizeCss(usePreferencesStore.getState().viewerFontSize);
try {
  if (localStorage.getItem("pi-kot/accent-inline-code") === "true") {
    document.documentElement.setAttribute("data-accent-inline-code", "true");
  }
} catch {}

// Pre-fetch server settings and apply before/during initial render
void fetchAndApplyUiSettings();

const root = document.getElementById("root");
if (root === null) throw new Error("root element not found");

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);

// Register minimal network-only service worker for PWA installability
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
