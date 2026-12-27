import { describe, expect, it } from "vitest";
import {
  applySlashInsertion,
  dedupeSlashCommands,
  filterSlashCommands,
  fuzzyScore,
  getSlashQuery,
  type SlashCommandEntry,
} from "./slash-commands";

const COMMANDS: SlashCommandEntry[] = [
  { name: "/compact", description: "Compact context", source: "system" },
  { name: "/plan", description: "Toggle plan mode", source: "system" },
  { name: "/review", description: "Review code changes", source: "extension" },
  { name: "/skill:git-workflow", description: "Run git workflow helper", source: "skill" },
  { name: "/summarize", description: "Summarize current thread", source: "prompt" },
];

describe("slash-commands", () => {
  it("opens only before whitespace so argument mode closes the picker", () => {
    expect(getSlashQuery("/")).toBe("");
    expect(getSlashQuery("/com")).toBe("com");
    expect(getSlashQuery("/skill:g")).toBe("skill:g");
    expect(getSlashQuery("/compact keep auth")).toBeUndefined();
    expect(getSlashQuery("/compact ")).toBeUndefined();
    expect(getSlashQuery("hello /compact")).toBeUndefined();
  });

  it("scores exact and prefix hits ahead of fuzzy matches", () => {
    const exact = fuzzyScore("compact", "compact")!;
    const prefix = fuzzyScore("compact", "com")!;
    const sub = fuzzyScore("compact", "mpa")!;
    const fuzzy = fuzzyScore("git-workflow", "gwf")!;
    expect(exact).toBeLessThan(prefix);
    expect(prefix).toBeLessThan(sub);
    expect(sub).toBeLessThan(fuzzy);
    expect(fuzzyScore("plan", "xyz")).toBeNull();
  });

  it("deduplicates by precedence system > extension > skill > prompt", () => {
    const list: SlashCommandEntry[] = [
      { name: "/plan", description: "prompt plan", source: "prompt" },
      { name: "/plan", description: "extension plan", source: "extension" },
      { name: "/plan", description: "system plan", source: "system" },
      { name: "/review", description: "prompt review", source: "prompt" },
      { name: "/review", description: "ext review", source: "extension" },
    ];
    const deduped = dedupeSlashCommands(list);
    expect(deduped).toHaveLength(2);
    expect(deduped.find((c) => c.name === "/plan")?.source).toBe("system");
    expect(deduped.find((c) => c.name === "/review")?.source).toBe("extension");
  });

  it("filters by query, description, and source chip", () => {
    expect(filterSlashCommands(COMMANDS, "gwf").map((c) => c.name)).toEqual([
      "/skill:git-workflow",
    ]);
    expect(filterSlashCommands(COMMANDS, "thread").map((c) => c.name)).toEqual([
      "/summarize",
    ]);
    expect(filterSlashCommands(COMMANDS, "", "system").map((c) => c.name)).toEqual([
      "/compact",
      "/plan",
    ]);
  });

  it("inserts selected command while preserving trailing arguments", () => {
    expect(applySlashInsertion("/co", "/compact")).toBe("/compact ");
    expect(applySlashInsertion("/co keep auth", "/compact")).toBe("/compact keep auth");
    expect(applySlashInsertion("/sk", "skill:git-workflow")).toBe("/skill:git-workflow ");
  });
});
