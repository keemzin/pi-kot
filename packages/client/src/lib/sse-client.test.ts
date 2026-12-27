import { describe, expect, it } from "vitest";
import { computeBackoffDelay } from "./sse-client";

describe("sse-client backoff pacing", () => {
  it("caps visible online reconnects at 30s", () => {
    expect(computeBackoffDelay(1, false)).toBe(2_000);
    expect(computeBackoffDelay(4, false)).toBe(16_000);
    expect(computeBackoffDelay(6, false)).toBe(30_000);
  });

  it("uses a longer 120s cap while hidden or offline", () => {
    expect(computeBackoffDelay(6, true)).toBe(64_000);
    expect(computeBackoffDelay(8, true)).toBe(120_000);
  });
});
