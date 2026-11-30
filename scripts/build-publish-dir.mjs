import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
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

// 3. Copy dist outputs
cpSync(serverDist, resolve(publishDir, "dist", "server"), { recursive: true });
cpSync(clientDist, resolve(publishDir, "dist", "client"), { recursive: true });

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

const publishPkg = {
  name: "pi-kot",
  version: rootPkg.version,
  description: "Browser UI for the pi coding agent — self-hosted React workbench with chat, file browser, terminal, git panel, and session tree.",
  type: "module",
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
    ...serverPkg.dependencies,
    ...(rootPkg.dependencies?.["@ayulab/pi-rewind"] ? { "@ayulab/pi-rewind": rootPkg.dependencies["@ayulab/pi-rewind"] } : {})
  }
};

writeFileSync(resolve(publishDir, "package.json"), JSON.stringify(publishPkg, null, 2) + "\n", "utf8");

console.log(`✓ Standalone npm package created at publish/ (pi-kot@${publishPkg.version})`);
console.log("Ready to publish with: cd publish && npm publish");
