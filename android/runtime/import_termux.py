#!/usr/bin/env python3
"""Build the app's native toolchain from Termux's prebuilt aarch64 packages.

Termux is only a source of Bionic-compiled binaries; the app never needs
Termux installed. Steps:

1. Resolve the wanted packages (+ dependency closure, minus SKIP) from the
   Termux package index (signature-checked against the pinned Termux release
   key, and the index file against its signed hash), download each .deb and
   verify its SHA-256 against runtime/termux.lock.json (or package index when
   updating the lock with --update-lock).
2. Extract them into build/termux/root.
3. Copy every wanted executable and the shared libraries it needs into
   app/src/main/jniLibs/arm64-v8a. Android only packages files named
   lib*.so, so executables become libx_<name>.so and versioned sonames
   (libfoo.so.3) become libfoo3.so; every DT_NEEDED/DT_SONAME is rewritten.
4. Rewrite hard-coded "/data/data/com.termux/files/usr/bin/sh" C strings to
   "/system/bin/sh".
5. Pack data files (CA bundle, git templates) into assets/usr-data.zip.

Usage: python3 -I runtime/import_termux.py [--locked] [--update-lock]
  --locked       (default) verify every package against runtime/termux.lock.json;
                 fails if the index drifted or a package isn't pinned.
  --update-lock  trust the (signed) index for this run and rewrite
                 runtime/termux.lock.json with the new package versions/hashes.
"""
import argparse
import hashlib
import io
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, "..", "app", "src", "main")
JNI = os.path.join(APP, "jniLibs", "arm64-v8a")
ASSETS = os.path.join(APP, "assets")
WORK = os.path.join(HERE, "build", "termux")
REPO = "https://packages.termux.dev/apt/termux-main"
LIVE_LOCK = os.path.join(HERE, "termux.lock.json")
# Termux's release signing key (fingerprint CC72CF8BA7DBFA0182877D045A897D96E57CF20C),
# from the termux-keyring package. InRelease must carry a valid signature from it.
TERMUX_KEY = os.path.join(HERE, "termux-releases.gpg")
TERMUX_PREFIX = "/data/data/com.termux/files/usr"

WANT = ["nodejs-lts", "bash", "git", "ripgrep", "fd", "curl", "ca-certificates", "gh", "openssh"]
# Termux-environment glue we replace ourselves, or tools toybox already covers.
SKIP = {"termux-tools", "resolv-conf", "less", "perl", "openssh-sftp-server"}

# command name -> path inside the Termux prefix
EXECUTABLES = {
    "node": "bin/node",
    "bash": "bin/bash",
    "git": "bin/git",
    "rg": "bin/rg",
    "fd": "bin/fd",
    "curl": "bin/curl",
    "gh": "bin/gh",
    "ssh": "bin/ssh",
    "ssh-keygen": "bin/ssh-keygen",
    "git-remote-http": "libexec/git-core/git-remote-http",
}
# data files/dirs (inside the prefix) shipped in assets/usr-data.zip
DATA = ["etc/tls/cert.pem", "share/git-core/templates"] + [
    # terminfo for the app's Terminal (bash/readline, less, git's pager)
    "share/terminfo/" + e for e in ("x/xterm-256color", "x/xterm", "d/dumb", "v/vt100", "s/screen-256color",
                                     "s/screen", "t/tmux-256color", "l/linux")]

SYSTEM_LIBS = {"libc.so", "libm.so", "libdl.so", "liblog.so", "libandroid.so"}
SH_FROM = (TERMUX_PREFIX + "/bin/sh").encode()
SH_TO = b"/system/bin/sh"
# git runs hooks and !aliases through its compiled-in shell path.
SHELL_REWRITES = [SH_FROM, (TERMUX_PREFIX + "/bin/bash").encode()]
SHELL_REWRITE_IN = {"libx_git.so", "libx_git-remote-http.so"}
# bash's compiled-in startup files live in Termux's prefix; if Termux is
# installed that dir exists but is unreadable to us ("Permission denied" noise).
FILE_REWRITES = {"libx_bash.so": [(TERMUX_PREFIX + "/etc/bash.bashrc").encode(), (TERMUX_PREFIX + "/etc/profile").encode()]}
# Same-length renames for libraries whose names exist in Android's /system.
NAME_OVERRIDES = {"libcurl.so": "libcurx.so"}


