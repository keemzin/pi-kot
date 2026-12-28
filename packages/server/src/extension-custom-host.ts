import { randomUUID } from "node:crypto";

const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
const MIN_COLUMNS = 24;
const MAX_COLUMNS = 240;
const MAX_LINES = 200;
const MAX_LINE_CHARS = 4096;
const MAX_INPUT_CHARS = 65_536;
const RENDER_THROTTLE_MS = 33;

export interface CustomComponentLike {
  render: (width: number) => string[];
  handleInput?: (data: string) => void;
  invalidate?: () => void;
  dispose?: () => void;
}

export interface CustomSurfaceSnapshot {
  type: "extension_custom_open";
  sessionId: string;
  surfaceId: string;
  columns: number;
  rows: number;
  overlay: boolean;
  lines: string[];
}

interface ActiveSurface {
  surfaceId: string;
  sessionId: string;
  overlay: boolean;
  columns: number;
  rows: number;
  lines: string[];
  component: CustomComponentLike | undefined;
  renderTimer: ReturnType<typeof setTimeout> | undefined;
  closed: boolean;
  lastRenderAt: number;
  send: (event: { type: string; [k: string]: unknown }) => void;
  finish: (result: unknown, reason: "done" | "cancelled" | "error") => void;
}

const surfacesBySession = new Map<string, Map<string, ActiveSurface>>();

function clampColumns(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_COLUMNS;
  return Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, Math.floor(value)));
}

function clampRows(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_ROWS;
  return Math.max(8, Math.min(120, Math.floor(value)));
}

const CSI_STICKY = /\x1b\[[0-?]*[ -/]*[@-~]/y;
const OSC_STICKY = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/y;

/** Cap a single ANSI line without slicing inside an escape sequence. */
export function capAnsiLine(line: string, maxChars = MAX_LINE_CHARS): string {
  if (line.length <= maxChars) return line;
  let i = 0;
  let out = "";
  while (i < line.length && out.length < maxChars) {
    if (line.charCodeAt(i) === 0x1b) {
      CSI_STICKY.lastIndex = i;
      const csi = CSI_STICKY.exec(line);
      let seq = csi?.[0];
      if (!seq) {
        OSC_STICKY.lastIndex = i;
        seq = OSC_STICKY.exec(line)?.[0];
      }
      if (seq) {
        if (out.length + seq.length > maxChars) break;
        out += seq;
        i += seq.length;
        continue;
      }
    }
    const cp = line.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    if (out.length + ch.length > maxChars) break;
    out += ch;
    i += ch.length;
  }
  return out + "\x1b[0m";
}

function sanitizeLines(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_LINES).map((item) => capAnsiLine(String(item ?? "")));
}

const FG_CODES: Record<string, string> = {
  accent: "\x1b[36m",
  success: "\x1b[32m",
  warning: "\x1b[33m",
  error: "\x1b[31m",
  muted: "\x1b[90m",
  dim: "\x1b[2m",
  text: "\x1b[39m",
  border: "\x1b[90m",
  borderAccent: "\x1b[36m",
  borderMuted: "\x1b[90m",
  mdHeading: "\x1b[1;36m",
  mdLink: "\x1b[4;34m",
  mdCode: "\x1b[35m",
  thinkingText: "\x1b[90m",
  toolTitle: "\x1b[1;37m",
  toolOutput: "\x1b[37m",
};

const BG_CODES: Record<string, string> = {
  selectedBg: "\x1b[44m",
  userMessageBg: "\x1b[40m",
  customMessageBg: "\x1b[40m",
  toolPendingBg: "\x1b[40m",
  toolSuccessBg: "\x1b[40m",
  toolErrorBg: "\x1b[41m",
};

function wrapAnsi(code: string, text: unknown): string {
  const s = text === undefined || text === null ? "" : String(text);
  if (!code || s.length === 0) return s;
  return `${code}${s}\x1b[0m`;
}

