import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

// Pointer capture keeps WebKit drag operations inside the view without starting
// a native drag session. Column dividers have their own, separate hit area.
export function useReorder<T extends string>(items: T[], onMove: (next: T[]) => void, axis: "x" | "y" | "wrap") {
  const [dragging, setDragging] = useState<T | null>(null);
  const [target, setTarget] = useState<T | null>(null);
  const pending = useRef<{ id: number; x: number; y: number; over: T; moved: boolean } | null>(null);
  const suppress = useRef(false);
  const frame = useRef<number | null>(null);
  function stopScroll() {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }
  useEffect(() => stopScroll, []);

  function move(from: T, to: T) {
    const a = items.indexOf(from), b = items.indexOf(to);
    if (a === b || a < 0 || b < 0) return;
    const next = [...items];
    next.splice(b, 0, ...next.splice(a, 1));
    onMove(next);
  }
  function cancel() {
    stopScroll();
    pending.current = null;
    setDragging(null);
    setTarget(null);
  }
  function track(group: HTMLElement, clientX: number, clientY: number) {
    const p = pending.current;
    if (!p || !group.isConnected) return;

    // Continue scrolling when the pointer rests at the edge of a long list.
    const region = group.closest<HTMLElement>("[data-reorder-scroll]");
    if (region) {
      const box = region.getBoundingClientRect();
      const horizontal = axis === "x";
      const offset = horizontal ? "scrollLeft" : "scrollTop";
      const before = region[offset];
      const distance = horizontal ? clientX - box.left : clientY - box.top;
      const length = horizontal ? box.width : box.height;
      if (distance < 18) region[offset] -= 10;
      else if (distance > length - 18) region[offset] += 10;
      if (before !== region[offset]) {
        frame.current = requestAnimationFrame(() => track(group, clientX, clientY));
      }
    }

    let closest = Infinity;
    for (const sibling of group.querySelectorAll<HTMLElement>(":scope > [data-reorder-item]")) {
      const item = sibling.dataset.reorderItem as T;
      const rect = sibling.getBoundingClientRect();
      const x = Math.max(0, rect.left - clientX, clientX - rect.right);
      const y = Math.max(0, rect.top - clientY, clientY - rect.bottom);
      const distance = axis === "x" ? x : axis === "y" ? y : x * x + y * y;
      if (distance < closest) {
        p.over = item;
        closest = distance;
      }
    }
    setTarget(p.over);
  }

  function bind(key: T) {
    return {
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (e.button !== 0 || e.isPrimary === false || pending.current) return;
        suppress.current = false;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        pending.current = { id: e.pointerId, x: e.clientX, y: e.clientY, over: key, moved: false };
      },
      onPointerMove(e: PointerEvent<HTMLElement>) {
        const p = pending.current;
        if (!p || e.pointerId !== p.id) return;
        const dx = Math.abs(e.clientX - p.x), dy = Math.abs(e.clientY - p.y);
        if (!p.moved && (axis === "x" ? dx : axis === "y" ? dy : Math.max(dx, dy)) < 5) return;
        p.moved = true;
        suppress.current = true;
        setDragging(key);
        const row = e.currentTarget.closest<HTMLElement>("[data-reorder-item]");
        const group = row?.parentElement;
        if (!group) return;
        stopScroll();
        track(group, e.clientX, e.clientY);
      },
      onPointerUp(e: PointerEvent<HTMLElement>) {
        const p = pending.current;
        if (!p || e.pointerId !== p.id) return;
        cancel();
        if (p.moved) move(key, p.over);
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onClickCapture(e: MouseEvent<HTMLElement>) {
        if (!suppress.current || e.detail === 0) return;
        suppress.current = false;
        e.preventDefault();
        e.stopPropagation();
      },
      onKeyDown(e: KeyboardEvent<HTMLElement>) {
        if (e.key === "Escape" && pending.current) {
          e.preventDefault();
          cancel();
          return;
        }
        if (!e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
        const keys = axis === "y" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        if (!keys.includes(e.key)) return;
        e.preventDefault();
        move(key, items[items.indexOf(key) + (e.key === keys[0] ? -1 : 1)]);
      }
    };
  }
  return { bind, dragging, target };
}
