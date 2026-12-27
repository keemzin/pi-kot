/**
 * Lightweight ANSI SGR parser + keyboard-to-VT encoder for ctx.ui.custom()
 * surfaces. Zero external dependencies, safe for React rendering (no HTML injection).
 */

export interface AnsiStyle {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  inverse?: boolean;
}

export interface AnsiSpan {
  text: string;
  style: AnsiStyle;
}

const ANSI_16_COLORS: Record<number, string> = {
  30: "#1e1e2e",
  31: "var(--error, #ef4444)",
  32: "var(--success, #22c55e)",
  33: "var(--warning, #eab308)",
  34: "#60a5fa",
  35: "#c084fc",
  36: "var(--accent, #22d3ee)",
  37: "var(--text-primary, #e5e7eb)",
  90: "var(--text-dim, #6b7280)",
  91: "#f87171",
  92: "#4ade80",
  93: "#facc15",
  94: "#93c5fd",
  95: "#d8b4fe",
  96: "#67e8f9",
  97: "#ffffff",
};

const ANSI_16_BG: Record<number, string> = {
  40: "var(--surface-2, #18181b)",
  41: "rgba(239, 68, 68, 0.25)",
  42: "rgba(34, 197, 94, 0.25)",
  43: "rgba(234, 179, 8, 0.25)",
  44: "var(--accent-subtle, rgba(59, 130, 246, 0.25))",
  45: "rgba(192, 132, 252, 0.25)",
  46: "rgba(34, 211, 238, 0.25)",
  47: "rgba(255, 255, 255, 0.16)",
  100: "rgba(107, 114, 128, 0.3)",
  101: "rgba(248, 113, 113, 0.3)",
  102: "rgba(74, 222, 128, 0.3)",
  103: "rgba(250, 204, 21, 0.3)",
  104: "rgba(147, 197, 253, 0.3)",
  105: "rgba(216, 180, 254, 0.3)",
  106: "rgba(103, 232, 249, 0.3)",
  107: "rgba(255, 255, 255, 0.25)",
};

function xterm256ToCss(n: number): string {
  const idx = Math.max(0, Math.min(255, Math.floor(n)));
  if (idx < 16) {
    const map16 = [
      "#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5",
      "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#ffffff",
    ];
    return map16[idx] ?? "#e5e5e5";
  }
  if (idx < 232) {
    const c = idx - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    const r = steps[Math.floor(c / 36)];
    const g = steps[Math.floor((c % 36) / 6)];
    const b = steps[c % 6];
    return `rgb(${r},${g},${b})`;
  }
  const gray = 8 + (idx - 232) * 10;
  return `rgb(${gray},${gray},${gray})`;
}

function applySgr(style: AnsiStyle, paramsStr: string): AnsiStyle {
  const next: AnsiStyle = { ...style };
  const raw = paramsStr.length === 0 ? [0] : paramsStr.split(";").map((p) => (p === "" ? 0 : Number.parseInt(p, 10)));
  for (let i = 0; i < raw.length; i++) {
    const code = raw[i];
    if (Number.isNaN(code)) continue;
    if (code === 0) return {};
    if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 7) next.inverse = true;
    else if (code === 9) next.strikethrough = true;
    else if (code === 22) { delete next.bold; delete next.dim; }
    else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code === 27) delete next.inverse;
    else if (code === 29) delete next.strikethrough;
    else if (code === 39) delete next.fg;
    else if (code === 49) delete next.bg;
    else if (ANSI_16_COLORS[code]) next.fg = ANSI_16_COLORS[code];
    else if (ANSI_16_BG[code]) next.bg = ANSI_16_BG[code];
    else if (code === 38 || code === 48) {
      const isFg = code === 38;
      const mode = raw[i + 1];
      if (mode === 5 && raw[i + 2] !== undefined) {
        const color = xterm256ToCss(raw[i + 2]);
        if (isFg) next.fg = color;
        else next.bg = color;
        i += 2;
      } else if (mode === 2 && raw[i + 4] !== undefined) {
        const r = Math.max(0, Math.min(255, raw[i + 2] ?? 0));
        const g = Math.max(0, Math.min(255, raw[i + 3] ?? 0));
        const b = Math.max(0, Math.min(255, raw[i + 4] ?? 0));
        const color = `rgb(${r},${g},${b})`;
        if (isFg) next.fg = color;
        else next.bg = color;
        i += 4;
      }
    }
  }
  return next;
}

/** Parse one ANSI line into styled spans, stripping OSC and non-SGR CSI escapes. */
export function parseAnsiLine(line: string): AnsiSpan[] {
  const spans: AnsiSpan[] = [];
  let style: AnsiStyle = {};
  let buf = "";
  let i = 0;

  const flush = () => {
    if (buf.length > 0) {
      spans.push({ text: buf, style: { ...style } });
      buf = "";
    }
  };

  while (i < line.length) {
    const ch = line.charCodeAt(i);
    if (ch === 0x1b) {
      const rest = line.slice(i);
      const csiMatch = /^\x1b\[([0-?]*)([ -/]*)([@-~])/.exec(rest);
      if (csiMatch) {
        if (csiMatch[3] === "m") {
          flush();
          style = applySgr(style, csiMatch[1]);
        }
        i += csiMatch[0].length;
        continue;
      }
      const oscMatch = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(rest);
      if (oscMatch) {
        i += oscMatch[0].length;
        continue;
      }
      i += 1;
      continue;
    }
    // Strip stray control characters other than tab
    if (ch < 0x20 && ch !== 0x09) {
      i += 1;
      continue;
    }
    buf += line[i];
    i += 1;
  }
  flush();
  return spans;
}

/** Encode a browser KeyboardEvent into a VT terminal input sequence. */
export function encodeKeyboardEvent(e: {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}): string | undefined {
  if (e.metaKey) return undefined;
  const { key, ctrlKey, altKey, shiftKey } = e;

  if (ctrlKey && !altKey) {
    if (key.length === 1) {
      const lower = key.toLowerCase();
      const code = lower.charCodeAt(0);
      if (code >= 97 && code <= 122) return String.fromCharCode(code - 96);
    }
    return undefined;
  }

  let seq: string | undefined;
  switch (key) {
    case "Enter": seq = "\r"; break;
    case "Escape": seq = "\x1b"; break;
    case "Backspace": seq = "\x7f"; break;
    case "Delete": seq = "\x1b[3~"; break;
    case "Tab": seq = shiftKey ? "\x1b[Z" : "\t"; break;
    case "ArrowUp": seq = "\x1b[A"; break;
    case "ArrowDown": seq = "\x1b[B"; break;
    case "ArrowRight": seq = "\x1b[C"; break;
    case "ArrowLeft": seq = "\x1b[D"; break;
    case "Home": seq = "\x1b[H"; break;
    case "End": seq = "\x1b[F"; break;
    case "PageUp": seq = "\x1b[5~"; break;
    case "PageDown": seq = "\x1b[6~"; break;
    default:
      if (key.length === 1) seq = key;
  }

  if (seq === undefined) return undefined;
  return altKey ? `\x1b${seq}` : seq;
}
