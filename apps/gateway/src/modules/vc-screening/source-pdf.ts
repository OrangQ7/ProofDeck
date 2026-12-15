import * as canvas from "@napi-rs/canvas";
import { renderPageAsImage } from "unpdf";
import { openPdfDocument, destroyPdfDocument } from "../document-understanding/pdf.js";
import { VcImportError } from "./import-service.js";

// Render only the cited page. Bounds come from its native text layer, never from OCR guesses.
export async function sourcePdfPage(bytes: Buffer, pageNo: number) {
  const pdf = await openPdfDocument(new Uint8Array(bytes));
  try {
    if (!Number.isSafeInteger(pageNo) || pageNo < 1 || pageNo > pdf.numPages) {
      throw new VcImportError("vc_invalid_pdf_page", 422);
    }
    const page = await pdf.getPage(pageNo);
    const view = page.getViewport({ scale: 1 });
    if (!(view.width > 0 && view.height > 0 && view.height / view.width < 6)) {
      throw new VcImportError("vc_pdf_dimensions", 422);
    }
    const text = await page.getTextContent().catch(() => null);
    const lines: Array<{ text: string; top: number; height: number }> = [];
    if (!view.rotation && text) {
      const runs = text.items.flatMap(item => {
        if (!("str" in item) || !item.str.trim() || item.transform[1] !== 0) return [];
        const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
        const h = Math.max(2, item.height);
        return [{ x: x!, y: y!, h, text: item.str }];
      }).sort((a, b) => a.y - b.y);
      for (let i = 0; i < runs.length;) {
        const first = runs[i++]!;
        const row = [first];
        while (i < runs.length && runs[i]!.y - first.y <= first.h * 0.35) row.push(runs[i++]!);
        lines.push({
          text: row.sort((a, b) => a.x - b.x).map(r => r.text).join(" "),
          top: Math.max(0, (first.y - first.h) / view.height),
          height: first.h * 1.45 / view.height,
        });
      }
    }
    const image = await renderPageAsImage(pdf, pageNo, {
      width: 1500,
      canvasImport: async () => canvas,
    });
    return { pageNo, pageCount: pdf.numPages, png: Buffer.from(image).toString("base64"), lines };
  } finally {
    await destroyPdfDocument(pdf);
  }
}
