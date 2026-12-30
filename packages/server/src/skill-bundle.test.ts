import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  importSkillsToDir,
  isValidSkillName,
  readSkillCompanionFiles,
  resolveSafeChildPath,
  sanitizeSkillSlug,
} from "./skill-bundle.js";

describe("skill-bundle helpers", () => {
  it("validates safe skill names and rejects traversal", () => {
    expect(isValidSkillName("my-skill_1.0")).toBe(true);
    expect(isValidSkillName("../evil")).toBe(false);
    expect(isValidSkillName("a/b")).toBe(false);
    expect(isValidSkillName("foo..bar")).toBe(false);
    expect(isValidSkillName("")).toBe(false);
  });

  it("sanitizes filenames into valid skill slugs", () => {
    expect(sanitizeSkillSlug("my-cool.SKILL.md")).toBe("my-cool");
    expect(sanitizeSkillSlug("Quran Crawl Tafsir!.md")).toBe("Quran-Crawl-Tafsir");
    expect(sanitizeSkillSlug("...///")).toBe("imported-skill");
  });

  it("rejects path traversal in companion paths", () => {
    expect(resolveSafeChildPath("/tmp/skills/demo", "refs/guide.md")).toBe(
      "/tmp/skills/demo/refs/guide.md",
    );
    expect(resolveSafeChildPath("/tmp/skills/demo", "../escape.txt")).toBeNull();
    expect(resolveSafeChildPath("/tmp/skills/demo", "/etc/passwd")).toBeNull();
    expect(resolveSafeChildPath("/tmp/skills/demo", "a/../b.txt")).toBeNull();
  });

  it("imports skills, respects overwrite flag, and skips unsafe companion files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pikot-skill-bundle-"));
    try {
      const first = await importSkillsToDir(
        dir,
        [
          {
            name: "alpha",
            content: "---\ndescription: \"Alpha\"\n---\n\nHello alpha",
            files: [
              { path: "references/notes.md", content: "some note" },
              { path: "../evil.txt", content: "nope" },
            ],
          },
        ],
        false,
      );
      expect(first.imported).toEqual(["alpha"]);
      expect(first.skipped).toEqual([]);
      expect(first.errors).toHaveLength(1);
      expect(await readFile(join(dir, "alpha", "SKILL.md"), "utf8")).toContain("Hello alpha");
      expect(await readFile(join(dir, "alpha", "references", "notes.md"), "utf8")).toBe("some note");

      const second = await importSkillsToDir(
        dir,
        [{ name: "alpha", content: "---\ndescription: \"New\"\n---\n\nUpdated" }],
        false,
      );
      expect(second.skipped).toEqual(["alpha"]);
      expect(second.imported).toEqual([]);

      const third = await importSkillsToDir(
        dir,
        [{ name: "alpha", content: "---\ndescription: \"New\"\n---\n\nUpdated" }],
        true,
      );
      expect(third.imported).toEqual(["alpha"]);
      expect(await readFile(join(dir, "alpha", "SKILL.md"), "utf8")).toContain("Updated");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads UTF-8 companion files inside a SKILL.md directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pikot-skill-read-"));
    try {
      const skillDir = join(dir, "demo");
      await mkdir(join(skillDir, "refs"), { recursive: true });
      const skillMd = join(skillDir, "SKILL.md");
      await writeFile(skillMd, "---\ndescription: \"Demo\"\n---\n\nBody", "utf8");
      await writeFile(join(skillDir, "refs", "a.txt"), "hello ref", "utf8");
      const files = await readSkillCompanionFiles(skillMd);
      expect(files).toEqual([{ path: "refs/a.txt", content: "hello ref" }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
