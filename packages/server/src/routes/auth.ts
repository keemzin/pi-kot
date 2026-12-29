import { randomBytes, timingSafeEqual, createHash, createHmac } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyPluginAsync } from "fastify";
import { config } from "../config.js";

/**
 * Signed bearer token for auth. Uses HMAC-SHA256 with a server-generated
 * secret (rotated on restart since sessions are ephemeral) and 30-day expiry.
 */
const TOKEN_SECRET = randomBytes(32).toString("hex");
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Constant-time string comparison via fixed-length SHA-256 digests. */
export function safeEqualString(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function signHmac(payload: string): string {
  const hmac = createHmac("sha256", TOKEN_SECRET).update(payload).digest("hex");
  return `${Buffer.from(payload).toString("base64url")}.${hmac}`;
}

export function verifyHmac(token: string): string | undefined {
  const dot = token.lastIndexOf(".");
  if (dot === -1) return undefined;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const payload = Buffer.from(payloadB64, "base64url").toString("utf8");
  const expected = createHmac("sha256", TOKEN_SECRET).update(payload).digest("hex");
  if (sig.length !== expected.length) return undefined;
  try {
    if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return undefined;
  } catch {
    return undefined;
  }
  const tsMatch = /^user:(\d+)$/.exec(payload);
  if (tsMatch) {
    const issuedAt = Number(tsMatch[1]);
    if (!Number.isFinite(issuedAt) || Date.now() - issuedAt > TOKEN_TTL_MS) {
      return undefined;
    }
  }
  return payload;
}

export function extractBearer(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1];
}

export function authEnabled(): boolean {
  return config.uiPassword !== undefined || config.apiKey !== undefined;
}

/**
 * Read the installed SDK version from its package.json at runtime.
 */
function readSdkVersion(): string {
  try {
    let currentDir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 6; i++) {
      const candidate = resolve(
        currentDir,
        "node_modules",
        "@earendil-works",
        "pi-coding-agent",
        "package.json",
      );
      if (existsSync(candidate)) {
        const pkg = JSON.parse(readFileSync(candidate, "utf-8"));
        return pkg.version ?? "unknown";
      }
      const parent = resolve(currentDir, "..");
      if (parent === currentDir) break;
      currentDir = parent;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Read the server package version.
 */
function readServerVersion(): string {
  try {
    let currentDir = dirname(fileURLToPath(import.meta.url));
    while (true) {
      const pkgPath = resolve(currentDir, "package.json");
      if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
        if (pkg.name === "@pi-kot/server") {
          const parent = resolve(currentDir, "..");
          if (parent === currentDir) break;
          currentDir = parent;
          continue;
        }
        if (pkg.name === "pi-kot" || pkg.name === "pi-kot-monorepo") {
          return pkg.version ?? "0.0.0";
        }
      }
      const parent = resolve(currentDir, "..");
      if (parent === currentDir) break;
      currentDir = parent;
    }
    return "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const INSTALLED_SDK = readSdkVersion();
const SERVER_VERSION = readServerVersion();

export const versionRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/v1/version — public
  fastify.get(
    "/version",
    {
      config: { public: true },
      schema: {
        description: "Version info — no auth required.",
        tags: ["version"],
        security: [],
        response: {
          200: {
            type: "object",
            required: ["serverVersion", "sdkVersion"],
            properties: {
              serverVersion: { type: "string" },
              sdkVersion: { type: "string" },
            },
          },
        },
      },
    },
    async () => ({
      serverVersion: SERVER_VERSION,
      sdkVersion: INSTALLED_SDK,
    }),
  );

  // GET /api/v1/version/check-update — public, checks npm for latest SDK
  fastify.get(
    "/version/check-update",
    {
      config: { public: true },
      schema: {
        description: "Check npm for the latest pi-coding-agent version.",
        tags: ["version"],
        security: [],
        response: {
          200: {
            type: "object",
            required: ["serverVersion", "sdkVersion", "latestSdkVersion", "updateAvailable"],
            properties: {
              serverVersion: { type: "string" },
              sdkVersion: { type: "string" },
              latestSdkVersion: { type: "string" },
              updateAvailable: { type: "boolean" },
            },
          },
        },
      },
    },
    async () => {
      let latest = INSTALLED_SDK;
      let updateAvailable = false;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch(
            "https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest",
            { signal: controller.signal },
          );
          if (res.ok) {
            const data = (await res.json()) as { version: string };
            latest = data.version ?? latest;
            updateAvailable = latest !== INSTALLED_SDK;
          }
        } finally {
          clearTimeout(timeout);
        }
      } catch {
        // npm check failed — just return current versions
      }
      return {
        serverVersion: SERVER_VERSION,
        sdkVersion: INSTALLED_SDK,
        latestSdkVersion: latest,
        updateAvailable,
      };
    },
  );
};

export const healthRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/v1/health — public, no auth
  fastify.get(
    "/health",
    {
      config: { public: true },
      schema: {
        description: "Health check — no auth required.",
        tags: ["health"],
        security: [],
        response: {
          200: {
            type: "object",
            required: ["status"],
            properties: {
              status: { type: "string", enum: ["ok"] },
              activeSessions: { type: "integer", minimum: 0 },
            },
          },
        },
      },
    },
    async () => {
      const { sessionCount } = await import("../session-store.js");
      return { status: "ok" as const, activeSessions: sessionCount() };
    },
  );
};

export const authRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/v1/auth/status — public
  fastify.get(
    "/auth/status",
    {
      config: { public: true },
      schema: {
        description: "Whether auth is enabled.",
        tags: ["auth"],
        security: [],
        response: {
          200: {
            type: "object",
            required: ["authEnabled"],
            properties: { authEnabled: { type: "boolean" } },
          },
        },
      },
    },
    async () => ({ authEnabled: authEnabled() }),
  );

  // Simple per-IP in-memory rate limit for /auth/login (10 attempts / 60s)
  const loginAttempts = new Map<string, { count: number; resetAt: number }>();
  const LOGIN_MAX_ATTEMPTS = 10;
  const LOGIN_WINDOW_MS = 60_000;

  // POST /api/v1/auth/login — public (rate-limited)
  fastify.post(
    "/auth/login",
    {
      config: { public: true },
      schema: {
        description: "Login with password → signed bearer token.",
        tags: ["auth"],
        security: [],
        body: {
          type: "object",
          required: ["password"],
          properties: { password: { type: "string" } },
        },
        response: {
          200: {
            type: "object",
            required: ["token"],
            properties: { token: { type: "string" } },
          },
          401: {
            type: "object",
            properties: { error: { type: "string" } },
          },
          429: {
            type: "object",
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      if (!authEnabled()) {
        return reply.code(401).send({ error: "auth_not_configured" });
      }
      const now = Date.now();
      const ip = req.ip ?? "unknown";
      const bucket = loginAttempts.get(ip);
      if (bucket && now < bucket.resetAt && bucket.count >= LOGIN_MAX_ATTEMPTS) {
        return reply.code(429).send({ error: "too_many_attempts" });
      }
      const { password } = req.body as { password: string };
      const valid =
        (config.uiPassword !== undefined && safeEqualString(password, config.uiPassword)) ||
        (config.apiKey !== undefined && safeEqualString(password, config.apiKey));
      if (!valid) {
        if (!bucket || now >= bucket.resetAt) {
          loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
        } else {
          bucket.count++;
        }
        return reply.code(401).send({ error: "invalid_credentials" });
      }
      loginAttempts.delete(ip);
      const token = signHmac(`user:${Date.now()}`);
      return { token };
    },
  );
};
