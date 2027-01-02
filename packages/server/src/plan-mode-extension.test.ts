import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  planModeExtension,
  isMutatingShellCommand,
  PLAN_MODE_INSTRUCTIONS,
} from "./plan-mode-extension.js";
import * as sessionStore from "./session-store.js";
import * as eventStream from "./event-stream.js";
import type { LiveSession } from "./session-store.js";

describe("planModeExtension", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("should append plan mode instructions to systemPrompt when session is in plan mode", async () => {
    let beforeAgentStartHandler: any;
    const fakePi = {
      on: (event: string, handler: any) => {
        if (event === "before_agent_start") {
          beforeAgentStartHandler = handler;
        }
      },
      registerCommand: vi.fn(),
      appendEntry: vi.fn(),
    };

    planModeExtension(fakePi as any);
    expect(beforeAgentStartHandler).toBeDefined();

    const sessionId = "plan-session-1";
    const fakeLive = { sessionId, planModeActive: true } as unknown as LiveSession;
    vi.spyOn(sessionStore, "getSession").mockReturnValue(fakeLive);
    vi.spyOn(eventStream, "isSessionInPlanMode").mockReturnValue(true);

    const ctx = {
      sessionManager: {
        getSessionId: () => sessionId,
      },
    };

    const result = await beforeAgentStartHandler(
      {
        type: "before_agent_start",
        prompt: "Fix the bug",
        systemPrompt: "You are a helpful coding assistant.",
      },
      ctx,
    );

    expect(result).toBeDefined();
    expect(result.systemPrompt).toBe("You are a helpful coding assistant." + PLAN_MODE_INSTRUCTIONS);
  });

  it("should return undefined when session is not in plan mode", async () => {
    let beforeAgentStartHandler: any;
    const fakePi = {
      on: (event: string, handler: any) => {
        if (event === "before_agent_start") {
          beforeAgentStartHandler = handler;
        }
      },
      registerCommand: vi.fn(),
      appendEntry: vi.fn(),
    };

    planModeExtension(fakePi as any);

    const sessionId = "plan-session-2";
    const fakeLive = { sessionId, planModeActive: false } as unknown as LiveSession;
    vi.spyOn(sessionStore, "getSession").mockReturnValue(fakeLive);
    vi.spyOn(eventStream, "isSessionInPlanMode").mockReturnValue(false);

    const ctx = {
      sessionManager: {
        getSessionId: () => sessionId,
      },
    };

    const result = await beforeAgentStartHandler(
      {
        type: "before_agent_start",
        prompt: "Fix the bug",
        systemPrompt: "You are a helpful coding assistant.",
      },
      ctx,
    );

    expect(result).toBeUndefined();
  });

  it("should block non-markdown write/edit tool calls when in plan mode", async () => {
    let toolCallHandler: any;
    const fakePi = {
      on: (event: string, handler: any) => {
        if (event === "tool_call") {
          toolCallHandler = handler;
        }
      },
      registerCommand: vi.fn(),
      appendEntry: vi.fn(),
    };

    planModeExtension(fakePi as any);
    expect(toolCallHandler).toBeDefined();

    const sessionId = "plan-session-3";
    const fakeLive = { sessionId, planModeActive: true } as unknown as LiveSession;
    vi.spyOn(sessionStore, "getSession").mockReturnValue(fakeLive);
    vi.spyOn(eventStream, "isSessionInPlanMode").mockReturnValue(true);

    const ctx = {
      sessionManager: {
        getSessionId: () => sessionId,
      },
    };

    // Block typescript write
    const blockResult = await toolCallHandler(
      {
        type: "tool_call",
        toolName: "write",
        input: { path: "src/index.ts", content: "console.log('hi')" },
      },
      ctx,
    );
    expect(blockResult?.block).toBe(true);

    // Allow markdown write
    const allowResult = await toolCallHandler(
      {
        type: "tool_call",
        toolName: "write",
        input: { path: "PLAN.md", content: "# My Plan" },
      },
      ctx,
    );
    expect(allowResult).toBeUndefined();
  });

  it("detects mutating shell commands while allowing read-only inspection", () => {
    expect(isMutatingShellCommand("sed -i 's/a/b/' src/app.ts")).toBe(true);
    expect(isMutatingShellCommand("echo hi > src/index.ts")).toBe(true);
    expect(isMutatingShellCommand("echo hi >> src/index.ts")).toBe(true);
    expect(isMutatingShellCommand("cat foo | tee src/bar.ts")).toBe(true);
    expect(isMutatingShellCommand("rm -f src/old.ts")).toBe(true);
    expect(isMutatingShellCommand("mv a.ts b.ts")).toBe(true);
    expect(isMutatingShellCommand("touch src/new.ts")).toBe(true);
    expect(isMutatingShellCommand("mkdir -p src/new")).toBe(true);
    expect(isMutatingShellCommand("git commit -m 'x'")).toBe(true);
    expect(isMutatingShellCommand("git reset --hard")).toBe(true);
    expect(isMutatingShellCommand("npm install lodash")).toBe(true);
    expect(isMutatingShellCommand("Remove-Item src/old.ts")).toBe(true);

    // Allowed read-only & markdown redirects
    expect(isMutatingShellCommand("ls -la")).toBe(false);
    expect(isMutatingShellCommand("cat package.json")).toBe(false);
    expect(isMutatingShellCommand("rg foo src/ 2>&1")).toBe(false);
    expect(isMutatingShellCommand("grep -n bar src/index.ts >/dev/null")).toBe(false);
    expect(isMutatingShellCommand("git status")).toBe(false);
    expect(isMutatingShellCommand("git diff --stat")).toBe(false);
    expect(isMutatingShellCommand("git log --oneline -n 5")).toBe(false);
    expect(isMutatingShellCommand("echo '# plan' > PLAN.md")).toBe(false);
    expect(isMutatingShellCommand('echo "a > b"')).toBe(false);
  });

  it("blocks mutating bash/powershell tool calls in plan mode", async () => {
    let toolCallHandler: any;
    const fakePi = {
      on: (event: string, handler: any) => {
        if (event === "tool_call") {
          toolCallHandler = handler;
        }
      },
      registerCommand: vi.fn(),
      appendEntry: vi.fn(),
    };

    planModeExtension(fakePi as any);

    const sessionId = "plan-session-4";
    const fakeLive = { sessionId, planModeActive: true } as unknown as LiveSession;
    vi.spyOn(sessionStore, "getSession").mockReturnValue(fakeLive);
    vi.spyOn(eventStream, "isSessionInPlanMode").mockReturnValue(true);

    const ctx = {
      sessionManager: {
        getSessionId: () => sessionId,
      },
    };

    const blocked = await toolCallHandler(
      {
        type: "tool_call",
        toolName: "bash",
        input: { command: "sed -i 's/foo/bar/' src/app.ts" },
      },
      ctx,
    );
    expect(blocked?.block).toBe(true);

    const allowed = await toolCallHandler(
      {
        type: "tool_call",
        toolName: "bash",
        input: { command: "git status && git diff --stat" },
      },
      ctx,
    );
    expect(allowed).toBeUndefined();
  });

  it("toggles /plan using SDK pi.appendEntry and ctx.ui.setStatus", async () => {
    let commandHandler: any;
    const appendEntry = vi.fn();
    const fakePi = {
      on: vi.fn(),
      appendEntry,
      registerCommand: vi.fn((name: string, def: { handler: any }) => {
        if (name === "plan") commandHandler = def.handler;
      }),
    };

    planModeExtension(fakePi as any);
    expect(commandHandler).toBeDefined();

    const sessionId = "plan-session-5";
    const fakeLive = { sessionId, planModeActive: false } as unknown as LiveSession;
    vi.spyOn(sessionStore, "getSession").mockReturnValue(fakeLive);
    const inPlanSpy = vi.spyOn(eventStream, "isSessionInPlanMode").mockReturnValue(false);

    const setStatus = vi.fn();
    const ctx = {
      sessionManager: { getSessionId: () => sessionId },
      ui: { setStatus },
    };

    // Toggle ON
    await commandHandler("", ctx);
    expect(fakeLive.planModeActive).toBe(true);
    expect(appendEntry).toHaveBeenCalledWith("plan-mode", {
      active: true,
      phase: "planning",
    });
    expect(setStatus).toHaveBeenCalledWith("plan-mode", "📋 Plan Mode");

    // Toggle OFF
    inPlanSpy.mockReturnValue(true);
    await commandHandler("", ctx);
    expect(fakeLive.planModeActive).toBe(false);
    expect(appendEntry).toHaveBeenLastCalledWith("plan-mode", {
      active: false,
      phase: "idle",
    });
    expect(setStatus).toHaveBeenLastCalledWith("plan-mode", undefined);
  });
});
