"use client";

import { useEffect, useRef } from "react";

// Swipe left on the phone drawer to close it. The panel (first child of the returned ref's
// element) follows the finger and the backdrop (second child) fades; let go past a third of
// the width, or flick, and it slides out, else it snaps back. Styles are set directly, so a
// drag doesn't re-render the sidebar. The drawer needs `touch-action: pan-y`, so the browser
// keeps vertical scrolling and leaves horizontal moves to this.
export function useSwipeToClose<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const root = ref.current;
    if (!open || !root) return;
    const panel = root.children[0] as HTMLElement | undefined;
    const backdrop = root.children[1] as HTMLElement | undefined;
    if (!panel) return;

    let startX = 0;
    let startY = 0;
    let startT = 0;
    let mode: "undecided" | "drag" | "scroll" = "scroll";
    let dx = 0;
    let closing: ReturnType<typeof setTimeout> | null = null;

    const apply = (x: number, animate: boolean) => {
      panel.style.transition = animate ? "transform 200ms ease-out" : "none";
      panel.style.transform = x ? `translateX(${x}px)` : "";
      if (backdrop) {
        // A negative margin moves the backdrop's edge with the panel's, so no undimmed strip opens.
        backdrop.style.transition = animate ? "margin-left 200ms ease-out, opacity 200ms ease-out" : "none";
        backdrop.style.marginLeft = x ? `${x}px` : "";
        backdrop.style.opacity = x ? String(Math.max(0, 1 + x / panel.offsetWidth)) : "";
      }
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || closing) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startT = e.timeStamp;
      mode = "undecided";
      dx = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (mode === "scroll") return;
      const mx = e.touches[0].clientX - startX;
      const my = e.touches[0].clientY - startY;
      if (mode === "undecided") {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
        mode = Math.abs(mx) > Math.abs(my) && mx < 0 ? "drag" : "scroll";
        if (mode === "scroll") return;
      }
      dx = Math.min(0, mx);
      apply(dx, false);
    };
    const onEnd = (e: TouchEvent) => {
      if (mode !== "drag") return;
      mode = "scroll";
      const width = panel.offsetWidth;
      const speed = dx / Math.max(1, e.timeStamp - startT);
      if (dx < -width / 3 || (speed < -0.3 && dx < -30)) {
        apply(-width, true);
        closing = setTimeout(() => {
          closing = null;
          apply(0, false);
          onCloseRef.current();
        }, 200);
      } else {
        apply(0, true);
      }
    };

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: true });
    root.addEventListener("touchend", onEnd);
    root.addEventListener("touchcancel", onEnd);
    return () => {
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", onEnd);
      if (closing) clearTimeout(closing);
      apply(0, false);
    };
  }, [open]);

  return ref;
}
