import { type FormEvent, useRef, useEffect, useState, useCallback, type ClipboardEvent } from "react";
import { FileText, X, ClipboardList, Zap, RotateCcw, AlertCircle, Check, Plus, Globe, ShieldCheck, ShieldOff } from "lucide-react";
import { useImagePreviewStore } from "../stores/image-preview-store";
import { OrchestrationPanel } from "./OrchestrationPanel";
import { useSessionStore } from "../stores/session-store";
import { CHATS_PROJECT_ID } from "../lib/api-client";
import { usePreferencesStore } from "../stores/preferences-store";
import { usePlanReviewStore } from "../stores/plan-review-store";
import { useExtensionUIStore } from "../stores/extension-ui-store";
import type { ImageContent } from "../lib/api-client";
import { fetchSessionExtensions, execCommand, execCommandStream, completeFiles, updateUiSettings } from "../lib/api-client";
import { ModelDropdown } from "./ModelDropdown";
import { ComposerStatusBar } from "./ComposerStatusBar";
import { ExtensionCustomSurface } from "./ExtensionCustomSurface";
import { getSessionModel, setSessionThinking } from "../lib/api-client";
import { useSelectionBridge } from "../stores/selection-bridge";
import { useLayoutStore } from "../stores/layout-store";
import { alertDialog } from "../stores/dialog-store";
import { parseRefChips, type RefChip } from "../lib/ref-chips";
import {
  applySlashInsertion,
  filterSlashCommands,
  getSlashQuery,
  type SlashCommandEntry,
  type SlashCommandSource,
} from "../lib/slash-commands";
import { useI18n } from "../hooks/useI18n";

interface Props {
  sessionId: string;
  showOrch?: boolean;
  setShowOrch?: (v: boolean) => void;
  selectedModel?: string;
  onModelSelect?: (modelId: string, provider: string) => void;
  onModelError?: (error: string) => void;
}

/**
 * Slash command descriptor for the chat input.
 */
interface SlashCommand extends SlashCommandEntry {
  /** Local handler for system commands. Extension, skill, and prompt commands
   *  dispatch natively through `session.prompt(text, { source: "rpc" })`. */
  handler?: (sessionId: string, args: string) => Promise<void>;
}

const SLASH_SOURCE_LABELS: Record<SlashCommandSource, string> = {
  system: "System",
  extension: "Extension",
  skill: "Skill",
  prompt: "Prompt",
};

