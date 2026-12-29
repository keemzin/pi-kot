#!/bin/sh
# pi-kot installer — installs a self-contained bundle (app + prod deps + Node.js)
# from GitHub Releases into ~/.pi-kot/app and links ~/.local/bin/pi-kot.
#
# Usage:
#   curl -fsSL https://github.com/keemzin/pi-kot/releases/latest/download/install.sh | sh
#   curl -fsSL https://github.com/keemzin/pi-kot/releases/latest/download/install.sh | sh -s -- --uninstall
#   curl -fsSL https://github.com/keemzin/pi-kot/releases/latest/download/install.sh | sh -s -- --version v1.2.4
#
# Environment overrides:
#   PIKOT_REPO     GitHub repo (default: keemzin/pi-kot)
#   PIKOT_HOME     Base data dir (default: ~/.pi-kot; app goes in $PIKOT_HOME/app)
#   PIKOT_BIN_DIR  Bin dir for launcher (default: ~/.local/bin)

set -eu

REPO="${PIKOT_REPO:-keemzin/pi-kot}"
PIKOT_BASE="${PIKOT_HOME:-$HOME/.pi-kot}"
INSTALL_ROOT="$PIKOT_BASE/app"
BIN_DIR="${PIKOT_BIN_DIR:-$HOME/.local/bin}"
BIN_PATH="$BIN_DIR/pi-kot"

say() {
  printf '%s\n' "$*"
}

err() {
  printf 'pi-kot install error: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
pi-kot installer

Options:
  --version <tag>   Install a specific release tag (e.g. v1.2.4)
  --no-modify-path  Do not edit shell rc files to add ~/.local/bin to PATH
  --uninstall       Remove installed app and launcher (keeps user data)
  -h, --help        Show this help
EOF
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || err "required command not found: $1"
}

detect_platform() {
  os_raw="$(uname -s)"
  arch_raw="$(uname -m)"

  case "$os_raw" in
    Darwin) OS="darwin" ;;
    Linux)  OS="linux" ;;
    *)      err "unsupported OS: $os_raw (supported: macOS, Linux)" ;;
  esac

  case "$arch_raw" in
    x86_64|amd64)  ARCH="x64" ;;
    arm64|aarch64) ARCH="arm64" ;;
    *)             err "unsupported architecture: $arch_raw (supported: x64, arm64)" ;;
  esac

  if [ "$OS" = "linux" ] && command -v ldd >/dev/null 2>&1; then
    if ldd --version 2>&1 | grep -qi musl; then
      err "musl Linux (e.g. Alpine) is not supported by prebuilt bundles"
    fi
  fi
}

resolve_tag() {
  if [ -n "$REQUESTED_VERSION" ]; then
    case "$REQUESTED_VERSION" in
      v*) TAG="$REQUESTED_VERSION" ;;
      *)  TAG="v$REQUESTED_VERSION" ;;
    esac
    return
  fi

  # Follow the /releases/latest redirect to avoid GitHub API rate limits.
  effective_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest")" \
    || err "failed to resolve latest release from https://github.com/$REPO/releases/latest"

  TAG="${effective_url##*/}"
  case "$TAG" in
    v*) ;;
    *)  err "could not determine latest release tag (got: $TAG)" ;;
  esac
}

verify_checksum() {
  file_path="$1"
  archive_name="$2"
  checksums_file="$3"

  expected="$(awk -v name="$archive_name" '$2 == name || $2 == "*"name { print $1; exit }' "$checksums_file")"
  if [ -z "$expected" ]; then
    err "checksum entry not found for $archive_name"
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file_path" | awk '{ print $1 }')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file_path" | awk '{ print $1 }')"
  else
    say "Warning: neither sha256sum nor shasum found; skipping checksum verification."
    return
  fi

  if [ "$actual" != "$expected" ]; then
    err "checksum mismatch for $archive_name (expected $expected, got $actual)"
  fi
}

ensure_path() {
  case ":$PATH:" in
    *":$BIN_DIR:"*)
      PATH_UPDATED=0
      return
      ;;
  esac

  if [ "$MODIFY_PATH" -ne 1 ]; then
    PATH_UPDATED=2
    return
  fi

  shell_name="$(basename "${SHELL:-sh}")"
  export_line="export PATH=\"$BIN_DIR:\$PATH\""
  rc_file=""

  case "$shell_name" in
    zsh)
      rc_file="$HOME/.zshrc"
      ;;
    bash)
      if [ "$OS" = "darwin" ] && [ ! -f "$HOME/.bashrc" ] && [ -f "$HOME/.bash_profile" ]; then
        rc_file="$HOME/.bash_profile"
      else
        rc_file="$HOME/.bashrc"
      fi
      ;;
    fish)
      PATH_UPDATED=3
      return
      ;;
    *)
      rc_file="$HOME/.profile"
      ;;
  esac

  touch "$rc_file"
  if ! grep -Fq "$BIN_DIR" "$rc_file"; then
    printf '\n# Added by pi-kot installer\n%s\n' "$export_line" >> "$rc_file"
  fi
  RC_FILE="$rc_file"
  PATH_UPDATED=1
}

