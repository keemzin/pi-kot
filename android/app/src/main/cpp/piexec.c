// libpiexec.so — LD_PRELOAD shim that makes scripts in app storage runnable.
//
// Android (targetSdk >= 29) forbids exec() of files in an app's data dir, so
// `./build.sh`, npm-installed CLIs (`#!/usr/bin/env node`) and MCP servers
// started via npx fail with EACCES. This shim wraps execve(): only when the
// real call fails with EACCES and the file starts with "#!", it re-executes
// the interpreter (which is allowed: our binaries live in the APK's native lib
// dir, reached through usr/bin symlinks) with the script as an argument. It
// also covers scripts whose #! interpreter doesn't exist on Android
// (/usr/bin/env, /bin/bash, /bin/sh).
// Compiled programs get the same treatment: an Android (bionic) program in app
// storage runs through /system/bin/linker64, a Linux musl program through the
// musl loader Saturn ships (libx_ldmusl.so, libraries from $PREFIX/lib/musl),
// and a Linux glibc program fails with a message saying so.
// Everything else is passed through untouched.
//
// execve() is async-signal-safe (it may run between fork() and exec() in
// multithreaded programs such as Node), so this file only uses
// async-signal-safe calls on the exec path: no malloc, no stdio, no dlsym,
// no dladdr, no getenv, no snprintf. The real execve symbol and this
// library's own directory are resolved once in a constructor.
#define _GNU_SOURCE
#include <elf.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef int (*execve_fn)(const char *, char *const[], char *const[]);

#define MAX_EXEC_ARGS 256
#define MAX_ENV_ENTRIES 256

static _Atomic(execve_fn) g_real_execve;
static char g_lib_dir[PATH_MAX];
static int g_lib_dir_ok;

static void init_lib_dir(void) {
    Dl_info info;
    if (!dladdr((void *)&init_lib_dir, &info) || !info.dli_fname) return;
    const char *slash = strrchr(info.dli_fname, '/');
    size_t len = slash ? (size_t)(slash - info.dli_fname) : 0;
    if (!len || len >= sizeof g_lib_dir) return;
    memcpy(g_lib_dir, info.dli_fname, len);
    g_lib_dir[len] = 0;
    g_lib_dir_ok = 1;
}

__attribute__((constructor)) static void piexec_ctor(void) {
    execve_fn fn = (execve_fn)dlsym(RTLD_NEXT, "execve");
    atomic_store_explicit(&g_real_execve, fn, memory_order_release);
    init_lib_dir();
}

static execve_fn real_execve(void) {
    execve_fn fn = atomic_load_explicit(&g_real_execve, memory_order_acquire);
    if (!fn) {
        // Only reachable if some very early constructor exec's before ours ran.
        fn = (execve_fn)dlsym(RTLD_NEXT, "execve");
        atomic_store_explicit(&g_real_execve, fn, memory_order_release);
    }
    return fn;
}

/* Finds an executable regular file named `name` on PATH (from `envp` only: no getenv). */
static int find_on_path(const char *name, char *const envp[], char out[PATH_MAX]) {
    const char *path = NULL;
    if (envp) for (char *const *e = envp; *e; ++e) if (strncmp(*e, "PATH=", 5) == 0) { path = *e + 5; break; }
    if (!path) path = "/system/bin";
    size_t nlen = strlen(name);
    while (*path) {
        const char *end = strchr(path, ':');
        size_t len = end ? (size_t)(end - path) : strlen(path);
        if (len > 0 && len + nlen + 2 < PATH_MAX) {
            memcpy(out, path, len);
            out[len] = '/';
            memcpy(out + len + 1, name, nlen + 1);
            struct stat st;
            if (stat(out, &st) == 0 && S_ISREG(st.st_mode) && access(out, X_OK) == 0) return 0;
        }
        if (!end) break;
        path = end + 1;
    }
    return -1;
}

/* Maps a shebang interpreter to something we are allowed to exec. */
static int resolve_interpreter(const char *interp, char *const envp[], char out[PATH_MAX]) {
    const char *base = strrchr(interp, '/');
    base = base ? base + 1 : interp;
    if (strcmp(base, "sh") == 0) {
        if (sizeof "/system/bin/sh" > PATH_MAX) return -1;
        memcpy(out, "/system/bin/sh", sizeof "/system/bin/sh");
        return 0;
    }
    // node, bash, python, ... : prefer our PATH (usr/bin symlinks into the APK).
    if (find_on_path(base, envp, out) == 0) return 0;
    size_t ilen = strlen(interp);
    if (ilen > 0 && ilen < PATH_MAX) {
        struct stat st;
        if (stat(interp, &st) == 0 && S_ISREG(st.st_mode) && access(interp, X_OK) == 0) {
            memcpy(out, interp, ilen + 1);
            return 0;
        }
    }
    return -1;
}

