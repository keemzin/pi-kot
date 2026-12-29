import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendSshConfigAlias,
  buildAuthorizedKeysInstallScript,
  deriveBootstrapKeyPath,
  redactSecret,
} from "./key-bootstrap.js";

describe("ssh key-bootstrap helpers", () => {
  it("derives sanitized per-user/host ed25519 key paths", () => {
    const p1 = deriveBootstrapKeyPath("100.96.17.76", "Comfy User", "/tmp/ssh");
    expect(p1).toBe(join("/tmp/ssh", "id_ed25519_pikot_comfy-user_100-96-17-76"));

    const p2 = deriveBootstrapKeyPath("example.com", "alice", "/tmp/ssh");
    const p3 = deriveBootstrapKeyPath("example.com", "bob", "/tmp/ssh");
    expect(p2).not.toBe(p3);
  });

  it("builds an idempotent authorized_keys install script and rejects invalid keys", () => {
    const valid = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey user's-laptop";
    const script = buildAuthorizedKeysInstallScript(valid);
    expect(script).toContain("chmod 700");
    expect(script).toContain("chmod 600");
    expect(script).toContain("grep -qxF");
    // Single quote inside comment must be POSIX-escaped.
    expect(script).toContain("'\\''");

    expect(() => buildAuthorizedKeysInstallScript("ssh-rsa AAAAB3Nza foo")).toThrow();
    expect(() => buildAuthorizedKeysInstallScript("ssh-ed25519 AAAA\nrm -rf /")).toThrow();
  });

  it("redacts secrets from error messages", () => {
    expect(redactSecret("Auth failed for pass=s3cr3t!", "s3cr3t!")).toBe(
      "Auth failed for pass=[REDACTED]",
    );
    expect(redactSecret("No secret here", "")).toBe("No secret here");
  });

  it("appends a new ~/.ssh/config alias and skips duplicates without modifying existing content", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pikot-ssh-cfg-"));
    try {
      const cfg = join(dir, "config");
      const first = await appendSshConfigAlias({
        alias: "comfy-box",
        hostName: "100.96.17.76",
        user: "comfy",
        port: 2222,
        identityFile: join(dir, "id_ed25519_pikot"),
        configPath: cfg,
      });
      expect(first).toEqual({ added: true });

      const text = await readFile(cfg, "utf8");
      expect(text).toContain("Host comfy-box");
      expect(text).toContain("HostName 100.96.17.76");
      expect(text).toContain("User comfy");
      expect(text).toContain("Port 2222");
      expect(text).toContain("IdentitiesOnly yes");

      const dup = await appendSshConfigAlias({
        alias: "comfy-box",
        hostName: "10.0.0.1",
        user: "other",
        identityFile: join(dir, "other_key"),
        configPath: cfg,
      });
      expect(dup).toEqual({ added: false, reason: "already_exists" });
      expect(await readFile(cfg, "utf8")).toBe(text);

      await expect(
        appendSshConfigAlias({
          alias: "bad alias*",
          hostName: "10.0.0.1",
          user: "u",
          identityFile: join(dir, "k"),
          configPath: cfg,
        }),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
