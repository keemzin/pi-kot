import { describe, expect, it } from "vitest";
import { BUILTIN_CUSTOM_TOOL_NAMES } from "./session-store.js";

describe("BUILTIN_CUSTOM_TOOL_NAMES", () => {
  it("classifies native custom tools as builtin", () => {
    for (const name of [
      "ask_user_question",
      "plan_mode_question",
      "submit_plan",
      "process",
      "orchestrate_spawn_worker",
      "orchestrate_list_workers",
      "orchestrate_read_worker",
      "orchestrate_send_to_worker",
      "orchestrate_interrupt_worker",
      "orchestrate_kill_worker",
      "orchestrate_detach_worker",
      "orchestrate_read_inbox",
    ]) {
      expect(BUILTIN_CUSTOM_TOOL_NAMES.has(name), `expected ${name} to be builtin`).toBe(true);
    }
  });

  it("does not classify arbitrary MCP tool names as builtin", () => {
    expect(BUILTIN_CUSTOM_TOOL_NAMES.has("github__list_issues")).toBe(false);
  });
});