static void write_all(int fd, const char *s) {
    size_t n = strlen(s);
    while (n > 0) {
        ssize_t w = write(fd, s, n);
        if (w < 0) { if (errno == EINTR) continue; return; }
        if (w == 0) return;
        s += w;
        n -= (size_t)w;
    }
}

/* Reads the PT_INTERP of a 64-bit ELF into `out` ("" when it has none). 0 on success. */
static int elf_interp(int fd, char *out, size_t cap) {
    Elf64_Ehdr eh;
    out[0] = 0;
    if (pread(fd, &eh, sizeof eh, 0) != (ssize_t)sizeof eh) return -1;
    if (memcmp(eh.e_ident, ELFMAG, SELFMAG) != 0 || eh.e_ident[EI_CLASS] != ELFCLASS64) return -1;
    if (eh.e_phentsize < sizeof(Elf64_Phdr) || eh.e_phnum == 0 || eh.e_phnum > 128) return -1;
    if (eh.e_phoff == 0) return -1;
    for (uint32_t i = 0; i < eh.e_phnum; ++i) {
        uint64_t delta = (uint64_t)i * (uint64_t)eh.e_phentsize;
        uint64_t off = eh.e_phoff + delta;
        if (off < eh.e_phoff || off > (uint64_t)INT64_MAX) return -1;
        Elf64_Phdr ph;
        if (pread(fd, &ph, sizeof ph, (off_t)off) != (ssize_t)sizeof ph) return -1;
        if (ph.p_type != PT_INTERP) continue;
        if (ph.p_filesz == 0 || ph.p_filesz >= cap ||
            ph.p_offset > (uint64_t)INT64_MAX - ph.p_filesz) return -1;
        if (pread(fd, out, ph.p_filesz, (off_t)ph.p_offset) != (ssize_t)ph.p_filesz) return -1;
        out[ph.p_filesz] = 0;
        return 0;
    }
    return 0;
}

/* Value of `key` in envp ("KEY=value"), or NULL. Never calls getenv(). */
static const char *env_get(char *const envp[], const char *key) {
    if (!envp) return NULL;
    size_t k = strlen(key);
    for (char *const *e = envp; *e; ++e) if (strncmp(*e, key, k) == 0 && (*e)[k] == '=') return *e + k + 1;
    return NULL;
}

/* envp without LD_PRELOAD / LD_LIBRARY_PATH: both name Android (bionic) libraries, which a musl
 * program can't load. Its own children then start without this shim. Returns 0 on success. */
static int musl_env(char *const envp[], char **dst, size_t cap) {
    size_t n = 0;
    while (envp && envp[n]) ++n;
    if (n + 1 > cap) return -1;
    size_t j = 0;
    for (size_t k = 0; k < n; ++k)
        if (strncmp(envp[k], "LD_PRELOAD=", 11) != 0 && strncmp(envp[k], "LD_LIBRARY_PATH=", 16) != 0) dst[j++] = envp[k];
    dst[j] = NULL;
    return 0;
}

/* Appends "suffix" to "prefix" into out (cap bytes), returning 0 or -1 if it doesn't fit. */
static int join_path(char out[PATH_MAX], const char *prefix, const char *suffix) {
    size_t a = strlen(prefix), b = strlen(suffix);
    if (a + b + 1 > PATH_MAX) return -1;
    memcpy(out, prefix, a);
    memcpy(out + a, suffix, b + 1);
    return 0;
}

