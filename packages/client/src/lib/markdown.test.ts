import { describe, expect, it } from "vitest";
import { closeIncompleteCodeFence } from "./markdown";

describe("closeIncompleteCodeFence", () => {
  it("leaves balanced markdown unchanged", () => {
    const md = "Hello\n```ts\nconst x = 1;\n```\nDone.";
    expect(closeIncompleteCodeFence(md)).toBe(md);
  });

  it("closes an unclosed backtick code fence at EOF", () => {
    const md = "```js\nconst a = 1;";
    expect(closeIncompleteCodeFence(md)).toBe("```js\nconst a = 1;\n```");
  });

  it("closes an unclosed tilde fence using matching marker length", () => {
    const md = "~~~~md\n# Title\n";
    expect(closeIncompleteCodeFence(md)).toBe("~~~~md\n# Title\n~~~~");
  });

  it("does not close early on a shorter inner fence", () => {
    const md = "````md\n```\ninner\n```";
    expect(closeIncompleteCodeFence(md)).toBe("````md\n```\ninner\n```\n````");
  });
});
