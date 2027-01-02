import {
  isToolCallEventType,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { getSession } from "./session-store.js";
import { isSessionInPlanMode } from "./event-stream.js";

export const PLAN_MODE_INSTRUCTIONS =
  "\n\n# Plan Mode Active\n" +
  "You are currently in Plan Mode. Your goal is to explore the codebase and formulate an implementation plan.\n" +
  "Rules:\n" +
  "1. Explore the codebase using read, grep, find, and ls (or read-only shell commands).\n" +
  "2. Do NOT edit or write source code files — including via bash/powershell. You may ONLY create or update your markdown plan file (such as `PLAN.md`).\n" +
  "3. Structure your plan with clear headings, context, and numbered implementation steps.\n" +
  "4. If `PLAN.md` already exists or once drafted, IMMEDIATELY call `submit_plan(filePath: \"PLAN.md\")`.\n" +
  "5. Keep your thinking concise. Do NOT write extensive code or justification in reasoning — call `submit_plan` directly so the user can review it.\n" +
  "6. Wait for user review and approval before implementing any changes.\n";

const ALLOWED_PLAN_EXTENSIONS = new Set([".md", ".mdx"]);

function isMarkdownPath(pathStr: unknown): boolean {
  if (typeof pathStr !== "string" || !pathStr.trim()) return false;
  const lower = pathStr.trim().toLowerCase();
  for (const ext of ALLOWED_PLAN_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

const CMD_START = "(?:^|[\\r\\n;&|(]\\s*|\\bxargs\\s+(?:-[\\w-]+\\s+)*)(?:sudo\\s+)?";

const MUTATING_SHELL_PATTERNS = [
  // In-place text editors
  new RegExp(`${CMD_START}(?:sed|perl|awk)\\s+[^\\r\\n;&|]*-i\\b`, "i"),
  // File mutation/removal/creation commands
  new RegExp(
    `${CMD_START}(?:rm|rmdir|shred|unlink|mv|cp|touch|mkdir|chmod|chown|ln|truncate|install)\\b`,
    "i",
  ),
  // Tee writing output to a file
  new RegExp(`${CMD_START}tee\\s+`, "i"),
  // Package managers modifying dependencies
  new RegExp(
    `${CMD_START}(?:npm\\s+(?:install|i|uninstall|update|ci|add|remove)|pnpm\\s+(?:add|install|remove|update)|yarn\\s+(?:add|install|remove|upgrade)|pip3?\\s+(?:install|uninstall)|cargo\\s+(?:add|install|remove)|brew\\s+(?:install|uninstall))\\b`,
    "i",
  ),
  // Mutating git commands (read-only status/diff/log/show/branch/grep stay allowed)
  new RegExp(
    `${CMD_START}git\\s+(?:add|commit|push|pull|merge|rebase|reset|revert|cherry-pick|checkout|switch|restore|clean|rm|mv|stash|tag|apply|am)\\b`,
    "i",
  ),
  // PowerShell mutating cmdlets
  /\b(?:Set-Content|Add-Content|Out-File|Remove-Item|New-Item|Move-Item|Copy-Item|Clear-Content|Rename-Item)\b/i,
];

// Matches shell redirections (`>`, `>>`) while ignoring fd duplications like `2>&1` and `/dev/null`
const REDIRECT_PATTERN = /(?:^|[^0-9&<>])>>?\s*(?!&\d)([^\s;&|]+)/g;

function hasMutatingRedirect(cmd: string): boolean {
  // Strip quoted strings so `echo "a -> b"` doesn't false-trigger
  const unquoted = cmd.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  REDIRECT_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = REDIRECT_PATTERN.exec(unquoted)) !== null) {
    const rawTarget = (match[1] ?? "").replace(/^["']|["']$/g, "");
    if (!rawTarget || rawTarget === "/dev/null" || rawTarget.startsWith("&")) {
      continue;
    }
    if (!isMarkdownPath(rawTarget)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if a bash/powershell command appears to mutate files, git state,
 * or packages. Used in Plan Mode to prevent bypassing write/edit gating.
 */
export function isMutatingShellCommand(cmd: string): boolean {
  if (!cmd || typeof cmd !== "string") return false;
  if (hasMutatingRedirect(cmd)) return true;
  return MUTATING_SHELL_PATTERNS.some((pattern) => pattern.test(cmd));
}

/**
 * In-process pi extension that:
 * 1. Injects Plan Mode instructions into the LLM system prompt on demand (0 tokens when inactive)
 * 2. Enforces read-only / markdown-only write guardrails (write/edit + mutating bash/powershell)
 * 3. Registers the `/plan` command natively using `pi.appendEntry()` and `ctx.ui.setStatus()`
 */
export const planModeExtension: ExtensionFactory = (pi) => {
  // Inject instructions into systemPrompt for turns where Plan Mode is active
  pi.on("before_agent_start", async (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const live = getSession(sessionId);
    if (live && isSessionInPlanMode(live)) {
      return {
        systemPrompt: event.systemPrompt + PLAN_MODE_INSTRUCTIONS,
      };
    }
    return undefined;
  });

  // Write gating: block modifications to non-markdown files and mutating shell commands
  pi.on("tool_call", async (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const live = getSession(sessionId);
    if (!live || !isSessionInPlanMode(live)) {
      return undefined;
    }

    if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
      const targetPath = event.input.path;
      if (!isMarkdownPath(targetPath)) {
        return {
          block: true,
          reason:
            `Plan mode is ACTIVE. Modifying code or non-markdown files (${targetPath ?? "unknown"}) is not permitted during planning. ` +
            'Draft your plan in PLAN.md and call submit_plan(filePath: "PLAN.md") to request user review and approval before making code changes.',
        };
      }
      return undefined;
    }

    if (isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)) {
      const cmd = event.input.command ?? "";
      if (isMutatingShellCommand(cmd)) {
        return {
          block: true,
          reason:
            `Plan mode is ACTIVE. Mutating shell commands are not permitted during planning (${cmd.trim().slice(0, 160)}). ` +
            'Use read-only inspection commands, draft your plan in PLAN.md, and call submit_plan(filePath: "PLAN.md") to request user review and approval.',
        };
      }
    }

    return undefined;
  });

  // Slash command `/plan`
  pi.registerCommand("plan", {
    description: "Toggle Plan Mode on or off",
    handler: async (_args, ctx) => {
      const sessionId = ctx.sessionManager.getSessionId();
      const live = getSession(sessionId);
      if (!live) return;

      const nextActive = !isSessionInPlanMode(live);
      live.planModeActive = nextActive;
      pi.appendEntry("plan-mode", {
        active: nextActive,
        phase: nextActive ? "planning" : "idle",
      });
      ctx.ui.setStatus("plan-mode", nextActive ? "📋 Plan Mode" : undefined);
    },
  });
};