/* Runs a compiled program from app storage through a loader we may exec. */
static int exec_elf(int fd, const char *path, char *const argv[], char *const envp[], int saved) {
    char interp[256];
    if (elf_interp(fd, interp, sizeof interp) != 0) { errno = saved; return -1; }
    int argc = 0;
    while (argv && argv[argc]) ++argc;
    if (argc + 8 > MAX_EXEC_ARGS) { errno = E2BIG; return -1; }
    char *nargv[MAX_EXEC_ARGS];
    char loader[PATH_MAX], libs[PATH_MAX];
    char *owned_env[MAX_ENV_ENTRIES];
    char **env = (char **)envp;
    char **owned = NULL;
    int i = 0, rc;
    if (strstr(interp, "/system/bin/linker")) {
        memcpy(loader, "/system/bin/linker64", sizeof "/system/bin/linker64");
        nargv[i++] = loader;
    } else if (strstr(interp, "ld-musl")) {
        const char *prefix = env_get(envp, "PREFIX");
        if (!g_lib_dir_ok || !prefix) { errno = saved; return -1; }
        if (join_path(loader, g_lib_dir, "/libx_ldmusl.so") != 0) { errno = saved; return -1; }
        if (join_path(libs, prefix, "/lib/musl") != 0) { errno = saved; return -1; }
        nargv[i++] = loader;
        nargv[i++] = "--library-path";
        nargv[i++] = libs;
        nargv[i++] = "--argv0";
        nargv[i++] = argc ? argv[0] : (char *)path;
        if (envp) {
            if (musl_env(envp, owned_env, MAX_ENV_ENTRIES) != 0) { errno = E2BIG; return -1; }
            owned = owned_env;
            env = owned;
        }
    } else {
        if (interp[0]) {
            write_all(2, "saturn: "); write_all(2, path);
            write_all(2, " is a Linux (glibc) program; Saturn can't run those yet\n");
        } else {
            write_all(2, "saturn: "); write_all(2, path);
            write_all(2, " is a static program; Android won't run it from app storage\n");
        }
        errno = saved;
        return -1;
    }
    nargv[i++] = (char *)path;
    for (int k = 1; k < argc; ++k) nargv[i++] = argv[k];
    nargv[i] = NULL;
    execve_fn real = real_execve();
    if (!real) { errno = ENOSYS; return -1; }
    rc = real(loader, nargv, env);
    return rc;
}

int execve(const char *path, char *const argv[], char *const envp[]) {
    execve_fn real = real_execve();
    if (!real) { errno = ENOSYS; return -1; }
    int rc = real(path, argv, envp);
    // EACCES: Android forbids exec() from app storage. ENOENT on an existing
    // file: its #! interpreter is missing (Android has no /usr/bin/env, /bin/sh).
    // ENOEXEC: no usable interpreter line. Anything else passes through.
    if (errno != EACCES && errno != ENOEXEC && !(errno == ENOENT && path && access(path, F_OK) == 0)) return rc;
    int saved = errno;
    if (!path) { errno = saved; return rc; }

    char head[256];
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) { errno = saved; return rc; }
    ssize_t n = read(fd, head, sizeof head - 1);
    // EACCES: Android won't exec from app storage. ENOENT: the program's loader (/lib/ld-musl-…) doesn't exist.
    if (n >= 4 && memcmp(head, ELFMAG, SELFMAG) == 0 && (saved == EACCES || saved == ENOENT)) {
        rc = exec_elf(fd, path, argv, envp, saved);
        int exec_errno = errno;
        close(fd);
        errno = exec_errno;
        return rc;
    }
    close(fd);
    if (n < 3 || head[0] != '#' || head[1] != '!') { errno = saved; return rc; }
    head[n] = 0;
    char *nl = strchr(head, '\n');
    if (!nl && n == (ssize_t)(sizeof head - 1)) {
        // A shebang longer than the buffer would be cut mid-token: refuse instead of guessing.
        errno = ENOEXEC;
        return -1;
    }
    if (nl) *nl = 0;
    if (nl && nl > head && nl[-1] == '\r') nl[-1] = 0;

    // "#!<interp> [arg]" — like Linux, everything after the first space is one argument.
    char *p = head + 2;
    while (*p == ' ' || *p == '\t') ++p;
    char *interp = p;
    while (*p && *p != ' ' && *p != '\t') ++p;
    char *arg = NULL;
    if (*p) { *p++ = 0; while (*p == ' ' || *p == '\t') ++p; if (*p) arg = p; }

    // "#!/usr/bin/env node": the program is the argument (ignore env's -S etc).
    const char *base = strrchr(interp, '/');
    if (strcmp(base ? base + 1 : interp, "env") == 0 && arg) {
        if (strncmp(arg, "-S ", 3) == 0) arg += 3;
        interp = arg;
        char *sp = strchr(arg, ' ');
        if (sp) { *sp = 0; arg = sp + 1; while (*arg == ' ') ++arg; if (!*arg) arg = NULL; }
        else arg = NULL;
    }

    char resolved[PATH_MAX];
    if (resolve_interpreter(interp, envp, resolved) != 0) { errno = ENOENT; return -1; }

    int argc = 0;
    while (argv && argv[argc]) ++argc;
    if (argc + 4 > MAX_EXEC_ARGS) { errno = E2BIG; return -1; }
    char *nargv[MAX_EXEC_ARGS];
    int i = 0;
    nargv[i++] = (char *)interp;
    if (arg) nargv[i++] = arg;
    nargv[i++] = (char *)path;
    for (int k = 1; k < argc; ++k) nargv[i++] = argv[k];
    nargv[i] = NULL;
    rc = real(resolved, nargv, envp);
    return rc;
}
