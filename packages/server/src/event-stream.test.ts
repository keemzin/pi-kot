import { describe, expect, it } from "vitest";
import { isAllowedEvent } from "./event-stream.js";

describe("event-stream ALLOWED_EVENT_TYPES", () => {
  it("allows extension UI bridge events including extension_ui_dismiss", () => {
    for (const type of [
      "extension_ui_select",
      "extension_ui_confirm",
      "extension_ui_input",
      "extension_ui_notify",
      "extension_ui_status",
      "extension_ui_dismiss",
      "extension_ui_done",
    ]) {
      expect(isAllowedEvent({ type }), `expected ${type} to be allowed`).toBe(true);
    }
  });

  it("allows custom_tools_changed", () => {
    expect(isAllowedEvent({ type: "custom_tools_changed" })).toBe(true);
  });

  it("allows process, plan review, ask-user-question, and exec events", () => {
    for (const type of [
      "ask_user_question",
      "ask_user_question_cancelled",
      "plan_review_requested",
      "plan_review_resolved",
      "exec_start",
      "exec_update",
      "exec_end",
      "process_update",
      "process_alert",
      "process_watch_matched",
    ]) {
      expect(isAllowedEvent({ type }), `expected ${type} to be allowed`).toBe(true);
    }
  });

  it("drops unknown event types", () => {
    expect(isAllowedEvent({ type: "completely_unknown_future_event" })).toBe(false);
  });
});
