/**
 * Extension UI Bridge Store — manages pending extension UI interactions
 * that are bridged from the extension runner to the browser GUI.
 *
 * When an extension command calls `ctx.ui.select("Rewind to checkpoint:", ...)`,
 * the server sends an `extension_ui_select` SSE event. This store captures
 * it and makes it available for React components to render.
 */

import { create } from "zustand";

// ── Types ───────────────────────────────────────────────────────────

export interface ExtensionUISelect {
  type: "select";
  requestId: string;
  title: string;
  options: string[];
  blockedKind?: "permission" | "question" | "auth" | string;
  timeout?: number;
}

export interface ExtensionUIConfirm {
  type: "confirm";
  requestId: string;
  title: string;
  message: string;
  blockedKind?: "permission" | "question" | "auth" | string;
  timeout?: number;
}

export interface ExtensionUIInput {
  type: "input";
  requestId: string;
  title: string;
  placeholder: string;
  blockedKind?: "permission" | "question" | "auth" | string;
  timeout?: number;
}

export interface ExtensionUINotify {
  type: "notify";
  message: string;
  notificationType: "info" | "warning" | "error";
}

export interface ExtensionUIDone {
  type: "done";
  command: string;
  status: "ok" | "error";
  message?: string;
}

export interface ExtensionCustomSurfaceState {
  surfaceId: string;
  sessionId: string;
  columns: number;
  rows: number;
  overlay: boolean;
  lines: string[];
}

export interface ExtensionUIDismiss {
  type: "dismiss";
  requestId: string;
}

export type ExtensionUIInteraction =
  | ExtensionUISelect
  | ExtensionUIConfirm
  | ExtensionUIInput;

export type ExtensionUIEvent =
  | ExtensionUIInteraction
  | ExtensionUINotify
  | ExtensionUIDone
  | ExtensionUIDismiss
  | {
      type: "extension_custom_open" | "extension_custom_frame";
      sessionId: string;
      surfaceId: string;
      columns: number;
      rows: number;
      overlay?: boolean;
      lines: string[];
    }
  | {
      type: "extension_custom_dismiss";
      sessionId: string;
      surfaceId: string;
      reason?: string;
    };

/**
 * A visible notification toast. Auto-dismissed after a timeout.
 */
export interface ExtensionUINotification {
  /** Unique id for this notification (for dismissal). */
  id: string;
  message: string;
  type: "info" | "warning" | "error";
  /** ISO timestamp when the notification was created. */
  createdAt: number;
  /** Optional quick action button (e.g. Undo). */
  action?: {
    label: string;
    onClick: () => void;
  };
}

// ── State ───────────────────────────────────────────────────────────

interface ExtensionUIState {
  /** The currently active interaction (if any). Only one at a time. */
  activeInteraction: ExtensionUIInteraction | undefined;
  /** The currently active interactive ctx.ui.custom() terminal surface. */
  activeCustomSurface: ExtensionCustomSurfaceState | undefined;
  /** Whether a command is currently running. */
  commandRunning: boolean;
  /** The name of the running command. */
  activeCommand: string | undefined;
  /** Visible notification toasts. */
  notifications: ExtensionUINotification[];
}

interface ExtensionUIActions {
  /** Push an event from the SSE stream. */
  pushEvent: (event: ExtensionUIEvent) => void;
  /** Clear the current interaction (after responding). */
  clearInteraction: () => void;
  /** Clear the active custom surface (locally or after dismiss). */
  clearCustomSurface: (surfaceId?: string) => void;
  /** Cancel the running command. */
  cancelCommand: () => void;
  /** Dismiss a notification by id. */
  dismissNotification: (id: string) => void;
  /** Push a local UI notification toast (optionally with an action button). */
  pushNotification: (input: {
    message: string;
    type?: "info" | "warning" | "error";
    action?: { label: string; onClick: () => void };
    ttlMs?: number;
  }) => string;
}

type ExtensionUIStore = ExtensionUIState & ExtensionUIActions;

let _notifCounter = 0;

