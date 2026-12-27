/**
 * Extension Command Routes — invoke registered extension commands
 * (`/rewind`, etc.) through the extension runner's command system, with
 * `ctx.ui` bridged to the browser GUI via SSE events + REST callbacks.
 *
 * This is the generic mechanism: any extension that registers a command
 * with `pi.registerCommand()` automatically becomes available through
 * the web GUI without pi-kot-specific integration code.
 *
 * Flow:
 *   1. GUI sends `POST /sessions/:id/command { command: "rewind" }`
 *   2. Server looks up the command in the extension runner
 *   3. Server installs a bridge `ExtensionUIContext` that sends
 *      `extension_ui_select` / `extension_ui_confirm` / etc. over SSE
 *   4. Extension calls `ctx.ui.select()` → bridge creates a pending
 *      promise, sends SSE event → GUI renders selector → user responds
 *      via `POST /extension-ui/respond` → promise resolves
 *   5. Extension completes → `extension_ui_done` SSE event sent
 */

import type { FastifyPluginAsync } from "fastify";
import { getSession } from "../session-store.js";
import {
  createBridgeUIContext,
  resolveExtensionUIRequest,
  cancelPendingRequestsForSession,
} from "../extension-ui-bridge.js";
import {
  closeCustomSurface,
  resizeCustomSurface,
  sendCustomSurfaceInput,
} from "../extension-custom-host.js";
import { buildSnapshot } from "../event-stream.js";

const commandQueues = new Map<string, Promise<void>>();

