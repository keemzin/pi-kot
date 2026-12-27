import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let tempRoot: string;

vi.mock("../config.js", () => ({
  get config() {
    return {
      piConfigDir: join(tempRoot, "agent"),
      forgeDataDir: join(tempRoot, "forge"),
      mcpConfigFile: join(tempRoot, "forge", "mcp.json"),
      mcpStdioTrustFile: join(tempRoot, "forge", "mcp-stdio-trust.json"),
    };
  },
}));

import {
  ensureLegacyMcpMigratedSync,
  getGlobalMcpJsonPath,
  loadMcpConfigForSession,
  normalizeExposure,
  readGlobalMcpFile,
  readGlobalMcpFileRedacted,
  SECRET_PLACEHOLDER,
  setMcpMasterEnabled,
  upsertGlobalMcpServer,
} from "./sdk-config.js";
import { grantStdioTrust } from "./stdio-trust.js";
import { buildMcpStatusList } from "./status.js";

describe("sdk-config", () => {
  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "pi-kot-mcp-test-"));
    mkdirSync(join(tempRoot, "agent"), { recursive: true });
    mkdirSync(join(tempRoot, "forge"), { recursive: true });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("normalizes exposure values with codemode default", () => {
    expect(normalizeExposure(undefined)).toBe("codemode");
    expect(normalizeExposure("codemode-deferred")).toBe("codemode");
    expect(normalizeExposure("deferred")).toBe("deferred");
    expect(normalizeExposure("direct")).toBe("direct");
    expect(normalizeExposure("hidden")).toBe("hidden");
    expect(normalizeExposure("bogus")).toBe("codemode");
  });

  it("migrates legacy servers format to SDK mcpServers and creates a backup", async () => {
    const legacyPath = join(tempRoot, "forge", "mcp.json");
    writeFileSync(
      legacyPath,
      JSON.stringify({
        servers: {
          github: {
            url: "https://example.com/mcp",
            headers: { Authorization: "Bearer secret-token" },
            enabled: true,
          },
        },
      }),
    );

    expect(ensureLegacyMcpMigratedSync()).toBe(true);
    expect(existsSync(`${legacyPath}.bak`)).toBe(true);
    expect(existsSync(getGlobalMcpJsonPath())).toBe(true);

    const migrated = await readGlobalMcpFile();
    expect(migrated.autoEnableCodemode).toBe(true);
    expect(migrated.mcpServers.github?.url).toBe("https://example.com/mcp");
    expect(migrated.mcpServers.github?.exposure).toBe("codemode");
    expect(migrated.mcpServers.github?.headers).toEqual({
      Authorization: "Bearer secret-token",
    });

    // Second run is a no-op because target file already exists.
    expect(ensureLegacyMcpMigratedSync()).toBe(false);
  });

  it("redacts secrets on read and preserves them when placeholder is submitted on update", async () => {
    await upsertGlobalMcpServer("api", {
      url: "https://example.com/mcp",
      exposure: "direct",
      description: "Internal API",
      headers: { Authorization: "Bearer top-secret" },
    });

    const redacted = await readGlobalMcpFileRedacted();
    expect(redacted.mcpServers.api?.headers).toEqual({
      Authorization: SECRET_PLACEHOLDER,
    });

    await upsertGlobalMcpServer("api", {
      url: "https://example.com/mcp",
      exposure: "codemode",
      description: "Updated desc",
      headers: { Authorization: SECRET_PLACEHOLDER },
    });

    const stored = await readGlobalMcpFile();
    expect(stored.mcpServers.api?.exposure).toBe("codemode");
    expect(stored.mcpServers.api?.description).toBe("Updated desc");
    expect(stored.mcpServers.api?.headers).toEqual({
      Authorization: "Bearer top-secret",
    });
  });

  it("gates untrusted project stdio servers and applies project overrides", async () => {
    const projectDir = join(tempRoot, "proj");
    mkdirSync(join(projectDir, ".pi"), { recursive: true });

    await upsertGlobalMcpServer("globalSrv", {
      url: "https://global.example/mcp",
      exposure: "direct",
    });

    writeFileSync(
      join(projectDir, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          globalSrv: { exposure: "deferred" },
          localStdio: { command: "npx", args: ["-y", "local-mcp"] },
        },
      }),
    );

    const untrusted = loadMcpConfigForSession(projectDir, "proj-1");
    expect(untrusted.servers.map((s) => s.name)).toEqual(["globalSrv"]);
    expect(untrusted.servers[0]?.config.exposure).toBe("deferred");

    const untrustedStatus = buildMcpStatusList({
      projectId: "proj-1",
      projectPath: projectDir,
    });
    expect(
      untrustedStatus.status.find((s) => s.name === "localStdio")?.state,
    ).toBe("trust_required");

    await grantStdioTrust("proj-1");
    const trusted = loadMcpConfigForSession(projectDir, "proj-1");
    expect(trusted.servers.map((s) => s.name).sort()).toEqual([
      "globalSrv",
      "localStdio",
    ]);

    // Master disable turns everything off without deleting mcp.json.
    await setMcpMasterEnabled(false);
    expect(loadMcpConfigForSession(projectDir, "proj-1").servers).toEqual([]);
    const rawGlobal = JSON.parse(readFileSync(getGlobalMcpJsonPath(), "utf8"));
    expect(Object.keys(rawGlobal.mcpServers)).toEqual(["globalSrv"]);
  });

  it("aggregates live mcp__<server>__<tool> definitions into server status", () => {
    const target = getGlobalMcpJsonPath();
    writeFileSync(
      target,
      JSON.stringify({
        mcpServers: {
          docs: { url: "https://docs.example/mcp", exposure: "codemode" },
        },
      }),
    );

    const res = buildMcpStatusList({
      sessionTools: [
        { name: "mcp__docs__search", description: "Search docs" },
        { name: "mcp__docs__fetch", description: "Fetch doc" },
        { name: "read", description: "Builtin read" },
      ],
      hasLiveSession: true,
    });

    const docs = res.status.find((s) => s.name === "docs");
    expect(docs?.state).toBe("connected");
    expect(docs?.exposure).toBe("codemode");
    expect(docs?.toolCount).toBe(2);
    expect(docs?.tools.map((t) => t.shortName)).toEqual(["search", "fetch"]);
  });
});