/** Lightweight ANSI theme stub compatible with Pi SDK Theme calls. */
export function createCustomHostTheme(): Record<string, unknown> {
  const base: Record<string, unknown> = {
    fg: (token: string, text: unknown) => wrapAnsi(FG_CODES[token] ?? "", text),
    bg: (token: string, text: unknown) => wrapAnsi(BG_CODES[token] ?? "", text),
    bold: (text: unknown) => wrapAnsi("\x1b[1m", text),
    italic: (text: unknown) => wrapAnsi("\x1b[3m", text),
    underline: (text: unknown) => wrapAnsi("\x1b[4m", text),
    strikethrough: (text: unknown) => wrapAnsi("\x1b[9m", text),
    inverse: (text: unknown) => wrapAnsi("\x1b[7m", text),
    dim: (text: unknown) => wrapAnsi("\x1b[2m", text),
    muted: (text: unknown) => wrapAnsi(FG_CODES.muted, text),
    accent: (text: unknown) => wrapAnsi(FG_CODES.accent, text),
    warning: (text: unknown) => wrapAnsi(FG_CODES.warning, text),
    error: (text: unknown) => wrapAnsi(FG_CODES.error, text),
    success: (text: unknown) => wrapAnsi(FG_CODES.success, text),
    getFgAnsi: (token: string) => FG_CODES[token] ?? "",
    getBgAnsi: (token: string) => BG_CODES[token] ?? "",
    getColorMode: () => "ansi",
    appearance: "dark",
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      if (typeof prop === "symbol") return undefined;
      return (first: unknown, second?: unknown) =>
        String(second !== undefined ? second : first !== undefined ? first : "");
    },
  });
}

const KEY_MATCHERS: Record<string, (data: string) => boolean> = {
  "tui.select.up": (d) => d === "\x1b[A" || d === "\x1bOA" || d === "k",
  "tui.select.down": (d) => d === "\x1b[B" || d === "\x1bOB" || d === "j",
  "tui.select.left": (d) => d === "\x1b[D" || d === "\x1bOD",
  "tui.select.right": (d) => d === "\x1b[C" || d === "\x1bOC",
  "tui.select.confirm": (d) => d === "\r" || d === "\n",
  "tui.select.cancel": (d) => d === "\x1b",
  "tui.select.pageUp": (d) => d === "\x1b[5~",
  "tui.select.pageDown": (d) => d === "\x1b[6~",
  "tui.editor.cursorUp": (d) => d === "\x1b[A" || d === "\x1bOA",
  "tui.editor.cursorDown": (d) => d === "\x1b[B" || d === "\x1bOB",
  "tui.editor.cursorLeft": (d) => d === "\x1b[D" || d === "\x1bOD",
  "tui.editor.cursorRight": (d) => d === "\x1b[C" || d === "\x1bOC",
  "tui.editor.submit": (d) => d === "\r" || d === "\n",
  "tui.editor.newLine": (d) => d === "\x1b\r" || d === "\x1b\n",
  "tui.editor.deleteCharBackward": (d) => d === "\x7f" || d === "\b",
  "tui.editor.deleteCharForward": (d) => d === "\x1b[3~",
  "tui.input.tab": (d) => d === "\t",
  "tui.input.shiftTab": (d) => d === "\x1b[Z",
  "app.interrupt": (d) => d === "\x03",
  "app.clear": (d) => d === "\x0c",
  "app.exit": (d) => d === "\x04",
};

const KEY_LABELS: Record<string, string[]> = {
  "tui.select.up": ["up", "k"],
  "tui.select.down": ["down", "j"],
  "tui.select.confirm": ["enter"],
  "tui.select.cancel": ["escape"],
  "tui.input.tab": ["tab"],
  "tui.input.shiftTab": ["shift+tab"],
  "app.interrupt": ["ctrl+c"],
};

