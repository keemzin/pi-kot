package com.pikot.android

import android.content.Context
import android.system.Os
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.ZipInputStream

/**
 * Manages the on-device Linux userland (Termux binaries packaged as lib*.so in
 * nativeLibraryDir) and the bundled @pi-kot/server + @pi-kot/client runtime.
 *
 * targetSdk 29+ only permits exec() from nativeLibraryDir, so executables are
 * shipped as libx_<name>.so and symlinked into filesDir/usr/bin at startup.
 */
class PikotRuntime private constructor(private val ctx: Context) {

    companion object {
        const val PORT = 3333
        const val BASE_URL = "http://127.0.0.1:$PORT"
        const val HEALTH_URL = "$BASE_URL/api/v1/health"

        @Volatile
        private var instance: PikotRuntime? = null

        fun get(ctx: Context): PikotRuntime =
            instance ?: synchronized(this) {
                instance ?: PikotRuntime(ctx.applicationContext).also { instance = it }
            }

        private val BIN_LINKS = mapOf(
            "node" to "libx_node.so",
            "bash" to "libx_bash.so",
            "git" to "libx_git.so",
            "rg" to "libx_rg.so",
            "fd" to "libx_fd.so",
            "curl" to "libx_curl.so",
            "ssh" to "libx_ssh.so",
            "ssh-keygen" to "libx_ssh-keygen.so",
        )

        private val GIT_CORE_LINKS = mapOf(
            "git" to "libx_git.so",
            "git-upload-pack" to "libx_git.so",
            "git-receive-pack" to "libx_git.so",
            "git-upload-archive" to "libx_git.so",
            "git-remote-http" to "libx_git-remote-http.so",
            "git-remote-https" to "libx_git-remote-http.so",
        )
    }

    val nativeDir = File(ctx.applicationInfo.nativeLibraryDir)
    val usr = File(ctx.filesDir, "usr")
    val bin = File(usr, "bin")
    val gitCore = File(usr, "libexec/git-core")
    val home = File(ctx.filesDir, "home")
    val workspace = File(home, "workspace/default")
    val dataDir = File(home, ".pi-kot")
    val sessionDir = File(dataDir, "sessions")
    val piConfigDir = File(home, ".pi/agent")
    val tmp = File(ctx.cacheDir, "tmp")
    val appRoot = File(ctx.filesDir, "pikot")
    val serverEntry get() = File(appRoot, "bin/pi-kot.mjs")
    val clientDist get() = File(appRoot, "dist/client")
    val npmCli get() = File(appRoot, "npm/package/bin/npm-cli.js")
    val npxCli get() = File(appRoot, "npm/package/bin/npx-cli.js")
    val globalModules get() = File(usr, "lib/node_modules")
    val node get() = File(nativeDir, "libx_node.so")
    private val certs get() = File(usr, "etc/tls/cert.pem")
    private val piexec get() = File(nativeDir, "libpiexec.so")

    private val recentLogs = CopyOnWriteArrayList<String>()
    @Volatile
    private var logListener: ((String) -> Unit)? = null
    @Volatile
    private var prepared = false
    @Volatile
    private var serverProcess: Process? = null

    val isServerAlive: Boolean
        get() = serverProcess?.isAlive == true

    fun setLogListener(listener: ((String) -> Unit)?) {
        logListener = listener
        if (listener != null) {
            recentLogs.forEach(listener)
        }
    }

    fun getLogsSnapshot(): List<String> = recentLogs.toList()

    private fun log(line: String) {
        if (recentLogs.size >= 200) {
            recentLogs.removeAt(0)
        }
        recentLogs.add(line)
        logListener?.invoke(line)
    }

    @Synchronized
    fun prepare() {
        if (prepared) return
        log("Preparing pi-kot runtime…")
        extractAsset("usr-data", usr, wipe = false)
        extractAsset("pikot-bundle", appRoot, wipe = true)
        listOf(home, workspace, dataDir, sessionDir, piConfigDir, tmp, bin, gitCore, globalModules).forEach { it.mkdirs() }
        symlinkAll(bin, BIN_LINKS)
        symlinkAll(gitCore, GIT_CORE_LINKS)
        writeCliShims()
        prepared = true
        log("Runtime ready.")
    }

    @Synchronized
    fun startServer() {
        if (isServerAlive) return
        prepare()
        if (!node.exists()) {
            log("ERROR: missing ${node.path}")
            return
        }
        if (!serverEntry.exists()) {
            log("ERROR: missing ${serverEntry.path}")
            return
        }
        log("Starting pi-kot server on $BASE_URL…")
        val entryPath = runCatching { serverEntry.canonicalPath }.getOrDefault(serverEntry.path)
        val cwdDir = runCatching { workspace.canonicalFile }.getOrDefault(workspace)
        val pb = ProcessBuilder(node.path, entryPath)
            .directory(cwdDir)
            .redirectErrorStream(true)
        pb.environment().putAll(serverEnv())
        val proc = pb.start()
        serverProcess = proc

        Thread({
            try {
                proc.inputStream.bufferedReader().forEachLine { line ->
                    log(line)
                }
            } catch (_: Throwable) {
                // Stream closed on shutdown
            }
        }, "pikot-server-log").apply {
            isDaemon = true
            start()
        }

        Thread({
            val code = runCatching { proc.waitFor() }.getOrDefault(-1)
            log("pi-kot server exited with code $code")
        }, "pikot-server-wait").apply {
            isDaemon = true
            start()
        }
    }

