import { beforeEach, describe, expect, it } from "vitest";
import { applyServerUiSettings } from "./apply-ui-settings";
import { usePreferencesStore } from "../stores/preferences-store";

describe("applyServerUiSettings", () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      stickyUserHeader: true,
      flyToTop: true,
      showTokenUsage: false,
      compressImages: true,
      showThinking: false,
      groupedToolDisplay: true,
      trailDefaultView: "justify",
      showTurnFiles: true,
      swipeToOpenSidebar: true,
      accentInlineCode: false,
    });
  });

  it("hydrates all 10 preferences from server settings", () => {
    applyServerUiSettings({
      stickyUserHeader: false,
      flyToTop: false,
      showTokenUsage: true,
      compressImages: false,
      showThinking: true,
      groupedToolDisplay: false,
      trailDefaultView: "full",
      showTurnFiles: false,
      swipeToOpenSidebar: false,
      accentInlineCode: true,
    });

    const state = usePreferencesStore.getState();
    expect(state.stickyUserHeader).toBe(false);
    expect(state.flyToTop).toBe(false);
    expect(state.showTokenUsage).toBe(true);
    expect(state.compressImages).toBe(false);
    expect(state.showThinking).toBe(true);
    expect(state.groupedToolDisplay).toBe(false);
    expect(state.trailDefaultView).toBe("full");
    expect(state.showTurnFiles).toBe(false);
    expect(state.swipeToOpenSidebar).toBe(false);
    expect(state.accentInlineCode).toBe(true);
  });

  it("ignores invalid trailDefaultView values", () => {
    applyServerUiSettings({ trailDefaultView: "bogus" });
    expect(usePreferencesStore.getState().trailDefaultView).toBe("justify");
  });
});
