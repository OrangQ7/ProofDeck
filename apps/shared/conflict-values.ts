const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 21 });

/** Preserve the full value and unit until the final, human-readable formatting step. */
export function rawConflictValue(m: { normalizedValueNumeric: number | null; normalizedUnit: string | null }): string {
  if (m.normalizedValueNumeric == null) return "?";
  return [number.format(m.normalizedValueNumeric), m.normalizedUnit].filter(Boolean).join(" ");
}

/** One conflict (one metric and period) at a time. Do not collapse its underlying evidence. */
export function conflictValues(
  values: readonly string[],
  format: (raw: string) => string,
  separator = " vs ",
  sources?: readonly (readonly string[])[],
): string {
  const groups = new Map<string, Set<string>>();
  values.forEach((raw, i) => {
    const titles = groups.get(raw) ?? new Set<string>();
    for (const title of sources?.[i] ?? []) if (title) titles.add(title);
    groups.set(raw, titles);
  });
  const labels = [...groups.keys()].map(format);
  // Distinct amounts may both abbreviate to e.g. 3.93 亿. Show the originals in that case.
  const ambiguous = new Set(labels).size !== labels.length;
  return [...groups].map(([raw, titles], i) =>
    (ambiguous ? raw : labels[i]) + (titles.size ? " (" + [...titles].join(", ") + ")" : "")
  ).join(separator);
}
