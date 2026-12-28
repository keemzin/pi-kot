import type { FastifyPluginAsync, FastifyReply } from "fastify";
import type { McpExposure } from "@earendil-works/pi-coding-agent";
import {
  deleteGlobalMcpServer,
  isMcpMasterEnabled,
  normalizeExposure,
  readGlobalMcpFileRedacted,
  setAutoEnableCodemode,
  setMcpMasterEnabled,
  upsertGlobalMcpServer,
  VALID_EXPOSURES,
  type SdkMcpServerConfig,
} from "../mcp/sdk-config.js";
import { buildMcpStatusList, type ToolInfoLike } from "../mcp/status.js";
import { grantStdioTrust, isStdioTrustedForProject, revokeStdioTrust } from "../mcp/stdio-trust.js";
import { getProject } from "../workspace-store.js";
import { errorSchema } from "./_schemas.js";
import { listSessions, rebuildSessionTools } from "../session-store.js";

/** Fire-and-forget: rebuild live sessions so SDK `createMcpExtension` reloads
 *  the updated `<piConfigDir>/mcp.json` / `<project>/.pi/mcp.json`. */
async function rebuildTooling(projectId?: string): Promise<void> {
  const sessions = listSessions(projectId);
  await Promise.allSettled(sessions.map((s) => rebuildSessionTools(s.sessionId)));
}

function collectLiveMcpTools(projectId?: string): { tools: ToolInfoLike[]; hasLiveSession: boolean } {
  const sessions = listSessions(projectId);
  const byName = new Map<string, ToolInfoLike>();
  for (const live of sessions) {
    try {
      for (const t of live.session.getAllTools()) {
        if (t.name.startsWith("mcp__") && !byName.has(t.name)) {
          byName.set(t.name, { name: t.name, description: t.description });
        }
      }
    } catch {
      // ignore session being disposed
    }
  }
  return { tools: Array.from(byName.values()), hasLiveSession: sessions.length > 0 };
}

interface McpServerBody {
  enabled?: boolean;
  exposure?: McpExposure;
  description?: string;
  timeout?: number;
  toolExposure?: Record<string, McpExposure>;
  url?: string;
  transport?: "auto" | "streamable-http" | "sse";
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

const serverConfigSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    enabled: { type: "boolean" },
    exposure: { type: "string", enum: [...VALID_EXPOSURES] },
    description: { type: "string" },
    timeout: { type: "number", minimum: 1 },
    toolExposure: {
      type: "object",
      additionalProperties: { type: "string", enum: [...VALID_EXPOSURES] },
    },
    url: { type: "string", minLength: 1 },
    transport: { type: "string", enum: ["auto", "streamable-http", "sse"] },
    headers: {
      type: "object",
      additionalProperties: { type: "string" },
    },
    command: { type: "string", minLength: 1 },
    args: { type: "array", items: { type: "string" } },
    env: {
      type: "object",
      additionalProperties: { type: "string" },
    },
    cwd: { type: "string", minLength: 1 },
  },
} as const;

const statusEntrySchema = {
  type: "object",
  required: ["scope", "name", "kind", "enabled", "exposure", "state", "toolCount"],
  properties: {
    scope: { type: "string", enum: ["global", "project"] },
    projectId: { type: "string" },
    name: { type: "string" },
    kind: { type: "string", enum: ["remote", "stdio"] },
    url: { type: "string" },
    command: { type: "string" },
    args: { type: "array", items: { type: "string" } },
    enabled: { type: "boolean" },
    exposure: { type: "string", enum: [...VALID_EXPOSURES] },
    description: { type: "string" },
    state: {
      type: "string",
      enum: ["idle", "connecting", "connected", "error", "disabled", "trust_required"],
    },
    toolCount: { type: "integer", minimum: 0 },
    lastError: { type: "string" },
    transport: { type: "string", enum: ["auto", "streamable-http", "sse"] },
  },
} as const;

function buildServerConfigFromBody(
  body: McpServerBody,
  reply: FastifyReply,
): SdkMcpServerConfig | undefined {
  const hasUrl = typeof body.url === "string" && body.url.length > 0;
  const hasCommand = typeof body.command === "string" && body.command.length > 0;
  if (hasUrl && hasCommand) {
    reply.code(400).send({
      error: "mcp_invalid_config",
      message: "an MCP server must declare either `url` (remote) or `command` (stdio), not both",
    });
    return undefined;
  }
  if (!hasUrl && !hasCommand) {
    reply.code(400).send({
      error: "mcp_invalid_config",
      message: "an MCP server must declare either `url` (remote) or `command` (stdio)",
    });
    return undefined;
  }

  const cfg: Record<string, unknown> = {};
  if (body.enabled !== undefined) cfg.enabled = body.enabled;
  if (body.exposure !== undefined) cfg.exposure = normalizeExposure(body.exposure);
  if (typeof body.description === "string") cfg.description = body.description;
  if (typeof body.timeout === "number" && Number.isFinite(body.timeout)) cfg.timeout = body.timeout;
  if (body.toolExposure !== undefined) cfg.toolExposure = body.toolExposure;

  if (hasUrl && body.url !== undefined) {
    cfg.url = body.url;
    if (body.transport !== undefined) cfg.transport = body.transport;
    if (body.headers !== undefined) cfg.headers = body.headers;
  } else if (body.command !== undefined) {
    cfg.command = body.command;
    if (body.args !== undefined) cfg.args = [...body.args];
    if (body.env !== undefined) cfg.env = body.env;
    if (body.cwd !== undefined) cfg.cwd = body.cwd;
  }
  return cfg as SdkMcpServerConfig;
}

