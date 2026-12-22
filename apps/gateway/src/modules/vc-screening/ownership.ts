/** Display only. A positive stake below one basis point must not become 0%. */
export function ownershipPct(fraction: number): number {
  const pct = fraction * 100;
  if (Math.abs(pct) < 0.1) return Number(pct.toPrecision(3));
  // Fractional rounds can put the same half-basis-point tie a few ulps apart.
  const bps = pct * 100;
  return Math.round(bps + 8 * Number.EPSILON * Math.abs(bps)) / 100;
}