# --------------------------------------------------------------- packages
def verify_inrelease(text):
    """Checks the InRelease signature with gpgv against the pinned Termux key; returns its text."""
    with tempfile.NamedTemporaryFile("w", suffix=".InRelease", delete=False) as f:
        f.write(text)
        path = f.name
    try:
        proc = subprocess.run(["gpgv", "--keyring", TERMUX_KEY, path], capture_output=True, text=True)
        if proc.returncode != 0:
            sys.exit("Termux InRelease signature check failed:\n" + (proc.stderr or proc.stdout).strip())
    finally:
        os.remove(path)
    return text


def signed_packages_hash(inrelease):
    """The SHA256 of main/binary-aarch64/Packages, as listed in the signed InRelease."""
    in_sha = False
    for line in inrelease.splitlines():
        if line.startswith("SHA256:"):
            in_sha = True
            continue
        if in_sha:
            if not line.startswith(" "):
                break
            m = re.match(r"\s*([0-9a-f]{64})\s+\d+\s+(\S+)$", line)
            if m and m.group(2) == "main/binary-aarch64/Packages":
                return m.group(1)
    sys.exit("InRelease doesn't list main/binary-aarch64/Packages")


def download(url, path):
    tmp = path + ".tmp"
    try:
        with urllib.request.urlopen(url, timeout=60) as r, open(tmp, "wb") as f:
            shutil.copyfileobj(r, f)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def load_index():
    path = os.path.join(WORK, "Packages")
    magic = os.path.join(WORK, "InRelease")
    if not (os.path.exists(path) and os.path.exists(magic)):
        download(f"{REPO}/dists/stable/InRelease", magic)
        download(f"{REPO}/dists/stable/main/binary-aarch64/Packages", path)
    inrelease = verify_inrelease(open(magic, encoding="utf-8").read())
    want = signed_packages_hash(inrelease)
    got = hashlib.sha256(open(path, "rb").read()).hexdigest()
    if got != want:
        os.remove(path)
        download(f"{REPO}/dists/stable/main/binary-aarch64/Packages", path)
        got = hashlib.sha256(open(path, "rb").read()).hexdigest()
        if got != want:
            sys.exit("downloaded Packages doesn't match the signed InRelease hash")
    pkgs = {}
    for blk in open(path, encoding="utf-8").read().split("\n\n"):
        f = {}
        for line in blk.splitlines():
            if ": " in line and not line.startswith(" "):
                k, v = line.split(": ", 1)
                f[k] = v
        if "Package" in f:
            pkgs[f["Package"]] = f
    return pkgs


def closure(pkgs):
    out = []
    def walk(name):
        if name in out or name in SKIP:
            return
        out.append(name)
        for dep in pkgs[name].get("Depends", "").split(","):
            dep = re.split(r"[ (|]", dep.strip())[0]
            if dep:
                walk(dep)
    for w in WANT:
        walk(w)
    return out


def fetch(pkg, expected_sha):
    deb = os.path.join(WORK, "debs", os.path.basename(pkg["Filename"]))
    if not os.path.exists(deb):
        download(f"{REPO}/{pkg['Filename']}", deb)
    digest = hashlib.sha256(open(deb, "rb").read()).hexdigest()
    if digest != expected_sha:
        os.remove(deb)
        sys.exit(f"SHA-256 mismatch for {deb}: expected {expected_sha}, got {digest}")
    return deb


def extract(deb, root):
    x = os.path.join(WORK, "x")
    shutil.rmtree(x, ignore_errors=True)
    os.makedirs(x)
    subprocess.run(["ar", "x", deb], cwd=x, check=True)
    data = next(f for f in os.listdir(x) if f.startswith("data.tar"))
    with tarfile.open(os.path.join(x, data)) as t:
        t.extractall(root, filter="tar")
    shutil.rmtree(x)


