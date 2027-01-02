import { beforeEach, describe, expect, it, vi } from "vitest";
import { isDangerousCommand, permissionGuardExtension } from "./permission-guard-extension.js";

const mockGetEnabled = vi.fn(() => true);
vi.mock("./ui-settings-store.js", () => ({
  getPermissionGuardEnabledSync: () => mockGetEnabled(),
}));

describe("permissionGuardExtension", () => {
  beforeEach(() => {
    mockGetEnabled.mockReturnValue(true);
  });

  it("detects dangerous commands accurately and avoids common false positives", () => {
    expect(isDangerousCommand("rm test.txt")).toBe(true);
    expect(isDangerousCommand("rm -rf node_modules")).toBe(true);
    expect(isDangerousCommand("sudo rm -rf /tmp/build")).toBe(true);
    expect(isDangerousCommand("cd app && rm -rf dist")).toBe(true);
    expect(isDangerousCommand("find . -name '*.tmp' | xargs rm -f")).toBe(true);
    expect(isDangerousCommand("rmdir old_dir")).toBe(true);
    expect(isDangerousCommand("git reset --hard HEAD~1")).toBe(true);
    expect(isDangerousCommand("git clean -fd")).toBe(true);
    expect(isDangerousCommand("git push origin master --force")).toBe(true);
    expect(isDangerousCommand("git push -f origin master")).toBe(true);
    expect(isDangerousCommand("git checkout -- .")).toBe(true);
    expect(isDangerousCommand("git restore .")).toBe(true);
    expect(isDangerousCommand("mkfs.ext4 /dev/sdb1")).toBe(true);
    expect(isDangerousCommand("dd if=/dev/zero of=/dev/sdb")).toBe(true);
    expect(isDangerousCommand("DROP DATABASE prod")).toBe(true);
    expect(isDangerousCommand("TRUNCATE TABLE users")).toBe(true);
    expect(isDangerousCommand("chmod -R 777 /var/www")).toBe(true);

    // Safe / false-positive guards
    expect(isDangerousCommand("ls -la")).toBe(false);
    expect(isDangerousCommand("cat package.json")).toBe(false);
    expect(isDangerousCommand("git status")).toBe(false);
    expect(isDangerousCommand("echo hello")).toBe(false);
    expect(isDangerousCommand("npm run format")).toBe(false);
    expect(isDangerousCommand("git log --format=%s -n 5")).toBe(false);
    expect(isDangerousCommand('echo "rm test.txt"')).toBe(false);
    expect(isDangerousCommand('git commit -m "rm obsolete helper"')).toBe(false);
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

    const controller = new AbortController();
    const mockCtx = {
      hasUI: true,
      signal: controller.signal,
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
      { blockedKind: "permission", signal: controller.signal, timeout: 120_000 }
    );

    expect(res).toEqual({
      block: true,
      terminate: true,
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
      hasUI: true,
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

  it("skips confirmation immediately when disabled via live setting", async () => {
    let toolCallHandler: any;
    const mockPi = {
      on: vi.fn((event, handler) => {
        if (event === "tool_call") {
          toolCallHandler = handler;
        }
      }),
    };

    permissionGuardExtension(mockPi as any);
    mockGetEnabled.mockReturnValue(false);

    const mockCtx = {
      hasUI: true,
      ui: {
        confirm: vi.fn(),
      },
    };

    const res = await toolCallHandler(
      { toolName: "bash", input: { command: "rm -rf dist" } },
      mockCtx
    );

    expect(mockCtx.ui.confirm).not.toHaveBeenCalled();
    expect(res).toBeUndefined();
  });

  it("blocks and terminates when confirmation UI is unavailable", async () => {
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
      hasUI: false,
      ui: {
        confirm: vi.fn(),
      },
    };

    const res = await toolCallHandler(
      { toolName: "bash", input: { command: "rm -rf dist" } },
      mockCtx
    );

    expect(mockCtx.ui.confirm).not.toHaveBeenCalled();
    expect(res?.block).toBe(true);
    expect(res?.terminate).toBe(true);
  });

  it("blocks and terminates when confirmation throws or aborts", async () => {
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
      hasUI: true,
      ui: {
        confirm: vi.fn().mockRejectedValue(new Error("aborted")),
      },
    };

    const res = await toolCallHandler(
      { toolName: "bash", input: { command: "rm -rf dist" } },
      mockCtx
    );

    expect(res).toEqual({
      block: true,
      terminate: true,
      reason:
        "Permission request was cancelled or timed out. Do not attempt to retry. Inform the user that the action was cancelled.",
    });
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
      hasUI: true,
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
