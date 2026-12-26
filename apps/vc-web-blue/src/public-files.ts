// Browser-only readers. Keep the binary data local, including PDF text extraction.
import type JSZip from "jszip";
import type { DocumentText, Passage } from "./file-check";

const MiB = 1024 * 1024;
const maxPages = 100;
const maxText = 500_000;
const maxLines = 20_000;
type Add = (location: string, text: string, cells?: string[], sheet?: string) => void;
class DocumentError extends Error {}

function limit(zh: boolean, cn: string, en: string): never {
  throw new DocumentError(zh ? cn : en);
}

function decode(data: Uint8Array) {
  const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le"
    : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(data);
  if (/[\x00-\x08\x0b\x0e-\x1f]/.test(text)) throw new Error("Binary data");
  return text;
}

// A quoted amount such as "1,200,000" is one cell. Keep the original
// record as evidence and its physical start line, even for multiline notes.
function csv(text: string, zh: boolean, add: Add) {
  const first = text.split(/\r?\n/, 1)[0];
  const separator = first.includes("\t") ? "\t" : !first.includes(",") && first.includes(";") ? ";" : ",";
  let line = 1, start = 0, firstLine = 1;
  let cells: string[] = [], field = "", quoted = false, closed = false;
  const malformed = () => limit(zh, "CSV 第 " + firstLine + " 行的引号不完整，请重新导出。",
    "Check the CSV quotes on line " + firstLine + " or export it again.");
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c == null) malformed();
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else {
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
        field += c;
      }
    } else if (c === separator || c === "\n" || c === "\r" || c == null) {
      cells.push(field.trim());
      field = ""; closed = false;
      if (c === separator) continue;
      add(zh ? "第 " + firstLine + " 行" : "Line " + firstLine, text.slice(start, i), cells);
      if (c === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
      firstLine = ++line;
      cells = [];
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed && c.trim()) malformed();
    else field += c;
  }
}

async function pdf(data: Uint8Array, zh: boolean, add: Add) {
  const [lib, { default: workerURL }] = await Promise.all([
    import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  const port = new Worker(workerURL, { type: "module" });
  const worker = lib.PDFWorker.create({ port, verbosity: 0 });
  let timer: number | undefined;
  try {
    const task = lib.getDocument({
      data, worker, verbosity: 0, useWorkerFetch: false, useWasm: false,
      disableFontFace: true, stopAtErrors: true, maxImageSize: 4_000_000,
    });
    const extract = async () => {
      const doc = await task.promise;
      if (doc.numPages > maxPages) limit(zh, "PDF 最多支持 100 页，请拆分文件。", "Split the PDF into files of up to 100 pages.");
      let count = 0, chars = 0;
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const reader = page.streamTextContent().getReader();
        const location = zh ? "第 " + n + " 页" : "Page " + n;
        let line = "", y = 0, right = 0, found = false;
        const flush = () => {
          if (line.trim()) { add(location, line); found = true; }
          line = "";
        };
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (!("str" in item)) continue;
            chars += item.str.length;
            if (++count > 150_000 || chars > maxText) limit(zh, "PDF 文字过多，请按章节拆分。", "Too much PDF text. Split the document into sections.");
            const x = item.transform[4], baseline = item.transform[5], h = item.height || 10;
            if (line && Math.abs(baseline - y) > Math.max(1, h * 0.45)) flush();
            if (line && x - right > h * 0.18) line += " ";
            line += item.str;
            right = x + item.width;
            y = baseline;
            if (item.hasEOL) flush();
          }
        }
        flush();
        page.cleanup();
        if (!found) limit(zh, location + " 没有可提取文字，请先做 OCR 或移除空白页。", location + " has no readable text. Run OCR or remove blank pages.");
      }
    };
    await Promise.race([extract(), new Promise<never>((_, reject) => {
      port.onerror = () => reject(new DocumentError(zh ? "PDF 解析器加载失败，请刷新后重试。" : "The PDF reader could not load. Refresh and try again."));
      timer = window.setTimeout(() => reject(new DocumentError(zh ? "PDF 解析超时，请拆分文件。" : "PDF processing timed out. Split this file.")), 30_000);
    })]);
  } finally {
    window.clearTimeout(timer);
    worker.destroy();
    port.terminate();
  }
}

