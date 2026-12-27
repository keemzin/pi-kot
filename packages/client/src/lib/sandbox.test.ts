import { describe, expect, it } from "vitest";
import { buildDoubleSandboxDoc, injectArtifactCsp } from "./sandbox";

describe("artifact double sandbox", () => {
  it("injects strict offline CSP inside <head>", () => {
    const html = "<!DOCTYPE html><html><head><title>x</title></head><body>hi</body></html>";
    const out = injectArtifactCsp(html);
    expect(out).toContain("http-equiv=\"Content-Security-Policy\"");
    expect(out).toContain("connect-src 'none'");
    expect(out).toContain("frame-src 'none'");
    expect(out).toContain("form-action 'none'");
    expect(out).toContain("base-uri 'none'");
  });

  it("wraps bare snippets without <html> tag", () => {
    const out = injectArtifactCsp("<svg></svg>");
    expect(out).toContain("<!DOCTYPE html>");
    expect(out).toContain("Content-Security-Policy");
    expect(out).toContain("<svg></svg>");
  });

  it("builds a double-sandboxed srcdoc relay document escaping script tags", () => {
    const malicious = "<script>alert('</script>x')</script>";
    const doc = buildDoubleSandboxDoc(malicious, "allow-scripts");
    expect(doc).toContain("document.createElement('iframe')");
    expect(doc).toContain("frame-src 'none'");
    expect(doc).toContain("referrerpolicy");
    expect(doc).toContain("\\u003c/script\\u003e");
    expect(doc).not.toContain("alert('</script>x')");
  });
});
