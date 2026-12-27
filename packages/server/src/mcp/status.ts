import type { McpExposure } from "@earendil-works/pi-coding-agent";
import {
  isMcpMasterEnabledSync,
  isStdioServerConfig,
  listConfiguredServers,
  normalizeExposure,
  type DiscoveredProjectServer,
} from "./sdk-config.js";

export type McpConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "error"
  | "disabled"
  | "trust_required";

export interface McpToolSummary {
  name: string;
  shortName: string;
  description: string;
}

export interface McpServerStatusEntry {
  scope: "global" | "project";
  projectId?: string;
  name: string;
  kind: "remote" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  enabled: boolean;
  exposure: McpExposure;
  description?: string;
  state: McpConnectionState;
  toolCount: number;
  lastError?: string;
  transport?: "auto" | "streamable-http" | "sse";
  tools: McpToolSummary[];
}

export interface ToolInfoLike {
  name: string;
  description?: string;
}

function collectLiveToolsByServer(sessionTools: readonly ToolInfoLike[]): Map<string, McpToolSummary[]> {
  const byServer = new Map<string, McpToolSummary[]>();
  for (const t of sessionTools) {
    if (!t.name.startsWith("mcp__")) continue;
    const rest = t.name.slice("mcp__".length);
    const sep = rest.indexOf("__");
    if (sep <= 0) continue;
    const serverName = rest.slice(0, sep);
    const shortName = rest.slice(sep + 2);
    const list = byServer.get(serverName) ?? [];
    list.push({
      name: t.name,
      shortName,
      description: t.description ?? "",
    });
    byServer.set(serverName, list);
  }
  return byServer;
}

function toStatusEntry(
  srv: DiscoveredProjectServer,
  masterEnabled: boolean,
  liveToolsByServer: Map<string, McpToolSummary[]>,
  hasLiveSession: boolean,
): McpServerStatusEntry {
  const cfg = srv.config;
  const kind: "remote" | "stdio" = isStdioServerConfig(cfg) ? "stdio" : "remote";
  const serverEnabled = cfg.enabled !== false;
  const exposure = normalizeExposure(cfg.exposure);
  const tools = liveToolsByServer.get(srv.name) ?? [];

  let state: McpConnectionState;
  if (!masterEnabled || !serverEnabled) {
    state = "disabled";
  } else if (srv.trustRequired) {
    state = "trust_required";
  } else if (tools.length > 0) {
    state = "connected";
  } else if (hasLiveSession) {
    // Connected with zero tools, or still connecting in background / awaiting OAuth.
    state = "idle";
  } else {
    state = "idle";
  }

  return {
    scope: srv.scope,
    ...(srv.projectId !== undefined ? { projectId: srv.projectId } : {}),
    name: srv.name,
    kind,
    ...(kind === "remote" && typeof cfg.url === "string" ? { url: cfg.url } : {}),
    ...(kind === "stdio" && typeof cfg.command === "string" ? { command: cfg.command } : {}),
    ...(kind === "stdio" && Array.isArray(cfg.args) ? { args: cfg.args } : {}),
    enabled: serverEnabled,
    exposure,
    ...(typeof cfg.description === "string" && cfg.description.length > 0
      ? { description: cfg.description }
      : {}),
    state,
    toolCount: tools.length,
    ...(kind === "remote" ? { transport: "streamable-http" as const } : {}),
    tools,
  };
}

export function buildMcpStatusList(options: {
  projectId?: string;
  projectPath?: string;
  sessionTools?: readonly ToolInfoLike[];
  hasLiveSession?: boolean;
}): {
  status: McpServerStatusEntry[];
  projectTrusted: boolean;
  autoEnableCodemode: boolean;
} {
  const masterEnabled = isMcpMasterEnabledSync();
  const discovered = listConfiguredServers({
    projectId: options.projectId,
    projectPath: options.projectPath,
  });
  const liveTools = collectLiveToolsByServer(options.sessionTools ?? []);
  const status = discovered.servers.map((srv) =>
    toStatusEntry(srv, masterEnabled, liveTools, options.hasLiveSession === true),
  );
  return {
    status,
    projectTrusted: discovered.projectTrusted,
    autoEnableCodemode: discovered.autoEnableCodemode,
  };
}