// Bound directory size before JSZip allocates individual entries. ZIP64, encrypted,
// multi-disk and very large packages are outside the browser trial's limits.
function checkZip(bytes: Uint8Array, zh: boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const invalid = () => limit(zh, "无法读取 Office 压缩包，请取消加密并重新另存文件。", "Invalid or unsupported Office package. Save an unencrypted copy.");
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && u32(end) !== 0x06054b50) end--;
  if (end < Math.max(0, bytes.length - 65557) || end + 22 + u16(end + 20) !== bytes.length ||
      u32(0) !== 0x04034b50 || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) invalid();
  const entries = u16(end + 10);
  let pos = u32(end + 16), total = 0;
  if (pos + u32(end + 12) !== end) invalid();
  if (entries > 1500) limit(zh, "Office 文件内的条目超过 1500 个，请精简文件。", "The Office file has over 1,500 entries. Simplify it first.");
  for (let i = 0; i < entries; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50 || (u16(pos + 8) & 1) || u16(pos + 28) > 1024) invalid();
    total += u32(pos + 24);
    if (total > 64 * MiB) limit(zh, "Office 解压后超过 64 MiB，请拆分。", "The expanded Office file exceeds 64 MiB. Split it first.");
    pos += 46 + u16(pos + 28) + u16(pos + 30) + u16(pos + 32);
  }
  if (pos !== end) invalid();
  return entries;
}

type StreamEntry = JSZip.JSZipObject & { internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array> };

function xmlReader(zip: JSZip, zh: boolean) {
  let total = 0;
  return async (path: string) => {
    const entry = zip.file(path) as StreamEntry | null;
    if (!entry || entry.unsafeOriginalName !== path) throw new Error("Missing package part");
    // Do not rely on declared ZIP lengths. Stop consuming inflated chunks at the limit.
    const xml = await new Promise<string>((resolve, reject) => {
      const stream = entry.internalStream("uint8array");
      const chunks: Uint8Array[] = [];
      let size = 0;
      stream.on("data", chunk => {
        size += chunk.byteLength;
        total += chunk.byteLength;
        if (size > 5 * MiB || total > 16 * MiB) {
          stream.pause();
          reject(new DocumentError(zh ? "Office 正文过大，请拆分文件。" : "Too much Office document data. Split the file."));
          return;
        }
        chunks.push(chunk);
      }).on("error", reject).on("end", () => {
        try {
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const c of chunks) { bytes.set(c, offset); offset += c.length; }
          resolve(decode(bytes));
        } catch (error) { reject(error); }
      }).resume();
    });
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("Unsafe XML");
    if ((xml.match(/</g)?.length ?? 0) > 180_000) limit(zh, "Office 正文过于复杂，请精简文件。", "The Office document is too complex. Simplify it first.");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.getElementsByTagNameNS("*", "parsererror").length) throw new Error("Invalid XML");
    return doc;
  };
}

