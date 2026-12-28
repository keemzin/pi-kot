import { clearStoredToken, getStoredToken, UNAUTHORIZED_EVENT } from "./api-client";

/**
 * SSE reader using fetch + ReadableStream so we can send
 * Authorization header (native EventSource doesn't support custom headers).
 */

const MAX_BACKOFF_MS = 30_000;
/** Longer cap while tab is hidden or browser is offline to save battery/logs. */
const HIDDEN_OR_OFFLINE_MAX_BACKOFF_MS = 120_000;
/** Server emits `: keepalive` every 15s; treat 45s of silence as a dead socket. */
const STALE_STREAM_MS = 45_000;
const TERMINAL_STATUS = new Set([401, 404, 409]);

export function computeBackoffDelay(
  attempt: number,
  hiddenOrOffline: boolean,
): number {
  const cap = hiddenOrOffline ? HIDDEN_OR_OFFLINE_MAX_BACKOFF_MS : MAX_BACKOFF_MS;
  return Math.min(2 ** attempt * 1000, cap);
}

function isHiddenOrOffline(): boolean {
  const hidden =
    typeof document !== "undefined" && document.visibilityState === "hidden";
  const offline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  return hidden || offline;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface StreamSSEOptions<T> {
  signal?: AbortSignal;
  onEvent: (event: T) => void | Promise<void>;
  onConnect?: () => void;
  onClose?: () => void;
  onReconnect?: (info: { attempt: number; delayMs: number; reason: string }) => void;
  maxReconnects?: number;
}

export interface SSEClient {
  close: () => void;
}

/**
 * Connect to an SSE stream for a session.
 * Returns an SSEClient with a close() method for clean teardown.
 */
export function streamSessionSSE(
  sessionId: string,
  options: StreamSSEOptions<Record<string, unknown>>,
): SSEClient {
  const { signal, onEvent, onConnect, onClose, onReconnect, maxReconnects = 0 } = options;
  let closed = false;
  let reconnectAttempt = 0;
  let lastActivityAt = Date.now();
  let isConnected = false;
  let isSleeping = false;
  let forcedReconnect = false;

  let abortController = new AbortController();
  let sleepAbortController = new AbortController();

  // Only force a reconnect when the stream is actually stale or waiting in
  // backoff — never tear down a healthy live stream on tab/app switch.
  const wakeAndReconnect = (reason: "online" | "stale"): void => {
    if (closed || signal?.aborted) return;
    const isStale = Date.now() - lastActivityAt > STALE_STREAM_MS;
    if (reason === "stale" && isConnected && !isStale && !isSleeping) {
      return;
    }
    reconnectAttempt = 0;
    forcedReconnect = true;
    abortController.abort();
    abortController = new AbortController();
    sleepAbortController.abort();
    sleepAbortController = new AbortController();
  };

  const onVisibilityVisible = (): void => {
    if (document.visibilityState === "visible") {
      wakeAndReconnect("stale");
    }
  };
  const onOnline = (): void => {
    wakeAndReconnect("online");
  };

  document.addEventListener("visibilitychange", onVisibilityVisible);
  window.addEventListener("online", onOnline);

  async function connect(): Promise<void> {
    while (!closed && !(signal?.aborted ?? false)) {
      const currentFetchController = abortController;
      forcedReconnect = false;
      try {
        const url = `/api/v1/sessions/${encodeURIComponent(sessionId)}/stream`;
        const headers: Record<string, string> = {
          Accept: "text/event-stream",
        };
        const token = getStoredToken();
        if (token !== undefined) {
          headers["Authorization"] = `Bearer ${token}`;
        }

        const res = await fetch(url, {
          headers,
          signal: currentFetchController.signal,
        });

        if (!res.ok) {
          if (TERMINAL_STATUS.has(res.status)) {
            if (res.status === 401) {
              clearStoredToken();
              if (typeof window !== "undefined") {
                window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
              }
            }
            throw new Error(`SSE terminated: ${res.status}`);
          }
          throw new Error(`SSE non-ok: ${res.status}`);
        }

        // Reset reconnect count on successful connection
        reconnectAttempt = 0;
        isConnected = true;
        lastActivityAt = Date.now();
        onConnect?.();

        const reader = res.body!
          .pipeThrough(new TextDecoderStream())
          .getReader();

        let buffer = "";

        while (!closed && !(signal?.aborted ?? false)) {
          const { value, done } = await reader.read();
          if (done) break;

          lastActivityAt = Date.now();
          buffer += value.replace(/\r\n/g, "\n");
          let idx: number;
          while ((idx = buffer.indexOf("\n\n")) !== -1) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);

            for (const line of block.split("\n")) {
              if (line.startsWith("data:")) {
                const rawData = line.startsWith("data: ") ? line.slice(6) : line.slice(5);
                let payload: unknown;
                try {
                  payload = JSON.parse(rawData);
                } catch {
                  continue; // skip malformed events per forwards-compat
                }
                try {
                  await onEvent(payload as never);
                } catch (handlerErr) {
                  console.error("[SSE] Event handler error:", handlerErr);
                }
              }
              // Comment lines (`: keepalive`) already bumped lastActivityAt above.
            }
          }
        }

        isConnected = false;
        // Normal EOF (server restart / proxy close) — loop immediately to reconnect
        if (closed || signal?.aborted) break;
        if (forcedReconnect) continue;
        reconnectAttempt++;
        const delay = computeBackoffDelay(reconnectAttempt, isHiddenOrOffline());
        onReconnect?.({ attempt: reconnectAttempt, delayMs: delay, reason: "stream_closed" });
        isSleeping = true;
        try {
          await abortableSleep(delay, sleepAbortController.signal);
        } catch {
          // Woken early by visibility/online — reconnect right away unless closed
          if (closed || signal?.aborted) break;
        } finally {
          isSleeping = false;
        }
      } catch (err: unknown) {
        isConnected = false;
        if (closed || signal?.aborted) break;

        // Intentional reconnect triggered by tab-return on stale stream or `online`
        // event — reconnect immediately with zero backoff delay.
        if (forcedReconnect || currentFetchController.signal.aborted) {
          continue;
        }

        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith("SSE terminated:")) break;

        reconnectAttempt++;
        if (maxReconnects > 0 && reconnectAttempt > maxReconnects) break;

        const delay = computeBackoffDelay(reconnectAttempt, isHiddenOrOffline());
        onReconnect?.({
          attempt: reconnectAttempt,
          delayMs: delay,
          reason: msg,
        });

        isSleeping = true;
        try {
          await abortableSleep(delay, sleepAbortController.signal);
        } catch {
          if (closed || signal?.aborted) break;
        } finally {
          isSleeping = false;
        }
      }
    }

    isConnected = false;
    onClose?.();
  }

  // Start connecting in the background
  connect().catch(() => {
    // errors are handled internally
  });

  return {
    close: () => {
      closed = true;
      abortController.abort();
      sleepAbortController.abort();
      document.removeEventListener("visibilitychange", onVisibilityVisible);
      window.removeEventListener("online", onOnline);
    },
  };
}
