import { describe, expect, it } from "vitest";
import { computeSelectionPopoverPosition, formatSelectionAsQuote } from "./ChatSelectionPopover";

describe("computeSelectionPopoverPosition", () => {
  it("positions above the selection on desktop when there is room", () => {
    const pos = computeSelectionPopoverPosition({
      rect: { top: 200, bottom: 220, left: 300, width: 100 },
      viewportWidth: 1200,
      viewportHeight: 800,
      isTouch: false,
    });
    expect(pos).toEqual({ top: 192, left: 350, below: false, dock: false });
  });

  it("flips below the selection on desktop when near the top edge", () => {
    const pos = computeSelectionPopoverPosition({
      rect: { top: 30, bottom: 50, left: 300, width: 100 },
      viewportWidth: 1200,
      viewportHeight: 800,
      isTouch: false,
    });
    expect(pos).toEqual({ top: 58, left: 350, below: true, dock: false });
  });

  it("positions below the selection on touch clearing drag handles", () => {
    const pos = computeSelectionPopoverPosition({
      rect: { top: 300, bottom: 324, left: 100, width: 40 },
      viewportWidth: 390,
      viewportHeight: 844,
      isTouch: true,
    });
    expect(pos).toEqual({ top: 368, left: 120, below: true, dock: false });
  });

  it("places above the native toolbar on touch when selection is near the bottom", () => {
    const pos = computeSelectionPopoverPosition({
      rect: { top: 720, bottom: 744, left: 100, width: 40 },
      viewportWidth: 390,
      viewportHeight: 844,
      isTouch: true,
    });
    expect(pos).toEqual({ top: 642, left: 120, below: false, dock: false });
  });

  it("docks above the composer on touch for a full-screen selection", () => {
    const pos = computeSelectionPopoverPosition({
      rect: { top: 80, bottom: 760, left: 20, width: 350 },
      viewportWidth: 390,
      viewportHeight: 844,
      isTouch: true,
    });
    expect(pos).toEqual({ top: 0, left: 195, below: false, dock: true });
  });

  it("clamps horizontal position within narrow viewports", () => {
    const leftPos = computeSelectionPopoverPosition({
      rect: { top: 300, bottom: 320, left: 4, width: 20 },
      viewportWidth: 390,
      viewportHeight: 844,
      isTouch: true,
    });
    expect(leftPos.left).toBe(102);

    const rightPos = computeSelectionPopoverPosition({
      rect: { top: 300, bottom: 320, left: 370, width: 16 },
      viewportWidth: 390,
      viewportHeight: 844,
      isTouch: true,
    });
    expect(rightPos.left).toBe(288);
  });
});

describe("formatSelectionAsQuote", () => {
  it("prefixes non-empty lines with '> ' and blank lines with '>'", () => {
    expect(formatSelectionAsQuote("Web\n\n  web_search — ranked")).toBe(
      "> Web\n>\n>   web_search — ranked\n\n",
    );
  });
});
