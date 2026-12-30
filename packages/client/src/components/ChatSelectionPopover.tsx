import { useEffect, useState, useCallback, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, MessageSquareQuote } from "lucide-react";
import { useSelectionBridge } from "../stores/selection-bridge";
import { useLayoutStore } from "../stores/layout-store";
import { copyTextToClipboard } from "../lib/clipboard";

const MAX_QUOTE_CHARS = 2000;
const POPOVER_HALF_W = 92;
const VIEWPORT_PAD_X = 10;
// Clearance below selection on touch devices so Android/iOS drag handles don't overlap the popover.
const TOUCH_HANDLE_CLEARANCE = 44;
// Clearance above selection when a touch selection is near the bottom edge (above native action bar).
const TOUCH_TOOLBAR_CLEARANCE = 78;
// Reserve space at the bottom of touch viewports for the composer bar / browser chrome.
const TOUCH_BOTTOM_RESERVE = 108;

interface PopoverState {
  text: string;
  top: number;
  left: number;
  below: boolean;
  dock: boolean;
}

export interface SelectionRectLike {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

export function computeSelectionPopoverPosition({
  rect,
  viewportWidth,
  viewportHeight,
  isTouch,
}: {
  rect: SelectionRectLike;
  viewportWidth: number;
  viewportHeight: number;
  isTouch: boolean;
}): Omit<PopoverState, "text"> {
  const minLeft = POPOVER_HALF_W + VIEWPORT_PAD_X;
  const maxLeft = Math.max(minLeft, viewportWidth - POPOVER_HALF_W - VIEWPORT_PAD_X);
  const left = Math.min(maxLeft, Math.max(minLeft, rect.left + rect.width / 2));

  if (isTouch) {
    const belowTop = rect.bottom + TOUCH_HANDLE_CLEARANCE;
    if (belowTop <= viewportHeight - TOUCH_BOTTOM_RESERVE) {
      return { top: belowTop, left, below: true, dock: false };
    }
    const aboveTop = rect.top - TOUCH_TOOLBAR_CLEARANCE;
    if (aboveTop >= 52) {
      return { top: aboveTop, left, below: false, dock: false };
    }
    return { top: 0, left: viewportWidth / 2, below: false, dock: true };
  }

  const below = rect.top < 56;
  const top = below
    ? Math.min(viewportHeight - 48, rect.bottom + 8)
    : Math.max(12, rect.top - 8);

  return { top, left, below, dock: false };
}

export function formatSelectionAsQuote(raw: string): string {
  const trimmed = raw.trim();
  const clipped =
    trimmed.length > MAX_QUOTE_CHARS
      ? `${trimmed.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`
      : trimmed;
  return `${clipped
    .split(/\r?\n/)
    .map((line) => (line.trim().length === 0 ? ">" : `> ${line}`))
    .join("\n")}\n\n`;
}

export function ChatSelectionPopover({
  containerRef,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [copied, setCopied] = useState(false);
  const isMobile = useLayoutStore((s) => s.isMobile);

  const updateFromSelection = useCallback(() => {
    const container = containerRef.current;
    if (!container) {
      setPopover(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setPopover(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length === 0) {
      setPopover(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    if (!container.contains(common)) {
      setPopover(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPopover(null);
      return;
    }

    const isTouch =
      isMobile ||
      (typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches));
    const pos = computeSelectionPopoverPosition({
      rect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      isTouch,
    });

    setCopied(false);
    setPopover({ text, ...pos });
  }, [containerRef, isMobile]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(updateFromSelection, 90);
    };
    const hide = () => setPopover(null);

    document.addEventListener("selectionchange", schedule);
    window.addEventListener("resize", hide);
    const container = containerRef.current;
    container?.addEventListener("scroll", hide, { passive: true });
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("selectionchange", schedule);
      window.removeEventListener("resize", hide);
      container?.removeEventListener("scroll", hide);
    };
  }, [containerRef, updateFromSelection]);

  const handleAddToChat = () => {
    if (!popover) return;
    useSelectionBridge.getState().insertPrompt(formatSelectionAsQuote(popover.text), "append");
    window.getSelection()?.removeAllRanges();
    setPopover(null);
  };

  const handleCopy = () => {
    if (!popover) return;
    void copyTextToClipboard(popover.text);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
      setPopover(null);
    }, 600);
  };

  if (!popover) return null;

  return createPortal(
    <div
      className={`chat-selection-popover${popover.dock ? " is-mobile-dock" : popover.below ? " is-below" : ""}`}
      style={popover.dock ? undefined : { top: popover.top, left: popover.left }}
      role="toolbar"
      aria-label="Selection actions"
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className="chat-selection-btn is-primary"
        onClick={handleAddToChat}
        title="Quote selection in chat"
      >
        <MessageSquareQuote size={13} aria-hidden="true" />
        <span>Add to chat</span>
      </button>
      <span className="chat-selection-divider" aria-hidden="true" />
      <button
        type="button"
        className="chat-selection-btn"
        onClick={handleCopy}
        title="Copy selection"
        aria-label="Copy selection"
      >
        {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      </button>
    </div>,
    document.body,
  );
}