export function createKeybindingsStub(): Record<string, unknown> {
  return {
    matches: (data: string, keybinding: string): boolean => {
      const fn = KEY_MATCHERS[keybinding];
      return fn ? fn(data) : false;
    },
    getKeys: (keybinding: string): string[] => KEY_LABELS[keybinding] ?? [],
    getUserConfig: () => ({}),
    getEffectiveConfig: () => ({}),
  };
}

function getSessionSurfaceMap(sessionId: string): Map<string, ActiveSurface> {
  let map = surfacesBySession.get(sessionId);
  if (!map) {
    map = new Map<string, ActiveSurface>();
    surfacesBySession.set(sessionId, map);
  }
  return map;
}

function emitFrame(surface: ActiveSurface, isOpen: boolean): void {
  if (surface.closed || !surface.component) return;
  let rendered: string[];
  try {
    rendered = sanitizeLines(surface.component.render(surface.columns));
  } catch {
    surface.finish(undefined, "error");
    return;
  }
  surface.lines = rendered;
  surface.lastRenderAt = Date.now();
  surface.send({
    type: isOpen ? "extension_custom_open" : "extension_custom_frame",
    sessionId: surface.sessionId,
    surfaceId: surface.surfaceId,
    columns: surface.columns,
    rows: surface.rows,
    overlay: surface.overlay,
    lines: rendered,
  });
}

function scheduleRender(surface: ActiveSurface): void {
  if (surface.closed || !surface.component) return;
  if (surface.renderTimer !== undefined) return;
  const elapsed = Date.now() - surface.lastRenderAt;
  const delay = elapsed >= RENDER_THROTTLE_MS ? 0 : RENDER_THROTTLE_MS - elapsed;
  surface.renderTimer = setTimeout(() => {
    surface.renderTimer = undefined;
    emitFrame(surface, false);
  }, delay);
  surface.renderTimer.unref?.();
}

export function openCustomSurface<T>(
  sessionId: string,
  send: (event: { type: string; [k: string]: unknown }) => void,
  factory: (
    tui: unknown,
    theme: unknown,
    keybindings: unknown,
    done: (result: T) => void,
  ) => CustomComponentLike | Promise<CustomComponentLike>,
  options?: { overlay?: boolean; onHandle?: (handle: unknown) => void },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const surfaceId = randomUUID();
    let settled = false;
    const map = getSessionSurfaceMap(sessionId);

    const surface: ActiveSurface = {
      surfaceId,
      sessionId,
      overlay: options?.overlay === true,
      columns: DEFAULT_COLUMNS,
      rows: DEFAULT_ROWS,
      lines: [],
      component: undefined,
      renderTimer: undefined,
      closed: false,
      lastRenderAt: 0,
      send,
      finish: (result: unknown, reason: "done" | "cancelled" | "error") => {
        if (settled) return;
        settled = true;
        surface.closed = true;
        if (surface.renderTimer !== undefined) {
          clearTimeout(surface.renderTimer);
          surface.renderTimer = undefined;
        }
        map.delete(surfaceId);
        if (map.size === 0) surfacesBySession.delete(sessionId);
        try {
          surface.component?.dispose?.();
        } catch {
          // best-effort dispose
        }
        send({
          type: "extension_custom_dismiss",
          sessionId,
          surfaceId,
          reason,
        });
        resolve(result as T);
      },
    };

    map.set(surfaceId, surface);

    const tui = {
      terminal: {
        get columns() {
          return surface.columns;
        },
        get rows() {
          return surface.rows;
        },
        get kittyProtocolActive() {
          return false;
        },
      },
      requestRender: (_force?: boolean) => scheduleRender(surface),
      invalidate: () => {
        surface.component?.invalidate?.();
        scheduleRender(surface);
      },
      stop: () => {
        throw new Error("TUI stop() is not supported in browser host");
      },
      start: () => {
        throw new Error("TUI start() is not supported in browser host");
      },
      setFocus: () => {},
      addChild: () => {},
      removeChild: () => {},
      clear: () => {},
      hasOverlay: () => false,
      showOverlay: () => ({
        hide: () => surface.finish(undefined, "cancelled"),
        setHidden: () => {},
        isHidden: () => false,
        focus: () => {},
        unfocus: () => {},
        isFocused: () => true,
      }),
    };

    const done = (result: T) => {
      surface.finish(result, "done");
    };

    Promise.resolve()
      .then(() =>
        factory(tui, createCustomHostTheme(), createKeybindingsStub(), done),
      )
      .then((component) => {
        if (surface.closed) {
          try {
            component?.dispose?.();
          } catch {
            // ignore
          }
          return;
        }
        if (!component || typeof component.render !== "function") {
          surface.finish(undefined, "error");
          return;
        }
        surface.component = component;
        if (options?.overlay && typeof options.onHandle === "function") {
          try {
            options.onHandle(tui.showOverlay());
          } catch {
            // ignore handle callback failure
          }
        }
        emitFrame(surface, true);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        surface.closed = true;
        map.delete(surfaceId);
        if (map.size === 0) surfacesBySession.delete(sessionId);
        reject(err);
      });
  });
}