do_uninstall() {
  removed=0
  if [ -e "$INSTALL_ROOT" ]; then
    rm -rf "$INSTALL_ROOT"
    removed=1
  fi
  if [ -e "$BIN_PATH" ]; then
    rm -f "$BIN_PATH"
    removed=1
  fi

  if [ "$removed" -eq 1 ]; then
    say "Uninstalled pi-kot from $INSTALL_ROOT and $BIN_PATH."
  else
    say "pi-kot does not appear to be installed at $INSTALL_ROOT."
  fi
  say "User data was preserved in:"
  say "  $PIKOT_BASE (sessions, workspaces)"
  say "  $HOME/.pi (agent config, auth, extensions)"
  say "To remove all pi-kot data too, run: rm -rf \"$PIKOT_BASE\""
}

main() {
  ACTION="install"
  REQUESTED_VERSION=""
  MODIFY_PATH=1
  PATH_UPDATED=0
  RC_FILE=""

  while [ $# -gt 0 ]; do
    case "$1" in
      --uninstall)
        ACTION="uninstall"
        shift
        ;;
      --version)
        [ $# -ge 2 ] || err "--version requires a value"
        REQUESTED_VERSION="$2"
        shift 2
        ;;
      --no-modify-path)
        MODIFY_PATH=0
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        err "unknown option: $1 (run with --help for usage)"
        ;;
    esac
  done

  if [ "$ACTION" = "uninstall" ]; then
    do_uninstall
    exit 0
  fi

  need_cmd curl
  need_cmd tar
  need_cmd awk
  need_cmd mktemp

  detect_platform
  resolve_tag

  ARCHIVE="pi-kot-${TAG}-${OS}-${ARCH}.tar.gz"
  BASE_URL="https://github.com/$REPO/releases/download/$TAG"

  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT INT TERM HUP

  say "Downloading pi-kot $TAG ($OS-$ARCH)..."
  curl -fL --progress-bar "$BASE_URL/$ARCHIVE" -o "$TMP_DIR/$ARCHIVE" \
    || err "failed to download $BASE_URL/$ARCHIVE"
  curl -fsSL "$BASE_URL/checksums.txt" -o "$TMP_DIR/checksums.txt" \
    || err "failed to download $BASE_URL/checksums.txt"

  verify_checksum "$TMP_DIR/$ARCHIVE" "$ARCHIVE" "$TMP_DIR/checksums.txt"

  mkdir -p "$PIKOT_BASE" "$BIN_DIR"
  NEW_DIR="$INSTALL_ROOT.new.$$"
  OLD_DIR="$INSTALL_ROOT.old.$$"
  rm -rf "$NEW_DIR" "$OLD_DIR"
  mkdir -p "$NEW_DIR"

  say "Installing to $INSTALL_ROOT..."
  tar -xzf "$TMP_DIR/$ARCHIVE" -C "$NEW_DIR" --strip-components=1

  if [ ! -x "$NEW_DIR/runtime/bin/node" ] || [ ! -f "$NEW_DIR/bin/pi-kot.mjs" ]; then
    rm -rf "$NEW_DIR"
    err "downloaded archive is missing expected runtime or entrypoint files"
  fi

  # Ensure node-pty spawn-helper stays executable on macOS.
  if [ "$OS" = "darwin" ]; then
    HELPER="$NEW_DIR/node_modules/node-pty/prebuilds/darwin-${ARCH}/spawn-helper"
    if [ -f "$HELPER" ]; then
      chmod 755 "$HELPER"
    fi
  fi

  if [ -d "$INSTALL_ROOT" ]; then
    mv "$INSTALL_ROOT" "$OLD_DIR"
  fi
  mv "$NEW_DIR" "$INSTALL_ROOT"
  rm -rf "$OLD_DIR"

  cat > "$BIN_PATH" <<EOF
#!/bin/sh
exec "$INSTALL_ROOT/runtime/bin/node" "$INSTALL_ROOT/bin/pi-kot.mjs" "\$@"
EOF
  chmod 755 "$BIN_PATH"

  ensure_path

  say ""
  say "Installed pi-kot $TAG!"
  if [ "$PATH_UPDATED" -eq 1 ]; then
    say "Added $BIN_DIR to PATH in $RC_FILE."
    say "Restart your terminal or run: source \"$RC_FILE\""
  elif [ "$PATH_UPDATED" -eq 2 ]; then
    say "Add $BIN_DIR to your PATH to run 'pi-kot' directly:"
    say "  export PATH=\"$BIN_DIR:\$PATH\""
  elif [ "$PATH_UPDATED" -eq 3 ]; then
    say "For fish shell, add $BIN_DIR to your PATH:"
    say "  fish_add_path \"$BIN_DIR\""
  fi
  say ""
  say "Run:"
  say "  pi-kot"
  say ""
  say "Then open http://localhost:3333"
}

main "$@"
