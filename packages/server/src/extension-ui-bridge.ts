/**
 * Extension UI Bridge — adapts extension `ctx.ui` interactions (select, confirm,
 * notify) to the WebSocket/SSE + REST model of pi-kot's web GUI.
 *
 * When the extension calls `ctx.ui.select("Rewind to checkpoint:", items)`, this
 * bridge sends an `extension_ui_select` SSE event to the browser, creating a
 * pending request. The browser renders the selector and responds via
 * `POST /api/v1/sessions/:id/extension-ui/respond`, which resolves the promise
 * and lets the extension continue.
 *
 * Unused TUI-specific methods (setWidget, setFooter, setHeader, custom, …) are
 * no-ops so that any extension command works unmodified through the bridge.
 */

import { randomUUID } from "node:crypto";
import { openCustomSurface, type CustomComponentLike } from "./extension-custom-host.js";
import type {
  ExtensionUIContext,
  ExtensionUIDialogOptions,
  TerminalInputHandler,
  WorkingIndicatorOptions,
  ExtensionWidgetOptions,
} from "@earendil-works/pi-coding-agent";
import type { SSEClient } from "./session-store.js";

// ── Pending request tracking ────────────────────────────────────────

interface PendingRequest<T> {
  requestId: string;
  sessionId: string;
  replayEvent: { type: string; [k: string]: unknown };
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
  onDismiss?: () => void;
}

const pendingSelects = new Map<string, PendingRequest<string | undefined>>();
const pendingConfirms = new Map<string, PendingRequest<boolean>>();
const pendingInputs = new Map<string, PendingRequest<string | undefined>>();

const REQUEST_TIMEOUT_MS = 120_000; // 2 minutes

function finishPending<T>(req: PendingRequest<T>): void {
  clearTimeout(req.timer);
  req.cleanupAbort?.();
  req.onDismiss?.();
}

/**
 * Resolve a pending select/confirm/input request.
 * Called from `POST /api/v1/sessions/:id/extension-ui/respond`.
 * When `sessionId` is provided, rejects cross-session resolution.
 */
export function resolveExtensionUIRequest(
  requestId: string,
  value: unknown,
  sessionId?: string,
): boolean {
  // Try select
  const sel = pendingSelects.get(requestId);
  if (sel !== undefined) {
    if (sessionId !== undefined && sel.sessionId !== sessionId) return false;
    pendingSelects.delete(requestId);
    finishPending(sel);
    sel.resolve(typeof value === "string" ? value : undefined);
    return true;
  }
  // Try confirm
  const con = pendingConfirms.get(requestId);
  if (con !== undefined) {
    if (sessionId !== undefined && con.sessionId !== sessionId) return false;
    pendingConfirms.delete(requestId);
    finishPending(con);
    con.resolve(value === true || value === "true" || value === "yes");
    return true;
  }
  // Try input
  const inp = pendingInputs.get(requestId);
  if (inp !== undefined) {
    if (sessionId !== undefined && inp.sessionId !== sessionId) return false;
    pendingInputs.delete(requestId);
    finishPending(inp);
    inp.resolve(typeof value === "string" ? value : undefined);
    return true;
  }
  return false;
}

/**
 * Return pending interactive UI events for a session so SSE reconnects
 * can replay dialogs that are still awaiting a response.
 */
export function getPendingExtensionUIForSession(
  sessionId: string,
): Array<{ type: string; [k: string]: unknown }> {
  const events: Array<{ type: string; [k: string]: unknown }> = [];
  for (const req of pendingSelects.values()) {
    if (req.sessionId === sessionId) events.push(req.replayEvent);
  }
  for (const req of pendingConfirms.values()) {
    if (req.sessionId === sessionId) events.push(req.replayEvent);
  }
  for (const req of pendingInputs.values()) {
    if (req.sessionId === sessionId) events.push(req.replayEvent);
  }
  return events;
}

/**
 * Cancel pending interactive UI requests for a single session.
 */
