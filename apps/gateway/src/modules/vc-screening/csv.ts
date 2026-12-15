export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1; }
        else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (char !== "\r") cell += char;
  }
  if (quoted) throw new Error("vc_csv_unclosed_quote");
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter((item) => item.some((value) => value.trim().length > 0));
}

export const VC_COMPANY_CSV_TEMPLATE = [
  "company_name,website,sector,geography,stage,round_name,requested_check_size,owner,next_action",
  "Example AI,https://example.com,Enterprise AI,Singapore,Seed,Seed,2000000,Analyst,Schedule founder call",
].join("\r\n");
