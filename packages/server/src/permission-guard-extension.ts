import {
  isToolCallEventType,
  type ExtensionFactory,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { getPermissionGuardEnabledSync } from "./ui-settings-store.js";

const PERMISSION_TIMEOUT_MS = 120_000;

// Command-position prefix so quoted text in `echo "rm ..."` or commit messages
// doesn't trigger false positives.
const CMD_START = "(?:^|[\\r\\n;&|(]\\s*|\\bxargs\\s+(?:-[\\w-]+\\s+)*)(?:sudo\\s+)?";

// Patterns for dangerous or destructive shell operations
const DANGEROUS_COMMAND_PATTERNS = [
  new RegExp(`${CMD_START}(?:rm|rmdir|shred|unlink)\\b`, "i"),
  new RegExp(`${CMD_START}(?:mkfs(?:\\.\\w+)?|fdisk|parted|format\\s+[a-z]:)\\b`, "i"),
  new RegExp(`${CMD_START}dd\\s+if=`, "i"),
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-zA-Z]*f/i,
  /\bgit\s+push\b[^\r\n;&|]*(?:--force\b|\s-f\b)/i,
  /\bgit\s+checkout\s+(?:--\s+)?\.(?:\s|$|[;&|])/i,
  /\bgit\s+restore\s+(?:--(?:worktree|staged)\s+)*\.(?:\s|$|[;&|])/i,
  /\b(?:drop\s+(?:database|table|schema)|truncate\s+table)\b/i,
  /\bchmod\s+(?:-[a-zA-Z]*R[a-zA-Z]*\s+777|777\s+-[a-zA-Z]*R)\b/i,
];

export function isDangerousCommand(cmd: string): boolean {
  if (!cmd || typeof cmd !== "string") return false;
  return DANGEROUS_COMMAND_PATTERNS.some((pattern) => pattern.test(cmd));
}

/**
 * Built-in pi extension that intercepts dangerous shell commands (rm, mkfs,
 * git reset --hard, git push -f/--force, etc.) and prompts the user via
 * ctx.ui.confirm() before execution.
 *
 * The enabled state is checked live on every tool call via
 * getPermissionGuardEnabledSync(), so toggling it in Settings takes effect
 * immediately with zero session rebuild or KV cache invalidation.
 *
 * If the user denies/cancels or UI is unavailable, returns
 * { block: true, terminate: true, reason } so the agent stops its turn instead
 * of retrying the blocked command.
 */
export const permissionGuardExtension: ExtensionFactory = (pi) => {
  pi.on("tool_call", async (event, ctx): Promise<ToolCallEventResult | undefined> => {
    if (
      !isToolCallEventType("bash", event) &&
      !isToolCallEventType("powershell", event)
    ) {
      return undefined;
    }

    if (!getPermissionGuardEnabledSync()) {
      return undefined;
    }

    const cmd = event.input.command ?? "";

    if (!isDangerousCommand(cmd)) {
      return undefined;
    }

    if (!ctx.hasUI) {
      return {
        block: true,
        terminate: true,
        reason:
          "Dangerous command blocked because interactive confirmation UI is unavailable. Inform the user that permission could not be requested.",
      };
    }

    try {
      const approved = await ctx.ui.confirm(
        "Dangerous Command Intercepted",
        cmd,
        {
          blockedKind: "permission",
          signal: ctx.signal,
          timeout: PERMISSION_TIMEOUT_MS,
        },
      );

      if (!approved) {
        return {
          block: true,
          terminate: true,
          reason:
            "User denied permission to execute this command. Do not attempt to retry or use alternative commands to run this action. Inform the user that permission was denied.",
        };
      }
    } catch {
      return {
        block: true,
        terminate: true,
        reason:
          "Permission request was cancelled or timed out. Do not attempt to retry. Inform the user that the action was cancelled.",
      };
    }

    return undefined;
  });
};
