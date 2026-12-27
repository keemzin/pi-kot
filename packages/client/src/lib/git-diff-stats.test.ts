import { describe, expect, it } from "vitest";
import { mergeGitDiffStats, parseGitDiffStats } from "./git-diff-stats";

describe("git-diff-stats", () => {
  it("parses unified diff additions and deletions per file", () => {
    const diff = [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 111..222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,2 +1,3 @@",
      "-const a = 1;",
      "+const a = 2;",
      "+const b = 3;",
      "diff --git a/dir/my file.txt b/dir/my file.txt",
      "--- /dev/null",
      "+++ b/dir/my file.txt",
      "@@ -0,0 +1,2 @@",
      "+hello",
      "+world",
    ].join("\n");

    expect(parseGitDiffStats(diff)).toEqual({
      "src/app.ts": { additions: 2, deletions: 1 },
      "dir/my file.txt": { additions: 2, deletions: 0 },
    });
  });

  it("merges staged and unstaged stats without mutating inputs", () => {
    const u = { "a.ts": { additions: 3, deletions: 1 } };
    const s = {
      "a.ts": { additions: 2, deletions: 0 },
      "b.ts": { additions: 5, deletions: 2 },
    };
    expect(mergeGitDiffStats(u, s)).toEqual({
      "a.ts": { additions: 5, deletions: 1 },
      "b.ts": { additions: 5, deletions: 2 },
    });
    expect(u["a.ts"]).toEqual({ additions: 3, deletions: 1 });
  });
});
