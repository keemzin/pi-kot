import { useEffect, useRef, type RefObject } from "react";

/** Finger movement before a touch commits to swipe vs scroll, px. */
const DRAG_THRESHOLD = 6;
/** Max |dy| / |dx| ratio at classification time so natural thumb arcs still swipe. */
const MAX_OFF_AXIS = 1.2;
/** Velocity threshold (px/ms) for a quick flick to win regardless of distance. */
const FLING_SPEED = 0.18;
/** Openness fraction (0..1) past which a slow drag settles open. */
const SETTLE_OPENNESS = 0.38;

const CONTROLS = 'button, a, input, textarea, select, [contenteditable="true"]';
const BLOCKING_SURFACES =
  '[role="dialog"], .mobile-actions-overlay, .prompt-nav-sheet-overlay, .settings-panel, .explorer-panel.is-open, .file-viewer-panel, .terminal-panel, .tree-panel';

function hasHorizontalScroller(target: Element, stopAt: Element | null): boolean {
  for (let node: Element | null = target; node && node !== stopAt; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const ox = getComputedStyle(node).overflowX;
      if (ox === "auto" || ox === "scroll") return true;
    }
  }
  return false;
}

function shouldKeepTouch(
  target: EventTarget | null,
  sidebarEl: HTMLElement | null,
  isOpen: boolean,
): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("[data-no-drawer-swipe]")) return true;

  // When closed, don't fight modals, explorer/git/viewer overlays, controls, or code/table scrollers.
  if (!isOpen) {
    if (target.closest(BLOCKING_SURFACES)) return true;
    if (target.closest(CONTROLS)) return true;
    if (hasHorizontalScroller(target, document.body)) return true;
    return false;
  }

  // When open, dragging the sidebar or backdrop closed works even over session rows,
  // unless the touch starts inside a horizontal scroller or text input.
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return true;
  if (hasHorizontalScroller(target, sidebarEl)) return true;
  return false;
}

/**
 * PiChamber-style interactive horizontal drag for the mobile sidebar drawer.
 * Classifies touch intent once at first movement (6px), tracks the finger 1:1
 * via direct DOM transforms (zero React re-renders per frame), and settles by
 * fling velocity or 38% openness threshold.
 */
export function useTouchSwipe(opts: {
  sidebarRef: RefObject<HTMLDivElement | null>;
  backdropRef: RefObject<HTMLDivElement | null>;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  enabled?: boolean;
}) {
  const isOpenRef = useRef(opts.isOpen);
  const onOpenChangeRef = useRef(opts.onOpenChange);
  isOpenRef.current = opts.isOpen;
  onOpenChangeRef.current = opts.onOpenChange;

  const enabled = opts.enabled !== false;

  useEffect(() => {
    if (!enabled) return;

    let start: { x: number; y: number; time: number; wasOpen: boolean } | null = null;
    let dragging = false;
    let width = 280;

    const applyProgress = (progress: number) => {
      const sidebarEl = opts.sidebarRef.current;
      const backdropEl = opts.backdropRef.current;
      const clamped = Math.min(1, Math.max(0, progress));
      if (sidebarEl) {
        sidebarEl.style.transform = `translateX(${(clamped - 1) * width}px)`;
      }
      if (backdropEl) {
        backdropEl.style.opacity = String(clamped);
        backdropEl.style.pointerEvents = clamped > 0.02 ? "auto" : "none";
      }
    };

    const setGrabbed = (grabbed: boolean) => {
      const sidebarEl = opts.sidebarRef.current;
      const backdropEl = opts.backdropRef.current;
      if (sidebarEl) {
        sidebarEl.classList.toggle("is-dragging", grabbed);
        if (!grabbed) sidebarEl.style.transform = "";
      }
      if (backdropEl) {
        backdropEl.classList.toggle("is-dragging", grabbed);
        if (!grabbed) {
          backdropEl.style.opacity = "";
          backdropEl.style.pointerEvents = "";
        }
      }
    };

    const reset = () => {
      if (dragging) setGrabbed(false);
      start = null;
      dragging = false;
    };

    const computeProgress = (touch: Touch): number => {
      const base = start!.wasOpen ? 1 : 0;
      const dx = touch.clientX - start!.x;
      return Math.min(1, Math.max(0, base + dx / Math.max(1, width)));
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (dragging) reset();
      if (e.touches.length !== 1) return;
      const open = isOpenRef.current;
      if (shouldKeepTouch(e.target, opts.sidebarRef.current, open)) return;
      const touch = e.touches[0]!;
      start = { x: touch.clientX, y: touch.clientY, time: Date.now(), wasOpen: open };
      width = opts.sidebarRef.current?.getBoundingClientRect().width || 280;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!start) return;
      if (e.touches.length !== 1) {
        reset();
        return;
      }
      const touch = e.touches[0]!;
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;

      if (!dragging) {
        if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
        const isHorizontal = Math.abs(dy) <= Math.abs(dx) * MAX_OFF_AXIS;
        const validDirection = start.wasOpen ? dx < 0 : dx > 0;
        if (!isHorizontal || !validDirection) {
          start = null;
          return;
        }
        dragging = true;
        setGrabbed(true);
      }

      if (e.cancelable) e.preventDefault();
      applyProgress(computeProgress(touch));
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const touch = e.changedTouches[0];
      if (!dragging || !start || !touch) {
        reset();
        return;
      }
      if (e.cancelable) e.preventDefault();
      const dx = touch.clientX - start.x;
      const dt = Math.max(1, Date.now() - start.time);
      const speed = dx / dt; // px/ms (+ right = open, - left = close)
      const progress = computeProgress(touch);
      const shouldOpen =
        Math.abs(speed) > FLING_SPEED ? speed > 0 : progress > SETTLE_OPENNESS;
      const wasOpen = start.wasOpen;
      reset();
      if (shouldOpen !== wasOpen) {
        onOpenChangeRef.current(shouldOpen);
      }
    };

    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    window.addEventListener("touchmove", handleTouchMove, { passive: false });
    window.addEventListener("touchend", handleTouchEnd, { passive: false });
    window.addEventListener("touchcancel", reset, { passive: true });

    return () => {
      reset();
      window.removeEventListener("touchstart", handleTouchStart);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchend", handleTouchEnd);
      window.removeEventListener("touchcancel", reset);
    };
  }, [enabled, opts.sidebarRef, opts.backdropRef]);
}
