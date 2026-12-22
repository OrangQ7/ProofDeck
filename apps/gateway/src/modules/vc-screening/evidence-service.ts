import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { contentHashOf } from "../files/storage.js";
import { sourcePdfPage } from "./source-pdf.js";
import type Database from "better-sqlite3";

import type { FilesService } from "../files/service.js";
import { VcImportError } from "./import-service.js";
import { isPublicLead, PUBLIC_LEAD_SOURCE_KIND } from "./extraction-source.js";
export { isPublicLead, PUBLIC_LEAD_SOURCE_KIND } from "./extraction-source.js";
import type { VcEvidenceItem } from "./types.js";

type LocationType = VcEvidenceItem["locationType"];
type EvidenceType = VcEvidenceItem["evidenceType"];

export interface EvidenceBlock {
  locationType: LocationType;
  locationValue: string;
  quotedText: string;
  blockIndex: number;
  locatorMetadata: Record<string, unknown>;
}

function hash(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }
function clean(value: string): string { return value.replace(/\r/g, "").replace(/[ \t]+/g, " ").trim(); }
function columnName(index: number): string { let value = index + 1; let output = ""; while (value > 0) { value -= 1; output = String.fromCharCode(65 + value % 26) + output; value = Math.floor(value / 26); } return output; }
function tableCells(line: string): string[] { return line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((cell) => clean(cell.replace(/\\\|/g, "|"))); }
function isSeparator(line: string): boolean { return /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(line); }

