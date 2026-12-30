# Third-Party Notices (`android/`)

This experimental Android wrapper adapts build scripts and native-packaging glue from:

- **[Saturn Agent](https://github.com/gouravraghuwanshi/saturn-agent)** (Apache-2.0)
  - `runtime/import_termux.py`, `runtime/termux-releases.gpg`, `runtime/termux.lock.json`
  - `app/src/main/cpp/CMakeLists.txt`, `app/src/main/cpp/piexec.c`
  - Gradle wrapper (`gradlew`, `gradlew.bat`, `gradle/wrapper/*`)
  - `node-pty` Android NDK cross-compile flags (`runtime/build-pikot-bundle.sh`)
- **[Termux](https://termux.dev)** prebuilt `aarch64` packages (downloaded & verified at build time; keep their respective licenses)
- **[Pi Coding Agent](https://pi.dev)** (`@earendil-works/pi-coding-agent`, bundled via npm)