export const useExtensionUIStore = create<ExtensionUIStore>((set) => ({
  activeInteraction: undefined,
  activeCustomSurface: undefined,
  commandRunning: false,
  activeCommand: undefined,
  notifications: [],

  pushEvent: (event) => {
    if (
      event.type === "extension_custom_open" ||
      event.type === "extension_custom_frame"
    ) {
      set({
        activeCustomSurface: {
          surfaceId: event.surfaceId,
          sessionId: event.sessionId,
          columns: event.columns,
          rows: event.rows,
          overlay: event.overlay === true,
          lines: Array.isArray(event.lines) ? event.lines : [],
        },
        commandRunning: true,
      });
      return;
    }
    if (event.type === "extension_custom_dismiss") {
      set((state) => {
        if (!state.activeCustomSurface) return state;
        if (state.activeCustomSurface.surfaceId === event.surfaceId) {
          return { activeCustomSurface: undefined, commandRunning: false, activeCommand: undefined };
        }
        return state;
      });
      return;
    }
    // Strip the "extension_ui_" prefix to match the switch cases below.
    // Server sends prefixed types ("extension_ui_select", "extension_ui_done")
    // but the client uses short names ("select", "done") for readability.
    const eventType = event.type.replace(/^extension_ui_/, "");
    // Narrow the event type after stripping the prefix
    switch (eventType) {
      case "select":
      case "confirm":
      case "input":
        set({
          activeInteraction: {
            ...event,
            type: eventType,
          } as ExtensionUIInteraction,
          commandRunning: true,
        });
        break;
      case "dismiss": {
        const d = event as unknown as { requestId?: string };
        set((state) => {
          if (!state.activeInteraction) return state;
          const currentId = "requestId" in state.activeInteraction ? state.activeInteraction.requestId : undefined;
          if (!d.requestId || currentId === d.requestId) {
            return { activeInteraction: undefined, commandRunning: false, activeCommand: undefined };
          }
          return state;
        });
        break;
      }
      case "status": {
        const s = event as unknown as { key?: string; status?: string };
        if (s.key === "plan-mode") {
          const isPlan = Boolean(
            s.status &&
            (s.status.includes("plan") ||
             s.status.includes("📋") ||
             s.status.includes("⏸"))
          );
          import("./plan-review-store").then(({ usePlanReviewStore }) => {
            usePlanReviewStore.getState().setPlanModeActive(isPlan);
          });
        }
        break;
      }
      case "notify": {
        const n = event as { type: string; notificationType: string; message: string };
        const id = `ext-notif-${++_notifCounter}`;
        const notif: ExtensionUINotification = {
          id,
          message: n.message,
          type: n.notificationType as "info" | "warning" | "error",
          createdAt: Date.now(),
        };
        set((state) => ({
          notifications: [...state.notifications, notif],
        }));

        if (n.message.includes("planning mode enabled")) {
          import("./plan-review-store").then(({ usePlanReviewStore }) => {
            usePlanReviewStore.getState().setPlanModeActive(true);
          });
        } else if (
          n.message.includes("returned to idle") ||
          n.message.includes("plan mode has ended") ||
          n.message.includes("plan mode off")
        ) {
          import("./plan-review-store").then(({ usePlanReviewStore }) => {
            usePlanReviewStore.getState().setPlanModeActive(false);
          });
        }

        // Auto-dismiss after 8 seconds
        setTimeout(() => {
          set((state) => ({
            notifications: state.notifications.filter((n) => n.id !== id),
          }));
        }, 8000);
        break;
      }
      case "done":
        set({
          activeInteraction: undefined,
          commandRunning: false,
          activeCommand: undefined,
        });
        break;
    }
  },

  clearInteraction: () => {
    set({ activeInteraction: undefined });
  },

  clearCustomSurface: (surfaceId?: string) => {
    set((state) => {
      if (!state.activeCustomSurface) return state;
      if (surfaceId && state.activeCustomSurface.surfaceId !== surfaceId) return state;
      return { activeCustomSurface: undefined };
    });
  },

  cancelCommand: () => {
    set({
      activeInteraction: undefined,
      commandRunning: false,
      activeCommand: undefined,
    });
  },

  dismissNotification: (id: string) => {
    set((state) => ({
      notifications: state.notifications.filter((n) => n.id !== id),
    }));
  },

  pushNotification: ({ message, type = "info", action, ttlMs = 6000 }) => {
    const id = `ui-notif-${++_notifCounter}`;
    const notif: ExtensionUINotification = {
      id,
      message,
      type,
      createdAt: Date.now(),
      action,
    };
    set((state) => ({
      notifications: [...state.notifications, notif],
    }));
    window.setTimeout(() => {
      set((state) => ({
        notifications: state.notifications.filter((n) => n.id !== id),
      }));
    }, ttlMs);
    return id;
  },
}));