export function ChatInput({ sessionId, showOrch, setShowOrch, selectedModel, onModelSelect, onModelError }: Props) {
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingSend = useSelectionBridge((s) => s.pendingSend);
  const consumeSend = useSelectionBridge((s) => s.consumeSend);
  const pendingInsert = useSelectionBridge((s) => s.pendingInsert);
  const consumeInsert = useSelectionBridge((s) => s.consumeInsert);
  const isStreaming = useSessionStore((s) => s.streamState.isStreaming);
  const activeToolName = useSessionStore((s) => s.streamState.activeToolName);
  const planModeActive = usePlanReviewStore((s) => s.planModeActive);
  const hasPendingReview = usePlanReviewStore((s) => Boolean(s.activeReview?.requestId));
  const sendPrompt = useSessionStore((s) => s.sendPrompt);
  const sendSteer = useSessionStore((s) => s.sendSteer);
  const sendFollowUp = useSessionStore((s) => s.sendFollowUp);
  const abort = useSessionStore((s) => s.abort);
  const reloadMessages = useSessionStore((s) => s.reloadMessages);
  const [slashSuggestions, setSlashSuggestions] = useState<SlashCommand[]>([]);
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0);
  const [slashSourceFilter, setSlashSourceFilter] = useState<SlashCommandSource | "all">("all");
  const [slashDismissed, setSlashDismissed] = useState(false);
  const slashListRef = useRef<HTMLDivElement>(null);
  const [extensionCommands, setExtensionCommands] = useState<SlashCommand[]>([]);
  const [compacting, setCompacting] = useState(false);
  const [thinkingLevel, setThinkingLevel] = useState<string | undefined>(undefined);
  const [availableLevels, setAvailableLevels] = useState<string[]>([]);
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);
  const thinkingAnchorRef = useRef<HTMLDivElement>(null);
  const liveThinking = useSessionStore((s) => s.thinkingBySession[sessionId]);
  const [compactMessage, setCompactMessage] = useState<string | null>(null);
  const isMobile = useLayoutStore((s) => s.isMobile);
  const [mobileToolbarOpen, setMobileToolbarOpen] = useState(false);

  // ── Hold-to-followUp state (streaming only) ──
  const HOLD_DURATION = 600; // ms to hold before followUp triggers
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdRafRef = useRef<number | null>(null);
  const holdStartRef = useRef<number>(0);
  const [holdProgress, setHoldProgress] = useState(0); // 0–1
  const [holdReady, setHoldReady] = useState(false);   // ring fully filled

  // ── @-autocomplete state ──
  const project = useSessionStore((s) => {
    if (s.activeProjectId === undefined) return undefined;
    return s.projects.find((p) => p.id === s.activeProjectId);
  });
  const [acToken, setAcToken] = useState<{ start: number; end: number; query: string } | undefined>();
  const [acSuggestions, setAcSuggestions] = useState<string[]>([]);
  const [acSelectedIdx, setAcSelectedIdx] = useState(0);
  const acFetchSeqRef = useRef(0);

  // ── Live file chips (parsed from `@path` markers in the input) ──
  const [chips, setChips] = useState<RefChip[]>([]);
  const [chipStatus, setChipStatus] = useState<Record<string, "checking" | "ok" | "missing">>({});
  const validatedRef = useRef<Set<string>>(new Set());

  /** Re-parse `@` markers from the textarea into `chips`. */
  const syncChips = useCallback(() => {
    const el = textareaRef.current;
    setChips(el === null ? [] : parseRefChips(el.value));
  }, []);

  // Validate file existence for chips once per path (green = resolvable,
  // red = missing). Directories (trailing `/`) are left neutral.
  useEffect(() => {
    if (project === undefined) return;
    if (chips.length === 0) {
      setChipStatus({});
      return;
    }
    let cancelled = false;
    const handle = window.setTimeout(() => {
      const toCheck: string[] = [];
      for (const c of chips) {
        if (c.path.length === 0 || c.path.endsWith("/")) continue;
        if (validatedRef.current.has(c.path)) continue;
        toCheck.push(c.path);
      }
      if (toCheck.length === 0) return;
      for (const p of toCheck) {
        setChipStatus((s0) => ({ ...s0, [p]: s0[p] ?? "checking" }));
      }
      void Promise.all(
        toCheck.map(async (path) => {
          try {
            const { paths } = await completeFiles(project.id, path, { limit: 50 });
            const target = path.toLowerCase();
            const ok = paths.some((x) => x.toLowerCase() === target);
            if (!cancelled) setChipStatus((s0) => ({ ...s0, [path]: ok ? "ok" : "missing" }));
          } catch {
            if (!cancelled) setChipStatus((s0) => ({ ...s0, [path]: "ok" }));
          }
          validatedRef.current.add(path);
        }),
      );
    }, 200);
    return () => { cancelled = true; window.clearTimeout(handle); };
  }, [chips, project]);

  // ── Bang mode (! / !!) ──
  const bangMode: "context" | "local" | undefined = (() => {
    if (isStreaming) return undefined;
    const text = textareaRef.current?.value ?? "";
    if (text.startsWith("!!")) return "local";
    if (text.startsWith("!")) return "context";
    return undefined;
  })();

  // Auto-clear inline message after 2.5s
  useEffect(() => {
    if (compactMessage === null) return;
    const id = setTimeout(() => setCompactMessage(null), 2500);
    return () => clearTimeout(id);
  }, [compactMessage]);

  const toolsRevision = useSessionStore((s) => s.toolsRevisionBySession[sessionId] ?? 0);
  const activeSessionSummary = useSessionStore((s) =>
    s.sessions.find((item) => item.sessionId === sessionId),
  );
  const setChatWebEnabled = useSessionStore((s) => s.setChatWebEnabled);
  const isChatMode =
    activeSessionSummary?.mode === "chat" ||
    activeSessionSummary?.projectId === CHATS_PROJECT_ID;
  const chatWebEnabled = isChatMode && Boolean(activeSessionSummary?.webEnabled);
  const [webToggleBusy, setWebToggleBusy] = useState(false);

  const handleToggleChatWeb = useCallback(async () => {
    if (!isChatMode || chatWebEnabled || webToggleBusy) return;
    setWebToggleBusy(true);
    try {
      const res = await setChatWebEnabled(sessionId, true);
      if (!res.webToolsAvailable) {
        await alertDialog({
          title: "Web search extension required",
          message:
            "Install donsetch (recommended) or pi-web-access to enable Web search in Chat mode.",
          detail: "Settings → Packages → Recommended, or run: pi install npm:donsetch",
          tone: "warning",
          buttonText: "OK",
        });
      }
    } finally {
      setWebToggleBusy(false);
    }
  }, [isChatMode, webToggleBusy, setChatWebEnabled, sessionId, chatWebEnabled]);

  // Fetch unified command catalog (extensions, skills, prompt templates) from session
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    fetchSessionExtensions(sessionId)
      .then((info) => {
        if (cancelled) return;
        const cmds: SlashCommand[] = info.commands.map((cmd) => {
          const source: SlashCommandSource = cmd.source ?? "extension";
          return {
            name: "/" + cmd.invocationName,
            description:
              cmd.description ||
              (source === "skill"
                ? "Skill"
                : source === "prompt"
                  ? "Prompt template"
                  : "Extension command"),
            source,
          };
        });
        setExtensionCommands(cmds);
      })
      .catch(() => {
        // session may not be live yet — that's fine
      });
    usePlanReviewStore.getState().fetchPlanModeStatus(sessionId);
    return () => {
      cancelled = true;
    };
  }, [sessionId, toolsRevision]);

  // Build the full slash command list from builtins + extension commands
  const handleTogglePlanMode = useCallback(async () => {
    if (!sessionId) return;
    const nextActive = !planModeActive;
    usePlanReviewStore.getState().setPlanModeActive(nextActive);
    try {
      const { setPlanMode } = await import("../lib/api-client");
      await setPlanMode(sessionId, nextActive);
    } catch {
      // Revert on failure
      usePlanReviewStore.getState().setPlanModeActive(planModeActive);
    }
  }, [sessionId, planModeActive]);

  const builtinCommands: SlashCommand[] = [
    {
      name: "/plan",
      description: "Toggle Plan Mode on or off",
      source: "system",
      handler: async (sid: string, _args: string) => {
        const currentActive = usePlanReviewStore.getState().planModeActive;
        const nextActive = !currentActive;
        usePlanReviewStore.getState().setPlanModeActive(nextActive);
        try {
          const { setPlanMode } = await import("../lib/api-client");
          await setPlanMode(sid, nextActive);
        } catch {
          usePlanReviewStore.getState().setPlanModeActive(currentActive);
        }
      },
    },
    {
      name: "/compact",
      description: "Compact session context (optional instructions after space)",
      source: "system",
      handler: async (sid: string, args: string) => {
        try {
          const instructions = args.trim().length > 0 ? args.trim() : undefined;
          await useSessionStore.getState().compactAndReload(sid, instructions);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("nothing_to_compact")) {
            setCompactMessage("Nothing to compact");
            return;
          }
          setCompactMessage(`Compact failed: ${msg}`);
        }
      },
    },
    {
      name: "/reload",
      description: "Reload agent config and rebuild session tools",
      source: "system",
      handler: async (_sid: string, _args: string) => {
        const { reloadAgent } = await import("../lib/api-client");
        await reloadAgent();
        setCompactMessage("Reloaded config & tools");
      },
    },
    {
      name: "/abort",
      description: "Abort the current streaming response",
      source: "system",
      handler: async (_sid: string, _args: string) => {
        useSessionStore.getState().abort();
      },
    },
  ];
  const allSlashCommands: SlashCommand[] = [...builtinCommands, ...extensionCommands];

  // Re-compute visible slash suggestions when source filter or command list changes.
  const refreshSlashSuggestions = useCallback(
    (text: string, filter: SlashCommandSource | "all" = slashSourceFilter) => {
      const q = getSlashQuery(text);
      if (q === undefined) {
        setSlashSuggestions([]);
        setSlashSelectedIdx(0);
        return;
      }
      const next = filterSlashCommands(allSlashCommands, q, filter);
      setSlashSuggestions(next);
      setSlashSelectedIdx(0);
    },
    [allSlashCommands, slashSourceFilter],
  );

  // Scroll highlighted slash command item into view on keyboard navigation.
  useEffect(() => {
    if (slashSuggestions.length === 0) return;
    const container = slashListRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [slashSelectedIdx, slashSuggestions.length]);

  const availableSlashSources = (["system", "extension", "skill", "prompt"] as SlashCommandSource[]).filter(
    (src) => allSlashCommands.some((c) => c.source === src),
  );

  // ── Image attachments (prepare-on-attach cards) ──
  interface DraftImage {
    id: string;
    file: File;
    previewUrl: string;
    status: "preparing" | "ready" | "error";
    error?: string;
    content?: ImageContent;
    finalSize: number;
  }

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const getFileExt = (file: File): string => {
    const dot = file.name.lastIndexOf(".");
    if (dot >= 0 && dot < file.name.length - 1) {
      return file.name.slice(dot + 1).toUpperCase();
    }
    const slash = file.type.indexOf("/");
    return slash >= 0 ? file.type.slice(slash + 1).toUpperCase() : "IMG";
  };

  const [images, setImages] = useState<DraftImage[]>([]);
  const [hoveredImageId, setHoveredImageId] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const draftIdRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const MAX_IMAGES = 5;
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
  const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  const compressImages = usePreferencesStore((s) => s.compressImages);
  const hasPreparingImages = images.some((i) => i.status === "preparing");

  /**
   * Downscale an image to at most 2048px on the longest edge.
   * Converts to JPEG quality 0.85. Returns a Blob.
   * If the image is already smaller, returns the original File unchanged.
   */
  const compressImage = useCallback(
    (file: File): Promise<Blob> =>
      new Promise((resolve, reject) => {
        if (!compressImages) {
          resolve(file);
          return;
        }
        const img = new Image();
        img.onload = () => {
          const MAX_DIM = 2048;
          if (img.width <= MAX_DIM && img.height <= MAX_DIM) {
            URL.revokeObjectURL(img.src);
            resolve(file);
            return;
          }
          let { width, height } = img;
          if (width > height) {
            if (width > MAX_DIM) {
              height = Math.round((height * MAX_DIM) / width);
              width = MAX_DIM;
            }
          } else {
            if (height > MAX_DIM) {
              width = Math.round((width * MAX_DIM) / height);
              height = MAX_DIM;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d")!;
          // Fill white background for PNG transparency
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          URL.revokeObjectURL(img.src);
          canvas.toBlob(
            (blob) => {
              if (blob) resolve(blob);
              else reject(new Error("Canvas toBlob returned null"));
            },
            "image/jpeg",
            0.85,
          );
        };
        img.onerror = () => {
          URL.revokeObjectURL(img.src);
          reject(new Error("Failed to decode image for compression"));
        };
        img.src = URL.createObjectURL(file);
      }),
    [compressImages],
  );

  const fileToBase64 = (file: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        // Strip the data:image/...;base64, prefix
        const comma = result.indexOf(",");
        resolve(comma !== -1 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });

  const prepareDraftImage = useCallback(
    async (id: string, file: File) => {
      try {
        const compressed = await compressImage(file);
        const data = await fileToBase64(compressed);
        const mimeType = compressed === file ? file.type : "image/jpeg";
        setImages((cur) =>
          cur.map((item) =>
            item.id === id
              ? {
                  ...item,
                  status: "ready",
                  error: undefined,
                  finalSize: compressed.size,
                  content: { type: "image", data, mimeType },
                }
              : item,
          ),
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to process image";
        setImages((cur) =>
          cur.map((item) =>
            item.id === id ? { ...item, status: "error", error: message } : item,
          ),
        );
      }
    },
    [compressImage],
  );

  const addImageFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;

    const accepted: DraftImage[] = [];
    const remainingSlots = Math.max(0, MAX_IMAGES - images.length);
    let rejectedType = 0;
    let rejectedSize = 0;
    let rejectedLimit = 0;

    for (const f of incoming) {
      if (!ACCEPTED_IMAGE_TYPES.includes(f.type)) {
        rejectedType++;
        continue;
      }
      if (f.size > MAX_IMAGE_BYTES) {
        rejectedSize++;
        continue;
      }
      if (accepted.length >= remainingSlots) {
        rejectedLimit++;
        continue;
      }
      const id = `draft-img-${++draftIdRef.current}`;
      accepted.push({
        id,
        file: f,
        previewUrl: URL.createObjectURL(f),
        status: "preparing",
        finalSize: f.size,
      });
    }

    if (accepted.length > 0) {
      setImages((cur) => [...cur, ...accepted]);
      for (const item of accepted) {
        void prepareDraftImage(item.id, item.file);
      }
    }

    const notify = useExtensionUIStore.getState().pushNotification;
    if (rejectedType > 0) {
      notify({
        message: "Only PNG, JPEG, WebP, and GIF images are supported.",
        type: "warning",
      });
    } else if (rejectedSize > 0) {
      notify({
        message: "Image exceeds the 10 MB limit.",
        type: "warning",
      });
    } else if (rejectedLimit > 0) {
      notify({
        message: `You can attach up to ${MAX_IMAGES} images per message.`,
        type: "warning",
      });
    }
  };

  const retryImage = (id: string) => {
    const target = images.find((i) => i.id === id);
    if (!target) return;
    setImages((cur) =>
      cur.map((item) =>
        item.id === id ? { ...item, status: "preparing", error: undefined } : item,
      ),
    );
    void prepareDraftImage(id, target.file);
  };

  const removeImage = (id: string) => {
    setHoveredImageId((cur) => (cur === id ? null : cur));
    setImages((cur) => {
      const removed = cur.find((i) => i.id === id);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return cur.filter((i) => i.id !== id);
    });
  };

  const collectPreparedImages = (): ImageContent[] | undefined => {
    const ready = images
      .filter((i): i is DraftImage & { content: ImageContent } => i.status === "ready" && i.content !== undefined)
      .map((i) => i.content);
    return ready.length > 0 ? ready : undefined;
  };

  const handleFilePicker = () => fileInputRef.current?.click();

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addImageFiles(e.target.files);
    e.target.value = "";
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      addImageFiles(imageFiles);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (e.dataTransfer.files) addImageFiles(e.dataTransfer.files);
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (el !== null) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    }
  }, []);

  // ── Editor → chat: insert a selected-lines reference at the caret ──
  // When the user clicks "Send selection to chat" in the file editor, the
  // selection-bridge store carries the path + 1-based line range here. We
  // insert the `@path#L<start>-<end>` marker (or the quoted form for paths
  // with spaces) at the caret and focus the box.
  useEffect(() => {
    if (pendingSend === undefined) return;
    const el = textareaRef.current;
    const existing = el?.value ?? "";
    const caret = el?.selectionStart ?? existing.length;
    const marker = /\s/.test(pendingSend.path)
      ? `@\"${pendingSend.path}\"#L${pendingSend.startLine}-${pendingSend.endLine}`
      : `@${pendingSend.path}#L${pendingSend.startLine}-${pendingSend.endLine}`;
    const next = `${existing.slice(0, caret)}${marker} ${existing.slice(caret)}`;
    if (el !== null) {
      el.value = next;
      const pos = caret + marker.length + 1;
      el.setSelectionRange(pos, pos);
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
      el.focus();
      syncChips();
    }
    consumeSend();
  }, [pendingSend, syncChips]);

  // ── Starter chip → composer: populate prompt without auto-sending ──
  useEffect(() => {
    if (pendingInsert === undefined) return;
    const el = textareaRef.current;
    if (el !== null) {
      if (pendingInsert.mode === "append" && el.value.trim().length > 0) {
        const sep = el.value.endsWith("\n") ? "\n" : "\n\n";
        el.value = `${el.value}${sep}${pendingInsert.text}`;
      } else {
        el.value = pendingInsert.text;
      }
      el.setSelectionRange(el.value.length, el.value.length);
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
      el.focus();
      syncChips();
    }
    consumeInsert();
  }, [pendingInsert, consumeInsert, syncChips]);

  // ── @-autocomplete logic ──

  /** Find an @-token at the caret position, if any. */
  const findAcToken = (value: string, caret: number): { start: number; end: number; query: string } | undefined => {
    if (caret <= 0) return undefined;
    let i = caret - 1;
    while (i >= 0) {
      const ch = value[i];
      if (ch === undefined) break;
      if (/\s/.test(ch)) return undefined;
      if (ch === "@") {
        const prev = i === 0 ? " " : value[i - 1];
        if (prev === undefined || /\s/.test(prev)) {
          return { start: i, end: caret, query: value.slice(i + 1, caret) };
        }
        return undefined; // email@example.com
      }
      i -= 1;
    }
    return undefined;
  };

  // Debounced fetch of @-completion suggestions
  useEffect(() => {
    if (acToken === undefined || project === undefined) return undefined;
    const seq = acFetchSeqRef.current + 1;
    acFetchSeqRef.current = seq;
    const handle = window.setTimeout(() => {
      completeFiles(project.id, acToken.query, { limit: 20 })
        .then((r) => {
          if (acFetchSeqRef.current !== seq) return; // stale
          setAcSuggestions(r.paths);
          setAcSelectedIdx(0);
        })
        .catch(() => {
          if (acFetchSeqRef.current !== seq) return;
          setAcSuggestions([]);
        });
    }, 100);
    return () => window.clearTimeout(handle);
  }, [acToken, project]);

  /** Insert the highlighted suggestion in place of the partial token. */
  const acInsert = (path: string): void => {
    if (acToken === undefined) return;
    const el = textareaRef.current;
    if (el === null) return;
    const before = el.value.slice(0, acToken.start);
    const after = el.value.slice(acToken.end);
    const replacement = `@"${path}"`;
    const next = `${before}${replacement}${after}`;
    el.value = next;
    setAcToken(undefined);
    setAcSuggestions([]);
    // Move caret after the inserted path
    const newCaret = acToken.start + replacement.length;
    el.setSelectionRange(newCaret, newCaret);
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    syncChips();
  };

  const acClose = (): void => {
    setAcToken(undefined);
    setAcSuggestions([]);
  };

  /** Remove a chip and delete its marker from the textarea. */
  const removeChip = (c: RefChip): void => {
    const el = textareaRef.current;
    if (el === null) return;
    const next = `${el.value.slice(0, c.start)}${el.value.slice(c.end)}`;
    el.value = next;
    const pos = Math.min(c.start, next.length);
    el.setSelectionRange(pos, pos);
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    syncChips();
    el.focus();
  };

  // ── Fetch thinking level when session OR selected model changes ──
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    getSessionModel(sessionId)
      .then((res) => {
        if (cancelled) return;
        setThinkingLevel(res.thinkingLevel);
        setAvailableLevels(res.availableThinkingLevels);
      })
      .catch(() => {/* session not ready */});
    return () => { cancelled = true; };
  }, [sessionId, selectedModel]);

  // Keep pill synced when server broadcasts thinking_level_changed via SSE.
  useEffect(() => {
    if (!liveThinking) return;
    setThinkingLevel(liveThinking.thinkingLevel);
    if (liveThinking.availableThinkingLevels.length > 0) {
      setAvailableLevels(liveThinking.availableThinkingLevels);
    }
  }, [liveThinking]);

  // Close thinking picker on outside click or Escape.
  useEffect(() => {
    if (!thinkingMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!thinkingAnchorRef.current?.contains(e.target as Node)) {
        setThinkingMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setThinkingMenuOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [thinkingMenuOpen]);

  // ── Apply chosen thinking level ──
  const selectThinkingLevel = useCallback(async (next: string) => {
    setThinkingMenuOpen(false);
    if (!sessionId) return;
    try {
      const res = await setSessionThinking(sessionId, next);
      setThinkingLevel(res.thinkingLevel);
      setAvailableLevels(res.availableThinkingLevels);
    } catch {
      // keep previous authoritative level
    }
  }, [sessionId]);

  // ── Submit handler ──

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const el = textareaRef.current;
    if (el === null) return;
    const text = el.value.trim();
    if (text.length === 0 && images.length === 0) return;

    // Bare `/mcp` opens the native web MCPPanel GUI directly instead of
    // falling through to the SDK's headless status toast. Subcommands like
    // `/mcp reconnect <server>` or `/mcp login <server>` still go to the SDK.
    if (text.trim().toLowerCase() === "/mcp") {
      el.value = "";
      el.style.height = "auto";
      setSlashSuggestions([]);
      setSlashDismissed(false);
      acClose();
      syncChips();
      useLayoutStore.getState().setShowMCP(true);
      return;
    }

    // Check if the input matches a local system command.
    // `/abort` and `/plan` are safe to run while streaming; `/compact` and `/reload`
    // wait until idle and must NOT fall through as literal steer text to the LLM.
    const trimmedLower = text.trim().toLowerCase();
    const isAllowedStreamingSystem =
      trimmedLower === "/abort" || trimmedLower === "/plan";
    if (isStreaming && (trimmedLower === "/compact" || trimmedLower.startsWith("/compact ") || trimmedLower === "/reload")) {
      setCompactMessage("Wait for the current turn to finish (or run /abort) before running this command.");
      return;
    }
    if (text.startsWith("/") && (!isStreaming || isAllowedStreamingSystem)) {
      const matchedSystem = builtinCommands
        .filter((cmd) => trimmedLower === cmd.name.toLowerCase() || trimmedLower.startsWith(cmd.name.toLowerCase() + " "))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (matchedSystem?.handler) {
        const args = text.trim().slice(matchedSystem.name.length).trim();
        el.value = "";
        el.style.height = "auto";
        setSlashSuggestions([]);
        setSlashDismissed(false);
        setImages([]);
        acClose();
        syncChips();
        setCompacting(true);
        try {
          await matchedSystem.handler(sessionId, args);
        } finally {
          setCompacting(false);
        }
        return;
      }
    }

    // ── Bash exec dispatch: !cmd / !!cmd (streaming) ──
    if (!isStreaming && /^!!?[^!]/.test(text)) {
      const excludeFromContext = text.startsWith("!!");
      const command = text.slice(excludeFromContext ? 2 : 1).trim();
      if (command.length === 0) {
        setCompactMessage("Empty bash command. Type something after the `!`.");
        return;
      }
      el.value = "";
      el.style.height = "auto";
      setSlashSuggestions([]);
      setImages([]);
      acClose();
      syncChips();

      const { promise } = execCommandStream(sessionId, command, { excludeFromContext });
      try {
        await promise;
        await reloadMessages(sessionId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCompactMessage(`Command failed: ${msg}`);
      }
      return;
    }

    // ── Prepared images ready synchronously (compressed on attach) ──
    if (hasPreparingImages) return;
    const imageContents = collectPreparedImages();

    el.value = "";
    el.style.height = "auto";
    setSlashSuggestions([]);
    acClose();
    syncChips();

    // Keep blob URLs alive for optimistic display
    setImages([]);

    const isKnownExtensionCommand =
      text.startsWith("/") &&
      extensionCommands.some(
        (cmd) =>
          cmd.source === "extension" &&
          (trimmedLower === cmd.name.toLowerCase() ||
            trimmedLower.startsWith(`${cmd.name.toLowerCase()} `)),
      );

    if (isStreaming && !isKnownExtensionCommand) {
      await sendSteer(text, imageContents);
    } else {
      await sendPrompt(text, imageContents);
    }
  };

  // ── Hold-to-followUp handlers (only active while streaming) ──
  const cancelHold = useCallback(() => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (holdRafRef.current !== null) {
      cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    setHoldProgress(0);
    setHoldReady(false);
  }, []);

  const startHold = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    if (!isStreaming) return;
    // prevent the normal click/abort from firing immediately
    e.preventDefault();
    holdStartRef.current = performance.now();
    setHoldProgress(0);
    setHoldReady(false);

    // animate the progress ring
    const tick = () => {
      const elapsed = performance.now() - holdStartRef.current;
      const p = Math.min(elapsed / HOLD_DURATION, 1);
      setHoldProgress(p);
      if (p < 1) {
        holdRafRef.current = requestAnimationFrame(tick);
      } else {
        setHoldReady(true);
      }
    };
    holdRafRef.current = requestAnimationFrame(tick);

    holdTimerRef.current = setTimeout(() => {
      setHoldReady(true);
    }, HOLD_DURATION);
  }, [isStreaming]);

  const commitHold = useCallback(async (e: React.MouseEvent | React.TouchEvent) => {
    if (!isStreaming) return;
    e.preventDefault();
    const elapsed = performance.now() - holdStartRef.current;
    cancelHold();

    const el = textareaRef.current;
    const text = el?.value.trim() ?? "";
    if (!text) {
      // short tap → abort (stop)
      abort();
      return;
    }

    if (elapsed >= HOLD_DURATION) {
      // held long enough → followUp
      if (hasPreparingImages) return;
      const imageContents = collectPreparedImages();
      el!.value = "";
      el!.style.height = "auto";
      setImages([]);
      await sendFollowUp(text, imageContents);
    } else {
      // short tap with text → steer
      if (hasPreparingImages) return;
      const imageContents = collectPreparedImages();
      el!.value = "";
      el!.style.height = "auto";
      setImages([]);
      await sendSteer(text, imageContents);
    }
  }, [isStreaming, images, sendFollowUp, sendSteer, abort, cancelHold]);

  const insertSlashCommand = useCallback((cmd: SlashCommand) => {
    const el = textareaRef.current;
    if (el === null) return;
    const nextValue = applySlashInsertion(el.value, cmd.name);
    el.value = nextValue;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    el.focus();
    const caret = cmd.name.length + 1;
    el.setSelectionRange(caret, caret);
    setSlashSuggestions([]);
    setSlashDismissed(false);
    setSlashSelectedIdx(0);
    acClose();
    syncChips();
  }, [syncChips]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    const acOpen = acToken !== undefined && acSuggestions.length > 0;
    if (acOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAcSelectedIdx((idx) => (idx + 1) % acSuggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAcSelectedIdx((idx) => (idx - 1 + acSuggestions.length) % acSuggestions.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        acClose();
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        const chosen = acSuggestions[acSelectedIdx];
        if (chosen) {
          e.preventDefault();
          acInsert(chosen);
          return;
        }
      }
    }

    const pickerOpen = !slashDismissed && slashSuggestions.length > 0;
    if (pickerOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashSelectedIdx((idx) => (idx + 1) % slashSuggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashSelectedIdx((idx) => (idx - 1 + slashSuggestions.length) % slashSuggestions.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const chosen = slashSuggestions[slashSelectedIdx];
        if (chosen) insertSlashCommand(chosen);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        const currentText = (textareaRef.current?.value ?? "").trim().toLowerCase();
        const chosen = slashSuggestions[slashSelectedIdx];
        const isExactMatch = chosen && currentText === chosen.name.toLowerCase();
        if (chosen && !isExactMatch) {
          e.preventDefault();
          insertSlashCommand(chosen);
          return;
        }
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const handleInput = useCallback(() => {
    const el = textareaRef.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;

    const text = el.value;

    // ── Detect slash commands (closes automatically once whitespace appears) ──
    setSlashDismissed(false);
    refreshSlashSuggestions(text);

    // ── Detect @-autocomplete token ──
    const caret = el.selectionStart;
    if (caret !== undefined && !isStreaming) {
      const token = findAcToken(text, caret);
      setAcToken(token);
    } else {
      acClose();
    }
    syncChips();
  }, [refreshSlashSuggestions, isStreaming, syncChips]);

  const handleSelectSlashFilter = (next: SlashCommandSource | "all") => {
    setSlashSourceFilter(next);
    const el = textareaRef.current;
    if (el !== null) refreshSlashSuggestions(el.value, next);
    el?.focus();
  };

  const permissionGuardEnabled = usePreferencesStore((s) => s.permissionGuardEnabled);
  const setPermissionGuardEnabled = usePreferencesStore((s) => s.setPermissionGuardEnabled);
  const [guardSaving, setGuardSaving] = useState(false);

  const handleTogglePermissionGuard = useCallback(async () => {
    if (guardSaving) return;
    const prev = permissionGuardEnabled;
    const next = !prev;
    setPermissionGuardEnabled(next);
    setGuardSaving(true);
    try {
      const saved = await updateUiSettings({ permissionGuardEnabled: next });
      if (typeof saved.permissionGuardEnabled === "boolean") {
        setPermissionGuardEnabled(saved.permissionGuardEnabled);
      }
    } catch {
      setPermissionGuardEnabled(prev);
    } finally {
      setGuardSaving(false);
    }
  }, [guardSaving, permissionGuardEnabled, setPermissionGuardEnabled]);

  const sendButton = (
    <button
      type={isStreaming ? "button" : "submit"}
      onClick={isStreaming ? undefined : undefined}
      onMouseDown={isStreaming ? startHold : undefined}
      onMouseUp={isStreaming ? commitHold : undefined}
      onMouseLeave={isStreaming ? cancelHold : undefined}
      onTouchStart={isStreaming ? startHold : undefined}
      onTouchEnd={isStreaming ? commitHold : undefined}
      onTouchCancel={isStreaming ? cancelHold : undefined}
      className={`ti-send-btn${isStreaming ? " ti-send-btn-stop" : ""}${isStreaming && activeToolName && holdProgress === 0 ? " pulsing" : ""}${holdReady ? " ti-send-btn-followup-ready" : ""}`}
      title={isStreaming ? (holdProgress > 0 ? "Release to follow-up" : "Tap to steer · Hold to follow-up") : "Send"}
      tabIndex={-1}
      disabled={compacting}
    >
      {/* Hold progress ring — only visible while streaming and holding */}
      {isStreaming && holdProgress > 0 && (
        <svg
          className="ti-hold-ring"
          viewBox="0 0 36 36"
          style={{
            position: "absolute",
            top: 0, left: 0,
            width: "100%", height: "100%",
            transform: "rotate(-90deg)",
            pointerEvents: "none",
          }}
        >
          <circle
            cx="18" cy="18" r="15"
            fill="none"
            stroke={holdReady ? "var(--accent-text, #a78bfa)" : "var(--text-primary)"}
            strokeWidth="2.5"
            strokeDasharray={`${holdProgress * 94.25} 94.25`}
            strokeLinecap="round"
            style={{ transition: "stroke 0.15s" }}
          />
        </svg>
      )}
      <span className="ti-send-icon">
        {isStreaming ? (
          holdReady ? (
            // followUp icon — clock/queue
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 15" />
            </svg>
          ) : (
            // stop square
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <rect x="4" y="4" width="16" height="16" rx="2" />
            </svg>
          )
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="19" x2="12" y2="5" />
            <polyline points="5 12 12 5 19 12" />
          </svg>
        )}
      </span>
    </button>
  );

  const mobileCollapsed = isMobile && !mobileToolbarOpen;

  return (
    <form
      onSubmit={handleSubmit}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="ti-area"
    >
      <ExtensionCustomSurface sessionId={sessionId} />
      <ComposerStatusBar sessionId={sessionId} />

      <div className={`ti-container${isDragOver ? " is-drag-over" : ""}${mobileCollapsed ? " is-mobile-compact" : ""}`}>
        {/* Inline status message */}
        {compactMessage !== null && (
          <div
            style={{
              fontSize: 11,
              color: "var(--text-dim)",
              padding: "2px 0 0",
              textAlign: "center",
            }}
          >
            {compactMessage}
          </div>
        )}
        {/* Slash command suggestions */}
        {!slashDismissed && slashSuggestions.length > 0 && (
          <div className="ti-slash-suggestions" role="listbox" aria-label="Slash commands">
            {!isMobile && availableSlashSources.length > 1 && (
              <div className="ti-slash-filters">
                <button
                  type="button"
                  className={`ti-slash-filter-chip${slashSourceFilter === "all" ? " is-active" : ""}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleSelectSlashFilter("all")}
                >
                  All
                </button>
                {availableSlashSources.map((src) => (
                  <button
                    key={src}
                    type="button"
                    className={`ti-slash-filter-chip${slashSourceFilter === src ? " is-active" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleSelectSlashFilter(src)}
                  >
                    {SLASH_SOURCE_LABELS[src]}
                  </button>
                ))}
              </div>
            )}
            <div className="ti-slash-list" ref={slashListRef}>
              {slashSuggestions.map((cmd, idx) => {
                const selected = idx === slashSelectedIdx;
                return (
                  <button
                    key={`${cmd.source}:${cmd.name}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`ti-slash-item${selected ? " is-selected" : ""}`}
                    onMouseEnter={() => setSlashSelectedIdx(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insertSlashCommand(cmd)}
                    disabled={compacting}
                  >
                    <div className="ti-slash-item-top">
                      <span className="ti-slash-name">{cmd.name}</span>
                      <span className="ti-slash-badge" data-source={cmd.source}>
                        {SLASH_SOURCE_LABELS[cmd.source]}
                      </span>
                    </div>
                    <span className="ti-slash-desc">{cmd.description}</span>
                  </button>
                );
              })}
            </div>
            {!isMobile && (
              <div className="ti-slash-footer">
                <span>↑↓ Navigate</span>
                <span>Tab Insert</span>
                <span>Enter Run</span>
                <span>Esc Close</span>
              </div>
            )}
          </div>
        )}

        {/* @-completion popover — anchored above the textarea */}
        {acToken !== undefined && acSuggestions.length > 0 && (
          <div
            style={{
              position: "absolute",
              bottom: "100%",
              left: 0,
              right: 0,
              zIndex: 10,
              marginBottom: 4,
              overflow: "hidden",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--border)",
              background: "var(--bg-frosted)",
            }}
          >
            <div
              style={{
                maxHeight: "60vh",
                overflowY: "auto",
                padding: "4px 0",
              }}
            >
              {acSuggestions.map((path, i) => (
                <button
                  key={path}
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    acInsert(path);
                  }}
                  onMouseEnter={() => setAcSelectedIdx(i)}
                  style={{
                    display: "block",
                    width: "100%",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    padding: "6px 12px",
                    textAlign: "left",
                    fontFamily: "monospace",
                    fontSize: 12,
                    border: "none",
                    cursor: "pointer",
                    background: i === acSelectedIdx ? "var(--accent-bg, var(--bg-glass-active))" : "transparent",
                    color: i === acSelectedIdx ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                  title={path}
                >
                  {path}
                </button>
              ))}
            </div>
            <div
              style={{
                borderTop: "1px solid var(--border)",
                padding: "4px 12px",
                fontSize: 10,
                color: "var(--text-dim)",
              }}
            >
              ↑↓ navigate · Enter/Tab insert · Esc close
            </div>
          </div>
        )}

        {/* Draft attachment cards (prepare-on-attach + lazy hover preview + lightbox) */}
        {images.length > 0 && (
          <div className="ti-attachment-grid">
            {images.map((img, i) => {
              const ext = getFileExt(img.file);
              const sizeText = formatFileSize(img.finalSize);
              const isPreparing = img.status === "preparing";
              const isError = img.status === "error";
              const metaLine = isPreparing
                ? "Preparing…"
                : isError
                  ? img.error ?? "Failed"
                  : `${ext} · ${sizeText}`;
              const openDraftLightbox = () => {
                if (isError) return;
                const previewItems = images
                  .filter((item) => item.status !== "error")
                  .map((item) => ({
                    url: item.previewUrl,
                    filename: item.file.name || `Image ${i + 1}`,
                    meta: `${getFileExt(item.file)} · ${formatFileSize(item.finalSize)}`,
                  }));
                const targetIdx = previewItems.findIndex((p) => p.url === img.previewUrl);
                useImagePreviewStore.getState().open(previewItems, Math.max(0, targetIdx));
              };
              const showTooltip = hoveredImageId === img.id && !isError;

              return (
                <div
                  key={img.id}
                  className={`ti-attach-card${isPreparing ? " is-preparing" : ""}${isError ? " is-error" : ""}`}
                  onMouseEnter={() => setHoveredImageId(img.id)}
                  onMouseLeave={() => setHoveredImageId((cur) => (cur === img.id ? null : cur))}
                >
                  <button
                    type="button"
                    className="ti-attach-main"
                    onClick={openDraftLightbox}
                    aria-label={isError ? `${img.file.name} failed` : `Preview ${img.file.name}`}
                  >
                    <span className="ti-attach-thumb-wrap" aria-hidden="true">
                      {isError ? (
                        <AlertCircle size={16} className="ti-attach-err-icon" />
                      ) : (
                        <img
                          src={img.previewUrl}
                          alt=""
                          className={`ti-attach-thumb${isPreparing ? " is-preparing" : ""}`}
                        />
                      )}
                    </span>
                    <span className="ti-attach-meta">
                      <span className="ti-attach-name" title={img.file.name}>
                        {img.file.name || `Image ${i + 1}`}
                      </span>
                      <span className="ti-attach-sub">{metaLine}</span>
                    </span>
                  </button>

                  {isPreparing && (
                    <span className="ti-attach-shimmer" aria-hidden="true" />
                  )}

                  {isError && (
                    <button
                      type="button"
                      className="ti-attach-action is-retry"
                      onClick={(e) => {
                        e.stopPropagation();
                        retryImage(img.id);
                      }}
                      title="Retry"
                      aria-label={`Retry ${img.file.name}`}
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}

                  <button
                    type="button"
                    className="ti-attach-action is-remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeImage(img.id);
                    }}
                    title="Remove"
                    aria-label={`Remove ${img.file.name}`}
                  >
                    <X size={12} />
                  </button>

                  {showTooltip && (
                    <div className="ti-attach-tooltip" role="tooltip">
                      <img src={img.previewUrl} alt={img.file.name} className="ti-attach-tooltip-img" />
                      <div className="ti-attach-tooltip-caption">
                        <span className="ti-attach-tooltip-name">{img.file.name || `Image ${i + 1}`}</span>
                        <span className="ti-attach-tooltip-meta">{`${ext} · ${sizeText}`}</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {chips.length > 0 && (
          <div className="ti-chips">
            {chips.map((c) => {
              const st = chipStatus[c.path] ?? "checking";
              const range =
                c.startLine !== undefined
                  ? `L${c.startLine}${c.endLine !== undefined && c.endLine !== c.startLine ? `-${c.endLine}` : ""}`
                  : undefined;
              return (
                <span key={c.key} className={`ti-chip ti-chip-${st}`} title={`${c.path}${range ? ` ${range}` : ""}`}>
                  <FileText size={12} />
                  <span className="ti-chip-name">{c.path}</span>
                  {range !== undefined && <span className="ti-chip-range">{range}</span>}
                  <button
                    type="button"
                    className="ti-chip-x"
                    aria-label={`Remove ${c.path}`}
                    onClick={() => removeChip(c)}
                  >
                    <X size={11} />
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {planModeActive && (
          <div className="chat-input-plan-banner">
            <div className="plan-banner-left">
              <ClipboardList size={isMobile ? 12 : 13} className="plan-banner-icon" />
              <span className="plan-banner-title">
                {hasPendingReview
                  ? (isMobile ? "Review Ready" : "Plan Ready for Review")
                  : (isMobile ? "Plan Mode" : "Plan Mode Active")}
              </span>
              {!isMobile && (
                <span className="plan-banner-desc">
                  {hasPendingReview
                    ? "— click Review Plan to inspect or approve actions"
                    : "— drafts plan before modifying code"}
                </span>
              )}
            </div>
            <div className="plan-banner-actions">
              <button
                type="button"
                className="plan-banner-view-btn"
                onClick={() => usePlanReviewStore.getState().openFileReview("PLAN.md", sessionId)}
                title={hasPendingReview ? "Review proposed plan" : "View current PLAN.md"}
              >
                {hasPendingReview
                  ? (isMobile ? "Review" : "Review Plan")
                  : (isMobile ? "Plan" : "View Plan")}
              </button>
              <button
                type="button"
                className="plan-banner-exit-btn"
                onClick={handleTogglePlanMode}
                title="Exit Plan Mode (/code)"
              >
                <X size={11} />
                <span>{isMobile ? "Exit" : "Exit Plan"}</span>
              </button>
            </div>
          </div>
        )}

        <div className="ti-input-row">
          {isMobile && (
            <button
              type="button"
              className={`ti-toolbar-btn ti-mobile-expand-btn${mobileToolbarOpen ? " active" : ""}`}
              onClick={() => setMobileToolbarOpen((v) => !v)}
              title={mobileToolbarOpen ? "Hide composer tools" : "Show composer tools"}
              aria-label={mobileToolbarOpen ? "Hide composer tools" : "Show composer tools"}
              aria-expanded={mobileToolbarOpen}
            >
              {mobileToolbarOpen ? <X size={15} /> : <Plus size={16} />}
            </button>
          )}
          <textarea
            ref={textareaRef}
            className="ti-input"
            onKeyDown={onKeyDown}
            onPaste={handlePaste}
            onInput={handleInput}
            placeholder={
              compacting
                ? "Compacting…"
                : isStreaming
                  ? "Steer the agent…"
                  : isChatMode
                    ? chatWebEnabled
                      ? "Search the web or ask anything…"
                      : "Ask anything…"
                    : t("chat.placeholder")
            }
            disabled={compacting}
            rows={1}
          />
          {mobileCollapsed && sendButton}
        </div>

        {!mobileCollapsed && (
        <div className="ti-toolbar">
          <div className="ti-toolbar-left">
            {/* Bang mode indicator */}
            {bangMode !== undefined && (
              <span
                style={{
                  fontSize: 10,
                  color: bangMode === "local" ? "var(--accent-text)" : "var(--text-secondary)",
                  padding: "0 6px",
                  fontFamily: "monospace",
                  letterSpacing: "0.5px",
                  textTransform: "uppercase",
                  opacity: 0.7,
                }}
                title={
                  bangMode === "local"
                    ? "!! — bash runs locally, output stays out of LLM context"
                    : "! — bash runs, output feeds into next LLM turn"
                }
              >
                {bangMode === "local" ? "!! local" : "! context"}
              </span>
            )}

            {/* Image attach button */}
            <button
              type="button"
              className="ti-toolbar-btn"
              onClick={handleFilePicker}
              title="Attach image"
              tabIndex={-1}
              disabled={images.length >= MAX_IMAGES}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              style={{ display: "none" }}
              onChange={handleFileChange}
            />

            {isChatMode ? (
              <button
                type="button"
                className={`ti-toolbar-btn${chatWebEnabled ? " active is-locked" : ""}`}
                onClick={() => void handleToggleChatWeb()}
                disabled={chatWebEnabled || webToggleBusy || isStreaming}
                title={
                  chatWebEnabled
                    ? "Web tools ON for this chat. Start a new chat to turn off."
                    : "Web tools OFF. Click to enable for this chat (stays on to preserve cache)."
                }
                aria-label={
                  chatWebEnabled
                    ? "Web search enabled for this chat"
                    : "Enable web search for this chat"
                }
                aria-pressed={chatWebEnabled}
                tabIndex={-1}
              >
                <Globe size={14} />
              </button>
            ) : (
              <>
                <div className="orch-popover-anchor">
                  <button
                    type="button"
                    className={`ti-toolbar-btn${showOrch ? " active" : ""}`}
                    onClick={() => setShowOrch?.(!showOrch)}
                    title={showOrch ? "Close Subagents Orchestration" : "Subagents Orchestration"}
                    tabIndex={-1}
                    aria-expanded={Boolean(showOrch)}
                  >
                    <Zap size={14} fill={showOrch ? "currentColor" : "none"} />
                  </button>

                  {showOrch && (
                    <OrchestrationPanel
                      sessionId={sessionId}
                      open={showOrch}
                      onClose={() => setShowOrch?.(false)}
                    />
                  )}
                </div>

                <button
                  type="button"
                  className={`ti-toolbar-btn${planModeActive ? " active" : ""}`}
                  onClick={handleTogglePlanMode}
                  title={
                    planModeActive
                      ? "Plan Mode Active (click to exit)"
                      : "Toggle Plan Mode (/plan)"
                  }
                  tabIndex={-1}
                >
                  <ClipboardList size={14} />
                </button>

                <button
                  type="button"
                  className={`ti-toolbar-btn ${permissionGuardEnabled ? "is-guard-on" : "is-guard-off"}`}
                  onClick={() => void handleTogglePermissionGuard()}
                  disabled={guardSaving}
                  title={
                    permissionGuardEnabled
                      ? "Permission Guard ON — asks before destructive commands (click to turn off)"
                      : "Permission Guard OFF — destructive commands run without asking (click to turn on)"
                  }
                  aria-label={
                    permissionGuardEnabled
                      ? "Disable permission guard"
                      : "Enable permission guard"
                  }
                  aria-pressed={permissionGuardEnabled}
                  tabIndex={-1}
                >
                  {permissionGuardEnabled ? <ShieldCheck size={14} /> : <ShieldOff size={14} />}
                </button>
              </>
            )}
          </div>

          <div className="ti-toolbar-right">
            {onModelSelect !== undefined && (
              <ModelDropdown
                sessionId={sessionId}
                selected={selectedModel ?? ""}
                onSelect={onModelSelect}
                onError={onModelError ?? (() => {})}
                compact
              />
            )}
            {sessionId !== undefined && availableLevels.length > 0 && (
              <div className="ti-thinking-anchor" ref={thinkingAnchorRef}>
                <button
                  type="button"
                  className={`ti-thinking-btn${thinkingMenuOpen ? " is-open" : ""}`}
                  onClick={() => setThinkingMenuOpen((o) => !o)}
                  aria-haspopup="listbox"
                  aria-expanded={thinkingMenuOpen}
                  title={`Thinking: ${thinkingLevel || "off"} — click to choose level`}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <path d="M12 2a10 10 0 1 0 10 10" />
                    <path d="M12 6v6l4 2" />
                  </svg>
                  <span className="ti-thinking-label">{thinkingLevel || "off"}</span>
                </button>
                {thinkingMenuOpen && (
                  <div className="ti-thinking-popover" role="listbox" aria-label="Thinking level">
                    {availableLevels.map((level) => {
                      const active = (thinkingLevel || "off") === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={`ti-thinking-option${active ? " is-active" : ""}`}
                          onClick={() => void selectThinkingLevel(level)}
                        >
                          <span className="ti-thinking-option-label">{level}</span>
                          {active && <Check size={12} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {/* One button: send (idle) / stop+steer+hold-followUp (streaming) */}
            {sendButton}
          </div>
        </div>
        )}
      </div>
    </form>
  );
}
