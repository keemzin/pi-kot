import { describe, it, expect } from "vitest";
import { createBridgeUIContext } from "./extension-ui-bridge.js";

describe("extension-ui-bridge", () => {
  it("provides a robust theme stub that handles fg, bg, and text formatting", () => {
    const clients = new Set<any>();
    const ui = createBridgeUIContext(clients, "test-session");

    expect(ui.theme).toBeDefined();
    expect(typeof ui.theme.fg).toBe("function");
    expect(typeof ui.theme.bg).toBe("function");

    // Test fg formatting
    expect(ui.theme.fg("warning", "Plan Mode")).toBe("Plan Mode");
    expect(ui.theme.fg("accent", "Active")).toBe("Active");
    expect(ui.theme.bg("toolPendingBg", "Pending")).toBe("Pending");

    // Test formatting helpers
    expect(ui.theme.strikethrough?.("done item")).toBe("done item");
    expect(ui.theme.bold?.("header")).toBe("header");
    expect((ui.theme as any).muted("secondary text")).toBe("secondary text");

    // Test proxy fallback for unknown theme properties/methods
    expect((ui.theme as any).customColor("custom")).toBe("custom");
    expect((ui.theme as any).unknownMethod?.("arg1", "arg2")).toBe("arg2");
  });

  it("records and retrieves session statuses across sessions", async () => {
    const { setSessionStatus, getSessionStatuses, clearSessionStatuses, createBridgeUIContext } = await import(
      "./extension-ui-bridge.js"
    );

    const sessionId = "multi-tab-test-session";
    const clients = new Set<any>();
    const ui = createBridgeUIContext(clients, sessionId);

    ui.setStatus("plan-mode", "📋 Plan Mode");
    expect(getSessionStatuses(sessionId)).toEqual([{ key: "plan-mode", status: "📋 Plan Mode" }]);

    ui.setStatus("custom", "info");
    expect(getSessionStatuses(sessionId)).toEqual([
      { key: "plan-mode", status: "📋 Plan Mode" },
      { key: "custom", status: "info" },
    ]);

    ui.setStatus("plan-mode", undefined);
    expect(getSessionStatuses(sessionId)).toEqual([{ key: "custom", status: "info" }]);

    clearSessionStatuses(sessionId);
    expect(getSessionStatuses(sessionId)).toEqual([]);
  });

  it("propagates blockedKind and timeout in confirm, select, and input SSE events", async () => {
    const { createBridgeUIContext, resolveExtensionUIRequest } = await import("./extension-ui-bridge.js");

    const sentEvents: any[] = [];
    const mockClient = {
      send: (payload: any) => sentEvents.push(payload),
    };
    const clients = new Set<any>([mockClient]);
    const ui = createBridgeUIContext(clients, "permission-session");

    // 1. Confirm defaults to blockedKind="permission"
    const confirmPromise = ui.confirm("Run bash command?", "rm -rf /tmp/test", { timeout: 15000 });
    expect(sentEvents.length).toBe(1);
    expect(sentEvents[0]).toMatchObject({
      type: "extension_ui_confirm",
      sessionId: "permission-session",
      title: "Run bash command?",
      message: "rm -rf /tmp/test",
      blockedKind: "permission",
      timeout: 15000,
    });
    resolveExtensionUIRequest(sentEvents[0].requestId, true);
    await expect(confirmPromise).resolves.toBe(true);
    expect(sentEvents.length).toBe(2);
    expect(sentEvents[1]).toMatchObject({
      type: "extension_ui_dismiss",
      sessionId: "permission-session",
      requestId: sentEvents[0].requestId,
    });

    // 2. Select defaults to blockedKind="question", but accepts "permission"
    const selectPromise = ui.select("Choose branch", ["main", "dev"], { blockedKind: "permission" });
    expect(sentEvents.length).toBe(3);
    expect(sentEvents[2]).toMatchObject({
      type: "extension_ui_select",
      sessionId: "permission-session",
      title: "Choose branch",
      options: ["main", "dev"],
      blockedKind: "permission",
    });
    resolveExtensionUIRequest(sentEvents[2].requestId, "main");
    await expect(selectPromise).resolves.toBe("main");
    expect(sentEvents.length).toBe(4);
    expect(sentEvents[3]).toMatchObject({
      type: "extension_ui_dismiss",
      sessionId: "permission-session",
      requestId: sentEvents[2].requestId,
    });

    // 3. Input defaults to blockedKind="question", accepts "auth"
    const inputPromise = ui.input("Enter API key", "sk-...", { blockedKind: "auth" });
    expect(sentEvents.length).toBe(5);
    expect(sentEvents[4]).toMatchObject({
      type: "extension_ui_input",
      sessionId: "permission-session",
      title: "Enter API key",
      blockedKind: "auth",
    });
    resolveExtensionUIRequest(sentEvents[4].requestId, "test-key");
    await expect(inputPromise).resolves.toBe("test-key");
    expect(sentEvents.length).toBe(6);
    expect(sentEvents[5]).toMatchObject({
      type: "extension_ui_dismiss",
      sessionId: "permission-session",
      requestId: sentEvents[4].requestId,
    });
  });

  it("aborts dialog request when AbortSignal fires", async () => {
    const { createBridgeUIContext } = await import("./extension-ui-bridge.js");

    const sentEvents: any[] = [];
    const mockClient = { send: (payload: any) => sentEvents.push(payload) };
    const clients = new Set<any>([mockClient]);
    const ui = createBridgeUIContext(clients, "abort-session");

    const controller = new AbortController();
    const confirmPromise = ui.confirm("Allow operation?", "details", { signal: controller.signal });
    expect(sentEvents.length).toBe(1);

    controller.abort();
    await expect(confirmPromise).rejects.toThrow("aborted");
  });

  it("isolates pending requests by session and rejects cross-session resolution", async () => {
    const {
      createBridgeUIContext,
      resolveExtensionUIRequest,
      cancelPendingRequestsForSession,
      getPendingExtensionUIForSession,
    } = await import("./extension-ui-bridge.js");

    const eventsA: any[] = [];
    const eventsB: any[] = [];
    const uiA = createBridgeUIContext(
      new Set<any>([{ send: (p: any) => eventsA.push(p) }]),
      "sess-a",
    );
    const uiB = createBridgeUIContext(
      new Set<any>([{ send: (p: any) => eventsB.push(p) }]),
      "sess-b",
    );

    const pA = uiA.select("Pick A", ["x", "y"]);
    const pB = uiB.confirm("Confirm B?", "msg");

    const reqA = eventsA[0].requestId;
    const reqB = eventsB[0].requestId;

    // Cross-session resolve fails and keeps both pending
    expect(resolveExtensionUIRequest(reqA, "x", "sess-b")).toBe(false);
    expect(getPendingExtensionUIForSession("sess-a")).toHaveLength(1);
    expect(getPendingExtensionUIForSession("sess-b")).toHaveLength(1);

    // Cancelling sess-a leaves sess-b untouched
    cancelPendingRequestsForSession("sess-a");
    await expect(pA).rejects.toThrow("cancelled");
    expect(getPendingExtensionUIForSession("sess-a")).toHaveLength(0);
    expect(getPendingExtensionUIForSession("sess-b")).toHaveLength(1);

    // Matching session resolve clears replay list
    expect(resolveExtensionUIRequest(reqB, null, "sess-b")).toBe(true);
    await expect(pB).resolves.toBe(false);
    expect(getPendingExtensionUIForSession("sess-b")).toHaveLength(0);
  });

  it("resolves select and input to undefined on null cancel", async () => {
    const { createBridgeUIContext, resolveExtensionUIRequest } = await import(
      "./extension-ui-bridge.js"
    );

    const events: any[] = [];
    const ui = createBridgeUIContext(
      new Set<any>([{ send: (p: any) => events.push(p) }]),
      "cancel-null-session",
    );

    const sel = ui.select("Pick", ["a", "b", "c", "d", "e"]);
    expect(resolveExtensionUIRequest(events[0].requestId, null, "cancel-null-session")).toBe(true);
    await expect(sel).resolves.toBeUndefined();

    const inp = ui.input("Enter name", "placeholder");
    expect(resolveExtensionUIRequest(events[2].requestId, null, "cancel-null-session")).toBe(true);
    await expect(inp).resolves.toBeUndefined();
  });
});
