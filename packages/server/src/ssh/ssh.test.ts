import { describe, it, expect } from "vitest";
import {
  buildSshBaseArgs,
  buildSshPtyArgs,
  buildTmuxSessionName,
  formatRemoteDisplayPath,
  isSafeSshToken,
  isValidRemotePath,
  isValidSshRemoteConfig,
  normalizeSshRemoteConfig,
  parseSshConfigHosts,
  resolveRemotePath,
  shellQuote,
} from "./config.js";

describe("ssh/config", () => {
  it("shell-quotes arbitrary strings safely", () => {
    expect(shellQuote("/home/u/my app")).toBe("'/home/u/my app'");
    expect(shellQuote("it's $(rm -rf /)")).toBe("'it'\\''s $(rm -rf /)'");
    expect(shellQuote("")).toBe("''");
  });

  it("rejects unsafe SSH tokens and flag injection", () => {
    expect(isSafeSshToken("prod-box")).toBe(true);
    expect(isSafeSshToken("100.108.139.70")).toBe(true);
    expect(isSafeSshToken("-oProxyCommand=evil")).toBe(false);
    expect(isSafeSshToken("host with space")).toBe(false);
    expect(isSafeSshToken("")).toBe(false);
  });

  it("validates remote POSIX paths", () => {
    expect(isValidRemotePath("/home/ubuntu/app")).toBe(true);
    expect(isValidRemotePath("/")).toBe(true);
    expect(isValidRemotePath("relative/path")).toBe(false);
    expect(isValidRemotePath("/bad\0path")).toBe(false);
    expect(isValidRemotePath("/bad\npath")).toBe(false);
  });

  it("normalizes and validates SSH remote config", () => {
    const cfg = normalizeSshRemoteConfig({
      type: "ssh",
      host: "  prod  ",
      user: "  ubuntu ",
      port: 2222,
      keyPath: "~/.ssh/id_ed25519",
      remotePath: "/home/ubuntu/app///",
    });
    expect(cfg).toEqual({
      type: "ssh",
      host: "prod",
      user: "ubuntu",
      port: 2222,
      keyPath: "~/.ssh/id_ed25519",
      remotePath: "/home/ubuntu/app",
    });
    expect(isValidSshRemoteConfig(cfg)).toBe(true);
    expect(formatRemoteDisplayPath(cfg)).toBe("ssh://ubuntu@prod:2222/home/ubuntu/app");
  });

  it("rejects invalid ports and non-ssh types", () => {
    expect(isValidSshRemoteConfig({ type: "ftp", host: "h", remotePath: "/a" })).toBe(false);
    expect(isValidSshRemoteConfig({ type: "ssh", host: "h", remotePath: "/a", port: 0 })).toBe(false);
    expect(isValidSshRemoteConfig({ type: "ssh", host: "h", remotePath: "/a", port: 70000 })).toBe(false);
  });

  it("parses concrete aliases from ~/.ssh/config", () => {
    const sample = `
# global defaults
Host *
  ServerAliveInterval 60

Host prod web-1
  HostName 10.0.0.10
  User deploy
  Port 2222
  IdentityFile ~/.ssh/prod_ed25519

Match host *.internal
  User ops

Host devbox
  HostName 100.64.0.5
`;
    expect(parseSshConfigHosts(sample)).toEqual([
      {
        alias: "prod",
        hostName: "10.0.0.10",
        user: "deploy",
        port: 2222,
        identityFile: "~/.ssh/prod_ed25519",
      },
      {
        alias: "web-1",
        hostName: "10.0.0.10",
        user: "deploy",
        port: 2222,
        identityFile: "~/.ssh/prod_ed25519",
      },
      {
        alias: "devbox",
        hostName: "100.64.0.5",
      },
    ]);
  });

  it("builds multiplexed SSH base and PTY args", () => {
    const remote = {
      type: "ssh" as const,
      host: "prod",
      user: "ubuntu",
      port: 2200,
      remotePath: "/srv/my app",
    };
    const base = buildSshBaseArgs(remote);
    expect(base).toContain("BatchMode=yes");
    expect(base).toContain("ControlMaster=auto");
    expect(base).toContain("-p");
    expect(base).toContain("2200");
    expect(base[base.length - 2]).toBe("--");
    expect(base[base.length - 1]).toBe("ubuntu@prod");

    const pty = buildSshPtyArgs(remote);
    expect(pty[0]).toBe("-t");
    expect(pty[pty.length - 1]).toContain("cd '/srv/my app'");

    const name = buildTmuxSessionName("proj-1", "tab-1");
    expect(name).toMatch(/^pikot-[a-f0-9]{12}$/);
    const tmuxPty = buildSshPtyArgs(remote, name);
    expect(tmuxPty[tmuxPty.length - 1]).toContain(`tmux new-session -A -s '${name}'`);
    expect(tmuxPty[tmuxPty.length - 1]).toContain(`exec "\${SHELL:-/bin/sh}" -l`);
  });

  it("resolves relative and absolute remote POSIX paths", () => {
    expect(resolveRemotePath("/srv/app", "src/index.ts")).toBe("/srv/app/src/index.ts");
    expect(resolveRemotePath("/srv/app", "/etc/hosts")).toBe("/etc/hosts");
  });
});