export const mcpRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    "/mcp/settings",
    {
      schema: {
        description: "Master MCP toggle + connection summary.",
        tags: ["config"],
        response: {
          200: {
            type: "object",
            required: ["enabled", "autoEnableCodemode", "connected", "total"],
            properties: {
              enabled: { type: "boolean" },
              autoEnableCodemode: { type: "boolean" },
              connected: { type: "integer", minimum: 0 },
              total: { type: "integer", minimum: 0 },
            },
          },
        },
      },
    },
    async () => {
      const enabled = await isMcpMasterEnabled();
      const { tools, hasLiveSession } = collectLiveMcpTools();
      const { status, autoEnableCodemode } = buildMcpStatusList({
        sessionTools: tools,
        hasLiveSession,
      });
      return {
        enabled,
        autoEnableCodemode,
        connected: status.filter((s) => s.state === "connected").length,
        total: status.length,
      };
    },
  );

  fastify.put<{ Body: { enabled?: boolean; autoEnableCodemode?: boolean } }>(
    "/mcp/settings",
    {
      schema: {
        description: "Toggle the master MCP enable/disable flag or autoEnableCodemode.",
        tags: ["config"],
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            autoEnableCodemode: { type: "boolean" },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["enabled", "autoEnableCodemode", "connected", "total"],
            properties: {
              enabled: { type: "boolean" },
              autoEnableCodemode: { type: "boolean" },
              connected: { type: "integer", minimum: 0 },
              total: { type: "integer", minimum: 0 },
            },
          },
          400: errorSchema,
        },
      },
    },
    async (req) => {
      if (typeof req.body.enabled === "boolean") {
        await setMcpMasterEnabled(req.body.enabled);
      }
      if (typeof req.body.autoEnableCodemode === "boolean") {
        await setAutoEnableCodemode(req.body.autoEnableCodemode);
      }
      void rebuildTooling();
      const enabled = await isMcpMasterEnabled();
      const { tools, hasLiveSession } = collectLiveMcpTools();
      const { status, autoEnableCodemode } = buildMcpStatusList({
        sessionTools: tools,
        hasLiveSession,
      });
      return {
        enabled,
        autoEnableCodemode,
        total: status.length,
        connected: status.filter((s) => s.state === "connected").length,
      };
    },
  );

  fastify.get(
    "/mcp/servers",
    {
      schema: {
        description: "List global MCP servers (redacted) with optional project scope.",
        tags: ["config"],
        querystring: {
          type: "object",
          properties: { projectId: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["servers", "status"],
            properties: {
              servers: { type: "object", additionalProperties: serverConfigSchema },
              status: { type: "array", items: statusEntrySchema },
              autoEnableCodemode: { type: "boolean" },
              stdioTrust: {
                type: "object",
                required: ["trusted"],
                properties: { trusted: { type: "boolean" } },
              },
            },
          },
          500: errorSchema,
        },
      },
    },
    async (req) => {
      const projectId = (req.query as { projectId?: string }).projectId;
      let projectPath: string | undefined;
      let stdioTrust: { trusted: boolean } | undefined;
      if (projectId !== undefined) {
        const project = await getProject(projectId);
        if (project !== undefined) {
          projectPath = project.remote ? undefined : project.path;
          stdioTrust = { trusted: await isStdioTrustedForProject(project.id) };
        }
      }
      const cfg = await readGlobalMcpFileRedacted();
      const { tools, hasLiveSession } = collectLiveMcpTools(projectId);
      const { status, autoEnableCodemode } = buildMcpStatusList({
        projectId,
        projectPath,
        sessionTools: tools,
        hasLiveSession,
      });
      const result: {
        servers: Record<string, SdkMcpServerConfig>;
        status: typeof status;
        autoEnableCodemode: boolean;
        stdioTrust?: { trusted: boolean };
      } = {
        servers: cfg.mcpServers,
        status,
        autoEnableCodemode,
      };
      if (stdioTrust !== undefined) result.stdioTrust = stdioTrust;
      return result;
    },
  );

  fastify.put<{ Params: { name: string }; Body: McpServerBody }>(
    "/mcp/servers/:name",
    {
      schema: {
        description: "Create or replace a global MCP server entry in SDK mcp.json.",
        tags: ["config"],
        params: {
          type: "object",
          required: ["name"],
          properties: { name: { type: "string", minLength: 1, maxLength: 64 } },
        },
        body: serverConfigSchema,
        response: {
          200: {
            type: "object",
            required: ["ok"],
            properties: { ok: { type: "boolean" } },
          },
          400: errorSchema,
          500: errorSchema,
        },
      },
    },
    async (req, reply) => {
      const { name } = req.params;
      const cfg = buildServerConfigFromBody(req.body, reply);
      if (cfg === undefined) return reply;
      await upsertGlobalMcpServer(name, cfg);
      void rebuildTooling();
      return { ok: true };
    },
  );

  fastify.delete<{ Params: { name: string } }>(
    "/mcp/servers/:name",
    {
      schema: {
        description: "Remove a global MCP server entry from SDK mcp.json.",
        tags: ["config"],
        params: {
          type: "object",
          required: ["name"],
          properties: { name: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["removed"],
            properties: { removed: { type: "boolean" } },
          },
          500: errorSchema,
        },
      },
    },
    async (req) => {
      const removed = await deleteGlobalMcpServer(req.params.name);
      if (removed) {
        void rebuildTooling();
      }
      return { removed };
    },
  );

  fastify.post<{ Params: { name: string }; Querystring: { projectId?: string } }>(
    "/mcp/servers/:name/probe",
    {
      schema: {
        description: "Rebuild live sessions to reconnect the named MCP server.",
        tags: ["config"],
        params: {
          type: "object",
          required: ["name"],
          properties: { name: { type: "string" } },
        },
        querystring: {
          type: "object",
          properties: { projectId: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["status"],
            properties: { status: statusEntrySchema },
          },
          404: errorSchema,
          500: errorSchema,
        },
      },
    },
    async (req, reply) => {
      const { name } = req.params;
      const projectId = req.query.projectId;
      let projectPath: string | undefined;
      if (projectId !== undefined) {
        const project = await getProject(projectId);
        if (project === undefined) {
          return reply.code(404).send({ error: "project_not_found" });
        }
        projectPath = project.remote ? undefined : project.path;
      }

      await rebuildTooling(projectId);
      const { tools, hasLiveSession } = collectLiveMcpTools(projectId);
      const { status } = buildMcpStatusList({
        projectId,
        projectPath,
        sessionTools: tools,
        hasLiveSession,
      });
      const entry = status.find((s) => s.name === name);
      if (entry === undefined) {
        return reply.code(404).send({ error: "mcp_server_not_found" });
      }
      return { status: entry };
    },
  );

  fastify.get<{ Querystring: { projectId: string } }>(
    "/mcp/tools",
    {
      schema: {
        description: "List every live MCP tool available to sessions in the given project.",
        tags: ["config"],
        querystring: {
          type: "object",
          required: ["projectId"],
          properties: { projectId: { type: "string", minLength: 1 } },
        },
        response: {
          200: {
            type: "object",
            required: ["tools"],
            properties: {
              tools: {
                type: "array",
                items: {
                  type: "object",
                  required: ["name", "description"],
                  properties: {
                    name: { type: "string" },
                    description: { type: "string" },
                  },
                },
              },
            },
          },
          404: errorSchema,
        },
      },
    },
    async (req, reply) => {
      const project = await getProject(req.query.projectId);
      if (project === undefined) {
        return reply.code(404).send({ error: "project_not_found" });
      }
      const { tools } = collectLiveMcpTools(project.id);
      return {
        tools: tools.map((t) => ({ name: t.name, description: t.description ?? "" })),
      };
    },
  );

  fastify.post<{ Params: { projectId: string } }>(
    "/mcp/trust/:projectId",
    {
      schema: {
        description: "Grant this project permission to declare stdio MCP servers.",
        tags: ["config"],
        params: {
          type: "object",
          required: ["projectId"],
          properties: { projectId: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["trusted", "status"],
            properties: {
              trusted: { type: "boolean" },
              status: { type: "array", items: statusEntrySchema },
            },
          },
          404: errorSchema,
        },
      },
    },
    async (req, reply) => {
      const project = await getProject(req.params.projectId);
      if (project === undefined) {
        return reply.code(404).send({ error: "project_not_found" });
      }
      await grantStdioTrust(project.id);
      void rebuildTooling(project.id);
      const { tools, hasLiveSession } = collectLiveMcpTools(project.id);
      const { status } = buildMcpStatusList({
        projectId: project.id,
        projectPath: project.remote ? undefined : project.path,
        sessionTools: tools,
        hasLiveSession,
      });
      return { trusted: true, status };
    },
  );

  fastify.delete<{ Params: { projectId: string } }>(
    "/mcp/trust/:projectId",
    {
      schema: {
        description: "Revoke this project's stdio MCP trust.",
        tags: ["config"],
        params: {
          type: "object",
          required: ["projectId"],
          properties: { projectId: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["trusted"],
            properties: { trusted: { type: "boolean" } },
          },
          404: errorSchema,
        },
      },
    },
    async (req, reply) => {
      const project = await getProject(req.params.projectId);
      if (project === undefined) {
        return reply.code(404).send({ error: "project_not_found" });
      }
      await revokeStdioTrust(project.id);
      void rebuildTooling(project.id);
      return { trusted: false };
    },
  );
};
