/** PDF text layers differ in digit width, spaces, thousands separators and minus signs. */
export const normalizeEvidence = (text: string) =>
  text.normalize("NFKC").replace(/[\s,，]/g, "").replace(/−/g, "-").toLowerCase();

/** The PDF text layer can place a superscript footnote on its own line.
 * Keep all amounts and accounting negatives intact when matching the rest. */
export function matchesSourceLine(quotedText: string, lineText: string, query = "") {
  const line = normalizeEvidence(lineText);
  const needle = normalizeEvidence(query);
  if (needle) return line.includes(needle);
  const quote = normalizeEvidence(quotedText);
  if (/^[$€£¥]\d+(?:\.\d+)?$/.test(quote)) {
    return [...lineText.normalize("NFKC").matchAll(/[$€£¥]\s*\d[\d,，]*(?:\.\d+)?/g)]
      .some(m => normalizeEvidence(m[0]) === quote);
  }
  if (line.length >= 5 && (quote.includes(line) || (quote.length >= 5 && line.includes(quote)))) return true;
  const label = /^(.*[a-z])\s*\(\d{1,2}\)\s+([\d$£€¥][\d$£€¥.,\s]{4,})$/i.exec(quotedText.trim());
  return !!label && /[a-z]{3}/i.test(label[1]!) && line === normalizeEvidence(label[1]! + label[2]!);
}
