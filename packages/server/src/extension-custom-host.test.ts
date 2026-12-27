import { describe, expect, it } from "vitest";
import {
  cancelCustomSurfacesForSession,
  capAnsiLine,
  closeCustomSurface,
  createCustomHostTheme,
  createKeybindingsStub,
  getActiveCustomSurfacesForSession,
  openCustomSurface,
  resizeCustomSurface,
  sendCustomSurfaceInput,
} from "./extension-custom-host.js";

describe("extension-custom-host", () => {
  it("opens a surface, renders frames, forwards input, and resolves done()", async () => {
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    let selected = 0;

    const resultPromise = openCustomSurface<string>(
      "sess-custom-1",
      (ev) => events.push(ev),
      (tui, _theme, _kb, done) => ({
        render: () => [`> item ${selected}`],
        handleInput: (data: string) => {
          if (data === "\x1b[B") selected++;
          if (data === "\r") done(`picked-${selected}`);
          (tui as { requestRender: () => void }).requestRender();
        },
      }),
    );

    // Wait for async factory to emit initial open event.
    await new Promise((r) => setTimeout(r, 10));
    const openEvent = events.find((e) => e.type === "extension_custom_open");
    expect(openEvent).toBeDefined();
    const surfaceId = String(openEvent?.surfaceId);
    expect(openEvent?.lines).toEqual(["> item 0"]);

    expect(getActiveCustomSurfacesForSession("sess-custom-1")).toHaveLength(1);
    expect(resizeCustomSurface("sess-custom-1", surfaceId, 100, 30)).toBe(true);
    expect(sendCustomSurfaceInput("sess-custom-1", surfaceId, "\x1b[B")).toBe(true);
    expect(sendCustomSurfaceInput("sess-custom-1", surfaceId, "\r")).toBe(true);

    const result = await resultPromise;
    expect(result).toBe("picked-1");
    expect(getActiveCustomSurfacesForSession("sess-custom-1")).toHaveLength(0);
    expect(events.some((e) => e.type === "extension_custom_dismiss" && e.reason === "done")).toBe(true);
  });

  it("closes immediately on Esc button when component has no handleInput", async () => {
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    let disposed = false;

    const resultPromise = openCustomSurface<undefined>(
      "sess-custom-2",
      (ev) => events.push(ev),
      () => ({
        render: () => ["read-only"],
        dispose: () => {
          disposed = true;
        },
      }),
    );

    await new Promise((r) => setTimeout(r, 10));
    const surfaceId = String(events.find((e) => e.type === "extension_custom_open")?.surfaceId);
    expect(closeCustomSurface("sess-custom-2", surfaceId)).toBe(true);
    expect(await resultPromise).toBeUndefined();
    expect(disposed).toBe(true);
    expect(events.some((e) => e.type === "extension_custom_dismiss" && e.reason === "cancelled")).toBe(true);
  });

  it("cancels active surfaces on session teardown", async () => {
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const resultPromise = openCustomSurface<undefined>(
      "sess-custom-3",
      (ev) => events.push(ev),
      () => ({ render: () => ["live"] }),
    );
    await new Promise((r) => setTimeout(r, 10));
    cancelCustomSurfacesForSession("sess-custom-3");
    expect(await resultPromise).toBeUndefined();
    expect(getActiveCustomSurfacesForSession("sess-custom-3")).toHaveLength(0);
  });

  it("caps long ANSI lines without slicing escape sequences and supports theme/keybindings", () => {
    const line = `\x1b[36m${"x".repeat(50)}\x1b[0m`;
    const capped = capAnsiLine(line, 12);
    expect(capped.endsWith("\x1b[0m")).toBe(true);

    const theme = createCustomHostTheme() as { fg: (t: string, s: string) => string };
    expect(theme.fg("accent", "hi")).toContain("hi");

    const kb = createKeybindingsStub() as { matches: (d: string, k: string) => boolean };
    expect(kb.matches("\x1b[B", "tui.select.down")).toBe(true);
    expect(kb.matches("\x1b", "tui.select.cancel")).toBe(true);
    expect(kb.matches("x", "tui.select.cancel")).toBe(false);
  });
});
