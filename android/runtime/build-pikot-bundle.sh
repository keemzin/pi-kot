#!/usr/bin/env bash
# Builds @pi-kot/server + @pi-kot/client into a standalone runtime zip at
# android/app/src/main/assets/pikot-bundle.zip, cross-compiling node-pty
# for Android arm64 (API 29) so the local terminal works on-device.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PUBLISH="$ROOT/publish"
ASSETS="$HERE/../app/src/main/assets"
NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-$HOME/Android/Sdk/ndk/29.0.14206865}}"

echo "==> Building pi-kot server & client"
cd "$ROOT"
npm ci --no-audit --no-fund
npm run build
npm run build:publish

echo "==> Installing production dependencies in publish/"
cd "$PUBLISH"
npm install --omit=dev --ignore-scripts --no-audit --no-fund

echo "==> Bundling npm CLI for on-device extension installs"
NPM_VERSION="11.21.1"
NPM_TMP="$(mktemp -d)"
(cd "$NPM_TMP" && npm pack "npm@${NPM_VERSION}" --silent >/dev/null && mkdir -p "$PUBLISH/npm" && tar xzf "$(ls -t *.tgz | head -1)" -C "$PUBLISH/npm")
rm -rf "$NPM_TMP"

echo "==> Cross-compiling node-pty for android-arm64"
if [ -d "$NDK" ]; then
  HOST_TAG="linux-x86_64"
  if [ "$(uname -s)" = "Darwin" ]; then
    HOST_TAG="darwin-x86_64"
  fi
  TC="$NDK/toolchains/llvm/prebuilt/$HOST_TAG/bin"
  CXX="$TC/aarch64-linux-android29-clang++"
  STRIP="$TC/llvm-strip"
  PTY_SRC="$PUBLISH/node_modules/node-pty/src/unix/pty.cc"
  if [ -x "$CXX" ] && [ -f "$PTY_SRC" ]; then
    T="$(mktemp -d)"
    trap 'rm -rf "$T"' EXIT
    pack() {
      (cd "$T" && npm pack "$1" --silent >/dev/null && mkdir -p "$2" && tar xzf "$(ls -t *.tgz | head -1)" -C "$2" && rm -f *.tgz)
    }
    pack node-addon-api@7.1.1 naa
    pack node-api-headers@1.5.0 nah
    OUT_DIR="$PUBLISH/node_modules/node-pty/prebuilds/android-arm64"
    mkdir -p "$OUT_DIR"
    "$CXX" -shared -fPIC -O2 -std=c++17 -fexceptions -DNAPI_CPP_EXCEPTIONS \
      -static-libstdc++ -Wl,-z,max-page-size=16384 -Wl,-z,undefs \
      -I"$T/nah/package/include" -I"$T/naa/package" \
      "$PTY_SRC" -o "$OUT_DIR/pty.node"
    "$STRIP" "$OUT_DIR/pty.node"
    # Also place in build/Release/ so loadNativeModule finds it regardless of process.platform.
    mkdir -p "$PUBLISH/node_modules/node-pty/build/Release"
    cp "$OUT_DIR/pty.node" "$PUBLISH/node_modules/node-pty/build/Release/pty.node"
    echo "    Built $OUT_DIR/pty.node ($(du -h "$OUT_DIR/pty.node" | cut -f1))"
  else
    echo "    WARN: NDK compiler ($CXX) or $PTY_SRC not found; skipping node-pty build." >&2
  fi
else
  echo "    WARN: ANDROID_NDK_HOME ($NDK) not found; skipping node-pty build." >&2
fi

echo "==> Pruning desktop-only native prebuilds"
find "$PUBLISH/node_modules" -path '*/prebuilds/*' -type d \
  \( -name 'darwin-*' -o -name 'win32-*' -o -name 'linux-*' -o -name 'android-x64' -o -name 'android-arm' \) \
  -prune -exec rm -rf {} +
find "$PUBLISH/node_modules" -type d \( -name darwin -o -name win32 \) -path '*/native/*' -prune -exec rm -rf {} +

echo "==> Packing pikot-bundle.zip"
mkdir -p "$ASSETS"
VERSION="$(node -p "require('$ROOT/package.json').version")"
SHORT_SHA="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo dev)"
STAMP="${VERSION}+${SHORT_SHA}"

python3 -I - "$PUBLISH" "$ASSETS/pikot-bundle.zip" <<'EOF'
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
n = 0
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk(stage):
        dirs[:] = [d for d in dirs if d not in (".bin", "__tests__", "test", "tests")]
        own_pi = "/@earendil-works/pi-coding-agent" in root
        in_nm = "/node_modules/" in (root + "/")
        for f in files:
            p = os.path.join(root, f)
            if os.path.islink(p):
                continue
            low = f.lower()
            if low.endswith(".map") or low.endswith((".d.ts", ".d.mts", ".d.cts")):
                continue
            if in_nm and not own_pi:
                if low.endswith((".md", ".markdown")) and not low.startswith(("license", "licence", "copying", "notice")):
                    continue
                if "/docs" in root.replace(stage, ""):
                    continue
            z.write(p, os.path.relpath(p, stage))
            n += 1
print(f"    {n} files -> {out} ({os.path.getsize(out) // 1024 // 1024} MB)")
EOF

echo "$STAMP" > "$ASSETS/pikot-bundle.version"
echo "==> Done: pikot-bundle.version = $STAMP"