export function cancelPendingRequestsForSession(sessionId: string): void {
  const err = new Error("Extension UI request cancelled");
  for (const [id, req] of pendingSelects) {
    if (req.sessionId !== sessionId) continue;
    pendingSelects.delete(id);
    finishPending(req);
    req.reject(err);
  }
  for (const [id, req] of pendingConfirms) {
    if (req.sessionId !== sessionId) continue;
    pendingConfirms.delete(id);
    finishPending(req);
    req.reject(err);
  }
  for (const [id, req] of pendingInputs) {
    if (req.sessionId !== sessionId) continue;
    pendingInputs.delete(id);
    finishPending(req);
    req.reject(err);
  }
}

/**
 * Cancel all pending requests across all sessions (shutdown / tests).
 */
export function cancelAllPendingRequests(): void {
  const err = new Error("Extension UI request cancelled");
  for (const [id, req] of pendingSelects) {
    pendingSelects.delete(id);
    clearTimeout(req.timer);
    req.cleanupAbort?.();
    req.reject(err);
  }
  for (const [id, req] of pendingConfirms) {
    pendingConfirms.delete(id);
    clearTimeout(req.timer);
    req.cleanupAbort?.();
    req.reject(err);
  }
  for (const [id, req] of pendingInputs) {
    pendingInputs.delete(id);
    clearTimeout(req.timer);
    req.cleanupAbort?.();
    req.reject(err);
  }
}

// ── Session status tracking ─────────────────────────────────────────

const sessionStatuses = new Map<string, Map<string, string>>();

export function setSessionStatus(
  sessionId: string,
  key: string,
  status: string | undefined,
): void {
  let map = sessionStatuses.get(sessionId);
  if (!map) {
    map = new Map<string, string>();
    sessionStatuses.set(sessionId, map);
  }
  if (status === undefined || status === "") {
    map.delete(key);
    if (map.size === 0) sessionStatuses.delete(sessionId);
  } else {
    map.set(key, status);
  }
}

export function getSessionStatuses(
  sessionId: string,
): Array<{ key: string; status: string }> {
  const map = sessionStatuses.get(sessionId);
  if (!map) return [];
  return Array.from(map.entries()).map(([key, status]) => ({ key, status }));
}

export function clearSessionStatuses(sessionId: string): void {
  sessionStatuses.delete(sessionId);
}

// ── Bridge factory ──────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTUI = any;

/**
 * Create an `ExtensionUIContext` that bridges extension UI interactions
 * to the browser GUI via SSE events + REST callbacks.
 *
 * @param clients - The live session's connected SSE clients.
 * @param sessionId - The session ID, included in SSE events for routing.
 */
