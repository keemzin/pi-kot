import type { FastifyPluginAsync } from "fastify";
import {
  listProjects,
  getProject,
  createProject,
  createRemoteProject,
  updateProject,
  setProjectRemoteDisconnected,
  deleteProject,
  reorderProjects,
  ProjectNotFoundError,
  InvalidNameError,
  DuplicatePathError,
  InvalidProjectOrderError,
} from "../workspace-store.js";
import {
  getControlSocketPath,
  listSshConfigHosts,
  normalizeSshRemoteConfig,
  type SshRemoteConfig,
} from "../ssh/config.js";
import { closeControlSocket, listRemoteDirs, testSshConnection } from "../ssh/transport.js";
import { bootstrapSshKey } from "../ssh/key-bootstrap.js";
import { killPtysForProject } from "../terminal-provider.js";
import {
  validateCloneUrl,
  cloneRepository,
  assertTargetClonable,
  GitCloneError,
  parseProgressLine,
  type CloneEvent,
} from "../clone-provider.js";
import { join, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { config } from "../config.js";
import {
  getProjectSystemPromptAddendum,
  setProjectSystemPromptAddendum,
  clearProjectSystemPromptAddendum,
  MAX_ADDENDUM_BYTES,
} from "../system-prompt-overrides.js";

export const projectRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/v1/projects — list all projects
  fastify.get(
    "/projects",
    {
      schema: {
        description: "List all projects.",
        tags: ["projects"],
        response: {
          200: {
            type: "object",
            required: ["projects"],
            properties: {
              projects: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "name", "path", "createdAt"],
                  properties: {
                    id: { type: "string" },
                    name: { type: "string" },
                    path: { type: "string" },
                    createdAt: { type: "string" },
                    remoteDisconnected: { type: "boolean" },
                    remote: {
                      type: "object",
                      required: ["type", "host", "remotePath"],
                      properties: {
                        type: { type: "string", enum: ["ssh"] },
                        host: { type: "string" },
                        user: { type: "string" },
                        port: { type: "integer" },
                        keyPath: { type: "string" },
                        remotePath: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    async () => {
      const projects = await listProjects();
      return { projects };
    },
  );

  // GET /api/v1/projects/browse — directory autocomplete
  fastify.get<{
    Querystring: { q?: string };
  }>(
    "/projects/browse",
    {
      schema: {
        description:
          "List matching directory paths for the Add Project path autocomplete.",
        tags: ["projects"],
        querystring: {
          type: "object",
          properties: {
            q: {
              type: "string",
              description:
                "Partial path query — returns matching directory suggestions.",
            },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["suggestions"],
            properties: {
              suggestions: {
                type: "array",
                items: { type: "string" },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const { readdir, stat } = await import("node:fs/promises");
      const query = (req.query.q ?? "").trim();
      const suggestions: string[] = [];
      const ws = config.workspacePath;

      // Resolve the query to a filesystem path
      let targetPath: string;

      if (query.length === 0) {
        // No query — show workspace dir itself
        suggestions.push(ws);
        return reply.send({ suggestions });
      }

      if (query.startsWith("~/")) {
        const { homedir } = await import("node:os");
        targetPath = resolve(join(homedir(), query.slice(2)));
      } else if (query.startsWith("/")) {
        // Try workspace-relative first: /foo → workspace/foo
        // If that doesn't exist as a directory, fall back to filesystem root
        const sub = query.slice(1);
        if (sub.length === 0) {
          targetPath = ws;
        } else {
          const wsPath = resolve(join(ws, sub));
          try {
            const st = await stat(wsPath);
            targetPath = st.isDirectory() ? wsPath : resolve(query);
          } catch {
            targetPath = resolve(query);
          }
        }
      } else {
        // Relative — search from workspace root
        targetPath = resolve(join(ws, query));
      }

      // Try to list children of targetPath (directory browsing mode)
      // If targetPath doesn't exist, list siblings that match (autocomplete mode)
      let listedChildren = false;
      try {
        const st = await stat(targetPath);
        if (st.isDirectory()) {
          const entries = await readdir(targetPath, { withFileTypes: true });
          for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (entry.name.startsWith(".")) continue;
            suggestions.push(join(targetPath, entry.name));
          }
          listedChildren = suggestions.length > 0;
        }
      } catch {
        // targetPath doesn't exist — fall through to prefix matching
      }

      if (!listedChildren) {
        // Prefix/autocomplete mode: list siblings and filter
        try {
          const parent = resolve(targetPath, "..");
          const baseName = resolve(targetPath);
          const entries = await readdir(parent, { withFileTypes: true });
          for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (entry.name.startsWith(".")) continue;
            const fullPath = join(parent, entry.name);
            if (fullPath.startsWith(baseName) || baseName.startsWith(fullPath)) {
              suggestions.push(fullPath);
            }
          }
        } catch {
          // No suggestions
        }
      }

      // Sort: closest match first, then alphabetical
      suggestions.sort((a, b) => {
        const aMatch = a.startsWith(targetPath) ? 0 : 1;
        const bMatch = b.startsWith(targetPath) ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return a.localeCompare(b);
      });

      return reply.send({ suggestions: suggestions.slice(0, 20) });
    },
  );

  // PUT /api/v1/projects/order — reorder projects
  fastify.put<{
    Body: { ids: string[] };
  }>(
    "/projects/order",
    {
      schema: {
        description: "Persist the display order of projects in the projects pane.",
        tags: ["projects"],
        body: {
          type: "object",
          required: ["ids"],
          additionalProperties: false,
          properties: {
            ids: { type: "array", items: { type: "string" }, minItems: 0 },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["projects"],
            properties: {
              projects: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "name", "path", "createdAt"],
                  properties: {
                    id: { type: "string" },
                    name: { type: "string" },
                    path: { type: "string" },
                    createdAt: { type: "string" },
                    remoteDisconnected: { type: "boolean" },
                    remote: {
                      type: "object",
                      required: ["type", "host", "remotePath"],
                      properties: {
                        type: { type: "string", enum: ["ssh"] },
                        host: { type: "string" },
                        user: { type: "string" },
                        port: { type: "integer" },
                        keyPath: { type: "string" },
                        remotePath: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
          400: {
            type: "object",
            properties: { error: { type: "string" }, message: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      try {
        return { projects: await reorderProjects(req.body.ids) };
      } catch (err) {
        if (err instanceof InvalidProjectOrderError) {
          return reply.code(400).send({ error: err.name, message: err.message });
        }
        throw err;
      }
    },
  );

  // POST /api/v1/projects — create a new project
  fastify.post<{
    Body: { name: string; path?: string };
  }>(
    "/projects",
    {
      schema: {
        description: "Create a new project.",
        tags: ["projects"],
        body: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1 },
            path: { type: "string" },
          },
        },
        response: {
          201: {
            type: "object",
            required: ["id", "name", "path", "createdAt"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              path: { type: "string" },
              createdAt: { type: "string" },
            },
          },
          400: {
            type: "object",
            properties: { error: { type: "string" }, message: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      try {
        const path = req.body.path?.trim() || config.workspacePath;
        const project = await createProject(req.body.name, path);
        return reply.code(201).send(project);
      } catch (err) {
        if (
          err instanceof InvalidNameError ||
          err instanceof DuplicatePathError
        ) {
          return reply.code(400).send({ error: err.name, message: err.message });
        }
        throw err;
      }
    },
  );

  // PATCH /api/v1/projects/:id — update a project
  fastify.patch<{
    Params: { id: string };
    Body: { name?: string; path?: string };
  }>(
    "/projects/:id",
    {
      schema: {
        description: "Update a project's name or path.",
        tags: ["projects"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          properties: {
            name: { type: "string" },
            path: { type: "string" },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["id", "name", "path", "createdAt"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              path: { type: "string" },
              createdAt: { type: "string" },
            },
          },
          400: {
            type: "object",
            properties: { error: { type: "string" }, message: { type: "string" } },
          },
          404: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      try {
        const project = await updateProject(req.params.id, req.body);
        return project;
      } catch (err) {
        if (err instanceof ProjectNotFoundError) {
          return reply.code(404).send({ error: "project_not_found" });
        }
        if (
          err instanceof InvalidNameError ||
          err instanceof DuplicatePathError
        ) {
          return reply.code(400).send({ error: err.name, message: err.message });
        }
        throw err;
      }
    },
  );

  // DELETE /api/v1/projects/:id — delete a project
  fastify.delete<{
    Params: { id: string };
  }>(
    "/projects/:id",
    {
      schema: {
        description: "Delete a project.",
        tags: ["projects"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["deleted"],
            properties: { deleted: { type: "boolean" } },
          },
          404: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      try {
        const existing = await getProject(req.params.id);
        await deleteProject(req.params.id);
        // Clean up system-prompt addendum so orphaned entries don't accumulate
        await clearProjectSystemPromptAddendum(req.params.id).catch(() => undefined);
        // Clean up SSH PTYs and mux socket when removing a remote project (unless another project shares the socket)
        if (existing?.remote) {
          killPtysForProject(req.params.id);
          const socketPath = getControlSocketPath(existing.remote);
          const remaining = await listProjects();
          const stillInUse = remaining.some(
            (p) => p.remote && getControlSocketPath(p.remote) === socketPath,
          );
          if (!stillInUse) {
            void closeControlSocket(existing.remote).catch(() => undefined);
          }
        }
        return { deleted: true };
      } catch (err) {
        if (err instanceof ProjectNotFoundError) {
          return reply.code(404).send({ error: "project_not_found" });
        }
        throw err;
      }
    },
  );

  // GET /api/v1/projects/:id/system-prompt — get the project's system prompt addendum
  fastify.get<{
    Params: { id: string };
  }>(
    "/projects/:id/system-prompt",
    {
      schema: {
        description:
          "Return the project's system-prompt addendum — free-form text " +
          "appended to the agent's base system prompt for every session in " +
          "this project.",
        tags: ["projects"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["addendum"],
            properties: { addendum: { type: "string" } },
          },
          404: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      const project = await getProject(req.params.id);
      if (project === undefined) {
        return reply.code(404).send({ error: "project_not_found" });
      }
      const addendum = await getProjectSystemPromptAddendum(req.params.id);
      return { addendum };
    },
  );

  // PUT /api/v1/projects/:id/system-prompt — set the project's system prompt addendum
  fastify.put<{
    Params: { id: string };
    Body: { addendum: string };
  }>(
    "/projects/:id/system-prompt",
    {
      schema: {
        description:
          "Replace the project's system-prompt addendum. Pass an empty " +
          "string to clear it. Capped at 20KB.",
        tags: ["projects"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          required: ["addendum"],
          properties: {
            addendum: { type: "string" },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["addendum"],
            properties: { addendum: { type: "string" } },
          },
          400: {
            type: "object",
            properties: { error: { type: "string" }, message: { type: "string" } },
          },
          404: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      const project = await getProject(req.params.id);
      if (project === undefined) {
        return reply.code(404).send({ error: "project_not_found" });
      }
      const { addendum } = req.body;
      if (typeof addendum !== "string") {
        return reply.code(400).send({ error: "invalid_body", message: "addendum must be a string" });
      }
      if (Buffer.byteLength(addendum, "utf8") > MAX_ADDENDUM_BYTES) {
        return reply.code(400).send({
          error: "addendum_too_large",
          message: `Addendum exceeds ${MAX_ADDENDUM_BYTES.toLocaleString()} byte limit`,
        });
      }
      await setProjectSystemPromptAddendum(req.params.id, addendum);
      return { addendum };
    },
  );

  // POST /api/v1/projects/clone — clone a git repo and create a project
  fastify.post<{
    Body: {
      url: string;
      folderName: string;
      projectName: string;
      branch?: string;
      token?: string;
      insecureTls?: boolean;
      targetPath?: string;
    };
  }>(
    "/projects/clone",
    {
      schema: {
        description:
          "Clone a git repository into the workspace, then create a project. " +
          "Streams progress as SSE events.\n\n" +
          "Events: started, progress, stderr, done (with project), error.",
        tags: ["projects"],
        body: {
          type: "object",
          required: ["url", "folderName", "projectName"],
          properties: {
            url: { type: "string" },
            folderName: { type: "string" },
            projectName: { type: "string" },
            branch: { type: "string" },
            token: { type: "string" },
            insecureTls: { type: "boolean" },
            targetPath: { type: "string" },
          },
        },
      },
    },
    async (req, reply) => {
      const { url, folderName, projectName, branch, token, insecureTls, targetPath: customTarget } = req.body;

      // ---- pre-stream validation ----
      try {
        validateCloneUrl(url);
      } catch (err) {
        if (err instanceof GitCloneError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }

      let targetPath: string;
      if (customTarget !== undefined) {
        // Custom path — use it directly
        targetPath = resolve(customTarget);
      } else {
        // Default: workspace-relative
        if (
          folderName.includes("/") ||
          folderName.includes("\\") ||
          folderName === "." ||
          folderName === ".."
        ) {
          return reply.code(400).send({ error: "invalid_directory_name" });
        }
        targetPath = resolve(config.workspacePath, folderName);
      }
      try {
        await assertTargetClonable(targetPath);
      } catch (err) {
        if (err instanceof GitCloneError) {
          const status = err.code === "target_not_empty" ? 409 : 400;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }

      // Ensure parent exists
      await mkdir(resolve(targetPath, ".."), { recursive: true });

      // ---- start SSE stream ----
      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });

      // Heartbeat to keep connection alive
      const heartbeat = setInterval(() => {
        raw.write(": heartbeat\n\n");
      }, 15_000);

      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        raw.end();
      };

      req.raw.on("close", close);
      req.raw.on("error", close);

      const writeEvent = (event: Record<string, unknown>): void => {
        if (closed) return;
        try {
          raw.write(`data: ${JSON.stringify(event)}\n\n`);
        } catch {
          close();
        }
      };

      try {
        const gen = cloneRepository({
          url,
          target: targetPath,
          branch,
          token,
          insecureTls,
        });

        for await (const event of gen) {
          // Skip the generator's done — we handle project creation ourselves
          if (event.type === "done") {
            try {
              const project = await createProject(projectName, targetPath);
              writeEvent({ type: "done", target: targetPath });
              writeEvent({
                type: "project_created" as const,
                id: project.id,
                name: project.name,
                path: project.path,
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Failed to create project";
              writeEvent({ type: "error" as const, message: msg });
            }
            break;
          }

          if (event.type === "error") {
            writeEvent(event);
            break;
          }

          // Forward all other events (started, progress, stderr)
          writeEvent(event);
        }
      } catch (err) {
        writeEvent({
          type: "error",
          message: err instanceof Error ? err.message : "Clone failed",
        });
      }

      close();
    },
  );

  const remoteConnectSchema = {
    type: "object",
    required: ["host"],
    additionalProperties: false,
    properties: {
      host: { type: "string", minLength: 1 },
      user: { type: "string" },
      port: { type: "integer", minimum: 1, maximum: 65535 },
      keyPath: { type: "string" },
      remotePath: { type: "string" },
      path: { type: "string" },
    },
  } as const;

  const remoteBodySchema = {
    type: "object",
    required: ["host", "remotePath"],
    additionalProperties: false,
    properties: {
      name: { type: "string" },
      host: { type: "string", minLength: 1 },
      user: { type: "string" },
      port: { type: "integer", minimum: 1, maximum: 65535 },
      keyPath: { type: "string" },
      remotePath: { type: "string", minLength: 1 },
    },
  } as const;

  // GET /api/v1/projects/remote/ssh-hosts — parsed concrete Host aliases from ~/.ssh/config
  fastify.get(
    "/projects/remote/ssh-hosts",
    {
      schema: {
        description: "List concrete Host aliases parsed from ~/.ssh/config.",
        tags: ["projects"],
        response: {
          200: {
            type: "object",
            required: ["hosts"],
            properties: {
              hosts: {
                type: "array",
                items: {
                  type: "object",
                  required: ["alias"],
                  properties: {
                    alias: { type: "string" },
                    hostName: { type: "string" },
                    user: { type: "string" },
                    port: { type: "integer" },
                    identityFile: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
    async () => {
      const hosts = await listSshConfigHosts();
      return { hosts };
    },
  );

  // POST /api/v1/projects/remote/test — verify SSH key/agent connection (remotePath optional → $HOME)
  fastify.post<{
    Body: {
      host: string;
      user?: string;
      port?: number;
      keyPath?: string;
      remotePath?: string;
    };
  }>(
    "/projects/remote/test",
    {
      schema: {
        description: "Test SSH key/agent connectivity and optionally verify remotePath is a directory.",
        tags: ["projects"],
        body: remoteConnectSchema,
      },
    },
    async (req, reply) => {
      let remote: SshRemoteConfig;
      try {
        remote = normalizeSshRemoteConfig({
          type: "ssh",
          host: req.body.host,
          user: req.body.user,
          port: req.body.port,
          keyPath: req.body.keyPath,
          remotePath: req.body.remotePath?.trim() || "/",
        });
      } catch (err) {
        return reply.code(400).send({
          ok: false,
          error: err instanceof Error ? err.message : "Invalid SSH configuration",
        });
      }
      return await testSshConnection(remote, req.body.remotePath?.trim() || "");
    },
  );

  // POST /api/v1/projects/remote/bootstrap-key — one-time password install of an ed25519 key (password never stored/logged)
  fastify.post<{
    Body: {
      host: string;
      user: string;
      port?: number;
      password: string;
      keyPath?: string;
      sshConfigAlias?: string;
    };
  }>(
    "/projects/remote/bootstrap-key",
    {
      schema: {
        description:
          "Generate or reuse a local ed25519 SSH key and install its public key into the remote's authorized_keys using a one-time password (never saved or logged).",
        tags: ["projects"],
        body: {
          type: "object",
          required: ["host", "user", "password"],
          properties: {
            host: { type: "string", minLength: 1 },
            user: { type: "string", minLength: 1 },
            port: { type: "integer", minimum: 1, maximum: 65535 },
            password: { type: "string", minLength: 1, maxLength: 1024 },
            keyPath: { type: "string" },
            sshConfigAlias: { type: "string" },
          },
        },
      },
    },
    async (req, reply) => {
      const { host, user, port, password, keyPath, sshConfigAlias } = req.body;
      // Clear reference from request body immediately.
      (req.body as { password?: string }).password = undefined;
      const result = await bootstrapSshKey({
        host,
        user,
        port,
        password,
        keyPath,
        sshConfigAlias,
      });
      if (!result.ok) {
        return reply.code(400).send(result);
      }
      return result;
    },
  );

  // POST /api/v1/projects/remote/list — browse subdirectories on a remote SSH host
  fastify.post<{
    Body: {
      host: string;
      user?: string;
      port?: number;
      keyPath?: string;
      path?: string;
    };
  }>(
    "/projects/remote/list",
    {
      schema: {
        description: "List subdirectories inside a remote SSH path (defaults to remote $HOME).",
        tags: ["projects"],
        body: remoteConnectSchema,
      },
    },
    async (req, reply) => {
      let remote: SshRemoteConfig;
      try {
        remote = normalizeSshRemoteConfig({
          type: "ssh",
          host: req.body.host,
          user: req.body.user,
          port: req.body.port,
          keyPath: req.body.keyPath,
          remotePath: "/",
        });
      } catch (err) {
        return reply.code(400).send({
          ok: false,
          error: err instanceof Error ? err.message : "Invalid SSH configuration",
          path: req.body.path || "/",
          home: "/",
          entries: [],
        });
      }
      return await listRemoteDirs(remote, req.body.path);
    },
  );

  // POST /api/v1/projects/remote — verify and register an SSH remote project
  fastify.post<{
    Body: {
      name?: string;
      host: string;
      user?: string;
      port?: number;
      keyPath?: string;
      remotePath: string;
    };
  }>(
    "/projects/remote",
    {
      schema: {
        description: "Create a remote SSH workspace project after verifying connection.",
        tags: ["projects"],
        body: remoteBodySchema,
      },
    },
    async (req, reply) => {
      let remote: SshRemoteConfig;
      try {
        remote = normalizeSshRemoteConfig({
          type: "ssh",
          host: req.body.host,
          user: req.body.user,
          port: req.body.port,
          keyPath: req.body.keyPath,
          remotePath: req.body.remotePath,
        });
      } catch (err) {
        return reply.code(400).send({
          error: "invalid_remote",
          message: err instanceof Error ? err.message : "Invalid SSH configuration",
        });
      }

      const test = await testSshConnection(remote, remote.remotePath);
      if (!test.ok) {
        return reply.code(400).send({
          error: "ssh_connection_failed",
          message: test.error ?? "Failed to connect to remote host",
        });
      }

      const resolvedRemote: SshRemoteConfig = {
        ...remote,
        remotePath: test.resolvedPath ?? remote.remotePath,
      };
      try {
        const project = await createRemoteProject(req.body.name ?? "", resolvedRemote);
        return reply.code(201).send(project);
      } catch (err) {
        if (err instanceof DuplicatePathError) {
          return reply.code(409).send({ error: "duplicate_path", message: err.message });
        }
        throw err;
      }
    },
  );

  // POST /api/v1/projects/:id/remote/disconnect — close active SSH PTYs and multiplexed control socket
  fastify.post<{
    Params: { id: string };
  }>(
    "/projects/:id/remote/disconnect",
    {
      schema: {
        description: "Disconnect an SSH remote project by killing its active PTYs and closing its multiplexed control socket.",
        tags: ["projects"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["ok", "closedPtys"],
            properties: {
              ok: { type: "boolean" },
              closedPtys: { type: "integer" },
            },
          },
          400: {
            type: "object",
            properties: { error: { type: "string" }, message: { type: "string" } },
          },
          404: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      const project = await getProject(req.params.id);
      if (!project) {
        return reply.code(404).send({ error: "project_not_found" });
      }
      if (!project.remote) {
        return reply.code(400).send({
          error: "not_remote_project",
          message: "Project is not an SSH remote workspace",
        });
      }
      const closedPtys = killPtysForProject(project.id);
      await setProjectRemoteDisconnected(project.id, true);
      const socketPath = getControlSocketPath(project.remote);
      const allProjects = await listProjects();
      const stillInUse = allProjects.some(
        (p) =>
          p.id !== project.id &&
          p.remote &&
          !p.remoteDisconnected &&
          getControlSocketPath(p.remote) === socketPath,
      );
      if (!stillInUse) {
        await closeControlSocket(project.remote);
      }
      return { ok: true, closedPtys };
    },
  );

  // POST /api/v1/projects/:id/remote/reconnect — verify SSH connectivity and clear disconnected state
  fastify.post<{
    Params: { id: string };
  }>(
    "/projects/:id/remote/reconnect",
    {
      schema: {
        description: "Verify SSH connectivity and reconnect a manually disconnected remote project.",
        tags: ["projects"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
      },
    },
    async (req, reply) => {
      const project = await getProject(req.params.id);
      if (!project) {
        return reply.code(404).send({ ok: false, error: "Project not found" });
      }
      if (!project.remote) {
        return reply.code(400).send({ ok: false, error: "Project is not an SSH remote workspace" });
      }
      const test = await testSshConnection(project.remote, project.remote.remotePath);
      if (!test.ok) {
        return reply.code(400).send({
          ok: false,
          error: test.error ?? "Failed to reconnect to remote SSH host",
        });
      }
      const updated = await setProjectRemoteDisconnected(project.id, false);
      return { ok: true, hostname: test.hostname, project: updated };
    },
  );
};
