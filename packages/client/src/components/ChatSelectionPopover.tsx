import { useEffect, useState, useCallback, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, MessageSquareQuote } from "lucide-react";
import { useSelectionBridge } from "../stores/selection-bridge";

const MAX_QUOTE_CHARS = 2000;

interface PopoverState {
  text: string;
  top: number;
  left: number;
  below: boolean;
}

export function formatSelectionAsQuote(raw: string): string {
  const trimmed = raw.trim();
  const clipped =
    trimmed.length > MAX_QUOTE_CHARS
      ? `${trimmed.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`
      : trimmed;
  return `${clipped
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n")}\n\n`;
}

export function ChatSelectionPopover({
  containerRef,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [copied, setCopied] = useState(false);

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

    const popoverHalfW = 92;
    const minLeft = popoverHalfW + 10;
    const maxLeft = Math.max(minLeft, window.innerWidth - popoverHalfW - 10);
    const left = Math.min(maxLeft, Math.max(minLeft, rect.left + rect.width / 2));

    const below = rect.top < 56;
    const top = below
      ? Math.min(window.innerHeight - 48, rect.bottom + 8)
      : Math.max(12, rect.top - 8);

    setCopied(false);
    setPopover({ text, top, left, below });
  }, [containerRef]);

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
    void navigator.clipboard?.writeText(popover.text).catch(() => {});
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
      setPopover(null);
    }, 600);
  };

  if (!popover) return null;

  return createPortal(
    <div
      className={`chat-selection-popover${popover.below ? " is-below" : ""}`}
      style={{ top: popover.top, left: popover.left }}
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
