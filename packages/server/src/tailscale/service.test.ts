import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildTailscaleUrl,
  createTailscaleService,
  extractApprovalUrl,
  isMappingOwnedByUs,
  parseServeMappings,
  parseTailscaleStatusJson,
  type TailscaleRunner,
} from "./service.js";

describe("tailscale pure helpers", () => {
  it("parses tailscale status --json", () => {
    const parsed = parseTailscaleStatusJson(
      JSON.stringify({
        BackendState: "Running",
        Self: {
          DNSName: "mac-mini.tail1234.ts.net.",
          TailscaleIPs: ["100.108.139.70", "fd7a:115c:a1e0::1"],
        },
        CertDomains: ["mac-mini.tail1234.ts.net"],
      }),
    );
    expect(parsed).toEqual({
      running: true,
      loggedIn: true,
      magicDnsName: "mac-mini.tail1234.ts.net",
      tailscaleIp: "100.108.139.70",
      httpsCertsAvailable: true,
    });
  });

  it("builds URLs omitting port 443", () => {
    expect(buildTailscaleUrl("mac.tail.ts.net.", 443)).toBe("https://mac.tail.ts.net");
    expect(buildTailscaleUrl("mac.tail.ts.net", 8443)).toBe("https://mac.tail.ts.net:8443");
  });

  it("extracts approval URLs from stdout/stderr", () => {
    expect(
      extractApprovalUrl("To enable, visit:\nhttps://login.tailscale.com/f/serve?node=abc123)."),
    ).toBe("https://login.tailscale.com/f/serve?node=abc123");
    expect(extractApprovalUrl("all good")).toBeNull();
  });

  it("parses serve mappings and checks ownership", () => {
    const map = parseServeMappings(
      JSON.stringify({
        Web: {
          "mac.tail.ts.net:8443": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:3333" } },
          },
          "mac.tail.ts.net:443": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } },
          },
        },
        AllowFunnel: {
          "mac.tail.ts.net:8443": false,
        },
      }),
    );
    expect(map.get(8443)).toEqual({ mode: "private", targets: ["http://127.0.0.1:3333"] });
    expect(isMappingOwnedByUs(map.get(8443)!.targets, 3333)).toBe(true);
    expect(isMappingOwnedByUs(map.get(443)!.targets, 3333)).toBe(false);
    expect(isMappingOwnedByUs(map.get(443)!.targets, 3333, 9999)).toBe(true);
  });
});

