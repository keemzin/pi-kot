import type { ExtensionFactory, ToolCallEventResult } from "@earendil-works/pi-coding-agent";

// Patterns for dangerous or destructive shell operations
const DANGEROUS_COMMAND_PATTERNS = [
  /\brm\b/i,
  /\brmdir\b/i,
  /\bshred\b/i,
  /\bformat\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bgit\s+(?:reset\s+--hard|clean\s+-[a-zA-Z]*f|push\s+.*--force)/i,
  /\bdrop\s+database\b/i,
  /\btruncate\s+table\b/i,
  /\bchmod\s+-R\s+777\b/i,
];

export function isDangerousCommand(cmd: string): boolean {
  if (!cmd || typeof cmd !== "string") return false;
  return DANGEROUS_COMMAND_PATTERNS.some((pattern) => pattern.test(cmd));
}

/**
 * Built-in pi extension that intercepts dangerous shell commands (rm, shred, format, etc.)
 * and prompts the user via ctx.ui.confirm() before execution.
 *
 * If the user denies the request, returns { block: true, terminate: true } so the agent
 * immediately stops its turn instead of retrying the blocked command.
 */
export const permissionGuardExtension: ExtensionFactory = (pi) => {
  pi.on("tool_call", async (event, ctx): Promise<ToolCallEventResult | undefined> => {
    if (event.toolName !== "bash" && event.toolName !== "powershell") {
      return undefined;
    }

    const input = event.input as { command?: string } | undefined;
    const cmd = input?.command ?? "";

    if (!isDangerousCommand(cmd)) {
      return undefined;
    }

    try {
      const approved = await ctx.ui.confirm(
        "Dangerous Command Intercepted",
        cmd,
        { blockedKind: "permission" }
      );

      if (!approved) {
        return {
          block: true,
          reason:
            "User denied permission to execute this command. Do not attempt to retry or use alternative commands to run this action. Inform the user that permission was denied.",
        };
      }
    } catch {
      return {
        block: true,
        reason:
          "Permission request was cancelled or timed out. Do not attempt to retry. Inform the user that the action was cancelled.",
      };
    }

    return undefined;
  });
};