    @Synchronized
    fun stopServer() {
        val proc = serverProcess ?: return
        serverProcess = null
        log("Stopping pi-kot server…")
        runCatching { proc.destroy() }
        runCatching {
            if (!proc.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)) {
                proc.destroyForcibly()
            }
        }
    }

    private fun serverEnv(): Map<String, String> {
        val env = mutableMapOf(
            "PATH" to "${bin.path}:/system/bin",
            "LD_LIBRARY_PATH" to nativeDir.path,
            "HOME" to runCatching { home.canonicalPath }.getOrDefault(home.path),
            "TMPDIR" to runCatching { tmp.canonicalPath }.getOrDefault(tmp.path),
            "PREFIX" to runCatching { usr.canonicalPath }.getOrDefault(usr.path),
            "SHELL" to File(bin, "bash").path,
            "LANG" to "en_US.UTF-8",
            "TERM" to "xterm-256color",
            "TERMINFO" to File(usr, "share/terminfo").path,
            "COLORTERM" to "truecolor",
            "SSL_CERT_FILE" to certs.path,
            "CURL_CA_BUNDLE" to certs.path,
            "GIT_SSL_CAINFO" to certs.path,
            "NODE_OPTIONS" to "--use-bundled-ca",
            "GIT_EXEC_PATH" to gitCore.path,
            "GIT_TEMPLATE_DIR" to File(usr, "share/git-core/templates").path,
            "GIT_CONFIG_NOSYSTEM" to "1",
            "GIT_SSH_COMMAND" to "${File(bin, "ssh").path} -F ${File(home, ".ssh/config").path}",
            "NODE_PATH" to runCatching { globalModules.canonicalPath }.getOrDefault(globalModules.path),
            "NPM_CONFIG_UPDATE_NOTIFIER" to "false",
            "NPM_CONFIG_FUND" to "false",
            "NPM_CONFIG_NODE_GYP" to File(bin, "node-gyp").path,
            // pi-kot server config
            "NODE_ENV" to "production",
            "HOST" to "127.0.0.1",
            "PORT" to PORT.toString(),
            "WORKSPACE_PATH" to runCatching { workspace.canonicalPath }.getOrDefault(workspace.path),
            "SESSION_DIR" to runCatching { sessionDir.canonicalPath }.getOrDefault(sessionDir.path),
            "FORGE_DATA_DIR" to runCatching { dataDir.canonicalPath }.getOrDefault(dataDir.path),
            "PI_CONFIG_DIR" to runCatching { piConfigDir.canonicalPath }.getOrDefault(piConfigDir.path),
            "CLIENT_DIST_PATH" to runCatching { clientDist.canonicalPath }.getOrDefault(clientDist.path),
            "SERVE_CLIENT" to "true",
            "PI_SKIP_VERSION_CHECK" to "1",
            "PI_TELEMETRY" to "0",
        )
        if (piexec.exists()) {
            env["LD_PRELOAD"] = piexec.path
        }
        return env
    }

    private fun writeCliShims() {
        val nodePath = node.path
        val npmPath = runCatching { npmCli.canonicalPath }.getOrDefault(npmCli.path)
        val npxPath = runCatching { npxCli.canonicalPath }.getOrDefault(npxCli.path)
        val shims = mapOf(
            "npm" to "exec \"$nodePath\" \"$npmPath\" \"\$@\"",
            "npx" to "exec \"$nodePath\" \"$npxPath\" \"\$@\"",
            // No C++ compiler on-device: skip node-gyp rebuilds during npm install.
            "node-gyp" to "echo \"[android] skipping node-gyp rebuild: \$*\" >&2; exit 0",
        )
        for ((name, body) in shims) {
            val f = File(bin, name)
            f.delete()
            f.writeText("#!/system/bin/sh\n$body\n")
            f.setExecutable(true, false)
        }
        // Make bundled npm's nested node-gyp helper executable if present.
        File(appRoot, "npm/package/bin/node-gyp-bin/node-gyp").takeIf { it.exists() }?.setExecutable(true, false)
    }

    private fun symlinkAll(dir: File, map: Map<String, String>) {
        for ((name, lib) in map) {
            val target = File(nativeDir, lib)
            if (!target.exists()) continue
            val link = File(dir, name)
            link.delete()
            Os.symlink(target.path, link.path)
        }
    }

    private fun extractAsset(name: String, dest: File, wipe: Boolean) {
        val want = ctx.assets.open("$name.version").bufferedReader().use { it.readText().trim() }
        val stamp = File(dest, ".$name.version")
        if (stamp.exists() && stamp.readText().trim() == want) return

        log("Extracting $name ($want)…")
        if (wipe) dest.deleteRecursively()
        dest.mkdirs()
        val root = dest.canonicalPath + File.separator
        var count = 0
        ZipInputStream(ctx.assets.open("$name.zip").buffered()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                val out = File(dest, entry.name)
                require(out.canonicalPath.startsWith(root)) { "Unsafe zip entry: ${entry.name}" }
                if (entry.isDirectory) {
                    out.mkdirs()
                } else {
                    out.parentFile?.mkdirs()
                    out.outputStream().use { zip.copyTo(it) }
                    count++
                }
            }
        }
        stamp.writeText(want)
        log("Extracted $name ($count files)")
    }
}
