import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import fastifyMultipart from "@fastify/multipart";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "./config.js";
import { authEnabled, extractBearer, verifyHmac, safeEqualString } from "./routes/auth.js";
import { healthRoutes, authRoutes, versionRoutes } from "./routes/auth.js";
import { askUserQuestionRoutes } from "./routes/ask-user-question.js";
import { planReviewRoutes } from "./routes/plan-review.js";
import { sessionRoutes } from "./routes/sessions.js";
import { promptRoutes } from "./routes/prompt.js";
import { streamRoutes } from "./routes/stream.js";
import { configRoutes } from "./routes/config.js";
import { controlRoutes } from "./routes/control.js";
import { projectRoutes } from "./routes/projects.js";
import { fileRoutes } from "./routes/files.js";
import { disposeAllSessions, getSession } from "./session-store.js";
import { subscribe as subscribeAskUserQuestion } from "./ask-user-question/registry.js";
import { subscribePlanReview } from "./ask-user-question/plan-review-registry.js";
import { initOrchestrationAskUserQuestionBridge } from "./orchestration/init.js";
import { orchestrationRoutes } from "./routes/orchestration.js";
import { extensionRoutes } from "./routes/extensions.js";
import { extensionPackagesRoutes } from "./routes/extension-packages.js";
import { extensionCommandRoutes } from "./routes/extension-commands.js";
import { sessionExtensionRoutes } from "./routes/session-extensions.js";
import { gitRoutes } from "./routes/git.js";
import { mcpRoutes } from "./routes/mcp.js";
import { skillRoutes } from "./routes/skills.js";
import { terminalRoutes } from "./routes/terminal.js";
import { execRoutes } from "./routes/exec.js";
import { tunnelRoutes } from "./routes/tunnel.js";
import { artifactRoutes } from "./routes/artifacts.js";
import { processRoutes } from "./routes/processes.js";
import { processManager } from "./processes/manager.js";
import { sendCustomLifecycleMessage } from "./session-alerts.js";
import { ensureLegacyMcpMigratedSync } from "./mcp/sdk-config.js";

/**
 * Per-route auth metadata. Routes that should skip the auth preHandler
 * set `config.public: true` via Fastify route config.
 */
declare module "fastify" {
  interface FastifyContextConfig {
    public?: boolean;
  }
}

/**
 * Build the Fastify server with all routes registered.
 * Architecture:
 *   - Fastify HTTP server with CORS
 *   - Auth gate via onRequest hook (public routes opt out)
 *   - All routes under /api/v1/
 *   - Clean teardown on close
 */