export function sendCustomSurfaceInput(
  sessionId: string,
  surfaceId: string,
  data: string,
  cols?: number,
): boolean {
  const surface = surfacesBySession.get(sessionId)?.get(surfaceId);
  if (!surface || surface.closed || !surface.component) return false;
  if (typeof data !== "string" || data.length === 0 || data.length > MAX_INPUT_CHARS) {
    return false;
  }
  if (cols !== undefined) {
    surface.columns = clampColumns(cols);
  }
  if (typeof surface.component.handleInput !== "function") {
    return true;
  }
  try {
    surface.component.handleInput(data);
    scheduleRender(surface);
  } catch {
    surface.finish(undefined, "error");
  }
  return true;
}

export function resizeCustomSurface(
  sessionId: string,
  surfaceId: string,
  cols: number,
  rows?: number,
): boolean {
  const surface = surfacesBySession.get(sessionId)?.get(surfaceId);
  if (!surface || surface.closed || !surface.component) return false;
  const nextCols = clampColumns(cols);
  const nextRows = rows !== undefined ? clampRows(rows) : surface.rows;
  if (nextCols === surface.columns && nextRows === surface.rows) return true;
  surface.columns = nextCols;
  surface.rows = nextRows;
  scheduleRender(surface);
  return true;
}

/**
 * Send Esc (`\x1b`) once to the surface component so extensions clean up
 * natively. If the component has no `handleInput` or throws, dismiss
 * immediately so a surface can never trap a session.
 */
export function closeCustomSurface(sessionId: string, surfaceId: string): boolean {
  const surface = surfacesBySession.get(sessionId)?.get(surfaceId);
  if (!surface || surface.closed) return false;
  if (!surface.component || typeof surface.component.handleInput !== "function") {
    surface.finish(undefined, "cancelled");
    return true;
  }
  try {
    surface.component.handleInput("\x1b");
    if (!surface.closed) scheduleRender(surface);
  } catch {
    surface.finish(undefined, "cancelled");
  }
  return true;
}

export function getActiveCustomSurfacesForSession(sessionId: string): CustomSurfaceSnapshot[] {
  const map = surfacesBySession.get(sessionId);
  if (!map) return [];
  const out: CustomSurfaceSnapshot[] = [];
  for (const s of map.values()) {
    if (s.closed || !s.component) continue;
    out.push({
      type: "extension_custom_open",
      sessionId: s.sessionId,
      surfaceId: s.surfaceId,
      columns: s.columns,
      rows: s.rows,
      overlay: s.overlay,
      lines: s.lines,
    });
  }
  return out;
}

export function cancelCustomSurfacesForSession(sessionId: string): void {
  const map = surfacesBySession.get(sessionId);
  if (!map) return;
  for (const surface of Array.from(map.values())) {
    surface.finish(undefined, "cancelled");
  }
}
