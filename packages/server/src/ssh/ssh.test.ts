import { describe, it, expect } from "vitest";
import {
  buildSshBaseArgs,
  buildSshControlArgs,
  buildSshMasterStartArgs,
  buildSshPtyArgs,
  formatRemoteDisplayPath,
  isSafeSshToken,
  isValidRemotePath,
  isValidSshRemoteConfig,
  normalizeSshRemoteConfig,
  parseSshConfigHosts,
  resolveRemotePath,
  shellQuote,
  supportsControlMaster,
} from "./config.js";
import { buildSshTestProbe, createSemaphore, parseRemoteAgentsOutput } from "./transport.js";
import { resolveConnectTarget } from "./ssh2-pool.js";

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
    expect(pty).toContain("ControlMaster=no");
    expect(pty[pty.length - 1]).toBe(`cd '/srv/my app' && exec "\${SHELL:-/bin/sh}" -l`);

    const masterArgs = buildSshMasterStartArgs(remote);
    expect(masterArgs).toContain("ControlMaster=yes");
    expect(masterArgs).toContain("ControlPersist=5m");
    expect(masterArgs).toContain("BatchMode=yes");
    expect(masterArgs.slice(-3)).toEqual(["--", "ubuntu@prod", "true"]);

    const checkArgs = buildSshControlArgs(remote, "check");
    expect(checkArgs[0]).toBe("-O");
    expect(checkArgs[1]).toBe("check");
    expect(checkArgs.slice(-2)).toEqual(["--", "ubuntu@prod"]);

    const withKey = { ...remote, keyPath: "~/.ssh/id_ed25519" };
    const keyArgs = buildSshBaseArgs(withKey, { controlMaster: "no" });
    expect(keyArgs).toContain("ControlMaster=no");
    expect(keyArgs).toContain("IdentitiesOnly=yes");
    expect(keyArgs).toContain("-i");
  });

  it("semaphore limits concurrent SSH channels and handles aborts cleanly", async () => {
    const sem = createSemaphore(2);
    const r1 = await sem.acquire();
    const r2 = await sem.acquire();
    expect(sem.getActiveCount()).toBe(2);

    const ac = new AbortController();
    const abortedWait = sem.acquire(ac.signal);
    const normalWait = sem.acquire();
    expect(sem.getQueuedCount()).toBe(2);

    ac.abort();
    await expect(abortedWait).rejects.toThrow("Aborted");
    expect(sem.getQueuedCount()).toBe(1);

    r1();
    const r3 = await normalWait;
    expect(sem.getActiveCount()).toBe(2);
    expect(sem.getQueuedCount()).toBe(0);

    r2();
    r3();
    expect(sem.getActiveCount()).toBe(0);
  });

  it("resolves relative and absolute remote POSIX paths", () => {
    expect(resolveRemotePath("/srv/app", "src/index.ts")).toBe("/srv/app/src/index.ts");
    expect(resolveRemotePath("/srv/app", "/etc/hosts")).toBe("/etc/hosts");
  });

  it("buildSshTestProbe defaults to remote.remotePath and checks $HOME only for empty string", () => {
    const remote = {
      type: "ssh" as const,
      host: "comfy",
      user: "comfy",
      remotePath: "/home/comfy/HAKEEM/SCAFFOLD/FlowCraft",
    };
    expect(buildSshTestProbe(remote)).toContain("p='/home/comfy/HAKEEM/SCAFFOLD/FlowCraft'");
    expect(buildSshTestProbe(remote, "")).toContain('p="$HOME"');
    expect(buildSshTestProbe(remote, "/opt/app")).toContain("p='/opt/app'");
  });

  it("parses remote AGENTS.md probe output and ignores empty/missing output", () => {
    expect(parseRemoteAgentsOutput("")).toEqual([]);
    expect(parseRemoteAgentsOutput("__PIKOT_AGENTS__\n/srv/app/AGENTS.md\n   \n")).toEqual([]);
    expect(parseRemoteAgentsOutput("__PIKOT_AGENTS__\n/srv/app/AGENTS.md\n# Rules\nUse pnpm\n")).toEqual([
      {
        path: "/srv/app/AGENTS.md",
        content: "# Rules\nUse pnpm\n",
      },
    ]);
  });

  it("omits ControlMaster options on Windows where OpenSSH lacks mux sockets", () => {
    expect(supportsControlMaster("win32")).toBe(false);
    expect(supportsControlMaster("darwin")).toBe(true);
    expect(supportsControlMaster("linux")).toBe(true);
    const remote = {
      type: "ssh" as const,
      host: "comfy",
      user: "comfy",
      remotePath: "/home/comfy/app",
    };
    const winArgs = buildSshBaseArgs(remote, { controlMaster: "no", platform: "win32" });
    expect(winArgs.some((a) => a.startsWith("ControlMaster="))).toBe(false);
    expect(winArgs.some((a) => a.startsWith("ControlPersist="))).toBe(false);
    expect(winArgs.some((a) => a.startsWith("ControlPath="))).toBe(false);
    const winPty = buildSshPtyArgs(remote, "win32");
    expect(winPty.some((a) => a.startsWith("ControlMaster="))).toBe(false);
    expect(winPty[0]).toBe("-t");
  });

  it("resolves ~/.ssh/config aliases for the Windows ssh2 pool", () => {
    const hosts = [
      {
        alias: "comfy",
        hostName: "100.96.17.76",
        user: "comfy",
        port: 2222,
        identityFile: "~/.ssh/id_ed25519_comfy",
      },
    ];
    const resolved = resolveConnectTarget(
      { type: "ssh", host: "comfy", remotePath: "/home/comfy/app" },
      hosts,
      "fallback",
    );
    expect(resolved.host).toBe("100.96.17.76");
    expect(resolved.username).toBe("comfy");
    expect(resolved.port).toBe(2222);
    expect(resolved.keyPaths).toHaveLength(1);
    expect(resolved.keyPaths[0]).toContain("id_ed25519_comfy");

    const direct = resolveConnectTarget(
      { type: "ssh", host: "10.0.0.5", user: "deploy", port: 2200, remotePath: "/srv" },
      hosts,
      "fallback",
    );
    expect(direct.host).toBe("10.0.0.5");
    expect(direct.username).toBe("deploy");
    expect(direct.port).toBe(2200);
    expect(direct.keyPaths.length).toBe(3);
  });
});
