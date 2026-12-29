import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Folder,
  ChevronRight,
  Plus,
  ArrowLeft,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  Home,
  Check,
  X,
  FolderPlus,
  Loader2,
  Server,
  KeyRound,
} from "lucide-react";
import {
  fetchHomeDir,
  listDir,
  createProjectAPI,
  cloneRepo,
  createFsDir,
  listSshHosts,
  testRemoteProject,
  bootstrapSshKeyAPI,
  listRemoteDirAPI,
  createRemoteProjectAPI,
} from "../lib/api-client";
import type {
  FsEntry,
  CloneRepoRequest,
  SshConfigHost,
} from "../lib/api-client";
import { useSessionStore } from "../stores/session-store";

interface AddProjectDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Resolve ~/ prefix to the actual home directory path. */
function resolveTilde(path: string, homeDir: string): string {
  if (path === "~") return homeDir;
  if (path.startsWith("~/")) return homeDir + path.slice(1);
  return path;
}

/** Get the directory portion of a display path (e.g. "~/foo/bar" → "~/foo/"). */
function getBrowseDir(displayPath: string): string {
  if (displayPath.endsWith("/")) return displayPath;
  const i = displayPath.lastIndexOf("/");
  return i >= 0 ? displayPath.slice(0, i + 1) : displayPath;
}

/** Get the trailing segment after the last /. */
function getLeaf(displayPath: string): string {
  if (displayPath.endsWith("/")) return "";
  const i = displayPath.lastIndexOf("/");
  return i >= 0 ? displayPath.slice(i + 1) : displayPath;
}

/**
 * Extract a human-readable repo name from a git clone URL.
 * Examples:
 *   https://github.com/user/repo.git      → repo
 *   https://github.com/user/repo           → repo
 *   git@github.com:user/my-repo.git        → my-repo
 *   https://gitlab.com/group/subgroup/proj → proj
 */
function deriveNameFromUrl(url: string): string {
  try {
    // Strip trailing .git
    const cleaned = url.replace(/\.git$/, "");
    // Handle both https:// and git@ ssh-style URLs
    const lastSegment = cleaned.split("/").filter(Boolean).pop() || "";
    // For ssh-style (git@host:path), the path may be colon-separated
    const afterColon = lastSegment.split(":").filter(Boolean).pop() || "";
    return afterColon || lastSegment;
  } catch {
    return "";
  }
}