const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS("*", name));
function richText(node: Element) {
  const runs: string[] = [];
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT, {
    acceptNode: el => ["rPh", "p", "del"].includes((el as Element).localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let el = walk.nextNode() as Element | null; el; el = walk.nextNode() as Element | null) {
    if (el.localName === "t") runs.push(el.textContent || "");
    else if (["tab", "br", "cr"].includes(el.localName)) runs.push(" ");
  }
  return runs.join("");
}

async function office(data: Uint8Array, ext: string, zh: boolean, add: Add) {
  const count = checkZip(data, zh);
  const { default: Zip } = await import("jszip");
  const zip = await Zip.loadAsync(data);
  if (Object.keys(zip.files).length !== count) throw new Error("Duplicate package entries");
  const read = xmlReader(zip, zh);
  if (ext === "docx") {
    const doc = await read("word/document.xml");
    if (elements(doc, "altChunk").length) limit(zh, "正文含外部嵌入内容，请先导出文字版 PDF。", "Embedded document content detected. Export a text PDF first.");
    elements(doc, "p").forEach((p, i) => add(zh ? "第 " + (i + 1) + " 段" : "Paragraph " + (i + 1), richText(p)));
    return;
  }

  // Follow the declared slide/sheet order instead of assuming ZIP filename order.
  const ppt = ext === "pptx";
  const dir = ppt ? "ppt/" : "xl/";
  const index = ppt ? "presentation.xml" : "workbook.xml";
  const parts = elements(await read(dir + index), ppt ? "sldId" : "sheet");
  if (ppt && parts.length > maxPages) limit(zh, "PPTX 最多支持 100 张幻灯片。", "PPTX files may have up to 100 slides.");
  if (!ppt && parts.length > 20) limit(zh, "XLSX 最多支持 20 个工作表。", "XLSX files may have up to 20 sheets.");
  const targets = new Map(elements(await read(dir + "_rels/" + index + ".rels"), "Relationship")
    .filter(r => r.getAttribute("TargetMode") !== "External")
    .map(r => [r.getAttribute("Id"), r.getAttribute("Target")]));
  const strings = !ppt && zip.file("xl/sharedStrings.xml")
    ? elements(await read("xl/sharedStrings.xml"), "si").map(richText) : [];
  let percent: boolean[] = [];
  if (!ppt && zip.file("xl/styles.xml")) {
    const styles = await read("xl/styles.xml");
    const formats = new Set(["9", "10"]);
    for (const f of elements(styles, "numFmt")) {
      if (f.getAttribute("formatCode")?.includes("%")) formats.add(f.getAttribute("numFmtId") || "");
    }
    const xfs = elements(styles, "cellXfs")[0];
    if (xfs) percent = elements(xfs, "xf").map(f => formats.has(f.getAttribute("numFmtId") || ""));
  }
  let expandedCells = 0;
  for (const [i, part] of parts.entries()) {
    const rel = Array.from(part.attributes).find(a => a.localName === "id" && a.namespaceURI?.endsWith("/relationships"));
    const target = rel && targets.get(rel.value);
    if (!target) throw new Error("Missing relationship");
    const path = target.startsWith("/") ? target.slice(1) : dir + target;
    if (!(ppt ? /^ppt\/slides\/[^/\\]+\.xml$/ : /^xl\/worksheets\/[^/\\]+\.xml$/).test(path)) {
      limit(zh, "不支持此页或工作表类型，请导出文字版 PDF。", "Unsupported slide or worksheet type. Export a text PDF.");
    }
    const doc = await read(path);
    if (ppt) {
      const loc = zh ? "第 " + (i + 1) + " 张幻灯片" : "Slide " + (i + 1);
      const paragraphs = elements(doc, "p").map(richText);
      if (!paragraphs.some(p => p.trim())) limit(zh, loc + " 没有可提取文字，请先做 OCR。", loc + " has no readable text. Run OCR first.");
      paragraphs.forEach(text => add(loc, text));
      continue;
    }
    const sheet = part.getAttribute("name") || String(i + 1);
    for (const [r, row] of elements(doc, "row").entries()) {
      const n = row.getAttribute("r") || String(r + 1);
      if (sheet.length > 100 || !/^\d{1,7}$/.test(n)) throw new Error("Invalid row reference");
      const loc = sheet + (zh ? " · 第 " + n + " 行" : " · Row " + n);
      const values: string[] = [];
      for (const c of elements(row, "c")) {
        // A blank cell is commonly absent from worksheet XML. Use the
        // actual column reference so subsequent periods never shift left.
        const ref = c.getAttribute("r");
        if (ref) {
          const cell = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
          if (!cell || cell[2] !== n) throw new Error("Invalid cell reference");
          const column = Array.from(cell[1]).reduce((col, ch) => 26 * col + ch.charCodeAt(0) - 64, 0);
          if (column > 16384 || column <= values.length) throw new Error("Invalid column reference");
          while (values.length < column - 1) values.push("");
        }
        const type = c.getAttribute("t");
        if (type === "inlineStr") { values.push(richText(c)); continue; }
        const val = elements(c, "v")[0]?.textContent ?? "";
        if (!val && elements(c, "f").length) limit(zh, loc + " 有未计算的公式，请在 Excel 中重算并保存。", "Recalculate and save formulas in Excel for " + loc + ".");
        if (type === "e") limit(zh, loc + " 含 Excel 错误值，请修正后重新保存。", "Fix the Excel error in " + loc + " and save the workbook again.");
        if (type === "s") {
          const s = strings[Number(val)];
          if (!val || s == null) throw new Error("Invalid shared string");
          values.push(s);
        } else if (type === "b") values.push(val === "1" ? "TRUE" : "FALSE");
        else if (val && percent[Number(c.getAttribute("s"))] && Number.isFinite(Number(val))) {
          values.push(Number((Number(val) * 100).toPrecision(15)) + "%");
        } else values.push(val);
      }
      // Repeated indexes in sharedStrings can expand a small sheet into enormous rows.
      expandedCells += values.reduce((size, value) => size + value.length, Math.max(0, values.length - 1) * 2);
      if (expandedCells > maxText) {
        limit(zh, "表格内容超过 50 万字符，请拆分。", "The spreadsheet exceeds 500,000 characters. Split it first.");
      }
      add(loc, values.join("  "), values.map(v=>v.trim()), sheet);
    }
  }
}

function checkFile(file: File, zh: boolean) {
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() || "";
  if (!["pdf", "txt", "md", "csv", "docx", "pptx", "xlsx"].includes(ext)) {
    limit(zh, "支持文字版 PDF、TXT、MD、CSV、DOCX、PPTX 和 XLSX。", "Choose a text PDF, TXT, MD, CSV, DOCX, PPTX or XLSX file.");
  }
  if (!file.size) limit(zh, "文件为空。", "This file is empty.");
  if (file.size > 12 * MiB) limit(zh, "单个文件不可超过 12 MiB，请拆分文件。", "Split the file into parts of at most 12 MiB.");
  return ext;
}

export async function readDocument(file: File, zh: boolean, buffer?: ArrayBuffer): Promise<Passage[]> {
  const ext = checkFile(file, zh);
  const rows: Passage[] = [];
  let length = 0;
  const add: Add = (location, value, cells, sheet) => {
    const text = value.trim();
    if (!text) return;
    length += text.length;
    if (rows.length >= maxLines || length > maxText) limit(zh, "超过 2 万行或 50 万字符，请拆分文件。", "Split the file into at most 20,000 lines and 500,000 characters.");
    rows.push({ location, text, ...(cells && { cells }), ...(sheet && { sheet }) });
  };
  const plain = ["txt", "md", "csv"].includes(ext);
  try {
    const bytes = new Uint8Array(buffer ?? await file.arrayBuffer());
    if (plain) {
      const text = decode(bytes);
      if (text.length > maxText) limit(zh, "超过 50 万字符，请拆分文件。", "Split the file into at most 500,000 characters.");
      if (ext === "csv") csv(text, zh, add);
      else text.split(/\r\n?|\n/).forEach((line, i) => add(zh ? "第 " + (i + 1) + " 行" : "Line " + (i + 1), line));
    } else if (ext === "pdf") await pdf(bytes, zh, add);
    else await office(bytes, ext, zh, add);
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    if (plain) limit(zh, "无法读取文本，请另存为 UTF-8 后重试。", "Save the text as UTF-8 and try again.");
    if (error instanceof Error && error.name === "PasswordException") limit(zh, "请先移除 PDF 密码。", "Remove the PDF password first.");
    limit(zh, "文件无法解析，请取消加密后重新另存，或导出为文字版 PDF。", "This document could not be read. Save an unencrypted copy or export a text PDF.");
  }
  if (!rows.length) limit(zh, "未找到可读取的正文，请检查文件或先做 OCR。", "No readable text found. Check this file or run OCR first.");
  return rows;
}

export async function appendDocuments(current: DocumentText[], added: File[], zh: boolean, reading?: (name: string)=>void) {
  const files = [...current], skipped: string[] = [];
  const tooMany = () => limit(zh, "每次最多核对 8 份文件，合计不超过 32 MiB。", "Use up to 8 files totalling at most 32 MiB.");
  if (added.length > 8) tooMany();
  let size = files.reduce((total, file) => total + file.size, 0);
  for (const file of added) {
    reading?.(file.name);
    try {
      checkFile(file, zh);
      const bytes = await file.arrayBuffer();
      // Fingerprint locally before PDF.js transfers the buffer to its worker.
      const digest = globalThis.crypto?.subtle && Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).join(".");
      if (digest && files.some(existing => existing.digest === digest)) {
        skipped.push(file.name);
        continue;
      }
      if (files.some(existing => existing.name === file.name)) {
        limit(zh, "已有同名文件，请先移除旧版或重命名。", "A file with this name exists. Remove it or rename the new one.");
      }
      size += file.size;
      if (files.length >= 8 || size > 32 * MiB) tooMany();
      files.push({ name: file.name, size: file.size, digest, rows: await readDocument(file, zh, bytes) });
    } catch (error) {
      const reason = error instanceof DocumentError ? error.message : zh ? "读取失败，请重新选择文件。" : "Could not read this file. Select it again.";
      throw new DocumentError(file.name + " · " + reason);
    }
  }
  return {files, skipped};
}