export const extensionCommandRoutes: FastifyPluginAsync = async (fastify) => {
  // ── POST /sessions/:id/command — invoke an extension command ─────

  fastify.post<{
    Params: { id: string };
    Body: { command: string; args?: string };
  }>(
    "/sessions/:id/command",
    {
      schema: {
        description:
          "Invoke a registered extension command (e.g. /rewind). " +
          "Returns 202 immediately. The command's interactive steps " +
          "(select, confirm, input, notify) are bridged to the GUI " +
          "via SSE events. The command completes asynchronously and " +
          "a final `extension_ui_done` event is sent over SSE.",
        tags: ["extensions"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          required: ["command"],
          properties: {
            command: { type: "string" },
            args: { type: "string" },
          },
        },
        response: {
          202: {
            type: "object",
            properties: { accepted: { type: "boolean" } },
          },
          400: {
            type: "object",
            properties: { error: { type: "string" } },
          },
          404: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      const sessionId = req.params.id;
      const { command: commandName, args = "" } = req.body;

      const live = getSession(sessionId);
      if (live === undefined) {
        return reply.code(404).send({ error: "session_not_found" });
      }

      const runner = live.session.extensionRunner;
      const cmd = runner.getCommand(commandName);
      if (cmd === undefined) {
        return reply.code(404).send({ error: `command_not_found: ${commandName}` });
      }

      // Accept immediately — command runs async, serialized per session so
      // concurrent commands never race on runner.setUIContext().
      await reply.code(202).send({ accepted: true });

      const run = async () => {
        const currentLive = getSession(sessionId);
        if (currentLive === undefined) return;
        const currentRunner = currentLive.session.extensionRunner;
        const currentCmd = currentRunner.getCommand(commandName);
        if (currentCmd === undefined) return;

        const originalUI = currentRunner.getUIContext();
        const bridge = createBridgeUIContext(currentLive.clients, sessionId);
        currentRunner.setUIContext(bridge);

        const sendDone = (result: { status: "ok" | "error"; message?: string }) => {
          for (const client of currentLive.clients) {
            try {
              client.send({
                type: "extension_ui_done",
                sessionId,
                command: commandName,
                ...result,
              } as { type: string; [k: string]: unknown });
            } catch {
              currentLive.clients.delete(client);
            }
          }
        };

        try {
          const ctx = currentRunner.createCommandContext();
          req.log.info({ sessionId, commandName }, "Running extension command");
          await currentCmd.handler(args, ctx);
          sendDone({ status: "ok" });
          try {
            const snapshot = buildSnapshot(currentLive);
            for (const client of currentLive.clients) {
              client.send(snapshot as unknown as { type: string; [k: string]: unknown });
            }
          } catch {
            // best-effort
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          for (const client of currentLive.clients) {
            try {
              client.send({
                type: "extension_ui_notify",
                sessionId,
                message: `Command "${commandName}" failed: ${msg}`,
                notificationType: "error",
              } as { type: string; [k: string]: unknown });
            } catch {
              currentLive.clients.delete(client);
            }
          }
          sendDone({ status: "error", message: msg });
        } finally {
          // Only restore originalUI if the runner wasn't swapped by a rebuild
          const latest = getSession(sessionId);
          if (latest?.session.extensionRunner === currentRunner) {
            currentRunner.setUIContext(originalUI);
          }
          cancelPendingRequestsForSession(sessionId);
        }
      };

      const prev = commandQueues.get(sessionId) ?? Promise.resolve();
      const next = prev.catch(() => undefined).then(run).finally(() => {
        if (commandQueues.get(sessionId) === next) {
          commandQueues.delete(sessionId);
        }
      });
      commandQueues.set(sessionId, next);
    },
  );

  // ── POST /sessions/:id/extension-ui/respond — respond to a bridge interaction ──

  fastify.post<{
    Params: { id: string };
    Body: { requestId: string; value: unknown };
  }>(
    "/sessions/:id/extension-ui/respond",
    {
      schema: {
        description:
          "Respond to a pending extension UI interaction (select, confirm, input). " +
          "The `requestId` comes from the `extension_ui_*` SSE event. " +
          "The `value` type depends on the interaction: string for select/input, " +
          "boolean for confirm.",
        tags: ["extensions"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          required: ["requestId"],
          properties: {
            requestId: { type: "string" },
            value: { type: ["string", "boolean", "number", "null"] },
          },
        },
        response: {
          200: {
            type: "object",
            properties: { resolved: { type: "boolean" } },
          },
          404: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      const { requestId, value } = req.body;
      const resolved = resolveExtensionUIRequest(requestId, value, req.params.id);
      if (!resolved) {
        return reply.code(404).send({ error: "request_not_found_or_expired" });
      }
      return { resolved: true };
    },
  );

  // ── POST /sessions/:id/extension-ui/custom/input — forward key input ──

  fastify.post<{
    Params: { id: string };
    Body: { surfaceId: string; data: string; cols?: number };
  }>(
    "/sessions/:id/extension-ui/custom/input",
    {
      schema: {
        description: "Forward keyboard input to an active ctx.ui.custom() surface.",
        tags: ["extensions"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          required: ["surfaceId", "data"],
          properties: {
            surfaceId: { type: "string", minLength: 1 },
            data: { type: "string", minLength: 1, maxLength: 65536 },
            cols: { type: "number" },
          },
        },
        response: {
          200: { type: "object", properties: { ok: { type: "boolean" } } },
          404: { type: "object", properties: { error: { type: "string" } } },
        },
      },
    },
    async (req, reply) => {
      const ok = sendCustomSurfaceInput(
        req.params.id,
        req.body.surfaceId,
        req.body.data,
        req.body.cols,
      );
      if (!ok) {
        return reply.code(404).send({ error: "surface_not_found" });
      }
      return { ok: true };
    },
  );

  // ── POST /sessions/:id/extension-ui/custom/resize — update viewport cols ──

  fastify.post<{
    Params: { id: string };
    Body: { surfaceId: string; cols: number; rows?: number };
  }>(
    "/sessions/:id/extension-ui/custom/resize",
    {
      schema: {
        description: "Resize an active ctx.ui.custom() surface viewport.",
        tags: ["extensions"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          required: ["surfaceId", "cols"],
          properties: {
            surfaceId: { type: "string", minLength: 1 },
            cols: { type: "number" },
            rows: { type: "number" },
          },
        },
        response: {
          200: { type: "object", properties: { ok: { type: "boolean" } } },
          404: { type: "object", properties: { error: { type: "string" } } },
        },
      },
    },
    async (req, reply) => {
      const ok = resizeCustomSurface(
        req.params.id,
        req.body.surfaceId,
        req.body.cols,
        req.body.rows,
      );
      if (!ok) {
        return reply.code(404).send({ error: "surface_not_found" });
      }
      return { ok: true };
    },
  );

  // ── POST /sessions/:id/extension-ui/custom/close — send Esc or force-close ──

  fastify.post<{
    Params: { id: string };
    Body: { surfaceId: string };
  }>(
    "/sessions/:id/extension-ui/custom/close",
    {
      schema: {
        description: "Close an active ctx.ui.custom() surface (delivers Esc or dismisses).",
        tags: ["extensions"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          required: ["surfaceId"],
          properties: { surfaceId: { type: "string", minLength: 1 } },
        },
        response: {
          200: { type: "object", properties: { closed: { type: "boolean" } } },
          404: { type: "object", properties: { error: { type: "string" } } },
        },
      },
    },
    async (req, reply) => {
      const closed = closeCustomSurface(req.params.id, req.body.surfaceId);
      if (!closed) {
        return reply.code(404).send({ error: "surface_not_found" });
      }
      return { closed: true };
    },
  );
};
