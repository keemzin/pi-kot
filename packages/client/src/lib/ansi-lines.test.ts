import { describe, expect, it } from "vitest";
import { encodeKeyboardEvent, parseAnsiLine } from "./ansi-lines";

describe("ansi-lines", () => {
  it("parses SGR colors, bold, inverse, and reset", () => {
    const spans = parseAnsiLine("\x1b[1;36mhello\x1b[0m world \x1b[7minv\x1b[0m");
    expect(spans).toHaveLength(3);
    expect(spans[0]?.text).toBe("hello");
    expect(spans[0]?.style.bold).toBe(true);
    expect(spans[0]?.style.fg).toBeDefined();
    expect(spans[1]?.text).toBe(" world ");
    expect(spans[1]?.style.bold).toBeUndefined();
    expect(spans[2]?.text).toBe("inv");
    expect(spans[2]?.style.inverse).toBe(true);
  });

  it("parses 256-color and truecolor escapes and strips OSC links", () => {
    const spans = parseAnsiLine(
      "\x1b]8;;https://example.com\x07\x1b[38;5;196mred\x1b[38;2;10;20;30mrgb\x1b[0m\x1b]8;;\x07",
    );
    expect(spans.map((s) => s.text).join("")).toBe("redrgb");
    expect(spans[1]?.style.fg).toBe("rgb(10,20,30)");
  });

  it("encodes keyboard events into VT sequences", () => {
    expect(encodeKeyboardEvent({ key: "ArrowUp" })).toBe("\x1b[A");
    expect(encodeKeyboardEvent({ key: "ArrowDown" })).toBe("\x1b[B");
    expect(encodeKeyboardEvent({ key: "Enter" })).toBe("\r");
    expect(encodeKeyboardEvent({ key: "Escape" })).toBe("\x1b");
    expect(encodeKeyboardEvent({ key: "Tab", shiftKey: true })).toBe("\x1b[Z");
    expect(encodeKeyboardEvent({ key: "c", ctrlKey: true })).toBe("\x03");
    expect(encodeKeyboardEvent({ key: "a", metaKey: true })).toBeUndefined();
    expect(encodeKeyboardEvent({ key: "q" })).toBe("q");
  });
});
