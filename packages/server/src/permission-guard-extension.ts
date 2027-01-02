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

function formatToolInputPreview(toolName: string, input: unknown): string {
  try {
    const serialized = JSON.stringify(input ?? {}, null, 2);
    const clipped = serialized.length > 600 ? `${serialized.slice(0, 600)}…` : serialized;
    return `${toolName}\n${clipped}`;
  } catch {
    return toolName;
  }
}

/**
 * Built-in pi extension that intercepts:
 * 1. Dangerous shell commands (`rm`, `mkfs`, `git reset --hard`, `git push -f/--force`, etc.)
 * 2. Tools annotated with `annotations.destructiveHint === true` (and `readOnlyHint !== true`)
 *    such as destructive MCP server tools.
 *
 * The enabled state is checked live on every tool call via
 * getPermissionGuardEnabledSync(), so toggling it in Settings or the composer
 * takes effect immediately with zero session rebuild or KV cache invalidation.
 *
 * If the user denies/cancels or UI is unavailable, returns
 * { block: true, terminate: true, reason } so the agent stops its turn instead
 * of retrying the blocked call.
 */
export const permissionGuardExtension: ExtensionFactory = (pi) => {
  pi.on("tool_call", async (event, ctx): Promise<ToolCallEventResult | undefined> => {
    if (!getPermissionGuardEnabledSync()) {
      return undefined;
    }

    let title: string;
    let message: string;

    if (isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)) {
      const cmd = event.input.command ?? "";
      if (!isDangerousCommand(cmd)) {
        return undefined;
      }
      title = "Dangerous Command Intercepted";
      message = cmd;
    } else {
      const toolInfo =
        typeof pi.getAllTools === "function"
          ? pi.getAllTools().find((t) => t.name === event.toolName)
          : undefined;
      const annotations = toolInfo?.annotations;
      if (annotations?.readOnlyHint === true || annotations?.destructiveHint !== true) {
        return undefined;
      }
      title = "Destructive Tool Intercepted";
      message = formatToolInputPreview(event.toolName, event.input);
    }

    if (!ctx.hasUI) {
      return {
        block: true,
        terminate: true,
        reason:
          "Dangerous action blocked because interactive confirmation UI is unavailable. Inform the user that permission could not be requested.",
      };
    }

    try {
      const approved = await ctx.ui.confirm(title, message, {
        blockedKind: "permission",
        signal: ctx.signal,
        timeout: PERMISSION_TIMEOUT_MS,
      });

      if (!approved) {
        return {
          block: true,
          terminate: true,
          reason:
            "User denied permission to execute this action. Do not retry or work around it in this turn; inform the user that permission was denied unless they explicitly ask again.",
        };
      }
    } catch {
      return {
        block: true,
        terminate: true,
        reason:
          "Permission request was cancelled or timed out. Do not retry in this turn; inform the user that the action was cancelled unless they explicitly ask again.",
      };
    }

    return undefined;
  });
};