export function createBridgeUIContext(
  clients: Set<SSEClient>,
  sessionId: string,
): ExtensionUIContext {
  /** Send a typed SSE event to all connected clients. */
  function send(type: string, extra: Record<string, unknown> = {}): void {
    const payload: { type: string; [k: string]: unknown } = {
      type,
      sessionId,
      ...extra,
    };
    for (const client of clients) {
      try {
        client.send(payload);
      } catch {
        clients.delete(client);
      }
    }
  }

  return {
    // ── Interactive methods (bridge to GUI) ──

    select: async (title, options, opts) => {
      return new Promise<string | undefined>((resolve, reject) => {
        const requestId = randomUUID();
        const blockedKind = opts?.blockedKind ?? "question";
        const timeoutMs =
          typeof opts?.timeout === "number" && opts.timeout > 0 ? opts.timeout : REQUEST_TIMEOUT_MS;
        const extra = { requestId, title, options, blockedKind, timeout: opts?.timeout };
        const replayEvent = { type: "extension_ui_select", sessionId, ...extra };
        send("extension_ui_select", extra);
        const onDismiss = () => send("extension_ui_dismiss", { requestId });
        if (opts?.signal?.aborted) {
          onDismiss();
          reject(new Error(`Extension UI select aborted: ${title}`));
          return;
        }
        let cleanupAbort: (() => void) | undefined;
        const timer = setTimeout(() => {
          pendingSelects.delete(requestId);
          cleanupAbort?.();
          onDismiss();
          resolve(undefined);
        }, timeoutMs);
        if (opts?.signal) {
          const signal = opts.signal;
          const onAbort = () => {
            clearTimeout(timer);
            pendingSelects.delete(requestId);
            onDismiss();
            reject(new Error(`Extension UI select aborted: ${title}`));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          cleanupAbort = () => signal.removeEventListener("abort", onAbort);
        }
        pendingSelects.set(requestId, {
          requestId,
          sessionId,
          replayEvent,
          resolve,
          reject,
          timer,
          cleanupAbort,
          onDismiss,
        });
      });
    },

    confirm: async (title, message, opts) => {
      return new Promise<boolean>((resolve, reject) => {
        const requestId = randomUUID();
        const blockedKind = opts?.blockedKind ?? "permission";
        const timeoutMs =
          typeof opts?.timeout === "number" && opts.timeout > 0 ? opts.timeout : REQUEST_TIMEOUT_MS;
        const extra = { requestId, title, message, blockedKind, timeout: opts?.timeout };
        const replayEvent = { type: "extension_ui_confirm", sessionId, ...extra };
        send("extension_ui_confirm", extra);
        const onDismiss = () => send("extension_ui_dismiss", { requestId });
        if (opts?.signal?.aborted) {
          onDismiss();
          reject(new Error(`Extension UI confirm aborted: ${title}`));
          return;
        }
        let cleanupAbort: (() => void) | undefined;
        const timer = setTimeout(() => {
          pendingConfirms.delete(requestId);
          cleanupAbort?.();
          onDismiss();
          resolve(false);
        }, timeoutMs);
        if (opts?.signal) {
          const signal = opts.signal;
          const onAbort = () => {
            clearTimeout(timer);
            pendingConfirms.delete(requestId);
            onDismiss();
            reject(new Error(`Extension UI confirm aborted: ${title}`));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          cleanupAbort = () => signal.removeEventListener("abort", onAbort);
        }
        pendingConfirms.set(requestId, {
          requestId,
          sessionId,
          replayEvent,
          resolve,
          reject,
          timer,
          cleanupAbort,
          onDismiss,
        });
      });
    },

    input: async (title, placeholder, opts) => {
      return new Promise<string | undefined>((resolve, reject) => {
        const requestId = randomUUID();
        const blockedKind = opts?.blockedKind ?? "question";
        const timeoutMs =
          typeof opts?.timeout === "number" && opts.timeout > 0 ? opts.timeout : REQUEST_TIMEOUT_MS;
        const extra = {
          requestId,
          title,
          placeholder: placeholder ?? "",
          blockedKind,
          timeout: opts?.timeout,
        };
        const replayEvent = { type: "extension_ui_input", sessionId, ...extra };
        send("extension_ui_input", extra);
        const onDismiss = () => send("extension_ui_dismiss", { requestId });
        if (opts?.signal?.aborted) {
          onDismiss();
          reject(new Error(`Extension UI input aborted: ${title}`));
          return;
        }
        let cleanupAbort: (() => void) | undefined;
        const timer = setTimeout(() => {
          pendingInputs.delete(requestId);
          cleanupAbort?.();
          onDismiss();
          resolve(undefined);
        }, timeoutMs);
        if (opts?.signal) {
          const signal = opts.signal;
          const onAbort = () => {
            clearTimeout(timer);
            pendingInputs.delete(requestId);
            onDismiss();
            reject(new Error(`Extension UI input aborted: ${title}`));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          cleanupAbort = () => signal.removeEventListener("abort", onAbort);
        }
        pendingInputs.set(requestId, {
          requestId,
          sessionId,
          replayEvent,
          resolve,
          reject,
          timer,
          cleanupAbort,
          onDismiss,
        });
      });
    },

    notify: (message, notificationType) => {
      send("extension_ui_notify", {
        message,
        notificationType: notificationType ?? "info",
      });
    },

    // ── No-ops (TUI-specific, not applicable in web GUI) ──

    onTerminalInput: (_handler: TerminalInputHandler) => {
      return () => {};
    },

    setStatus: (key: string, text: string | undefined) => {
      setSessionStatus(sessionId, key, text);
      send("extension_ui_status", { key, status: text });
    },

    setWorkingMessage: (_message?: string) => {
      // Working message is managed by the GUI.
    },

    setWorkingVisible: (_visible: boolean) => {
      // Working indicator visibility is managed by the GUI.
    },

    setWorkingIndicator: (_options?: WorkingIndicatorOptions) => {
      // Working indicator animation is managed by the GUI.
    },

    setHiddenThinkingLabel: (_label?: string) => {
      // Hidden thinking label is managed by the GUI.
    },

    setWidget: (
      _key: string,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      _content: string[] | undefined | ((tui: AnyTUI, theme: any) => any),
      _options?: ExtensionWidgetOptions,
    ) => {
      // Widgets are TUI-specific.
    },

    setFooter: (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      _factory: ((tui: AnyTUI, theme: any, _footerData: any) => any) | undefined,
    ) => {
      // Footer is TUI-specific.
    },

    setHeader: (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      _factory: ((tui: AnyTUI, theme: any) => any) | undefined,
    ) => {
      // Header is TUI-specific.
    },

    setTitle: (_title: string) => {
      // Title is managed by the browser tab.
    },

    // Host interactive TUI components (`ctx.ui.custom()`) directly in the browser.
    custom: (async <T>(
      factory: (
        tui: unknown,
        theme: unknown,
        keybindings: unknown,
        done: (result: T) => void,
      ) => CustomComponentLike | Promise<CustomComponentLike>,
      options?: { overlay?: boolean; onHandle?: (handle: unknown) => void },
    ): Promise<T> => {
      return openCustomSurface<T>(
        sessionId,
        (event) => send(event.type, event),
        factory,
        options,
      );
    }) as ExtensionUIContext["custom"],

    pasteToEditor: (_text: string) => {
      // Editor paste is not supported in bridge mode.
    },

    setEditorText: (_text: string) => {
      // Editor text is managed by the GUI.
    },

    getEditorText: () => {
      return "";
    },

    editor: async (_title: string, _prefill?: string) => {
      // Multi-line editor is not supported in bridge mode.
      return undefined;
    },

    addAutocompleteProvider: (_factory: (...args: any[]) => any) => {
      // Autocomplete is managed by the GUI.
    },

    setEditorComponent: (_factory: any) => {
      // Editor component is managed by the GUI.
    },

    getEditorComponent: () => {
      return undefined;
    },

    get theme() {
      // Return a robust theme stub supporting formatting methods and color functions.
      // Extensions format status/messages using ctx.ui.theme.fg(...) or ctx.ui.theme.strikethrough(...).
      const format = (_first: unknown, second?: unknown) => {
        if (second !== undefined) return String(second);
        if (_first !== undefined) return String(_first);
        return "";
      };

      const baseTheme: Record<string, unknown> = {
        fg: format,
        bg: format,
        bold: (text: unknown) => (text !== undefined ? String(text) : ""),
        italic: (text: unknown) => (text !== undefined ? String(text) : ""),
        underline: (text: unknown) => (text !== undefined ? String(text) : ""),
        strikethrough: (text: unknown) => (text !== undefined ? String(text) : ""),
        dim: (text: unknown) => (text !== undefined ? String(text) : ""),
        muted: (text: unknown) => (text !== undefined ? String(text) : ""),
        accent: (text: unknown) => (text !== undefined ? String(text) : ""),
        warning: (text: unknown) => (text !== undefined ? String(text) : ""),
        error: (text: unknown) => (text !== undefined ? String(text) : ""),
        success: (text: unknown) => (text !== undefined ? String(text) : ""),
        info: (text: unknown) => (text !== undefined ? String(text) : ""),
      };

      return new Proxy(baseTheme, {
        get(target, prop: string | symbol) {
          if (typeof prop === "string" && prop in target) {
            return target[prop];
          }
          if (typeof prop === "string") {
            // Any other style or color accessed as method or property
            return format;
          }
          return undefined;
        },
      }) as any;
    },

    getAllThemes: () => {
      return [];
    },

    getTheme: () => {
      return undefined;
    },

    setTheme: () => {
      return { success: false, error: "Theme switching not supported via bridge" };
    },

    getToolsExpanded: () => {
      return true;
    },

    setToolsExpanded: () => {
      // Tool expansion is managed by the GUI.
    },
  };
}