export async function buildServer() {
  const fastify = Fastify({
    // Allow images up to ~10MB as base64 + overhead
    bodyLimit: 15 * 1024 * 1024,
    logger: {
      level: config.logLevel,
      serializers: {
        req(req: FastifyRequest) {
          return {
            method: req.method,
            url: req.url,
            hostname: req.hostname,
            remoteAddress: req.ip,
          };
        },
      },
    },
    disableRequestLogging: config.isTest,
    trustProxy: config.trustProxy,
  });

  // WebSocket support for terminal
  await fastify.register(websocket);

  // Multipart uploads
  await fastify.register(fastifyMultipart);

  // CORS — default to true (reflect request origin) for dev convenience
  await fastify.register(cors, {
    origin: config.corsOrigin,
    credentials: false,
  });

  // OpenAPI / Swagger
  await fastify.register(swagger, {
    openapi: {
      info: { title: "pi-kot API", version: "0.1.0" },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer" },
        },
      },
      security: [{ bearerAuth: [] }],
    },
  });

  await fastify.register(swaggerUi, {
    routePrefix: "/api/docs",
    uiConfig: { docExpansion: "list", persistAuthorization: true },
  });

  // Auth gate — applies to all /api/v1/* routes not marked public
  fastify.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;

    // /api/docs is open only when auth is disabled (dev default)
    if (path === "/api/docs" || path.startsWith("/api/docs/")) {
      if (!authEnabled()) return;
      const docToken = extractBearer(req.headers.authorization);
      if (docToken !== undefined && verifyHmac(docToken) !== undefined) return;
      if (docToken !== undefined && config.apiKey !== undefined && safeEqualString(docToken, config.apiKey)) return;
      return reply.code(401).send({ error: "invalid_token" });
    }

    if (!path.startsWith("/api/v1/")) return;

    const routeConfig = req.routeOptions?.config;
    if (routeConfig?.public === true) return;
    if (!authEnabled()) return;

    const presented = extractBearer(req.headers.authorization);
    if (presented === undefined) {
      return reply.code(401).send({ error: "missing_token" });
    }

    const payload = verifyHmac(presented);
    if (payload !== undefined) return;

    // Fallback: check API key
    if (config.apiKey !== undefined && safeEqualString(presented, config.apiKey)) return;

    return reply.code(401).send({ error: "invalid_token" });
  });

  // Register all API routes under /api/v1
  await fastify.register(
    async (api) => {
      await api.register(healthRoutes);
      await api.register(authRoutes);
      await api.register(sessionRoutes);
      await api.register(askUserQuestionRoutes);
      await api.register(planReviewRoutes);
      await api.register(promptRoutes);
      await api.register(streamRoutes);
      await api.register(configRoutes);
      await api.register(controlRoutes);
      await api.register(fileRoutes);
      await api.register(versionRoutes);
      await api.register(projectRoutes);
      await api.register(extensionRoutes);
      await api.register(extensionPackagesRoutes);
      await api.register(extensionCommandRoutes);
      await api.register(sessionExtensionRoutes);
      await api.register(orchestrationRoutes);
      await api.register(gitRoutes);
      await api.register(mcpRoutes);
      await api.register(skillRoutes);
      await api.register(terminalRoutes);
      await api.register(execRoutes);
      await api.register(tunnelRoutes);
      await api.register(artifactRoutes);
      await api.register(processRoutes);
    },
    { prefix: "/api/v1" },
  );

  // Wire ask_user_question registry events into SSE fanout
  subscribeAskUserQuestion((event) => {
    const live = getSession(event.sessionId);
    if (live === undefined) return;
    for (const client of live.clients) {
      try {
        client.send(event as unknown as { type: string; [k: string]: unknown });
      } catch {
        live.clients.delete(client);
      }
    }
  });

  // Wire plan_review registry events into SSE fanout
  subscribePlanReview((event) => {
    const live = getSession(event.sessionId);
    if (live === undefined) return;
    for (const client of live.clients) {
      try {
        client.send(event as unknown as { type: string; [k: string]: unknown });
      } catch {
        live.clients.delete(client);
      }
    }
  });

  // Wire orchestration ask-user-question bridge
  initOrchestrationAskUserQuestionBridge();

  // Wire process manager events into SSE fanout and session alerts
  processManager.subscribe((event) => {
    const live = getSession(event.sessionId);
    if (live === undefined) return;

    if (
      event.type === "processes_changed" ||
      event.type === "process_started" ||
      event.type === "process_ended"
    ) {
      const processes = processManager.list(event.sessionId);
      for (const client of live.clients) {
        try {
          client.send({
            type: "process_update",
            sessionId: event.sessionId,
            processes,
          } as unknown as { type: string; [k: string]: unknown });
        } catch {
          live.clients.delete(client);
        }
      }
    }

    if (event.type === "process_alert") {
      for (const client of live.clients) {
        try {
          client.send({
            type: "process_alert",
            sessionId: event.sessionId,
            alert: {
              processId: event.info.id,
              name: event.info.name,
              reason: event.reason,
              exitCode: event.info.exitCode,
            },
          } as unknown as { type: string; [k: string]: unknown });
        } catch {
          live.clients.delete(client);
        }
      }

      const triggerTurn = event.reason === "failure";
      const statusText =
        event.reason === "failure"
          ? `⚠️ Background process "${event.info.name}" (PID ${event.info.pid}) exited with code ${event.info.exitCode}.`
          : `Background process "${event.info.name}" ${event.reason}.`;

      sendCustomLifecycleMessage(
        live.session,
        {
          customType: "process_alert",
          content: statusText,
          display: true,
          details: {
            processId: event.info.id,
            name: event.info.name,
            reason: event.reason,
            exitCode: event.info.exitCode,
          },
        },
        { triggerTurn },
      );
    }

    if (event.type === "process_watch_matched") {
      for (const client of live.clients) {
        try {
          client.send({
            type: "process_watch_matched",
            sessionId: event.sessionId,
            match: event.match,
          } as unknown as { type: string; [k: string]: unknown });
        } catch {
          live.clients.delete(client);
        }
      }

      sendCustomLifecycleMessage(
        live.session,
        {
          customType: "process_watch",
          content: `⚡ Background process "${event.match.processName}" output matched watch [${event.match.watch.pattern}]:\n${event.match.line}`,
          display: true,
          details: event.match,
        },
        { triggerTurn: true },
      );
    }
  });

  // ---- static client (production) ----
  // After `npm run build`, Fastify serves the Vite build directly.
  // In dev mode, Vite owns :5173 and proxies to us.
  if (config.serveClient && existsSync(config.clientDistPath)) {
    await fastify.register(fastifyStatic, {
      root: config.clientDistPath,
      wildcard: false,
      setHeaders: (res, path) => {
        if (
          path.endsWith(".html") ||
          path.endsWith("sw.js") ||
          path.endsWith(".webmanifest")
        ) {
          // Never cache HTML, service worker, or manifest so updates apply immediately
          res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
          res.setHeader("Pragma", "no-cache");
          res.setHeader("Expires", "0");
        } else if (path.includes("/assets/")) {
          // Aggressively cache static assets (Vite hashes them)
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    });
    // SPA fallback: non-/api/* GETs → index.html
    fastify.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) {
        return reply.status(404).send({ error: "not_found" });
      }
      return reply.sendFile("index.html");
    });
  }

  // Clean teardown on close
  let purgeInterval: NodeJS.Timeout | undefined;
  fastify.addHook("onClose", async () => {
    if (purgeInterval) clearInterval(purgeInterval);
    try {
      const { stopActiveTunnel } = await import("./routes/tunnel.js");
      stopActiveTunnel();
    } catch {
      // ignore if tunnel never started
    }
    await disposeAllSessions();
    const { disposeAllPtys } = await import("./terminal-provider.js");
    disposeAllPtys();
  });

  // Expose hook setter so start() registers the interval for cleanup
  (fastify as unknown as { __setPurgeInterval?: (t: NodeJS.Timeout) => void }).__setPurgeInterval = (t) => {
    purgeInterval = t;
  };

  // One-time safe migration from legacy ~/.pi-kot/mcp.json to SDK <piConfigDir>/mcp.json
  try {
    if (ensureLegacyMcpMigratedSync()) {
      fastify.log.info("mcp: migrated legacy config to SDK mcp.json");
    }
  } catch (err) {
    fastify.log.warn({ err }, "mcp: legacy migration check failed");
  }

  // Install PTY exit handler (SIGTERM on all PTYs on process exit)
  const { installPtyExitHandler } = await import("./terminal-provider.js");
  installPtyExitHandler();

  return fastify;
}

