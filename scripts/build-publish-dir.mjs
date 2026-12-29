import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const publishDir = resolve(root, "publish");

console.log("Preparing npm package in publish/...");

// 1. Verify build artifacts
const serverDist = resolve(root, "packages", "server", "dist");
const clientDist = resolve(root, "packages", "client", "dist");

if (!existsSync(serverDist)) {
  console.error("Error: packages/server/dist does not exist. Run 'npm run build' first.");
  process.exit(1);
}
if (!existsSync(clientDist)) {
  console.error("Error: packages/client/dist does not exist. Run 'npm run build' first.");
  process.exit(1);
}

// 2. Clean and create publish directory
if (existsSync(publishDir)) {
  rmSync(publishDir, { recursive: true, force: true });
}
mkdirSync(publishDir, { recursive: true });
mkdirSync(resolve(publishDir, "bin"), { recursive: true });
mkdirSync(resolve(publishDir, "dist"), { recursive: true });

// 3. Copy dist outputs (excluding source maps, type declarations, and test files)
const shouldIncludeDistFile = (src) => {
  const name = basename(src);
  if (name.endsWith(".map")) return false;
  if (name.endsWith(".d.ts")) return false;
  if (/\.test\.(js|cjs|mjs)$/.test(name)) return false;
  return true;
};
cpSync(serverDist, resolve(publishDir, "dist", "server"), { recursive: true, filter: shouldIncludeDistFile });
cpSync(clientDist, resolve(publishDir, "dist", "client"), { recursive: true, filter: shouldIncludeDistFile });

// 4. Copy launcher and docs
cpSync(resolve(root, "bin", "pi-kot.mjs"), resolve(publishDir, "bin", "pi-kot.mjs"));
if (existsSync(resolve(root, "README.md"))) {
  cpSync(resolve(root, "README.md"), resolve(publishDir, "README.md"));
}
if (existsSync(resolve(root, "CHANGELOG.md"))) {
  cpSync(resolve(root, "CHANGELOG.md"), resolve(publishDir, "CHANGELOG.md"));
}

// 5. Construct package.json for standalone npm package
const rootPkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const serverPkg = JSON.parse(readFileSync(resolve(root, "packages", "server", "package.json"), "utf8"));

const UNUSED_PUBLISH_DEPS = new Set([
  "jsonwebtoken",
  "codemirror",
  "@codemirror/autocomplete",
  "@codemirror/basic-setup",
  "@codemirror/lang-cpp",
  "@codemirror/lang-css",
  "@codemirror/lang-html",
  "@codemirror/lang-java",
  "@codemirror/lang-javascript",
  "@codemirror/lang-json",
  "@codemirror/lang-markdown",
  "@codemirror/lang-python",
  "@codemirror/lang-rust",
  "@codemirror/lang-yaml",
  "@codemirror/language",
  "@codemirror/legacy-modes",
]);
const filteredServerDeps = Object.fromEntries(
  Object.entries(serverPkg.dependencies ?? {}).filter(([name]) => !UNUSED_PUBLISH_DEPS.has(name)),
);

const publishPkg = {
  name: "pi-kot",
  version: rootPkg.version,
  description: "Browser UI for the pi coding agent — self-hosted React workbench with chat, file browser, terminal, git panel, and session tree.",
  type: "module",
  license: "MIT",
  bin: {
    "pi-kot": "bin/pi-kot.mjs"
  },
  files: [
    "bin",
    "dist",
    "README.md",
    "CHANGELOG.md"
  ],
  dependencies: {
    ...filteredServerDeps,
    ...(serverPkg.devDependencies?.["@earendil-works/pi-agent-core"]
      ? { "@earendil-works/pi-agent-core": serverPkg.devDependencies["@earendil-works/pi-agent-core"] }
      : {}),
  }
};

writeFileSync(resolve(publishDir, "package.json"), JSON.stringify(publishPkg, null, 2) + "\n", "utf8");

console.log(`✓ Standalone npm package created at publish/ (pi-kot@${publishPkg.version})`);
console.log("Ready to publish with: cd publish && npm publish");