function paragraphBlocks(text: string, locationType: LocationType, location: string | number, startIndex: number): EvidenceBlock[] {
  const stripHeadings = (group: string) => group.replace(/\r/g, "").split("\n").filter((line) => !/^#{1,6}\s/.test(line.trim())).join("\n");
  const groups = text.split(/\n\s*\n+/).map(stripHeadings).map(clean).filter(Boolean);
  const pieces = groups.length === 1 && groups[0]!.split("\n").length > 4 ? groups[0]!.split("\n").map(clean).filter(Boolean) : groups;
  return pieces.map((quotedText, offset) => ({
    locationType, locationValue: String(locationType === "paragraph" ? startIndex + offset + 1 : location), quotedText,
    blockIndex: startIndex + offset, locatorMetadata: { block: startIndex + offset + 1 },
  }));
}

function pageBlocks(markdown: string): EvidenceBlock[] {
  const pattern = /^##\s+第\s*(\d+)\s*页[^\n]*$/gm;
  const matches = [...markdown.matchAll(pattern)];
  const blocks: EvidenceBlock[] = [];
  matches.forEach((match, index) => {
    const page = Number(match[1]);
    const aiTranscribed = /\[AI 视觉转写\]/u.test(match[0]);
    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd = matches[index + 1]?.index ?? markdown.length;
    const pageItems = paragraphBlocks(markdown.slice(bodyStart, bodyEnd), "page", page, blocks.length);
    pageItems.forEach((item, pageBlock) => {
      item.locatorMetadata = { page, pageBlock: pageBlock + 1, ...(aiTranscribed ? { aiTranscribed: true } : {}) };
      if (aiTranscribed && !item.quotedText.startsWith("[AI 视觉转写")) {
        item.quotedText = `[AI 视觉转写，请核对原页] ${item.quotedText}`;
      }
    });
    blocks.push(...pageItems);
  });
  return blocks;
}

function spreadsheetBlocks(markdown: string): EvidenceBlock[] {
  const lines = markdown.replace(/\r/g, "").split("\n");
  const blocks: EvidenceBlock[] = [];
  let sheet = "Sheet1";
  let rowNumber = 0;
  let headers: string[] = [];
  for (const line of lines) {
    const heading = /^##\s+(.+)$/.exec(line.trim());
    if (heading) { sheet = heading[1]!.trim(); rowNumber = 0; headers = []; continue; }
    if (!line.trim().startsWith("|") || isSeparator(line)) continue;
    const cells = tableCells(line);
    rowNumber += 1;
    if (!cells.some(Boolean)) continue;
    const endColumn = columnName(Math.max(cells.length - 1, 0));
    const range = `${sheet}!A${rowNumber}:${endColumn}${rowNumber}`;
    if (!headers.length) {
      headers = cells;
      blocks.push({ locationType: "cell", locationValue: range, quotedText: cells.join(" | "), blockIndex: blocks.length, locatorMetadata: { sheet, startCell: `A${rowNumber}`, endCell: `${endColumn}${rowNumber}`, row: rowNumber, isHeader: true } });
      continue;
    }
    const labeled = cells.map((cell, index) => {
      const header = headers[index]?.trim();
      return header && cell ? `${header}: ${cell}` : cell;
    }).filter(Boolean).join(" | ");
    blocks.push({ locationType: "cell", locationValue: range, quotedText: labeled || cells.join(" | "), blockIndex: blocks.length, locatorMetadata: { sheet, startCell: `A${rowNumber}`, endCell: `${endColumn}${rowNumber}`, row: rowNumber, headers } });
  }
  return blocks;
}

export function buildEvidenceBlocks(input: { materialType: string; parsedText: string }): EvidenceBlock[] {
  if (input.materialType === "pdf" || input.materialType === "presentation") {
    const pages = pageBlocks(input.parsedText);
    if (pages.length > 0) return pages;
  }
  if (input.materialType === "spreadsheet") {
    const cells = spreadsheetBlocks(input.parsedText);
    if (cells.length > 0) return cells;
  }
  return paragraphBlocks(input.parsedText, "paragraph", 1, 0);
}

interface SourceRow { id: string; deal_material_id: string; version: number; content_hash: string; metadata: string; storage_file_id: string | null; title: string; material_type: string; rights_class: string; ai_processing_allowed: number; deal_id: string; }

export class VcEvidenceService {
  constructor(private readonly sqlite: Database.Database, private readonly files: FilesService) {}

  async generateForSourceVersion(sourceVersionId: string): Promise<{ created: number; total: number; parsedContentHash: string; retiredIds: string[]; dealId: string }> {
    const source = this.source(sourceVersionId);
    // This method makes local quotations from text already parsed in the project.
    // Provider access is checked before OCR / model routing, not in local splitting.
    const metadata = JSON.parse(source.metadata) as { parsedText?: unknown };
    if (typeof metadata.parsedText !== "string" || !metadata.parsedText.trim()) throw new VcImportError("vc_source_not_parsed", 409);
    const parsedContentHash = hash(metadata.parsedText);
    const blocks = buildEvidenceBlocks({ materialType: source.material_type, parsedText: metadata.parsedText });
    const now = Date.now();
    const evidenceType: EvidenceType = source.rights_class === "public" || source.rights_class === "licensed" ? "external_evidence" : "founder_claim";
    const insert = this.sqlite.prepare("INSERT OR IGNORE INTO evidence_items(id,source_version_id,location_type,location_value,quoted_text,evidence_type,ingested_at,content_hash,block_index,locator_metadata,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
    let created = 0;
    const retiredIds: string[] = [];
    const replacementReason = "Superseded by reprocessing the original material";
    // A financial statement can repeat a row title several times on a single
    // page. Keep its first historical hash (and any analyst edits), then use
    // the occurrence within that same page and quotation for subsequent rows.
    const occurrences = new Map<string, number>();
    const blockHashes = blocks.map(block => {
      const original = hash(`${sourceVersionId}\n${block.locationType}\n${block.locationValue}\n${evidenceType}\n${block.quotedText}`);
      if (block.locationType !== "page") return original;
      const occurrence = (occurrences.get(original) ?? 0) + 1;
      occurrences.set(original, occurrence);
      return occurrence === 1 ? original : hash(`${original}\noccurrence:${occurrence}`);
    });
    const incoming = new Set(blockHashes);
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE source_versions SET parsed_content_hash=?,updated_at=? WHERE id=?").run(parsedContentHash, now, sourceVersionId);
      // Preserve human annotations on unchanged source blocks; when the source itself
      // changes, descendants no longer count as active support but keep their history.
      const active = this.sqlite.prepare(`WITH RECURSIVE chain(id, origin_hash) AS (
        SELECT id,content_hash FROM evidence_items WHERE source_version_id=? AND created_by='pipeline' AND supersedes_id IS NULL
        UNION SELECT e.id,chain.origin_hash FROM evidence_items e JOIN chain ON e.supersedes_id=chain.id WHERE e.source_version_id=?
      ) SELECT chain.id,chain.origin_hash FROM chain JOIN evidence_items e ON e.id=chain.id WHERE e.disabled_at IS NULL`)
        .all(sourceVersionId, sourceVersionId) as Array<{ id: string; origin_hash: string }>;
      const retire = this.sqlite.prepare("UPDATE evidence_items SET disabled_at=?,disabled_reason=?,updated_at=? WHERE id=?");
      for (const row of active) {
        if (incoming.has(row.origin_hash)) continue;
        retire.run(now, replacementReason, now, row.id);
        retiredIds.push(row.id);
      }
      const restore = this.sqlite.prepare(`UPDATE evidence_items SET block_index=?,locator_metadata=?,disabled_at=NULL,disabled_reason=NULL,updated_at=?
        WHERE source_version_id=? AND content_hash=? AND created_by='pipeline'
          AND (disabled_reason=? OR (disabled_at IS NULL AND (block_index<>? OR locator_metadata<>?)))`);
      blocks.forEach((block, index) => {
        const contentHash = blockHashes[index]!;
        const locator = JSON.stringify(block.locatorMetadata);
        const added = insert.run(randomUUID(), sourceVersionId, block.locationType, block.locationValue, block.quotedText, evidenceType, now, contentHash, block.blockIndex, locator, "pipeline", now, now).changes;
        created += added;
        // Newly inserted blocks already carry this locator. Only an existing
        // pipeline row can be restored or need its position updated.
        if (!added) restore.run(block.blockIndex, locator, now, sourceVersionId, contentHash, replacementReason, block.blockIndex, locator);
      });
      if (retiredIds.length) this.audit(source.deal_id, "pipeline", "evidence.reprocessed", "source_version", sourceVersionId, { retiredIds, parsedContentHash }, now);
    })();
    return { created, total: blocks.length, parsedContentHash, retiredIds, dealId: source.deal_id };
  }

  addAudioTranscript(input: { materialId: string; segments: Array<{ startMs: number; endMs: number; text: string; speaker?: string }>; actor: string }): { created: number; total: number; parsedContentHash: string; retiredIds: string[]; dealId: string } {
    const material = this.sqlite.prepare(`SELECT dm.id,dm.deal_id,dm.current_version,dm.material_type,sv.id source_version_id,sv.metadata FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id AND sv.version=dm.current_version WHERE dm.id=? AND dm.deleted_at IS NULL`).get(input.materialId) as { id: string; deal_id: string; current_version: number; material_type: string; source_version_id: string; metadata: string } | undefined;
    if (!material) throw new VcImportError("vc_material_not_found", 404);
    if (material.material_type !== "audio") throw new VcImportError("vc_material_not_audio");
    const valid = input.segments.filter((segment) => Number.isFinite(segment.startMs) && Number.isFinite(segment.endMs) && segment.startMs >= 0 && segment.endMs > segment.startMs && segment.text.trim());
    if (valid.length !== input.segments.length || valid.length === 0) throw new VcImportError("vc_audio_segments_invalid");
    const parsedText = valid.map((segment) => `[${formatTimestamp(segment.startMs)}-${formatTimestamp(segment.endMs)}] ${segment.speaker ? `${segment.speaker}: ` : ""}${segment.text.trim()}`).join("\n");
    const parsedContentHash = hash(parsedText); const now = Date.now(); const currentMetadata = JSON.parse(material.metadata);
    const insert = this.sqlite.prepare("INSERT OR IGNORE INTO evidence_items(id,source_version_id,location_type,location_value,quoted_text,evidence_type,ingested_at,content_hash,block_index,locator_metadata,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
    let created = 0;
    const retiredIds: string[] = [];
    const replacementReason = "Superseded by the corrected transcript";
    const key = (location: string, quote: string) => JSON.stringify([location, quote]);
    const incoming = new Set(valid.map(segment => key(`${formatTimestamp(segment.startMs)}-${formatTimestamp(segment.endMs)}`, segment.text.trim())));
    this.sqlite.transaction(() => {
      const current = this.sqlite.prepare("SELECT id, location_value, quoted_text FROM evidence_items WHERE source_version_id=? AND location_type='timestamp' AND disabled_at IS NULL").all(material.source_version_id) as Array<{id:string;location_value:string;quoted_text:string}>;
      const retire = this.sqlite.prepare("UPDATE evidence_items SET disabled_at=?,disabled_reason=?,updated_at=? WHERE id=?");
      for (const row of current) {
        if (incoming.has(key(row.location_value, row.quoted_text))) continue;
        retire.run(now, replacementReason, now, row.id);
        retiredIds.push(row.id);
      }
      this.sqlite.prepare("UPDATE source_versions SET metadata=?,parsed_content_hash=?,updated_at=? WHERE id=?").run(JSON.stringify({ ...currentMetadata, parsedText, transcriptSegments: valid, parser: "vc-step5:timestamp-transcript" }), parsedContentHash, now, material.source_version_id);
      this.sqlite.prepare("UPDATE deal_materials SET processing_status='ready',processing_error=NULL,updated_at=? WHERE id=?").run(now, material.id);
      valid.forEach((segment, index) => {
        const locationValue = `${formatTimestamp(segment.startMs)}-${formatTimestamp(segment.endMs)}`;
        const contentHash = hash(`${material.source_version_id}\ntimestamp\n${locationValue}\nfounder_claim\n${segment.text.trim()}`);
        const locator = JSON.stringify({ startMs: segment.startMs, endMs: segment.endMs, ...(segment.speaker ? { speaker: segment.speaker } : {}) });
        created += insert.run(randomUUID(), material.source_version_id, "timestamp", locationValue, segment.text.trim(), "founder_claim", now, contentHash, index, locator, input.actor, now, now).changes;
        // An exact passage restored by a later transcript may become active again; a
        // deliberate analyst withdrawal remains withdrawn and isn't overridden.
        this.sqlite.prepare("UPDATE evidence_items SET block_index=?,locator_metadata=?,disabled_at=NULL,disabled_reason=NULL,updated_at=? WHERE source_version_id=? AND content_hash=? AND (disabled_at IS NULL OR disabled_reason=?)")
          .run(index, locator, now, material.source_version_id, contentHash, replacementReason);
      });
      this.audit(material.deal_id, input.actor, "material.transcript_attached", "deal_material", material.id, { segments: valid.length, parsedContentHash, retiredIds }, now);
    })();
    return { created, total: valid.length, parsedContentHash, retiredIds, dealId: material.deal_id };
  }

  listDealEvidence(dealId: string, includeDisabled = false): VcEvidenceItem[] {
    const rows = this.sqlite.prepare(`SELECT ei.*,dm.id material_id,
      COALESCE(CASE WHEN json_valid(sv.metadata) THEN json_extract(sv.metadata,'$.originalFilename') END,dm.title) material_title,
      dm.current_version,dm.updated_at material_updated_at,dm.source_kind,dm.rights_class,dm.ai_processing_allowed,dm.storage_allowed,
      sv.version source_version,sv.storage_file_id,sv.parsed_content_hash,sv.mime_type
      FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id JOIN evidence_items ei ON ei.source_version_id=sv.id
      WHERE dm.deal_id=? AND dm.deleted_at IS NULL ${includeDisabled ? "" : "AND ei.disabled_at IS NULL AND sv.version=dm.current_version"}
      ORDER BY dm.created_at,sv.version,ei.block_index,ei.created_at`).all(dealId) as Array<Record<string, unknown>>;
    return rows.map(row => toEvidenceDto(row.source_version !== row.current_version && row.disabled_at == null
      ? { ...row, disabled_at: row.material_updated_at, disabled_reason: "source_version_superseded" }
      : row));
  }

  async originalPdfPage(evidenceId: string) {
    const row = this.evidenceRow(evidenceId);
    const source = this.source(String(row.source_version_id));
    if (!row.storage_allowed) throw new VcImportError("vc_storage_not_allowed", 403);
    const metadata = JSON.parse(source.metadata) as { originalFilename?: string; parser?: string };
    const isPdf = metadata.originalFilename ? /\.pdf$/i.test(metadata.originalFilename)
      : metadata.parser ? metadata.parser === "vc-step4:pdf"
      : source.material_type === "pdf";
    if (!isPdf || row.location_type !== "page" || !/^\d+$/.test(String(row.location_value))) {
      throw new VcImportError("vc_not_pdf_page", 422);
    }
    const path = source.storage_file_id && this.files.storagePathOf(source.storage_file_id);
    if (!path) throw new VcImportError("vc_material_original_missing", 404);
    const bytes = await readFile(path).catch(() => null);
    if (!bytes) throw new VcImportError("vc_material_original_missing", 404);
    if (contentHashOf(bytes) !== source.content_hash) throw new VcImportError("vc_original_changed", 409);
    try {
      return await sourcePdfPage(bytes, Number(row.location_value));
    } catch (e) {
      if (e instanceof VcImportError) throw e;
      throw new VcImportError("vc_original_unreadable", 422);
    }
  }

  revise(input: { evidenceId: string; quotedText?: string; evidenceType?: EvidenceType; locationType?: LocationType; locationValue?: string; actor: string; reason: string }): VcEvidenceItem {
    if (!input.reason.trim()) throw new VcImportError("vc_evidence_revision_reason_required");
    const row = this.evidenceRow(input.evidenceId);
    if (row.disabled_at != null) throw new VcImportError("vc_inactive_evidence", 409);
    const now = Date.now(); const id = randomUUID();
    const quotedText = input.quotedText?.trim() || String(row.quoted_text); const evidenceType = input.evidenceType ?? row.evidence_type as EvidenceType;
    const locationType = input.locationType ?? row.location_type as LocationType; const locationValue = input.locationValue?.trim() || String(row.location_value);
    const contentHash = hash(`${row.source_version_id}\n${locationType}\n${locationValue}\n${evidenceType}\n${quotedText}\nrevision:${id}`);
    this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO evidence_items(id,source_version_id,location_type,location_value,quoted_text,evidence_type,source_date,ingested_at,content_hash,block_index,locator_metadata,supersedes_id,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, row.source_version_id, locationType, locationValue, quotedText, evidenceType, row.source_date, row.ingested_at, contentHash, row.block_index, row.locator_metadata, row.id, input.actor, now, now);
      this.sqlite.prepare("UPDATE evidence_items SET disabled_at=?,disabled_reason=?,updated_at=? WHERE id=?").run(now, `superseded:${id}:${input.reason.trim()}`, now, row.id);
      this.audit(String(row.deal_id), input.actor, "evidence.revised", "evidence_item", id, { supersedesId: row.id, reason: input.reason.trim() }, now);
    })();
    return toEvidenceDto(this.evidenceRow(id));
  }

  disable(input: { evidenceId: string; actor: string; reason: string }): void {
    if (!input.reason.trim()) throw new VcImportError("vc_evidence_disable_reason_required");
    const row = this.evidenceRow(input.evidenceId); const now = Date.now();
    if (row.disabled_at != null) throw new VcImportError("vc_inactive_evidence", 409);
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE evidence_items SET disabled_at=?,disabled_reason=?,updated_at=? WHERE id=?").run(now, input.reason.trim(), now, row.id);
      this.audit(String(row.deal_id), input.actor, "evidence.disabled", "evidence_item", String(row.id), { reason: input.reason.trim() }, now);
    })();
  }

  updateRights(input: { materialId: string; rightsClass: "user_provided" | "public" | "licensed"; aiProcessingAllowed: boolean; storageAllowed: boolean; actor: string; reason: string }): void {
    if (!input.reason.trim()) throw new VcImportError("vc_rights_reason_required");
    const row = this.sqlite.prepare("SELECT id,deal_id,rights_class,ai_processing_allowed,storage_allowed FROM deal_materials WHERE id=? AND deleted_at IS NULL").get(input.materialId) as { id: string; deal_id: string; rights_class: string; ai_processing_allowed: number; storage_allowed: number } | undefined;
    if (!row) throw new VcImportError("vc_material_not_found", 404); const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE deal_materials SET rights_class=?,ai_processing_allowed=?,storage_allowed=?,updated_at=? WHERE id=?").run(input.rightsClass, Number(input.aiProcessingAllowed), Number(input.storageAllowed), now, input.materialId);
      this.audit(row.deal_id, input.actor, "material.rights_updated", "deal_material", row.id, { before: row, after: input, reason: input.reason.trim() }, now);
    })();
  }

  private source(id: string): SourceRow {
    const row = this.sqlite.prepare(`SELECT sv.*,dm.title,dm.material_type,dm.rights_class,dm.ai_processing_allowed,dm.deal_id FROM source_versions sv JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE sv.id=? AND dm.deleted_at IS NULL`).get(id) as SourceRow | undefined;
    if (!row) throw new VcImportError("vc_source_version_not_found", 404); return row;
  }
  private evidenceRow(id: string): Record<string, unknown> {
    const row = this.sqlite.prepare(`SELECT ei.*,dm.id material_id,dm.title material_title,dm.source_kind,dm.rights_class,dm.ai_processing_allowed,dm.storage_allowed,dm.deal_id,sv.version source_version,sv.storage_file_id,sv.parsed_content_hash,sv.mime_type FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE ei.id=?`).get(id) as Record<string, unknown> | undefined;
    if (!row) throw new VcImportError("vc_evidence_not_found", 404); return row;
  }
  private audit(dealId: string, actor: string, action: string, entityType: string, entityId: string, value: unknown, now: number): void {
    this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), dealId, actor, action, entityType, entityId, JSON.stringify(value), now, now, now);
  }
}