# ------------------------------------------------------------------- ELF
def elf_dynamic(data):
    """Return (dynstr_offset, dynstr_end, [(tag, value)]) of a 64-bit LE ELF."""
    if data[:4] != b"\x7fELF" or data[4] != 2:
        return None
    shoff, = struct.unpack_from("<Q", data, 0x28)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x3A)
    secs = [struct.unpack_from("<IIQQQQIIQQ", data, shoff + i * shentsize) for i in range(shnum)]
    names = secs[shstrndx][4]
    def name(s):
        return data[names + s[0]:data.index(b"\0", names + s[0])]
    dyn = next((s for s in secs if name(s) == b".dynamic"), None)
    dstr = next((s for s in secs if name(s) == b".dynstr"), None)
    if not dyn or not dstr:
        return None
    entries = [struct.unpack_from("<qQ", data, dyn[4] + i * 16) for i in range(dyn[5] // 16)]
    return dstr[4], dstr[4] + dstr[5], entries


def dt_strings(data, tag):
    info = elf_dynamic(data)
    if not info:
        return []
    lo, _, entries = info
    return [data[lo + v:data.index(b"\0", lo + v)].decode() for t, v in entries if t == tag]


DT_NEEDED, DT_SONAME = 1, 14


def packaged_name(soname):
    """libfoo.so.3 -> libfoo3.so (never longer than the original)."""
    if soname in NAME_OVERRIDES:
        return NAME_OVERRIDES[soname]
    m = re.fullmatch(r"(lib.+)\.so\.([\d.]+)", soname)
    return f"{m.group(1)}{m.group(2).split('.')[0]}.so" if m else soname


def rewrite(data, renames, shells=(SH_FROM,)):
    lo, hi, _ = elf_dynamic(data)
    for old, new in renames.items():
        if old == new:
            continue
        needle = b"\0" + old.encode() + b"\0"
        pos = data.find(needle, lo, hi)
        while pos != -1:
            data[pos + 1:pos + 1 + len(old)] = new.encode().ljust(len(old), b"\0")
            pos = data.find(needle, pos + 1, hi)
    # standalone Termux shell-path C strings -> /system/bin/sh
    for old in shells:
        needle = b"\0" + old + b"\0"
        pos = data.find(needle)
        while pos != -1:
            data[pos + 1:pos + 1 + len(old)] = SH_TO.ljust(len(old), b"\0")
            pos = data.find(needle, pos + 1)


def patch_node_js(data):
    """Node's child_process falls back to Termux's sh for `shell: true`."""
    old = b"'" + SH_FROM + b"'"
    new = (b"'" + SH_TO + b"'").ljust(len(old), b" ")
    return data.replace(old, new)


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser(description="Build Saturn's Termux-based toolchain.")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--locked", action="store_true", help="verify against runtime/termux.lock.json (default)")
    mode.add_argument("--update-lock", action="store_true", help="trust this signed index and rewrite runtime/termux.lock.json")
    args = ap.parse_args()
    for d in ("debs",):
        os.makedirs(os.path.join(WORK, d), exist_ok=True)
    pkgs = load_index()
    names = closure(pkgs)
    lock = None
    if not args.update_lock:
        if not os.path.exists(LIVE_LOCK):
            sys.exit("runtime/termux.lock.json is missing: pass --update-lock to create it")
        locked = json.load(open(LIVE_LOCK))
        lock = {p["package"]: p for p in locked.get("packages", [])}
        extra = sorted(set(lock) - set(names))
        if extra:
            sys.exit("the package index changed the dependency set (" + ", ".join(extra) +
                     " no longer needed); review and pass --update-lock to refresh runtime/termux.lock.json")
    root = os.path.join(WORK, "root")
    shutil.rmtree(root, ignore_errors=True)
    new_lock = []
    for n in names:
        p = pkgs[n]
        if lock is not None:
            pin = lock.get(n)
            if pin is None:
                sys.exit(f"{n} is not in runtime/termux.lock.json; pass --update-lock to update the lockfile")
            if pin.get("sha256") != p.get("SHA256") or pin.get("version") != p.get("Version"):
                sys.exit(f"{n} drifted: index has {p['Version']} ({p['SHA256'][:12]}…), lock has "
                         f"{pin.get('version')} ({str(pin.get('sha256'))[:12]}…); pass --update-lock to update the lockfile")
            expected_sha = pin["sha256"]
        else:
            expected_sha = p["SHA256"]
        print(f"  {n} {p['Version']}")
        extract(fetch(p, expected_sha), root)
        new_lock.append({"package": n, "version": p["Version"], "sha256": expected_sha})
    prefix = root + TERMUX_PREFIX
    libdir = os.path.join(prefix, "lib")

    # soname -> real file in the prefix
    libs = {}
    for f in os.listdir(libdir):
        p = os.path.join(libdir, f)
        if f.endswith(".so") or ".so." in f:
            real = os.path.realpath(p)
            if os.path.isfile(real):
                data = open(real, "rb").read()
                for s in dt_strings(data, DT_SONAME) or [f]:
                    libs.setdefault(s, real)
                libs.setdefault(f, real)

    # dependency closure of the executables
    needed, todo = set(), [os.path.join(prefix, p) for p in EXECUTABLES.values()]
    while todo:
        data = open(os.path.realpath(todo.pop()), "rb").read()
        for n in dt_strings(data, DT_NEEDED):
            if n in SYSTEM_LIBS or n in needed:
                continue
            if n not in libs:
                sys.exit(f"missing library {n}")
            needed.add(n)
            todo.append(libs[n])

    renames = {n: packaged_name(n) for n in needed}
    if len(set(renames.values())) != len(renames):
        sys.exit("packaged library name collision")

    shutil.rmtree(JNI, ignore_errors=True)
    os.makedirs(JNI)
    outputs = {f"libx_{cmd}.so": os.path.join(prefix, p) for cmd, p in EXECUTABLES.items()}
    outputs.update({renames[n]: libs[n] for n in needed})
    for out, src in sorted(outputs.items()):
        data = bytearray(open(os.path.realpath(src), "rb").read())
        rewrite(data, renames, SHELL_REWRITES if out in SHELL_REWRITE_IN else (SH_FROM,))
        for old in FILE_REWRITES.get(out, []):
            needle = b"\0" + old + b"\0"
            pos = data.find(needle)
            while pos != -1:
                data[pos + 1:pos + 1 + len(old)] = b"/dev/null".ljust(len(old), b"\0")
                pos = data.find(needle, pos + 1)
        if out == "libx_node.so":
            data = bytearray(patch_node_js(bytes(data)))
        open(os.path.join(JNI, out), "wb").write(data)
    total = sum(os.path.getsize(os.path.join(JNI, f)) for f in os.listdir(JNI))
    print(f"jniLibs: {len(outputs)} files, {total // 1024 // 1024} MB")

    # data files
    os.makedirs(ASSETS, exist_ok=True)
    with zipfile.ZipFile(os.path.join(ASSETS, "usr-data.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        for d in DATA:
            base = os.path.join(prefix, d)
            walk = [(base, None, [base])] if os.path.isfile(base) else os.walk(base)
            for r, _, files in walk:
                for f in files:
                    p = os.path.join(r, f) if os.path.isdir(r) else f
                    if os.path.isfile(p) and not os.path.islink(p):
                        z.write(p, os.path.relpath(p, prefix))
    # Versions shown in the app's About screen.
    versions = {p["package"]: p["version"].split(":")[-1] for p in new_lock}
    json.dump({k: versions.get(v) for k, v in {"node": "nodejs-lts", "bash": "bash", "git": "git",
               "ripgrep": "ripgrep", "fd": "fd", "curl": "curl", "openssl": "openssl"}.items()},
              open(os.path.join(ASSETS, "runtime-info.json"), "w"))
    if args.update_lock:
        json.dump({"packages": new_lock, "executables": sorted(EXECUTABLES), "data": DATA},
                  open(LIVE_LOCK, "w"), indent=1)
    h = hashlib.sha256(open(LIVE_LOCK, "rb").read()).hexdigest()[:12]
    open(os.path.join(ASSETS, "usr-data.version"), "w").write(h + "\n")
    print("done")


if __name__ == "__main__":
    main()
