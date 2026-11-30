import { describe, expect, it, vi } from "vitest";
import { isDangerousCommand, permissionGuardExtension } from "./permission-guard-extension.js";

describe("permissionGuardExtension", () => {
  it("detects dangerous commands accurately", () => {
    expect(isDangerousCommand("rm test.txt")).toBe(true);
    expect(isDangerousCommand("rm -rf node_modules")).toBe(true);
    expect(isDangerousCommand("rmdir old_dir")).toBe(true);
    expect(isDangerousCommand("git reset --hard HEAD~1")).toBe(true);
    expect(isDangerousCommand("git push origin master --force")).toBe(true);

    expect(isDangerousCommand("ls -la")).toBe(false);
    expect(isDangerousCommand("cat package.json")).toBe(false);
    expect(isDangerousCommand("git status")).toBe(false);
    expect(isDangerousCommand("echo hello")).toBe(false);
  });

  it("blocks and terminates tool execution when user denies confirmation", async () => {
    let toolCallHandler: any;
    const mockPi = {
      on: vi.fn((event, handler) => {
        if (event === "tool_call") {
          toolCallHandler = handler;
        }
      }),
    };

    permissionGuardExtension(mockPi as any);
    expect(mockPi.on).toHaveBeenCalledWith("tool_call", expect.any(Function));

    const mockCtx = {
      ui: {
        confirm: vi.fn().mockResolvedValue(false),
      },
    };

    const res = await toolCallHandler(
      { toolName: "bash", input: { command: "rm -rf build" } },
      mockCtx
    );

    expect(mockCtx.ui.confirm).toHaveBeenCalledWith(
      "Dangerous Command Intercepted",
      "rm -rf build",
      { blockedKind: "permission" }
    );

    expect(res).toEqual({
      block: true,
      reason:
        "User denied permission to execute this command. Do not attempt to retry or use alternative commands to run this action. Inform the user that permission was denied.",
    });
  });

  it("allows tool execution when user approves confirmation", async () => {
    let toolCallHandler: any;
    const mockPi = {
      on: vi.fn((event, handler) => {
        if (event === "tool_call") {
          toolCallHandler = handler;
        }
      }),
    };

    permissionGuardExtension(mockPi as any);

    const mockCtx = {
      ui: {
        confirm: vi.fn().mockResolvedValue(true),
      },
    };

    const res = await toolCallHandler(
      { toolName: "bash", input: { command: "rm test.txt" } },
      mockCtx
    );

    expect(res).toBeUndefined();
  });

  it("ignores non-shell tools", async () => {
    let toolCallHandler: any;
    const mockPi = {
      on: vi.fn((event, handler) => {
        if (event === "tool_call") {
          toolCallHandler = handler;
        }
      }),
    };

    permissionGuardExtension(mockPi as any);

    const mockCtx = {
      ui: {
        confirm: vi.fn(),
      },
    };

    const res = await toolCallHandler(
      { toolName: "read", input: { path: "test.txt" } },
      mockCtx
    );

    expect(mockCtx.ui.confirm).not.toHaveBeenCalled();
    expect(res).toBeUndefined();
  });
});