function formatTimestamp(milliseconds: number): string { const total = Math.floor(milliseconds / 1000); const hours = Math.floor(total / 3600); const minutes = Math.floor(total % 3600 / 60); const seconds = total % 60; return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":"); }

/** Passages that do not come from the company: third-party sources, or ones an analyst marked verified after checking. */
export function independentEvidence(sqlite: Database.Database, dealId: string): Set<string> {
  const rows = sqlite.prepare("SELECT ei.id,ei.evidence_type type,dm.source_kind kind FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND dm.processing_status='ready' AND sv.version=dm.current_version AND ei.disabled_at IS NULL AND ei.evidence_type IN ('verified_fact','external_evidence')").all(dealId) as Array<{ id: string; type: string; kind: string }>;
  return new Set(rows.filter((r) => !isPublicLead(r.kind, r.type)).map((r) => r.id));
}

/**
 * Every passage the record chose to cite must still stand. One surviving
 * passage does not establish that it alone supports the original conclusion.
 * Re-labelling identical text stays valid; disabling, changing or superseding a passage does not.
 */
export function citationsStand(sqlite: Database.Database, evidenceIds: string[]): boolean {
  if (!evidenceIds.length) return true;
  const live = sqlite.prepare(`WITH RECURSIVE chain(origin,id,quote) AS (
    SELECT id,id,quoted_text FROM evidence_items WHERE id IN (${evidenceIds.map(() => "?").join(",")})
    UNION SELECT chain.origin,ei.id,chain.quote FROM evidence_items ei JOIN chain ON ei.supersedes_id=chain.id
  ) SELECT count(DISTINCT chain.origin) count FROM chain JOIN evidence_items ei ON ei.id=chain.id
    JOIN source_versions sv ON sv.id=ei.source_version_id
    JOIN deal_materials dm ON dm.id=sv.deal_material_id AND dm.current_version=sv.version
    WHERE ei.disabled_at IS NULL AND ei.quoted_text=chain.quote AND dm.deleted_at IS NULL AND dm.processing_status='ready'
      AND (dm.source_kind<>? OR ei.evidence_type='verified_fact')`).get(...evidenceIds, PUBLIC_LEAD_SOURCE_KIND) as { count: number };
  return live.count === new Set(evidenceIds).size;
}