describe("createTailscaleService", () => {
  function withTempDir(fn: (dir: string) => Promise<void>) {
    const dir = mkdtempSync(join(tmpdir(), "pikot-ts-test-"));
    return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
  }

  it("enforces auth gate on public Funnel mode", () =>
    withTempDir(async (dir) => {
      const run: TailscaleRunner = async (args) => {
        if (args[0] === "status") {
          return {
            ok: true,
            code: 0,
            stdout: JSON.stringify({
              BackendState: "Running",
              Self: { DNSName: "box.tail.ts.net.", TailscaleIPs: ["100.1.2.3"] },
            }),
            stderr: "",
          };
        }
        return { ok: true, code: 0, stdout: "{}", stderr: "" };
      };
      const svc = createTailscaleService({
        configFile: join(dir, "tailscale.json"),
        getLocalPort: () => 3333,
        hasAuth: () => false,
        run,
      });
      const st = await svc.setConfig("public", 8443);
      expect(st.errorCode).toBe("auth_required");
      expect(st.mode).toBe("off");
    }));

  it("activates private mapping, reports active, and removes only own mapping on off", () =>
    withTempDir(async (dir) => {
      const calls: string[][] = [];
      let mapped = false;
      const run: TailscaleRunner = async (args) => {
        calls.push(args);
        if (args[0] === "status") {
          return {
            ok: true,
            code: 0,
            stdout: JSON.stringify({
              BackendState: "Running",
              Self: { DNSName: "box.tail.ts.net.", TailscaleIPs: ["100.1.2.3"] },
            }),
            stderr: "",
          };
        }
        if (args[0] === "serve" && args[1] === "status") {
          return {
            ok: true,
            code: 0,
            stdout: mapped
              ? JSON.stringify({
                  Web: {
                    "box.tail.ts.net:8443": {
                      Handlers: { "/": { Proxy: "http://127.0.0.1:3333" } },
                    },
                  },
                })
              : "{}",
            stderr: "",
          };
        }
        if (args[0] === "serve" && args[1] === "--bg") {
          mapped = true;
          return { ok: true, code: 0, stdout: "", stderr: "" };
        }
        if (args[0] === "serve" && args[2] === "off") {
          mapped = false;
          return { ok: true, code: 0, stdout: "", stderr: "" };
        }
        return { ok: true, code: 0, stdout: "", stderr: "" };
      };

      const svc = createTailscaleService({
        configFile: join(dir, "tailscale.json"),
        getLocalPort: () => 3333,
        hasAuth: () => true,
        run,
      });

      const on = await svc.setConfig("private", 8443);
      expect(on.state).toBe("active");
      expect(on.url).toBe("https://box.tail.ts.net:8443");
      expect(on.localUrl).toBe("http://100.1.2.3:3333");

      const off = await svc.setConfig("off", 8443);
      expect(off.state).toBe("off");
      expect(mapped).toBe(false);
      expect(calls.some((c) => c[0] === "serve" && c[1] === "--https=8443" && c[2] === "off")).toBe(true);
    }));

  it("refuses to overwrite a port owned by another service", () =>
    withTempDir(async (dir) => {
      const run: TailscaleRunner = async (args) => {
        if (args[0] === "status") {
          return {
            ok: true,
            code: 0,
            stdout: JSON.stringify({
              BackendState: "Running",
              Self: { DNSName: "box.tail.ts.net.", TailscaleIPs: ["100.1.2.3"] },
            }),
            stderr: "",
          };
        }
        if (args[0] === "serve" && args[1] === "status") {
          return {
            ok: true,
            code: 0,
            stdout: JSON.stringify({
              Web: {
                "box.tail.ts.net:8443": {
                  Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } },
                },
              },
            }),
            stderr: "",
          };
        }
        throw new Error(`Should not mutate existing mapping: ${args.join(" ")}`);
      };
      const svc = createTailscaleService({
        configFile: join(dir, "tailscale.json"),
        getLocalPort: () => 3333,
        hasAuth: () => true,
        run,
      });
      const st = await svc.setConfig("private", 8443);
      expect(st.state).toBe("conflict");
      expect(st.errorCode).toBe("conflict");
    }));

  it("surfaces needs-approval URL when Tailscale requires browser approval", () =>
    withTempDir(async (dir) => {
      const run: TailscaleRunner = async (args) => {
        if (args[0] === "status") {
          return {
            ok: true,
            code: 0,
            stdout: JSON.stringify({
              BackendState: "Running",
              Self: { DNSName: "box.tail.ts.net.", TailscaleIPs: ["100.1.2.3"] },
            }),
            stderr: "",
          };
        }
        if (args[0] === "serve" && args[1] === "status") {
          return { ok: true, code: 0, stdout: "{}", stderr: "" };
        }
        return {
          ok: false,
          code: 1,
          stdout: "Visit https://login.tailscale.com/f/serve?node=xyz to enable",
          stderr: "",
          reason: "exit",
        };
      };
      const svc = createTailscaleService({
        configFile: join(dir, "tailscale.json"),
        getLocalPort: () => 3333,
        hasAuth: () => true,
        run,
      });
      const st = await svc.setConfig("private", 8443);
      expect(st.state).toBe("needs-approval");
      expect(st.approvalUrl).toBe("https://login.tailscale.com/f/serve?node=xyz");
    }));
});
