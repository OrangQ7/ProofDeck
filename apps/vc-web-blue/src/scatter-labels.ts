/**
 * Label placement for scatter charts. Points are data and never move; only their labels do.
 *
 * Each label tries the free sides of its dot first (right, left, above, below, then the diagonals). Failing that it
 * moves further out and is joined to its dot by a short leader line. If nothing fits, the label is hidden and the
 * chart shows the full name on hover, focus or click instead. A placed label never covers another label, any dot,
 * or a reserved area (quadrant captions), and never leaves the plot bounds.
 */

export interface Box { x: number; y: number; w: number; h: number }

export interface LabelPoint { id: string; x: number; y: number; r: number; label: string }

export interface PlacedLabel {
  id: string;
  /** Hidden when there is no free spot; show the name on demand instead. */
  visible: boolean;
  box: Box | null;
  /** Text anchor point (left edge, baseline) for the placed box. */
  textX: number;
  textY: number;
  /** Leader line from the dot's edge to the label, when the label sits away from its dot. */
  leader: { x1: number; y1: number; x2: number; y2: number } | null;
}

export interface LabelLayoutOptions {
  bounds: Box;
  /** Measured width of a label in px. */
  measure: (text: string) => number;
  fontSize: number;
  /** Areas labels must stay clear of (quadrant captions, legends). */
  reserved?: Box[];
  /** Gap between a dot and a label placed next to it. */
  gap?: number;
  /** Extra distance for a label joined by a leader line. */
  leaderLength?: number;
}

export function boxesOverlap(a: Box, b: Box, pad = 0): boolean {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

function inside(b: Box, bounds: Box): boolean {
  return b.x >= bounds.x && b.y >= bounds.y && b.x + b.w <= bounds.x + bounds.w && b.y + b.h <= bounds.y + bounds.h;
}

// Directions in order of preference: beside, then above / below, then diagonals.
const DIRECTIONS: Array<[number, number]> = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]];

function candidate(p: LabelPoint, dx: number, dy: number, w: number, h: number, dist: number): Box {
  const cx = dx === 0 ? p.x - w / 2 : dx > 0 ? p.x + dist : p.x - dist - w;
  const cy = dy === 0 ? p.y - h / 2 : dy > 0 ? p.y + dist : p.y - dist - h;
  return { x: cx, y: cy, w, h };
}

/** Point on the box edge nearest to (x, y), for the leader line end. */
function nearestOnBox(b: Box, x: number, y: number) {
  return { x: Math.max(b.x, Math.min(x, b.x + b.w)), y: Math.max(b.y, Math.min(y, b.y + b.h)) };
}

export function layoutScatterLabels(points: LabelPoint[], opts: LabelLayoutOptions): PlacedLabel[] {
  const gap = opts.gap ?? 3;
  const leaderLength = opts.leaderLength ?? 14;
  const h = Math.ceil(opts.fontSize * 1.25);
  const dotBoxes = points.map((p) => ({ id: p.id, box: { x: p.x - p.r, y: p.y - p.r, w: p.r * 2, h: p.r * 2 } }));
  const placed: Box[] = [];
  const result = new Map<string, PlacedLabel>();

  // Most crowded dots choose first, so they get the near spots; ties go top-to-bottom for a stable layout.
  const crowd = (p: LabelPoint) => points.filter((q) => q !== p && Math.hypot(q.x - p.x, q.y - p.y) < 60).length;
  const order = [...points].sort((a, b) => crowd(b) - crowd(a) || a.y - b.y || a.x - b.x);

  for (const p of order) {
    const w = Math.ceil(opts.measure(p.label)) + 2;
    let chosen: { box: Box; far: boolean } | null = null;
    for (const far of [false, true]) {
      const dist = p.r + gap + (far ? leaderLength : 0);
      for (const [dx, dy] of DIRECTIONS) {
        const box = candidate(p, dx, dy, w, h, dist);
        if (!inside(box, opts.bounds)) continue;
        if (placed.some((b) => boxesOverlap(box, b, 1))) continue;
        if (dotBoxes.some((d) => boxesOverlap(box, d.box, 1))) continue;
        if ((opts.reserved ?? []).some((r) => boxesOverlap(box, r, 1))) continue;
        // A leader line must not cut through another label.
        if (far) {
          const end = nearestOnBox(box, p.x, p.y);
          const steps = 6;
          let crosses = false;
          for (let i = 1; i < steps && !crosses; i++) {
            const x = p.x + ((end.x - p.x) * i) / steps;
            const y = p.y + ((end.y - p.y) * i) / steps;
            crosses = placed.some((b) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h);
          }
          if (crosses) continue;
        }
        chosen = { box, far };
        break;
      }
      if (chosen) break;
    }
    if (!chosen) {
      result.set(p.id, { id: p.id, visible: false, box: null, textX: 0, textY: 0, leader: null });
      continue;
    }
    placed.push(chosen.box);
    let leader: PlacedLabel["leader"] = null;
    if (chosen.far) {
      const end = nearestOnBox(chosen.box, p.x, p.y);
      const len = Math.hypot(end.x - p.x, end.y - p.y) || 1;
      leader = { x1: p.x + ((end.x - p.x) / len) * (p.r + 1), y1: p.y + ((end.y - p.y) / len) * (p.r + 1), x2: end.x, y2: end.y };
    }
    result.set(p.id, {
      id: p.id,
      visible: true,
      box: chosen.box,
      textX: chosen.box.x + 1,
      textY: chosen.box.y + h / 2 + opts.fontSize * 0.36,
      leader,
    });
  }
  return points.map((p) => result.get(p.id)!);
}

/** Dots close enough that a pointer can't reliably pick one: clicking any of them offers the whole group. */
export function nearbyGroups(points: Array<{ id: string; x: number; y: number; r: number }>, slack = 4): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const p of points) {
    groups.set(p.id, points.filter((q) => q.id === p.id || Math.hypot(q.x - p.x, q.y - p.y) <= p.r + q.r + slack).map((q) => q.id));
  }
  return groups;
}

/** Width estimate when no canvas is available: CJK glyphs are about 1em, Latin about 0.58em. */
export function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += /[⺀-鿿＀-￯]/.test(ch) ? fontSize : fontSize * 0.58;
  return w;
}
