import { describe, it, expect } from "vitest";
import { InvalidNameError, PathOutsideRootError } from "../file-manager.js";
import {
  assertRemoteInsideRoot,
  buildRemoteTreeFromLines,
  parseRemoteFileProbe,
  parseRemoteSearchOutput,
  resolveRemoteProjectPath,
  validateRemoteEntryName,
} from "./remote-fs.js";

describe("ssh/remote-fs", () => {
  it("keeps paths strictly inside remoteRoot", () => {
    expect(assertRemoteInsideRoot("/srv/app", "src/index.ts")).toBe("/srv/app/src/index.ts");
    expect(assertRemoteInsideRoot("/srv/app", "/srv/app/README.md")).toBe("/srv/app/README.md");
    expect(assertRemoteInsideRoot("/srv/app", ".")).toBe("/srv/app");
    expect(() => assertRemoteInsideRoot("/srv/app", "../etc/passwd")).toThrow(PathOutsideRootError);
    expect(() => assertRemoteInsideRoot("/srv/app", "/srv/app2/secret")).toThrow(PathOutsideRootError);
    expect(() => assertRemoteInsideRoot("/srv/app", "bad\0name")).toThrow(PathOutsideRootError);
    expect(() => assertRemoteInsideRoot("/srv/app", "bad\nname")).toThrow(PathOutsideRootError);
  });

  it("builds a sorted directory-first tree and handles maxDepth", () => {
    const tree = buildRemoteTreeFromLines([
      "f\tREADME.md",
      "f\tsrc/index.ts",
      "d\tsrc",
      "d\tapps",
      "f\tapps/web/page.tsx",
      "f\t./package.json",
    ]);
    expect(tree.type).toBe("directory");
    expect(tree.children?.map((c) => `${c.type}:${c.name}`)).toEqual([
      "directory:apps",
      "directory:src",
      "file:package.json",
      "file:README.md",
    ]);
    const capped = buildRemoteTreeFromLines(
      ["d\ta", "d\ta/b", "f\ta/b/c.txt"],
      2,
    );
    const dirA = capped.children?.[0];
    const dirB = dirA?.children?.[0];
    expect(dirB?.truncated).toBe(true);
    expect(dirB?.children).toBeUndefined();
  });

  it("parses binary-safe remote file probe output and error markers", () => {
    const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0xff]);
    const stdout = Buffer.concat([Buffer.from("__PIKOT_FILE__\n7\n"), payload]);
    const ok = parseRemoteFileProbe(stdout);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.size).toBe(7);
      expect(ok.data.equals(payload)).toBe(true);
    }
    expect(parseRemoteFileProbe(Buffer.from("__PIKOT_ERR__:NOT_FOUND\n"))).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(parseRemoteFileProbe(Buffer.from("__PIKOT_ERR__:NOT_FILE\n"))).toEqual({
      ok: false,
      code: "NOT_FILE",
    });
    expect(parseRemoteFileProbe(Buffer.from("__PIKOT_ERR__:TOO_LARGE:99999\n"))).toEqual({
      ok: false,
      code: "TOO_LARGE",
      size: 99999,
    });
  });

  it("parses ripgrep and grep search output with truncation", () => {
    const rgOut = [
      "__PIKOT_ENGINE__:ripgrep",
      "./src/a.ts:12:5:const foo = 1;",
      "./src/b.ts:3:1:foo()",
      "./src/c.ts:9:2:foo bar",
    ].join("\n");
    const rgRes = parseRemoteSearchOutput(rgOut, "foo", 2, false);
    expect(rgRes.engine).toBe("ripgrep");
    expect(rgRes.truncated).toBe(true);
    expect(rgRes.matches).toEqual([
      { path: "src/a.ts", line: 12, column: 5, length: 3, lineSnippet: "const foo = 1;" },
      { path: "src/b.ts", line: 3, column: 1, length: 3, lineSnippet: "foo()" },
    ]);

    const grepOut = ["__PIKOT_ENGINE__:node", "./README.md:4:hello Foo world"].join("\n");
    const grepRes = parseRemoteSearchOutput(grepOut, "foo", 10, false);
    expect(grepRes.engine).toBe("node");
    expect(grepRes.truncated).toBe(false);
    expect(grepRes.matches[0]).toEqual({
      path: "README.md",
      line: 4,
      column: 7,
      length: 3,
      lineSnippet: "hello Foo world",
    });
  });

  it("validates single remote entry basenames", () => {
    expect(validateRemoteEntryName("notes.md")).toBe("notes.md");
    expect(validateRemoteEntryName("  src  ")).toBe("src");
    expect(() => validateRemoteEntryName("")).toThrow(InvalidNameError);
    expect(() => validateRemoteEntryName(".")).toThrow(InvalidNameError);
    expect(() => validateRemoteEntryName("..")).toThrow(InvalidNameError);
    expect(() => validateRemoteEntryName("a/b")).toThrow(InvalidNameError);
    expect(() => validateRemoteEntryName("a\\b")).toThrow(InvalidNameError);
    expect(() => validateRemoteEntryName("bad\0name")).toThrow(InvalidNameError);
  });

  it("resolves FileExplorer root-relative paths with leading slashes while blocking traversal", () => {
    expect(resolveRemoteProjectPath("/home/u/app", "/")).toBe("/home/u/app");
    expect(resolveRemoteProjectPath("/home/u/app", "/hello.txt")).toBe("/home/u/app/hello.txt");
    expect(resolveRemoteProjectPath("/home/u/app", "/src/a.ts")).toBe("/home/u/app/src/a.ts");
    expect(resolveRemoteProjectPath("/home/u/app", "/home/u/app/README.md")).toBe("/home/u/app/README.md");
    expect(resolveRemoteProjectPath("/home/u/app", "")).toBe("/home/u/app");
    expect(() => resolveRemoteProjectPath("/home/u/app", "/../etc/passwd")).toThrow(PathOutsideRootError);
    expect(() => resolveRemoteProjectPath("/home/u/app", "/home/u/app/../../etc/passwd")).toThrow(PathOutsideRootError);
  });
});