function toEvidenceDto(row: Record<string, unknown>): VcEvidenceItem {
  return { id: String(row.id), materialId: String(row.material_id), materialTitle: String(row.material_title), sourceVersionId: String(row.source_version_id), sourceVersion: Number(row.source_version), locationType: row.location_type as LocationType, locationValue: String(row.location_value), quotedText: String(row.quoted_text), evidenceType: row.evidence_type as EvidenceType, contentHash: String(row.content_hash), blockIndex: row.block_index === null ? null : Number(row.block_index), locatorMetadata: typeof row.locator_metadata === "string" ? JSON.parse(row.locator_metadata) : {}, disabledAt: row.disabled_at === null ? null : new Date(Number(row.disabled_at)).toISOString(), disabledReason: row.disabled_reason === null ? null : String(row.disabled_reason), supersedesId: row.supersedes_id === null ? null : String(row.supersedes_id), createdBy: String(row.created_by), storageFileId: row.storage_file_id === null ? null : String(row.storage_file_id), mimeType: row.mime_type === null ? null : String(row.mime_type), parsedContentHash: row.parsed_content_hash === null ? null : String(row.parsed_content_hash), rightsClass: row.rights_class as VcEvidenceItem["rightsClass"], aiProcessingAllowed: Boolean(row.ai_processing_allowed), storageAllowed: Boolean(row.storage_allowed), publicLead: isPublicLead(row.source_kind, row.evidence_type) };
}
