import type { StarredEdit } from "./contract";

type Drop = { target: HTMLElement; edge: "before" | "after"; change: StarredEdit };

// The DOM order is the visible order. Convert both keyboard and pointer moves
// to the same insertion key, never reparenting rows during a gesture.
function insertion(row: HTMLElement, target: HTMLElement, after: boolean): Drop | null {
  const edge = after ? "after" : "before";
  const next = (after ? target.nextElementSibling : target) as HTMLElement | null;
  const source = row.parentElement!;
  const key = row.dataset.smKey;
  if (key) {
    const group = target.parentElement!;
    if (source === group && (row === next || row.nextElementSibling === next)) return null;
    return {
      target, edge,
      change: { type: "move", key, groupId: group.dataset.smGroup || null, before: next?.dataset.smKey ?? null },
    };
  }
  if (source === next || source.nextElementSibling === next) return null;
  return {
    target, edge,
    change: { type: "groupMove", id: source.dataset.smGroup!, before: next?.dataset.smGroup || null },
  };
}

export function stepMove(row: HTMLElement, down: boolean) {
  const model = Boolean(row.dataset.smKey);
  const source = model ? row : row.parentElement!;
  const sibling = (down ? source.nextElementSibling : source.previousElementSibling) as HTMLElement | null;
  if (!sibling || !(model ? sibling.dataset.smKey : sibling.dataset.smGroup)) return;
  return insertion(row, sibling, down)?.change;
}

function hitTest(row: HTMLElement, section: HTMLElement, x: number, y: number) {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !section.contains(hit)) return null;
  const block = hit.closest<HTMLElement>("[data-sm-group]") ??
    section.querySelector<HTMLElement>("[data-sm-group]");
  if (!block) return null;
  const item = hit.closest<HTMLElement>("[data-sm-key], .sm-native-group");
  const model = Boolean(row.dataset.smKey);
  if (!model && !block.dataset.smGroup) return insertion(row, block, false);
  if (!item) {
    const first = block.firstElementChild as HTMLElement | null;
    return first ? insertion(row, model ? first : block, model && !first.dataset.smKey) : null;
  }
  const rect = item.getBoundingClientRect();
  // At the midpoint prefer swapping places, including fractional CSS pixels.
  const movingDown = row.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING;
  const after = y >= rect.top + rect.height / 2 + (movingDown ? -1 : 1);
  if (model) return insertion(row, item, !item.dataset.smKey || after);
  return insertion(row, block, Boolean(item.dataset.smKey) || after);
}

export function startDrag(
  start: PointerEvent, grip: HTMLElement, row: HTMLElement, signal: AbortSignal,
  finish: (change?: StarredEdit) => void,
) {
  const section = row.closest<HTMLElement>("[data-sm-starred-section]")!;
  const list = section.parentElement!;
  const { pointerId } = start;
  let x = start.clientX;
  let y = start.clientY;
  let frame = 0;
  let dragging = false;
  let marker: HTMLElement | undefined;
  const options = { signal, capture: true };

  // Only test the row under the pointer. Neither list length nor chat
  // transcript size affects the number of reads per frame.
  const sample = (scroll: boolean) => {
    const box = list.getBoundingClientRect();
    const area = section.getBoundingClientRect();
    const top = Math.max(box.top, area.top, 0);
    const bottom = Math.min(box.bottom, area.bottom, innerHeight);
    if (x < box.left - 20 || x > box.right + 20 || y < top - 40 || y > bottom + 40 || bottom <= top) {
      return null;
    }
    // Sample along the middle of the list, clear of overlay scrollbars.
    const inset = list.scrollWidth > list.clientWidth ? 18 : 6;
    const drop = hitTest(row, section, box.left + box.width / 2,
      Math.max(top + 1, Math.min(y, bottom - inset)));
    if (scroll) {
      const edge = Math.min(36, box.height / 4);
      const delta = Math.min(0, y - box.top - edge) + Math.max(0, y - box.bottom + edge);
      const speed = Math.sign(delta) * Math.min(14, Math.ceil(Math.abs(delta) / 3));
      const distance = speed < 0
        ? Math.max(area.top - box.top, speed, -list.scrollTop)
        : Math.min(area.bottom - box.bottom, speed, list.scrollHeight - list.clientHeight - list.scrollTop);
      if (distance * Math.sign(speed) >= 1) {
        list.scrollTop += distance;
        frame = requestAnimationFrame(paint);
      }
    }
    return drop;
  };
  function paint() {
    frame = 0;
    if (!grip.isConnected) return finish();
    const drop = sample(true);
    if (marker && marker !== drop?.target) delete marker.dataset.smDrop;
    marker = drop?.target;
    if (drop && drop.target.dataset.smDrop !== drop.edge) drop.target.dataset.smDrop = drop.edge;
  }

  window.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    x = event.clientX;
    y = event.clientY;
    if (!dragging) {
      if (Math.hypot(x - start.clientX, y - start.clientY) < 4) return;
      dragging = true;
      row.dataset.smDragging = "true";
    }
    if (!frame) frame = requestAnimationFrame(paint);
  }, options);
  window.addEventListener("pointerup", (event) => {
    if (event.pointerId !== pointerId) return;
    x = event.clientX;
    y = event.clientY;
    finish(dragging && grip.isConnected ? sample(false)?.change : undefined);
  }, options);
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === pointerId) finish();
  };
  window.addEventListener("pointercancel", cancel, options);
  window.addEventListener("blur", () => finish(), { signal });
  grip.addEventListener("lostpointercapture", cancel, { signal });
  signal.addEventListener("abort", () => {
    cancelAnimationFrame(frame);
    if (marker) delete marker.dataset.smDrop;
    delete row.dataset.smDragging;
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
  });
  if (start.isTrusted) grip.setPointerCapture(pointerId);
}
