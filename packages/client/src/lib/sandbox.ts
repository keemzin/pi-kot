/**
 * Sandboxed iframe infrastructure for running JavaScript in the browser.
 *
 * Creates an iframe with `sandbox="allow-scripts"`, injects a tiny runtime
 * that captures console output and communicates results via postMessage.
 *
 * Two modes:
 *  - REPL: execute raw JS, return console output + return value
 *  - Display: load HTML/SVG content for interactive preview (artifacts)
 */

export interface SandboxLog {
  method: "log" | "warn" | "error" | "info" | "debug";
  text: string;
}

export interface SandboxResult {
  success: boolean;
  logs: SandboxLog[];
  returnValue?: unknown;
  error?: { message: string; stack: string };
}

// SRCDOC for the sandbox iframe — a minimal JS runtime that captures
// console output and responds to postMessage execute commands.
const SANDBOX_SRCDOC = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body>
<script>
(function() {
  var logs = [];
  var orig = {};
  ['log','warn','error','info','debug'].forEach(function(m) {
    orig[m] = console[m];
    console[m] = function() {
      var args = Array.prototype.slice.call(arguments);
      var text = args.map(function(a) {
        if (a === null) return 'null';
        if (a === undefined) return 'undefined';
        if (typeof a === 'object') try { return JSON.stringify(a, null, 2); } catch(e) { return String(a); }
        return String(a);
      }).join(' ');
      logs.push({ method: m, text: text });
      orig[m].apply(console, args);
    };
  });

  window.addEventListener('message', function(e) {
    if (e.data && e.data.type === 'execute-code') {
      var respond = function(result) {
        try {
          e.source.postMessage(result, '*');
        } catch(postErr) {
          try {
            e.source.postMessage({
              type: 'execution-result',
              id: result.id,
              success: false,
              logs: result.logs || [],
              error: { message: 'Uncloneable return value: ' + (postErr && postErr.message ? postErr.message : String(postErr)), stack: '' }
            }, '*');
          } catch(_) {}
        }
      };
      try {
        var returnValue = (0, eval)(e.data.code);
        var result = {
          type: 'execution-result',
          id: e.data.id,
          success: true,
          logs: logs.slice(),
          returnValue: returnValue
        };
        logs.length = 0;
        respond(result);
      } catch(err) {
        respond({
          type: 'execution-result',
          id: e.data.id,
          success: false,
          logs: logs.slice(),
          error: { message: err.message, stack: err.stack }
        });
        logs.length = 0;
      }
    }
  });

  window.parent.postMessage({ type: 'sandbox-ready' }, '*');
})();
<\/script>
</body>
</html>`;

// Shared message event ID counter
let msgIdCounter = 0;

/**
 * Create a sandboxed iframe and execute JavaScript code in it.
 * Returns a promise that resolves with the execution result.
 */
export function executeInSandbox(code: string, timeoutMs = 30_000): Promise<SandboxResult> {
  return new Promise((resolve, reject) => {
    const id = `sb-${Date.now()}-${++msgIdCounter}`;
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.style.display = "none"; // hidden for REPL execution
    iframe.srcdoc = SANDBOX_SRCDOC;

    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        window.removeEventListener("message", handler);
        iframe.remove();
        resolve({ success: false, logs: [], error: { message: "Execution timeout", stack: "" } });
      }
    }, timeoutMs);

    const handler = (e: MessageEvent) => {
      if (e.data?.type === "sandbox-ready" && e.source === iframe.contentWindow) {
        // Sandbox is ready — send the code
        iframe.contentWindow?.postMessage({ type: "execute-code", id, code }, "*");
        return;
      }

      if (e.data?.type === "execution-result" && e.data?.id === id && e.source === iframe.contentWindow) {
        settled = true;
        clearTimeout(timeout);
        window.removeEventListener("message", handler);
        iframe.remove();
        resolve({
          success: e.data.success,
          logs: e.data.logs || [],
          returnValue: e.data.returnValue,
          error: e.data.error,
        });
      }
    };

    window.addEventListener("message", handler);

    // Wait for iframe to load then it'll send sandbox-ready
    document.body.appendChild(iframe);
  });
}

const ARTIFACT_INNER_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src blob:; form-action 'none'; base-uri 'none';";

function escapeJsonForScript(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Inject a strict offline CSP into an artifact HTML document.
 * Blocks network fetches, nested iframes (`frame-src 'none'`), form posts,
 * and `<base>` hijacking while keeping inline JS/CSS/SVG/data-URIs working.
 */
export function injectArtifactCsp(html: string): string {
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_INNER_CSP}">`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}${metaTag}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (m) => `${m}<head><meta charset="utf-8">${metaTag}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${metaTag}</head><body>${html}</body></html>`;
}

/**
 * Wrap an artifact document in an outer relay `srcdoc` document that mounts
 * the untrusted HTML inside a nested sandboxed iframe (`frame-src 'none'`),
 * isolating navigation redirects (`location = ...`, `<meta refresh>`).
 */
export function buildDoubleSandboxDoc(html: string, innerSandbox = "allow-scripts"): string {
  const hardenedInner = injectArtifactCsp(html);
  const safeSandbox = innerSandbox.replace(/[^a-z0-9 -]/gi, "").trim() || "allow-scripts";
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'none'; form-action 'none'; base-uri 'none';">
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;display:block;overflow:hidden;background:transparent;}</style>
</head>
<body>
<script>
(function() {
  var frame = document.createElement('iframe');
  frame.setAttribute('sandbox', ${escapeJsonForScript(safeSandbox)});
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.srcdoc = ${escapeJsonForScript(hardenedInner)};
  document.body.appendChild(frame);
})();
<\/script>
</body>
</html>`;
}

/**
 * Create a double-sandboxed iframe that displays HTML/SVG content (for artifacts).
 * Returns a cleanup function to remove the iframe.
 */
export function displayInSandbox(
  container: HTMLElement,
  html: string,
  sandboxAttr = "allow-scripts",
  backgroundColor = "transparent",
): () => void {
  const outer = document.createElement("iframe");
  outer.setAttribute("sandbox", "allow-scripts");
  outer.setAttribute("referrerpolicy", "no-referrer");
  outer.style.cssText = `width:100%;height:100%;border:none;border-radius:6px;background:${backgroundColor};`;
  outer.srcdoc = buildDoubleSandboxDoc(html, sandboxAttr);
  container.innerHTML = "";
  container.appendChild(outer);

  return () => {
    outer.remove();
  };
}