export function AddProjectDialog({ open, onClose }: AddProjectDialogProps) {
  const [homeDir, setHomeDir] = useState("");
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [isContainer, setIsContainer] = useState(false);
  const [path, setPath] = useState("~/");
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [hoverIdx, setHoverIdx] = useState(0);
  const [showHidden, setShowHidden] = useState(false);
  const [cloneMode, setCloneMode] = useState(false);
  const [remoteMode, setRemoteMode] = useState(false);
  const [cloneUrl, setCloneUrl] = useState("");
  const [cloneToCustomPath, setCloneToCustomPath] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [sshHosts, setSshHosts] = useState<SshConfigHost[]>([]);
  const [sshHost, setSshHost] = useState("");
  const [sshUser, setSshUser] = useState("");
  const [sshPort, setSshPort] = useState("");
  const [sshKeyPath, setSshKeyPath] = useState("");
  const [sshShowBootstrap, setSshShowBootstrap] = useState(false);
  const [sshPassword, setSshPassword] = useState("");
  const [sshShowPassword, setSshShowPassword] = useState(false);
  const [sshAddToConfig, setSshAddToConfig] = useState(false);
  const [sshConfigAlias, setSshConfigAlias] = useState("");
  const [sshBootstrapping, setSshBootstrapping] = useState(false);
  const [sshBootstrapNote, setSshBootstrapNote] = useState<string | undefined>();
  const [sshRemotePath, setSshRemotePath] = useState("");
  const [sshProjectName, setSshProjectName] = useState("");
  const [sshTesting, setSshTesting] = useState(false);
  const [sshConnected, setSshConnected] = useState<{ hostname: string; home: string } | null>(null);
  const [sshBrowsePath, setSshBrowsePath] = useState("");
  const [sshEntries, setSshEntries] = useState<FsEntry[]>([]);
  const [sshBrowsing, setSshBrowsing] = useState(false);
  const [sshShowHidden, setSshShowHidden] = useState(false);
  const [sshAdding, setSshAdding] = useState(false);
  const [adding, setAdding] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const cloneInputRef = useRef<HTMLInputElement>(null);
  const newFolderInputRef = useRef<HTMLInputElement>(null);
  const remoteReqIdRef = useRef(0);
  const projects = useSessionStore((s) => s.projects);
  const loadProjects = useSessionStore((s) => s.loadProjects);
  const setActiveProject = useSessionStore((s) => s.setActiveProject);

  // ---- existing projects set for already-added detection ----
  const existingPathSet = useMemo(() => {
    return new Set(
      projects
        .map((p) => (p.path ? p.path.replace(/\/+$/, "") : ""))
        .filter(Boolean),
    );
  }, [projects]);

  const remoteKey = useCallback(
    (host: string, remotePath: string, user?: string, port?: number) => {
      const normalizedPath = remotePath.trim().replace(/\/+$/, "") || "/";
      return `${user?.trim() ?? ""}@${host.trim()}:${port ?? ""}:${normalizedPath}`;
    },
    [],
  );

  const existingRemoteSet = useMemo(() => {
    const set = new Set<string>();
    for (const p of projects) {
      if (p.remote?.type === "ssh") {
        set.add(remoteKey(p.remote.host, p.remote.remotePath, p.remote.user, p.remote.port));
      }
    }
    return set;
  }, [projects, remoteKey]);

  // ---- reset on open ----
  useEffect(() => {
    if (!open) return;
    let dead = false;
    setPath("~/");
    setCloneUrl("");
    setCloneMode(false);
    setRemoteMode(false);
    setSshHost("");
    setSshUser("");
    setSshPort("");
    setSshKeyPath("");
    setSshShowBootstrap(false);
    setSshPassword("");
    setSshShowPassword(false);
    setSshAddToConfig(false);
    setSshConfigAlias("");
    setSshBootstrapping(false);
    setSshBootstrapNote(undefined);
    setSshRemotePath("");
    setSshProjectName("");
    setSshTesting(false);
    setSshConnected(null);
    setSshBrowsePath("");
    setSshEntries([]);
    setSshBrowsing(false);
    setSshShowHidden(false);
    setSshAdding(false);
    remoteReqIdRef.current += 1;
    listSshHosts()
      .then((res) => {
        if (!dead) setSshHosts(res.hosts ?? []);
      })
      .catch(() => {
        if (!dead) setSshHosts([]);
      });
    setShowHidden(false);
    setHoverIdx(0);
    setError(undefined);
    setAdding(false);
    setCloning(false);
    setCreatingFolder(false);
    setNewFolderName("");
    setIsCreatingFolder(false);

    fetchHomeDir()
      .then((res) => {
        if (!dead) {
          setHomeDir(res.home);
          if (res.workspace) {
            setWorkspaceDir(res.workspace);
          }
          if (res.isContainer) {
            setIsContainer(true);
            const wsPath = (res.workspace || "/workspace").replace(/\/+$/, "") + "/";
            setPath(wsPath);
          }
          requestAnimationFrame(() => inputRef.current?.focus());
        }
      })
      .catch(() => {
        if (!dead) {
          setHomeDir("/");
          requestAnimationFrame(() => inputRef.current?.focus());
        }
      });

    return () => {
      dead = true;
    };
  }, [open]);

  // ---- auto focus input when mode changes ----
  useEffect(() => {
    if (!open) return;
    if (cloneMode) {
      requestAnimationFrame(() => cloneInputRef.current?.focus());
    } else {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [cloneMode, open]);

  // ---- global Escape dismiss ----
  useEffect(() => {
    if (!open) return;
    const handleGlobalKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !creatingFolder) {
        onClose();
      }
    };
    document.addEventListener("keydown", handleGlobalKey);
    return () => document.removeEventListener("keydown", handleGlobalKey);
  }, [open, creatingFolder, onClose]);

  // ---- resolved directory to browse ----
  const browseDir = useMemo(
    () => (homeDir ? resolveTilde(getBrowseDir(path), homeDir) : ""),
    [path, homeDir],
  );

  // ---- load directory entries ----
  useEffect(() => {
    if (!open || !browseDir) {
      setEntries([]);
      return;
    }
    let dead = false;
    setLoading(true);
    setError(undefined);

    listDir(browseDir)
      .then((list) => {
        if (!dead) setEntries(list);
      })
      .catch((err) => {
        if (!dead) {
          setEntries([]);
          setError(err instanceof Error ? err.message : "Failed to load directory");
        }
      })
      .finally(() => {
        if (!dead) setLoading(false);
      });

    return () => {
      dead = true;
    };
  }, [open, browseDir]);

  // ---- filtered entries ----
  const leafFilter = getLeaf(path);
  const filtered = useMemo(() => {
    const lower = leafFilter.toLowerCase();
    const showAll = showHidden || leafFilter.startsWith(".");
    return entries.filter(
      (e) =>
        e.isDirectory &&
        (showAll || !e.name.startsWith(".")) &&
        e.name.toLowerCase().startsWith(lower),
    );
  }, [entries, leafFilter, showHidden]);

  useEffect(() => {
    setHoverIdx(0);
  }, [filtered.length]);

  const hasParent = path !== "~/" && path !== "/";
  const absolutePath = useMemo(
    () => (homeDir ? resolveTilde(path.replace(/\/+$/, ""), homeDir) : ""),
    [path, homeDir],
  );

  const isCurrentAdded = useMemo(() => {
    if (!absolutePath) return false;
    return existingPathSet.has(absolutePath.replace(/\/+$/, ""));
  }, [absolutePath, existingPathSet]);

  // ---- breadcrumbs for currently browsed directory ----
  const breadcrumbs = useMemo(() => {
    const browsePart = getBrowseDir(path);
    if (!browsePart) return [];

    if (browsePart.startsWith("~/") || browsePart === "~") {
      const items: Array<{ label: string; targetPath: string; isLast: boolean }> = [
        { label: "~", targetPath: "~/", isLast: browsePart === "~" || browsePart === "~/" },
      ];
      const remainder = browsePart.replace(/^~\/?/, "").replace(/\/+$/, "");
      if (remainder) {
        const segments = remainder.split("/").filter(Boolean);
        let accumulated = "~";
        for (let i = 0; i < segments.length; i++) {
          accumulated += "/" + segments[i];
          items.push({
            label: segments[i],
            targetPath: accumulated + "/",
            isLast: i === segments.length - 1,
          });
        }
      }
      return items;
    }

    if (browsePart.startsWith("/")) {
      const items: Array<{ label: string; targetPath: string; isLast: boolean }> = [
        { label: "/", targetPath: "/", isLast: browsePart === "/" },
      ];
      const segments = browsePart.split("/").filter(Boolean);
      let accumulated = "";
      for (let i = 0; i < segments.length; i++) {
        accumulated += "/" + segments[i];
        items.push({
          label: segments[i],
          targetPath: accumulated + "/",
          isLast: i === segments.length - 1,
        });
      }
      return items;
    }

    return [{ label: browsePart, targetPath: browsePart, isLast: true }];
  }, [path]);

  // ---- navigation ----
  const enterDir = useCallback(
    (entryPath: string) => {
      const rel = entryPath.startsWith(homeDir)
        ? "~" + entryPath.slice(homeDir.length)
        : entryPath;
      setPath(rel + "/");
    },
    [homeDir],
  );

  const goUp = useCallback(() => {
    const dir = getBrowseDir(path.replace(/\/+$/, ""));
    const trimmed = dir.replace(/\/+$/, "");
    if (trimmed === "~" || trimmed === "") {
      const parentOfHome = homeDir ? homeDir.split("/").slice(0, -1).join("/") || "/" : "/";
      const rel = parentOfHome === "/" ? "/" : "~" + parentOfHome.slice(homeDir.lastIndexOf("/"));
      setPath(rel.endsWith("/") ? rel : rel + "/");
      return;
    }
    const i = trimmed.lastIndexOf("/");
    const parent = i >= 0 ? trimmed.slice(0, i + 1) : "/";
    setPath(parent);
  }, [path, homeDir]);

  // ---- folder creation ----
  const startCreateFolder = useCallback(() => {
    setCreatingFolder(true);
    setNewFolderName("");
    setError(undefined);
    requestAnimationFrame(() => {
      newFolderInputRef.current?.focus();
    });
  }, []);

  const cancelCreateFolder = useCallback(() => {
    setCreatingFolder(false);
    setNewFolderName("");
    inputRef.current?.focus();
  }, []);

  const handleCreateFolder = useCallback(async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed || !browseDir || isCreatingFolder) return;
    setIsCreatingFolder(true);
    setError(undefined);
    try {
      const res = await createFsDir(browseDir, trimmed);
      setCreatingFolder(false);
      setNewFolderName("");
      const updatedList = await listDir(browseDir);
      setEntries(updatedList);
      enterDir(res.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create folder");
    } finally {
      setIsCreatingFolder(false);
    }
  }, [newFolderName, browseDir, isCreatingFolder, enterDir]);

  // ---- quick-add project from entry ----
  const quickAdd = useCallback(
    async (entryPath: string) => {
      try {
        const name = entryPath.split("/").filter(Boolean).pop() || "unnamed";
        const newProj = await createProjectAPI(name, entryPath);
        await loadProjects();
        if (newProj?.id) {
          setActiveProject(newProj.id);
        } else {
          const state = useSessionStore.getState();
          const last = state.projects[state.projects.length - 1];
          if (last) setActiveProject(last.id);
        }
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to add project");
      }
    },
    [loadProjects, setActiveProject, onClose],
  );

  // ---- add current path ----
  const addCurrent = useCallback(async () => {
    if (!absolutePath || adding || isCurrentAdded) return;
    setAdding(true);
    setError(undefined);
    try {
      const name = absolutePath.split("/").filter(Boolean).pop() || "unnamed";
      const newProj = await createProjectAPI(name, absolutePath);
      await loadProjects();
      if (newProj?.id) {
        setActiveProject(newProj.id);
      } else {
        const state = useSessionStore.getState();
        const last = state.projects[state.projects.length - 1];
        if (last) setActiveProject(last.id);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add project");
    } finally {
      setAdding(false);
    }
  }, [absolutePath, adding, isCurrentAdded, loadProjects, setActiveProject, onClose]);

  // ---- clone ----
  const handleClone = useCallback(() => {
    if (!cloneUrl.trim() || !absolutePath || cloning) return;
    setCloning(true);
    setError(undefined);

    // Derive folder/project name from the clone URL, not from the browse path
    const folderName = deriveNameFromUrl(cloneUrl.trim()) || "repo";
    const payload: CloneRepoRequest = {
      url: cloneUrl.trim(),
      folderName,
      projectName: folderName,
    };
    // When custom-path toggle is on, clone into the browsed dir as a subfolder
    if (cloneToCustomPath) {
      payload.targetPath = absolutePath.replace(/\/+$/, "") + "/" + folderName;
    }
    let createdProjectId: string | undefined;
    cloneRepo(
      payload,
      (event) => {
        switch (event.type) {
          case "project_created":
            createdProjectId = event.id;
            break;
          case "done":
            loadProjects().then(() => {
              if (createdProjectId) {
                setActiveProject(createdProjectId);
              } else {
                const state = useSessionStore.getState();
                const last = state.projects[state.projects.length - 1];
                if (last) setActiveProject(last.id);
              }
              onClose();
            });
            setCloning(false);
            break;
          case "error":
            setError(event.message);
            setCloning(false);
            break;
        }
      },
      (err) => {
        setError(err.message);
        setCloning(false);
      },
    );
  }, [cloneUrl, absolutePath, cloneToCustomPath, cloning, loadProjects, setActiveProject, onClose]);

  // ---- keyboard ----
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      const input = inputRef.current;
      const isCursorAtStart =
        input != null && input.selectionStart === 0 && input.selectionEnd === 0;
      const isCursorAtEnd =
        input != null &&
        input.selectionStart === path.length &&
        input.selectionEnd === path.length;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHoverIdx((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHoverIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" || e.key === "Tab") {
        if (filtered.length > 0 && hoverIdx >= 0 && hoverIdx < filtered.length) {
          e.preventDefault();
          const entry = filtered[hoverIdx];
          if (leafFilter && !entry.name.startsWith(leafFilter)) {
            setPath(getBrowseDir(path) + entry.name + "/");
          } else {
            enterDir(entry.path);
          }
        }
      } else if (e.key === "ArrowRight") {
        if (isCursorAtEnd && filtered.length > 0 && hoverIdx >= 0 && hoverIdx < filtered.length) {
          e.preventDefault();
          enterDir(filtered[hoverIdx].path);
        }
      } else if (e.key === "ArrowLeft") {
        if (isCursorAtStart && hasParent) {
          e.preventDefault();
          goUp();
        }
      } else if (e.key === "Backspace" && !path) {
        e.preventDefault();
        onClose();
      }
    },
    [filtered, hoverIdx, leafFilter, path, enterDir, goUp, hasParent, onClose],
  );

  const buildRemoteCreds = useCallback(() => {
    const portNum = sshPort.trim() ? Number.parseInt(sshPort.trim(), 10) : undefined;
    return {
      host: sshHost.trim(),
      ...(sshUser.trim() ? { user: sshUser.trim() } : {}),
      ...(portNum && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535
        ? { port: portNum }
        : {}),
      ...(sshKeyPath.trim() ? { keyPath: sshKeyPath.trim() } : {}),
    };
  }, [sshHost, sshUser, sshPort, sshKeyPath]);

  const resetRemoteConnection = useCallback(() => {
    remoteReqIdRef.current += 1;
    setSshConnected(null);
    setSshBrowsePath("");
    setSshEntries([]);
    setSshBrowsing(false);
    setSshRemotePath("");
    setError(undefined);
  }, []);

  const loadRemoteDir = useCallback(
    async (targetPath?: string) => {
      if (!sshHost.trim()) return;
      const reqId = ++remoteReqIdRef.current;
      setSshBrowsing(true);
      setError(undefined);
      try {
        const res = await listRemoteDirAPI({
          ...buildRemoteCreds(),
          ...(targetPath?.trim() ? { path: targetPath.trim() } : {}),
        });
        if (reqId !== remoteReqIdRef.current) return;
        if (!res.ok) {
          setError(res.error ?? "Failed to list remote directory");
          return;
        }
        setSshBrowsePath(res.path);
        setSshRemotePath(res.path);
        setSshEntries(res.entries);
        setSshConnected((prev) =>
          prev ? { ...prev, home: res.home || prev.home } : prev,
        );
      } catch (err) {
        if (reqId !== remoteReqIdRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to list remote directory");
      } finally {
        if (reqId === remoteReqIdRef.current) setSshBrowsing(false);
      }
    },
    [sshHost, buildRemoteCreds],
  );

  const handleConnectRemote = useCallback(async (overrideKeyPath?: string) => {
    if (!sshHost.trim()) return;
    const reqId = ++remoteReqIdRef.current;
    setSshTesting(true);
    setError(undefined);
    try {
      const baseCreds = buildRemoteCreds();
      const creds = overrideKeyPath ? { ...baseCreds, keyPath: overrideKeyPath } : baseCreds;
      const res = await testRemoteProject(creds);
      if (reqId !== remoteReqIdRef.current) return;
      if (!res.ok) {
        setError(res.error ?? "SSH connection failed");
        return;
      }
      const home = res.home || res.resolvedPath || "/";
      setSshConnected({ hostname: res.hostname || sshHost.trim(), home });
      setSshBrowsePath(home);
      setSshRemotePath(home);
      setSshEntries([]);
      setSshBrowsing(true);

      const listRes = await listRemoteDirAPI({ ...creds, path: home });
      if (reqId !== remoteReqIdRef.current) return;
      if (!listRes.ok) {
        setError(listRes.error ?? "Connected, but failed to list remote directory");
        return;
      }
      setSshBrowsePath(listRes.path);
      setSshRemotePath(listRes.path);
      setSshEntries(listRes.entries);
    } catch (err) {
      if (reqId !== remoteReqIdRef.current) return;
      setError(err instanceof Error ? err.message : "SSH connection failed");
    } finally {
      if (reqId === remoteReqIdRef.current) {
        setSshTesting(false);
        setSshBrowsing(false);
      }
    }
  }, [sshHost, buildRemoteCreds]);

  const handleBootstrapSshKey = useCallback(async () => {
    const host = sshHost.trim();
    const user = sshUser.trim();
    const password = sshPassword;
    if (!host || !user || !password) {
      setError("Host, username, and one-time password are required to set up an SSH key.");
      return;
    }
    setSshBootstrapping(true);
    setError(undefined);
    setSshBootstrapNote(undefined);
    const portNum = sshPort.trim() ? Number(sshPort.trim()) : undefined;
    try {
      const res = await bootstrapSshKeyAPI({
        host,
        user,
        ...(portNum && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? { port: portNum } : {}),
        password,
        ...(sshKeyPath.trim() ? { keyPath: sshKeyPath.trim() } : {}),
        ...(sshAddToConfig && sshConfigAlias.trim() ? { sshConfigAlias: sshConfigAlias.trim() } : {}),
      });
      if (!res.ok || !res.keyPath) {
        setError(res.error ?? "Failed to install SSH key");
        return;
      }
      setSshKeyPath(res.keyPath);
      setSshShowBootstrap(false);
      const parts = [
        res.keyCreated ? "Generated & installed key" : res.alreadyAuthorized ? "Key already authorized" : "Installed existing key",
        `(${res.keyPath})`,
      ];
      if (sshAddToConfig && sshConfigAlias.trim()) {
        if (res.sshConfigAdded) parts.push(`• Added alias "${sshConfigAlias.trim()}" to ~/.ssh/config`);
        else if (res.sshConfigReason === "already_exists") parts.push(`• Alias "${sshConfigAlias.trim()}" already in ~/.ssh/config`);
      }
      setSshBootstrapNote(parts.join(" "));
      await handleConnectRemote(res.keyPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to install SSH key");
    } finally {
      // Never retain password in component state.
      setSshPassword("");
      setSshShowPassword(false);
      setSshBootstrapping(false);
    }
  }, [
    sshHost,
    sshUser,
    sshPort,
    sshPassword,
    sshKeyPath,
    sshAddToConfig,
    sshConfigAlias,
    handleConnectRemote,
  ]);

  const goUpRemote = useCallback(() => {
    if (!sshBrowsePath || sshBrowsePath === "/") return;
    const trimmed = sshBrowsePath.replace(/\/+$/, "");
    const idx = trimmed.lastIndexOf("/");
    const parent = idx <= 0 ? "/" : trimmed.slice(0, idx);
    void loadRemoteDir(parent);
  }, [sshBrowsePath, loadRemoteDir]);

  const filteredRemoteEntries = useMemo(() => {
    return sshEntries.filter((e) => sshShowHidden || !e.name.startsWith("."));
  }, [sshEntries, sshShowHidden]);

  const resolveRemoteTilde = useCallback(
    (rawPath: string) => {
      const trimmed = rawPath.trim();
      const home = sshConnected?.home || "";
      if (!home) return trimmed;
      if (trimmed === "~") return home;
      if (trimmed.startsWith("~/")) return `${home.replace(/\/+$/, "")}${trimmed.slice(1)}`;
      return trimmed;
    },
    [sshConnected],
  );

  const isCurrentRemoteAdded = useMemo(() => {
    if (!sshConnected || !sshRemotePath.trim()) return false;
    const creds = buildRemoteCreds();
    const resolved = resolveRemoteTilde(sshRemotePath);
    return existingRemoteSet.has(remoteKey(creds.host, resolved, creds.user, creds.port));
  }, [sshConnected, sshRemotePath, buildRemoteCreds, resolveRemoteTilde, existingRemoteSet, remoteKey]);

  const handleAddRemote = useCallback(
    async (overridePath?: string) => {
      const creds = buildRemoteCreds();
      const rawTarget = overridePath ?? sshRemotePath;
      const targetPath = resolveRemoteTilde(rawTarget);
      if (!creds.host || !targetPath) return;
      setSshAdding(true);
      setError(undefined);
      try {
        const project = await createRemoteProjectAPI({
          ...creds,
          remotePath: targetPath,
          ...(!overridePath && sshProjectName.trim() ? { name: sshProjectName.trim() } : {}),
        });
        await loadProjects();
        setActiveProject(project.id);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to add remote project");
      } finally {
        setSshAdding(false);
      }
    },
    [
      buildRemoteCreds,
      sshRemotePath,
      sshProjectName,
      resolveRemoteTilde,
      loadProjects,
      setActiveProject,
      onClose,
    ],
  );

  const inputFieldStyle: React.CSSProperties = {
    width: "100%",
    padding: "7px 10px",
    fontSize: "12px",
    borderRadius: "var(--radius-sm)",
    border: "1px solid var(--border)",
    background: "var(--bg-input, var(--bg-glass))",
    color: "var(--text-primary)",
    outline: "none",
    boxSizing: "border-box",
  };

  if (!open) return null;

  return (
    <div className="quick-pick-overlay" role="dialog" aria-modal="true">
      <div
        className="quick-pick-palette add-project-settings-panel"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="quick-pick-header settings-header">
          <div className="quick-pick-title-group">
            <span className="quick-pick-title">Add / Open Project</span>
            <span className="quick-pick-shortcut-badge">⌘O</span>
          </div>
          <button className="settings-close" onClick={onClose} title="Close (Esc)">
            <X size={16} />
          </button>
        </header>

        {/* Body */}
        <div className="add-project-dialog-body">
          {/* Mode toggle */}
          <div className="add-project-dialog-bar">
            <button
              className={"add-project-dialog-tab" + (!cloneMode && !remoteMode ? " active" : "")}
              onClick={() => {
                setCloneMode(false);
                setRemoteMode(false);
                setError(undefined);
              }}
            >
              <Folder size={14} />
              Browse
            </button>
            <button
              className={"add-project-dialog-tab" + (cloneMode && !remoteMode ? " active" : "")}
              onClick={() => {
                setCloneMode(true);
                setRemoteMode(false);
                setError(undefined);
              }}
            >
              <GitBranch size={14} />
              Clone
            </button>
            <button
              className={"add-project-dialog-tab" + (remoteMode ? " active" : "")}
              onClick={() => {
                setRemoteMode(true);
                setCloneMode(false);
                setError(undefined);
              }}
            >
              <Server size={14} />
              Remote (SSH)
            </button>
          </div>

          {remoteMode ? (
            !sshConnected ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "6px 0" }}>
                <div
                  style={{
                    fontSize: "11px",
                    lineHeight: 1.4,
                    padding: "7px 10px",
                    borderRadius: "var(--radius-sm)",
                    background: "rgba(245, 158, 11, 0.12)",
                    border: "1px solid rgba(245, 158, 11, 0.28)",
                    color: "#d97706",
                  }}
                >
                  <strong>Experimental:</strong> Remote SSH supports coding tools, remote <code>AGENTS.md</code>, File Explorer, Git panel, and a plain SSH login shell over a single multiplexed connection.
                </div>
                {sshHosts.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <label style={{ fontSize: "11px", color: "var(--text-dim)" }}>
                      From ~/.ssh/config
                    </label>
                    <select
                      style={inputFieldStyle}
                      value=""
                      onChange={(e) => {
                        const picked = sshHosts.find((h) => h.alias === e.target.value);
                        if (!picked) return;
                        setSshHost(picked.alias);
                        setSshUser(picked.user ?? "");
                        setSshPort(picked.port ? String(picked.port) : "");
                        setSshKeyPath(picked.identityFile ?? "");
                        resetRemoteConnection();
                      }}
                    >
                      <option value="">Select host alias…</option>
                      {sshHosts.map((h) => (
                        <option key={h.alias} value={h.alias}>
                          {h.alias}
                          {h.hostName ? ` (${h.user ? `${h.user}@` : ""}${h.hostName}${h.port ? `:${h.port}` : ""})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div style={{ display: "grid", gridTemplateColumns: "1fr 120px 80px", gap: "8px" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <label style={{ fontSize: "11px", color: "var(--text-dim)" }}>Host / Alias *</label>
                    <input
                      type="text"
                      style={inputFieldStyle}
                      value={sshHost}
                      onChange={(e) => {
                        setSshHost(e.target.value);
                        setError(undefined);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && sshHost.trim() && !sshTesting) {
                          e.preventDefault();
                          void handleConnectRemote();
                        }
                      }}
                      placeholder="my-server or 100.x.x.x"
                      spellCheck={false}
                      autoFocus
                    />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <label style={{ fontSize: "11px", color: "var(--text-dim)" }}>User</label>
                    <input
                      type="text"
                      style={inputFieldStyle}
                      value={sshUser}
                      onChange={(e) => setSshUser(e.target.value)}
                      placeholder="ubuntu"
                      spellCheck={false}
                    />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <label style={{ fontSize: "11px", color: "var(--text-dim)" }}>Port</label>
                    <input
                      type="text"
                      style={inputFieldStyle}
                      value={sshPort}
                      onChange={(e) => setSshPort(e.target.value.replace(/[^0-9]/g, ""))}
                      placeholder="22"
                      inputMode="numeric"
                    />
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  <label style={{ fontSize: "11px", color: "var(--text-dim)" }}>
                    Key path (optional)
                  </label>
                  <input
                    type="text"
                    style={inputFieldStyle}
                    value={sshKeyPath}
                    onChange={(e) => setSshKeyPath(e.target.value)}
                    placeholder="~/.ssh/id_ed25519 (default: agent/config)"
                    spellCheck={false}
                  />
                </div>

                {/* Optional one-time password SSH key bootstrap */}
                <div
                  style={{
                    borderRadius: "var(--radius-sm)",
                    border: "1px solid var(--border)",
                    background: "var(--bg-glass)",
                    padding: "8px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSshShowBootstrap((v) => {
                        if (v) {
                          setSshPassword("");
                          setSshShowPassword(false);
                        }
                        return !v;
                      });
                      setError(undefined);
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      background: "none",
                      border: "none",
                      padding: 0,
                      cursor: "pointer",
                      color: "var(--text-secondary)",
                      fontSize: "11.5px",
                      fontWeight: 500,
                      textAlign: "left",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                      <KeyRound size={13} style={{ color: "var(--accent-text)" }} />
                      <span>No SSH key yet? Set one up with a one-time password</span>
                    </span>
                    <span style={{ fontSize: "10px", color: "var(--text-dim)" }}>
                      {sshShowBootstrap ? "Hide" : "Set up"}
                    </span>
                  </button>

                  {sshShowBootstrap && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px", paddingTop: "2px" }}>
                      <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                        <label style={{ fontSize: "11px", color: "var(--text-dim)" }}>
                          Remote password (used once, never saved) *
                        </label>
                        <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                          <input
                            type={sshShowPassword ? "text" : "password"}
                            style={{ ...inputFieldStyle, paddingRight: "32px" }}
                            value={sshPassword}
                            onChange={(e) => setSshPassword(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && sshHost.trim() && sshUser.trim() && sshPassword && !sshBootstrapping) {
                                e.preventDefault();
                                void handleBootstrapSshKey();
                              }
                            }}
                            placeholder="Enter SSH password"
                            autoComplete="new-password"
                            spellCheck={false}
                          />
                          <button
                            type="button"
                            onClick={() => setSshShowPassword((v) => !v)}
                            title={sshShowPassword ? "Hide password" : "Show password"}
                            style={{
                              position: "absolute",
                              right: "6px",
                              background: "none",
                              border: "none",
                              padding: "2px",
                              cursor: "pointer",
                              color: "var(--text-dim)",
                              display: "inline-flex",
                            }}
                          >
                            {sshShowPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                          </button>
                        </div>
                      </div>

                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          fontSize: "11px",
                          color: "var(--text-secondary)",
                          cursor: "pointer",
                          userSelect: "none",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={sshAddToConfig}
                          onChange={(e) => setSshAddToConfig(e.target.checked)}
                        />
                        <span>Also add alias to <code>~/.ssh/config</code> for terminal <code>ssh</code></span>
                      </label>

                      {sshAddToConfig && (
                        <input
                          type="text"
                          style={inputFieldStyle}
                          value={sshConfigAlias}
                          onChange={(e) => setSshConfigAlias(e.target.value)}
                          placeholder="e.g. my-server"
                          spellCheck={false}
                        />
                      )}

                      <div style={{ fontSize: "10.5px", color: "var(--text-dim)", lineHeight: 1.4 }}>
                        Generates an <code>ed25519</code> key locally, adds it to the remote&apos;s <code>authorized_keys</code>, and immediately drops the password from memory.
                      </div>

                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="add-project-dialog-btn"
                          onClick={() => void handleBootstrapSshKey()}
                          disabled={!sshHost.trim() || !sshUser.trim() || !sshPassword || sshBootstrapping || sshTesting}
                          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                        >
                          {sshBootstrapping ? <Loader2 size={13} className="spin" /> : <KeyRound size={13} />}
                          <span>{sshBootstrapping ? "Installing key…" : "Install Key & Connect"}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {sshBootstrapNote && (
                  <div
                    style={{
                      fontSize: "11px",
                      padding: "6px 10px",
                      borderRadius: "var(--radius-sm)",
                      background: "rgba(16, 185, 129, 0.12)",
                      color: "#10b981",
                      lineHeight: 1.4,
                    }}
                  >
                    {sshBootstrapNote}
                  </div>
                )}

                <div style={{ fontSize: "11px", color: "var(--text-dim)", lineHeight: 1.4 }}>
                  Uses key/agent auth (<code>BatchMode=yes</code> on macOS/Linux, multiplexed). Connect first to browse remote folders.
                </div>

                {error && <div className="add-project-dialog-error">{error}</div>}

                <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "4px" }}>
                  <button
                    type="button"
                    className="add-project-dialog-btn"
                    onClick={() => void handleConnectRemote()}
                    disabled={!sshHost.trim() || sshTesting || sshBootstrapping}
                    style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                  >
                    {sshTesting ? <Loader2 size={13} className="spin" /> : <Server size={13} />}
                    <span>{sshTesting ? "Connecting…" : "Connect & Browse"}</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Connected host status bar */}
                <div
                  style={{
                    fontSize: "11px",
                    padding: "6px 10px",
                    borderRadius: "var(--radius-sm)",
                    background: "rgba(16, 185, 129, 0.12)",
                    color: "#10b981",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    marginBottom: "8px",
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                    <Check size={13} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      Connected to <strong>{sshConnected.hostname}</strong>
                      {sshUser.trim() ? ` (${sshUser.trim()}@${sshHost.trim()})` : ` (${sshHost.trim()})`}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="add-project-dialog-tool"
                    onClick={resetRemoteConnection}
                    style={{ padding: "2px 8px", fontSize: "11px", flexShrink: 0 }}
                  >
                    Change host
                  </button>
                </div>

                {/* Remote path bar with Mount button */}
                <div className="add-project-dialog-path-row">
                  <Server size={14} className="add-project-dialog-icon" />
                  <input
                    type="text"
                    value={sshRemotePath}
                    onChange={(e) => setSshRemotePath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const resolved = resolveRemoteTilde(sshRemotePath);
                        if (!resolved) return;
                        if (resolved !== sshBrowsePath) {
                          void loadRemoteDir(resolved);
                        } else if (!isCurrentRemoteAdded && !sshAdding) {
                          void handleAddRemote();
                        }
                      }
                    }}
                    placeholder="/home/ubuntu/my-project"
                    className="add-project-dialog-input"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className={
                      "add-project-dialog-btn" + (isCurrentRemoteAdded ? " already-added" : "")
                    }
                    onClick={() => void handleAddRemote()}
                    disabled={!sshRemotePath.trim() || sshAdding || isCurrentRemoteAdded}
                  >
                    {sshAdding ? (
                      "Mounting…"
                    ) : isCurrentRemoteAdded ? (
                      <>
                        <Check size={12} />
                        <span>Added</span>
                      </>
                    ) : (
                      "Mount"
                    )}
                  </button>
                </div>

                {/* Optional project name */}
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
                  <label style={{ fontSize: "11px", color: "var(--text-dim)", flexShrink: 0 }}>
                    Project name (optional)
                  </label>
                  <input
                    type="text"
                    style={{ ...inputFieldStyle, padding: "4px 8px", fontSize: "11px" }}
                    value={sshProjectName}
                    onChange={(e) => setSshProjectName(e.target.value)}
                    placeholder="Defaults to folder name"
                  />
                </div>

                {/* Remote toolbar */}
                <div className="add-project-dialog-tools">
                  <button
                    type="button"
                    className="add-project-dialog-tool"
                    onClick={() => void loadRemoteDir(sshConnected.home)}
                    disabled={sshBrowsing || sshBrowsePath === sshConnected.home}
                    title={`Home (${sshConnected.home})`}
                  >
                    <Home size={13} />
                  </button>
                  <button
                    type="button"
                    className="add-project-dialog-tool"
                    onClick={goUpRemote}
                    disabled={sshBrowsing || !sshBrowsePath || sshBrowsePath === "/"}
                    title="Go up (..)"
                  >
                    <ArrowLeft size={13} />
                    <span>..</span>
                  </button>
                  <button
                    type="button"
                    className="add-project-dialog-tool"
                    onClick={() => setSshShowHidden((v) => !v)}
                    title={sshShowHidden ? "Hide hidden folders" : "Show hidden folders"}
                  >
                    {sshShowHidden ? <EyeOff size={13} /> : <Eye size={13} />}
                    <span>{sshShowHidden ? "Hide" : "Hidden"}</span>
                  </button>
                  <span
                    style={{
                      fontSize: "11px",
                      color: "var(--text-dim)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      marginLeft: "4px",
                    }}
                    title={sshBrowsePath}
                  >
                    {sshBrowsePath}
                  </span>
                </div>

                {error && <div className="add-project-dialog-error">{error}</div>}

                {/* Remote directory list */}
                <div className="add-project-dialog-list">
                  {sshBrowsing ? (
                    <div className="add-project-dialog-empty">
                      <Loader2 size={14} className="spin" style={{ marginRight: "6px" }} />
                      Loading remote folders…
                    </div>
                  ) : filteredRemoteEntries.length === 0 ? (
                    <div className="add-project-dialog-empty">No subdirectories</div>
                  ) : (
                    filteredRemoteEntries.map((entry) => {
                      const creds = buildRemoteCreds();
                      const isAdded = existingRemoteSet.has(
                        remoteKey(creds.host, entry.path, creds.user, creds.port),
                      );
                      return (
                        <div
                          key={entry.path}
                          className="add-project-dialog-entry"
                          onClick={() => void loadRemoteDir(entry.path)}
                        >
                          <ChevronRight size={14} className="add-project-dialog-entry-arrow" />
                          <Folder size={14} className="add-project-dialog-entry-folder" />
                          <span className="add-project-dialog-entry-name">{entry.name}</span>
                          {entry.isGitRepo && (
                            <span className="add-project-dialog-git-badge" title="Git repository">
                              <GitBranch size={10} />
                              <span>git</span>
                            </span>
                          )}
                          {isAdded ? (
                            <span
                              className="add-project-dialog-entry-added-pill"
                              title="Already added as remote project"
                            >
                              <Check size={11} />
                              <span>Added</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="add-project-dialog-entry-add"
                              disabled={sshAdding}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleAddRemote(entry.path);
                              }}
                              title={`Mount ${entry.name}`}
                            >
                              <Plus size={14} />
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )
          ) : (
          <>
          {/* Clone URL */}
          {cloneMode && (
            <div className="add-project-dialog-clone-row">
              <Globe size={14} className="add-project-dialog-icon" />
              <input
                ref={cloneInputRef}
                type="text"
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
                placeholder="https://github.com/user/repo.git"
                className="add-project-dialog-input"
                style={{ paddingLeft: "30px" }}
                spellCheck={false}
              />
            </div>
          )}

          {/* Clone destination toggle */}
          {cloneMode && (
            <div className="add-project-dialog-clone-dest">
              <label className="add-project-dialog-toggle">
                <input
                  type="checkbox"
                  checked={cloneToCustomPath}
                  onChange={(e) => setCloneToCustomPath(e.target.checked)}
                />
                <span className="add-project-dialog-toggle-track">
                  <span className="add-project-dialog-toggle-knob" />
                </span>
                <span className="add-project-dialog-toggle-label">
                  {cloneToCustomPath ? "Clone to custom path" : "Clone to workspace"}
                </span>
              </label>
            </div>
          )}

          {/* Path with Add/Clone button */}
          <div className="add-project-dialog-path-row">
            <Folder size={14} className="add-project-dialog-icon" />
            <input
              ref={inputRef}
              type="text"
              value={path}
              onChange={(e) => {
                const val = e.target.value;
                const trimmed = val.trim();
                if (
                  /^(https?:\/\/|git@).*\.git$/i.test(trimmed) ||
                  /^(https?:\/\/(github|gitlab|bitbucket)\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/i.test(trimmed)
                ) {
                  setCloneMode(true);
                  setCloneUrl(trimmed);
                  return;
                }
                setPath(val.replace(/\\/g, "/"));
              }}
              onKeyDown={onKeyDown}
              placeholder="Type path or paste Git repo URL…"
              className="add-project-dialog-input"
              spellCheck={false}
            />
            <button
              className={
                "add-project-dialog-btn" +
                (!cloneMode && isCurrentAdded ? " already-added" : "")
              }
              disabled={
                cloneMode
                  ? !cloneUrl.trim() || !absolutePath || cloning
                  : !absolutePath || adding || isCurrentAdded
              }
              onClick={cloneMode ? handleClone : addCurrent}
            >
              {cloneMode ? (
                cloning ? "Cloning…" : "Clone & Add"
              ) : adding ? (
                "Adding…"
              ) : isCurrentAdded ? (
                <>
                  <Check size={12} />
                  <span>Added</span>
                </>
              ) : (
                "Add"
              )}
            </button>
          </div>

          {/* Toolbar */}
          <div className="add-project-dialog-tools">
            {workspaceDir && (
              <button
                className="add-project-dialog-tool"
                onClick={() => setPath(workspaceDir.replace(/\/+$/, "") + "/")}
                disabled={path === workspaceDir.replace(/\/+$/, "") + "/"}
                title={`Workspace (${workspaceDir})`}
              >
                <Folder size={13} />
                <span>Workspace</span>
              </button>
            )}
            <button
              className="add-project-dialog-tool"
              onClick={() => setPath("~/")}
              disabled={path === "~/"}
              title="Home directory (~)"
            >
              <Home size={13} />
            </button>
            <button
              className="add-project-dialog-tool"
              onClick={goUp}
              disabled={!hasParent}
              title="Go up (..)"
            >
              <ArrowLeft size={13} />
              <span>..</span>
            </button>
            <button
              className={"add-project-dialog-tool" + (creatingFolder ? " active" : "")}
              onClick={creatingFolder ? cancelCreateFolder : startCreateFolder}
              title={creatingFolder ? "Cancel new folder" : "Create new folder"}
            >
              <FolderPlus size={13} />
              <span>New folder</span>
            </button>
            <button
              className="add-project-dialog-tool"
              onClick={() => setShowHidden((v) => !v)}
              title={showHidden ? "Hide hidden files" : "Show hidden files"}
            >
              {showHidden ? <EyeOff size={13} /> : <Eye size={13} />}
              <span>{showHidden ? "Hide" : "Hidden"}</span>
            </button>
            <div className="add-project-dialog-breadcrumbs" title={absolutePath}>
              {breadcrumbs.map((crumb, idx) => (
                <span key={crumb.targetPath} className="add-project-breadcrumb-item">
                  {idx > 0 && <span className="add-project-breadcrumb-sep">/</span>}
                  <button
                    type="button"
                    className={"add-project-breadcrumb-btn" + (crumb.isLast ? " active" : "")}
                    onClick={() => setPath(crumb.targetPath)}
                    disabled={crumb.isLast}
                  >
                    {crumb.label}
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* Error */}
          {error && <div className="add-project-dialog-error">{error}</div>}

          {/* Directory list */}
          <div className="add-project-dialog-list">
            {creatingFolder && (
              <div className="add-project-dialog-new-folder-row">
                <FolderPlus size={14} className="add-project-dialog-entry-folder" />
                <input
                  ref={newFolderInputRef}
                  type="text"
                  className="add-project-dialog-new-folder-input"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleCreateFolder();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      cancelCreateFolder();
                    }
                  }}
                  placeholder="Folder name…"
                  disabled={isCreatingFolder}
                  autoFocus
                />
                <div className="add-project-dialog-new-folder-actions">
                  <button
                    type="button"
                    className="add-project-dialog-new-folder-btn confirm"
                    onClick={handleCreateFolder}
                    disabled={!newFolderName.trim() || isCreatingFolder}
                    title="Create folder (Enter)"
                  >
                    {isCreatingFolder ? (
                      <Loader2 size={12} className="spin" />
                    ) : (
                      <Check size={12} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="add-project-dialog-new-folder-btn cancel"
                    onClick={cancelCreateFolder}
                    disabled={isCreatingFolder}
                    title="Cancel (Esc)"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            )}
            {loading ? (
              <div className="add-project-dialog-empty">Loading…</div>
            ) : filtered.length === 0 && !creatingFolder ? (
              <div className="add-project-dialog-empty">
                {leafFilter ? "No matching directories" : "Empty directory"}
              </div>
            ) : (
              filtered.map((entry, i) => {
                const hl = i === hoverIdx;
                const isAdded = existingPathSet.has(entry.path.replace(/\/+$/, ""));
                return (
                  <div
                    key={entry.path}
                    className={"add-project-dialog-entry" + (hl ? " highlighted" : "")}
                    onMouseEnter={() => setHoverIdx(i)}
                    onClick={() => enterDir(entry.path)}
                  >
                    <ChevronRight size={14} className="add-project-dialog-entry-arrow" />
                    <Folder size={14} className="add-project-dialog-entry-folder" />
                    <span className="add-project-dialog-entry-name">{entry.name}</span>
                    {entry.isGitRepo && (
                      <span className="add-project-dialog-git-badge" title="Git repository">
                        <GitBranch size={10} />
                        <span>git</span>
                      </span>
                    )}
                    {isAdded ? (
                      <span
                        className="add-project-dialog-entry-added-pill"
                        title="Already added as project"
                      >
                        <Check size={11} />
                        <span>Added</span>
                      </span>
                    ) : (
                      <button
                        className="add-project-dialog-entry-add"
                        onClick={(e) => {
                          e.stopPropagation();
                          quickAdd(entry.path);
                        }}
                        title="Add as project"
                      >
                        <Plus size={14} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
          </>
          )}
        </div>

        {/* Footer */}
        <div className="add-project-dialog-footer">
          {remoteMode
            ? sshConnected
              ? "Click a folder to browse · + quick-mount · Mount adds current folder"
              : "SSH key/agent auth · Connect first to browse and pick a remote folder"
            : "↑↓ Navigate · Enter / Tab / → browse · ← .. · + quick-add"}
        </div>
      </div>
    </div>
  );
}

