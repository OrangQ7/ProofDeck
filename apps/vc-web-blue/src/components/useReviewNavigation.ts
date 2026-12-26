import { useCallback, useLayoutEffect, useRef, type RefObject, type SyntheticEvent } from "react";

type ReviewTab = "dd" | "ic";
const isReview = (tab: string): tab is ReviewTab => tab === "dd" || tab === "ic";
type Proof = { key: string; rect: DOMRect; anchor: HTMLElement; row: HTMLElement };
type Transfer = { top: number; focus: boolean; key?: string; origin?: Proof; first?: boolean; atStart?: boolean };
type Bookmark = { top: number; fromLink: boolean; atStart: boolean };

// Each figure can exist twice in the DOM. Only the currently rendered copy may participate.
function findProof(root: HTMLElement | null, key?: string, visibleBelow?: number): Proof | undefined {
  if (!root) return;
  for (const row of root.querySelectorAll<HTMLElement>("[data-review-key]")) {
    const id = row.dataset.reviewKey;
    if (!id || (key && id !== key) || !row.getClientRects().length) continue;
    const anchor = row.querySelector<HTMLElement>("[data-proof-anchor]") ?? row;
    const rect = anchor.getBoundingClientRect();
    if (!rect.height) continue;
    if (visibleBelow != null && (rect.bottom <= visibleBelow || rect.top >= window.innerHeight)) continue;
    return { key: id, anchor, row, rect };
  }
}

function animateProof(origin: Proof | undefined, dest: Proof, explicit: boolean, inset: number) {
  if (!dest.anchor.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const rect = dest.anchor.getBoundingClientRect();
  if (rect.bottom <= inset || rect.top >= window.innerHeight) return;
  const dx = origin ? origin.rect.left - rect.left : 0;
  const dy = origin ? origin.rect.top - rect.top : 0;
  // Never fly a label through unrelated rows or sideways across a narrow screen.
  const nearby = origin && Math.abs(dx) <= Math.min(144, window.innerWidth / 3) && Math.abs(dy) <= 160;
  if (!nearby && !explicit) return;
  const distance = Math.max(1, Math.hypot(dx, dy) / 34);
  const start = nearby ? (dx / distance) + "px " + (dy / distance) + "px" : "0px 0px";
  return dest.anchor.animate([
    { translate: start, backgroundColor: "rgba(43,96,224,.12)", easing: "cubic-bezier(.18,.75,.2,1)" },
    { translate: "0px 0px", backgroundColor: "rgba(43,96,224,.045)", offset: .53 },
    { translate: "0px 0px", backgroundColor: "rgba(43,96,224,0)" },
  ], { duration: explicit ? 420 : 310 });
}

/** Capture the outgoing sheet before React swaps the panels, restore it before the next paint. */
export function useReviewNavigation(dealId: string, tab: string, nav: RefObject<HTMLElement>) {
  const marker = useRef<HTMLDivElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const active = useRef(tab);
  const positions = useRef<Partial<Record<ReviewTab, Bookmark>>>({});
  const selected = useRef<string>();
  const transfer = useRef<Transfer>();
  const motion = useRef<Animation>();
  const remember = (event: SyntheticEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const owner = target.closest<HTMLElement>("[data-review-select],[data-review-key]");
    selected.current = owner?.dataset.reviewSelect ?? owner?.dataset.reviewKey;
  };

  const begin = useCallback((next: string, focus: boolean, key?: string) => {
    const from = active.current;
    const top = marker.current?.getBoundingClientRect().top ?? 0;
    if (from === next) {
      if (!isReview(from) && top < -1) window.scrollBy({ top, behavior: "instant" });
      if (focus) nav.current?.querySelector<HTMLElement>(".ws-tab.is-active")?.focus({ preventScroll: true });
      return false;
    }
    motion.current?.cancel();
    motion.current = undefined;
    const pending: Transfer = { top: Math.max(0, top), focus };
    if (isReview(from) && isReview(next)) {
      // The marker keeps scrolling after the tabs stick. The first row-height past it
      // is still the header area; don't snap to another sheet's old start there.
      const threshold = Math.max(50, nav.current?.offsetHeight ?? 0);
      const deep = top < -threshold;
      const saved = positions.current[next];
      positions.current[from] = { top, fromLink: Boolean(key), atStart: window.scrollY < 1 };
      if (!deep) pending.top = top;
      if (saved && (saved.fromLink || deep || saved.top < -threshold)) {
        pending.top = saved.top;
        pending.atStart = saved.atStart;
      }
      pending.first = saved == null && deep;
      pending.key = key;
      const wanted = key ?? selected.current;
      const inset = nav.current?.getBoundingClientRect().bottom ?? 0;
      if (wanted) pending.origin = findProof(mount.current, wanted, inset);
      if (!key && !pending.origin && deep) pending.origin = findProof(mount.current, undefined, inset);
    } else {
      positions.current = {};
      selected.current = undefined;
    }
    transfer.current = pending;
    return true;
  }, [nav]);

  useLayoutEffect(() => () => {
    motion.current?.cancel();
    motion.current = undefined;
    transfer.current = undefined;
    selected.current = undefined;
    positions.current = {};
  }, [dealId]);

  useLayoutEffect(() => {
    active.current = tab;
    const move = transfer.current;
    transfer.current = undefined;
    if (!move || !marker.current) return;
    const destKey = move.key ?? move.origin?.key;
    const dest = destKey ? findProof(mount.current, destKey) : undefined;
    const inset = (nav.current?.offsetHeight ?? 0) + 16;
    let shift = move.atStart ? -window.scrollY : marker.current.getBoundingClientRect().top - move.top;
    // A direct citation takes priority over the destination's previous scroll position.
    if (dest && move.key) {
      shift = dest.row.getBoundingClientRect().top - inset;
    } else if (dest && move.first && move.origin) {
      shift = Math.max(marker.current.getBoundingClientRect().top, dest.rect.top - Math.max(inset, move.origin.rect.top));
    }
    if (Math.abs(shift) > 1) window.scrollBy({ top: shift, behavior: "instant" });
    if (dest && move.key) dest.row.focus({ preventScroll: true });
    else if (move.focus) nav.current?.querySelector<HTMLElement>(".ws-tab.is-active")?.focus({ preventScroll: true });
    if (dest) motion.current = animateProof(move.origin, dest, Boolean(move.key), inset);
  }, [nav, tab]);

  return { marker, begin, reviewProps: { ref: mount, onClickCapture: remember, onFocusCapture: remember } };
}