export async function start(): Promise<void> {
  const fastify = await buildServer();

  // Auto-create default project if none exist
  try {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(config.workspacePath, { recursive: true });

    const { listProjects, createProject } = await import("./workspace-store.js");
    const projects = await listProjects();
    if (projects.length === 0) {
      const project = await createProject("Default", config.workspacePath);
      fastify.log.info("auto-created default project");

      // Migrate old sessions from "default" literal dir to project UUID
      const { rename, stat } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const oldDir = join(config.sessionDir, "default");
      const newDir = join(config.sessionDir, project.id);
      try {
        await stat(oldDir);
        if (oldDir !== newDir) {
          await rename(oldDir, newDir).catch(() => {});
          fastify.log.info("migrated sessions from default/ to project UUID");
        }
      } catch {
        // oldDir doesn't exist, nothing to migrate
      }
    }
  } catch (err) {
    fastify.log.warn({ err }, "failed to auto-create default project");
  }

  // Auto-mount CWD project if set by the CLI launcher
  const mountCwd = process.env.MOUNT_CWD_PROJECT;
  if (mountCwd) {
    try {
      const { createProject, listProjects } = await import("./workspace-store.js");
      const existing = await listProjects();
      const alreadyMounted = existing.some((p) => resolve(p.path) === resolve(mountCwd));
      if (!alreadyMounted) {
        const dirName = mountCwd.split(/[/\\]/).filter(Boolean).pop() ?? "unnamed";
        await createProject(dirName, mountCwd);
        fastify.log.info(`auto-mounted CWD project: ${dirName} (${mountCwd})`);
      }
    } catch (err) {
      fastify.log.warn({ err }, "failed to auto-mount CWD project");
    }
  }

  try {
    await fastify.listen({ port: config.port, host: config.host });
    fastify.log.info(`pi-kot server listening on :${config.port}`);

    // Reconcile persisted Tailscale Serve/Funnel mapping non-blockingly
    const { tailscaleService } = await import("./tailscale/service.js");
    void tailscaleService.reconcileOnBoot().catch((err) => fastify.log.warn({ err }, "failed tailscale boot reconcile"));

    // 30-day archive retention: purge expired files on boot and every 6h
    const { purgeExpiredArchivedSessions } = await import("./session-store.js");
    void purgeExpiredArchivedSessions().catch((err) => fastify.log.warn({ err }, "failed archive purge"));
    const purgeInterval = setInterval(() => {
      void purgeExpiredArchivedSessions().catch((err) => fastify.log.warn({ err }, "failed archive purge"));
    }, 6 * 60 * 60 * 1000);
    purgeInterval.unref();
    (fastify as unknown as { __setPurgeInterval?: (t: NodeJS.Timeout) => void }).__setPurgeInterval?.(purgeInterval);

    let shuttingDown = false;
    const shutdown = (sig: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      fastify.log.info(`received ${sig}, shutting down gracefully`);
      void tailscaleService
        .stopOnShutdown()
        .catch((err) => fastify.log.warn({ err }, "failed tailscale shutdown cleanup"))
        .finally(() => fastify.close().finally(() => process.exit(0)));
    };
    process.once("SIGTERM", () => shutdown("SIGTERM"));
    process.once("SIGINT", () => shutdown("SIGINT"));
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

// Start when run directly (not when imported by the bin shim or tests)
import { fileURLToPath } from "node:url";
const isMainModule =
  process.argv[1] !== undefined &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isMainModule) {
  void start();
}
