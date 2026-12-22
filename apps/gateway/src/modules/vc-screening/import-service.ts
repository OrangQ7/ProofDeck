import { createHash, randomUUID } from "node:crypto";
import { VcOpenAIError } from "./openai-model.js";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type Database from "better-sqlite3";

import { converterOfExtension, decodeTextFile, xlsxToMarkdown } from "../ingest/converters.js";
import type { FilesService } from "../files/service.js";
import { parseCsvRows } from "./csv.js";
import { extractDealProfile, type DealProfileSuggestion } from "./deal-profile.js";

const MATERIAL_EXTENSIONS = new Set([".pdf", ".pptx", ".docx", ".xlsx", ".csv", ".txt", ".text", ".md", ".markdown", ".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg", ".webm"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg", ".webm"]);

export interface PdfVisionParserLike {
  parsePdfToMarkdown(buffer: Buffer, filename: string, report?: { failedPages: number }): Promise<string>;
}

async function toMarkdown(buffer: Buffer, filename: string, pdfVisionParser?: PdfVisionParserLike | null, report?: { failedPages: number }): Promise<string> {
  const extension = extname(filename).toLowerCase();
  let markdown: string;
  if ([".txt", ".text", ".md", ".markdown"].includes(extension)) markdown = decodeTextFile(buffer);
  else if (extension === ".pdf" && pdfVisionParser) {
    markdown = await pdfVisionParser.parsePdfToMarkdown(buffer, filename, report);
  } else if (extension === ".xlsx") {
    // Blank rows are kept so a citation names the real cell.
    markdown = await xlsxToMarkdown(buffer, { keepEmptyRows: true });
  } else {
    const converter = converterOfExtension(extension.slice(1));
    if (!converter) throw new Error("parser_unavailable");
    markdown = await converter(buffer, filename);
  }
  if (!markdown.trim()) throw new Error("empty_content");
  return markdown;
}

export interface CompanyDealInput {
  fundId?: string;
  existingCompanyId?: string;
  name?: string;
  website?: string;
  sector?: string;
  geography?: string;
  description?: string;
  stage: string;
  roundName?: string;
  /** Amount the fund would invest in this round, in the fund's base currency; feeds the check-size hard gate. */
  requestedCheckSize?: number;
  owner?: string;
  nextAction?: string;
  actor: string;
}

const checkCurrencies: Record<string, string> = { "$":"USD", "US$":"USD", "£":"GBP", "€":"EUR", "¥":"CNY", "RMB":"CNY", "S$":"SGD" };
const checkCurrency = (name: string) => checkCurrencies[name.toUpperCase()] ?? name.toUpperCase();
export function parseCheckSize(value: string, fundCurrency: string): number {
  const text = value.normalize("NFKC").trim();
  const parsed = /^(?:(US\$|S\$|[$£€¥]|[A-Z]{3})\s*)?((?:\d{1,3}(?:[, _]\d{3})+|\d+)(?:\.\d+)?)(?:\s*(US\$|S\$|[$£€¥]|[A-Z]{3}))?$/i.exec(text);
  if (!parsed) throw new VcImportError("vc_check_size_invalid");
  const explicit = [parsed[1], parsed[3]].filter((part): part is string => !!part);
  if (explicit.some(part => checkCurrency(part) !== checkCurrency(fundCurrency))) {
    throw new VcImportError("vc_check_size_currency_mismatch", 422, { currency: fundCurrency });
  }
  const amount = Number(parsed[2]!.replace(/[, _]/gu, ""));
  if (!Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER) throw new VcImportError("vc_check_size_invalid");
  return amount;
}

export interface CsvImportRowResult {
  row: number;
  status: "created" | "failed";
  companyName: string;
  companyId?: string;
  dealId?: string;
  error?: string;
  duplicateCompanyId?: string;
}

export interface VcMaterialDto {
  id: string;
  dealId: string;
  title: string;
  materialType: string;
  sourceKind: string;
  currentVersion: number;
  contentHash: string;
  byteSize: number | null;
  mimeType: string | null;
  uploadedBy: string | null;
  processingStatus: "stored" | "processing" | "ready" | "failed";
  processingError: string | null;
  retryCount: number;
  rightsClass: "user_provided" | "public" | "licensed";
  aiProcessingAllowed: boolean;
  storageAllowed: boolean;
  createdAt: string;
  updatedAt: string;
}

function canonicalName(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase().replace(/[\s._-]+/g, " ");
}

function materialType(filename: string): string {
  const extension = extname(filename).toLowerCase();
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (extension === ".pdf") return "pdf";
  if (extension === ".pptx") return "presentation";
  if (extension === ".xlsx" || extension === ".csv") return "spreadsheet";
  if (extension === ".docx") return "document";
  return "note";
}

function iso(value: number): string { return new Date(value).toISOString(); }

export class VcImportError extends Error {
  constructor(readonly code: string, readonly statusCode = 400, readonly details?: Record<string, unknown>) {
    super(code);
  }
}

import type {Review} from './ai-import.js'
type PendingRead={hash:string;filename:string;markdown:string;review:Review;expires:number}
export class VcImportService {
  private pending=new Map<string,PendingRead>()
  // Only a short-lived text-layer preview. Never share a model review or OCR result
  // across projects, runtime changes, source revisions or retry attempts.
  private preview?: { filename: string; hash: string; markdown: string; expires: number };
  private previewTimer?: ReturnType<typeof setTimeout>;
  private clearPreview() {
    clearTimeout(this.previewTimer);
    this.preview = undefined;
  }
  clearReviews(){this.pending.clear(); this.clearPreview()}
  private prune(){
    for(const [key,v] of this.pending) if(v.expires<Date.now()) this.pending.delete(key)
  }
  async readForAI(filename:string,buffer:Buffer){
    this.checkDemoFile(buffer)
    if(!MATERIAL_EXTENSIONS.has(extname(filename).toLowerCase())||AUDIO_EXTENSIONS.has(extname(filename).toLowerCase()))throw new VcImportError("unsupported",415)
    const pages={failedPages:0}
    try {
      const markdown=await toMarkdown(buffer,filename,this.pdfVisionParser,pages)
      if(markdown.length>4_000_000)throw Error()
      return {markdown,pagesFailed:pages.failedPages}
  } catch (error) {
    if (error instanceof VcOpenAIError) throw error;
    throw new VcImportError("unreadable",422)
  }
  }
  holdReview(filename:string,buffer:Buffer,markdown:string,review:Review){
    this.prune()
    if(this.pending.size>=64)throw new VcImportError("pending_limit",429)
    const ticket=randomUUID()
    this.pending.set(ticket,{filename,hash:createHash("sha256").update(buffer).digest("hex"),markdown,review,expires:Date.now()+3600000})
    const expiry=setTimeout(()=>this.pending.delete(ticket),3600000)
    expiry.unref()
    return {ticket,review}
  }
  discard(ticket:string){this.pending.delete(ticket)}

  private evidencePipeline: { generateForSourceVersion(id: string): Promise<unknown> } | null = null;
  private pdfVisionParser: PdfVisionParserLike | null = null;
  constructor(private readonly sqlite: Database.Database, private readonly files: FilesService, private readonly demoFiles: ReadonlyMap<string, "uk" | "cn"> = new Map()) {}

  private checkDemoFile(buffer: Buffer) {
    if (!this.demoFiles.size) return;
    const demoCase = this.demoFiles.get(createHash("sha256").update(buffer).digest("hex"));
    if (demoCase) {
      throw new VcImportError("vc_demo_only", 409, { demoCase, message: "请通过演示入口查看样例。Open the sample in Explore demo." });
    }
  }

  setEvidencePipeline(pipeline: { generateForSourceVersion(id: string): Promise<unknown> }): void { this.evidencePipeline = pipeline; }
  setPdfVisionParser(parser: PdfVisionParserLike | null): void { this.clearPreview(); this.pdfVisionParser = parser; }

  defaultFundId(): string | null {
    return (this.sqlite.prepare("SELECT id FROM funds WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1").get() as { id: string } | undefined)?.id ?? null;
  }

  /** Repeated inbox deliveries of the same bytes must not create additional deals. */
  existingIntake(buffer: Buffer): string | null {
    const row = this.sqlite.prepare(`SELECT d.id FROM deals d JOIN deal_materials m ON m.deal_id=d.id
      JOIN source_versions v ON v.deal_material_id=m.id AND v.version=m.current_version
      WHERE d.fund_id=? AND d.deleted_at IS NULL AND m.deleted_at IS NULL AND v.content_hash=?
      AND m.processing_status='ready' ORDER BY d.created_at DESC LIMIT 1`)
      .get(this.defaultFundId(), createHash("sha256").update(buffer).digest("hex")) as { id: string } | undefined;
    return row?.id ?? null;
  }

  duplicates(name: string): Array<{ id: string; name: string; website: string | null; dealCount: number }> {
    const canonical = canonicalName(name);
    if (!canonical) return [];
    const rows = this.sqlite.prepare(`SELECT c.id,c.name,c.website,COUNT(d.id) deal_count FROM companies c LEFT JOIN deals d ON d.company_id=c.id AND d.deleted_at IS NULL
      WHERE c.canonical_name=? AND c.deleted_at IS NULL GROUP BY c.id,c.name,c.website ORDER BY c.created_at`).all(canonical) as Array<{ id: string; name: string; website: string | null; deal_count: number }>;
    return rows.map((row) => ({ id: row.id, name: row.name, website: row.website, dealCount: row.deal_count }));
  }

  createCompanyDeal(input: CompanyDealInput): { companyId: string; dealId: string; reusedCompany: boolean } {
    const fundId = input.fundId?.trim() || this.defaultFundId();
    if (!fundId) throw new VcImportError("vc_fund_required", 409);
    if (!input.stage.trim()) throw new VcImportError("vc_stage_required");
    if (!input.actor.trim()) throw new VcImportError("vc_actor_required");
    if (input.requestedCheckSize !== undefined && (!Number.isFinite(input.requestedCheckSize) || input.requestedCheckSize < 0)) throw new VcImportError("vc_check_size_invalid");
    let companyId = input.existingCompanyId?.trim() || "";
    let companyName = input.name?.trim() || "";
    const reusedCompany = Boolean(companyId);
    if (companyId) {
      const company = this.sqlite.prepare("SELECT id,name FROM companies WHERE id=? AND deleted_at IS NULL").get(companyId) as { id: string; name: string } | undefined;
      if (!company) throw new VcImportError("vc_company_not_found", 404);
      companyName = company.name;
    } else {
      if (!companyName) throw new VcImportError("vc_company_name_required");
      const duplicate = this.duplicates(companyName)[0];
      if (duplicate) throw new VcImportError("vc_duplicate_company", 409, { duplicate });
      companyId = randomUUID();
    }
    const dealId = randomUUID();
    const now = Date.now();
    this.sqlite.transaction(() => {
      if (!reusedCompany) {
        this.sqlite.prepare("INSERT INTO companies(id,name,canonical_name,website,sector,geography,description,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(companyId, companyName, canonicalName(companyName), input.website?.trim() || null, input.sector?.trim() || null, input.geography?.trim() || null, input.description?.trim() || null, now, now);
      }
      this.sqlite.prepare("INSERT INTO deals(id,fund_id,company_id,stage,round_name,requested_check_size,status,owner,next_action,opened_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(dealId, fundId, companyId, input.stage.trim(), input.roundName?.trim() || input.stage.trim(), input.requestedCheckSize ?? null, "new", input.owner?.trim() || null, input.nextAction?.trim() || null, now, now, now);
      this.sqlite.prepare("INSERT INTO deal_status_events(id,deal_id,from_status,to_status,reason,actor,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), dealId, null, "new", reusedCompany ? "New round created for existing company" : "Company and deal created", input.actor.trim(), now, now, now);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), fundId, dealId, input.actor.trim(), reusedCompany ? "deal.created_for_existing_company" : "company_and_deal.created", "deal", dealId, JSON.stringify({ companyId, companyName, stage: input.stage.trim() }), now, now, now);
    })();
    return { companyId, dealId, reusedCompany };
  }

  importCsv(input: { csv: string; fundId?: string; actor: string; duplicatePolicy?: "reject" | "use_existing" }): { total: number; created: number; failed: number; rows: CsvImportRowResult[] } {
    let parsed: string[][];
    try { parsed = parseCsvRows(input.csv); }
    catch (error) {
      if (error instanceof Error && error.message === "vc_csv_unclosed_quote") throw new VcImportError(error.message);
      throw error;
    }
    if (parsed.length < 2) throw new VcImportError("vc_csv_no_data");
    const headers = parsed[0]!.map((value) => value.trim().toLowerCase());
    const required = ["company_name", "stage"];
    if (new Set(headers).size !== headers.length || required.some((header) => !headers.includes(header))) throw new VcImportError("vc_csv_headers_invalid", 400, { required });
    const fundId = input.fundId || this.defaultFundId();
    const fund = this.sqlite.prepare("SELECT base_currency FROM funds WHERE id=? AND deleted_at IS NULL").get(fundId) as { base_currency: string } | undefined;
    if (!fund) throw new VcImportError("vc_fund_required", 409);
    const value = (row: string[], key: string) => row[headers.indexOf(key)]?.trim() || undefined;
    const rows: CsvImportRowResult[] = [];
    parsed.slice(1).forEach((row, offset) => {
      const rowNumber = offset + 2;
      const name = value(row, "company_name") ?? "";
      try {
        if (row.length !== headers.length) throw new VcImportError("vc_csv_column_count");
        const duplicate = name ? this.duplicates(name)[0] : undefined;
        const website = value(row, "website"); const sector = value(row, "sector"); const geography = value(row, "geography");
        const roundName = value(row, "round_name"); const owner = value(row, "owner"); const nextAction = value(row, "next_action");
        const checkSize = value(row, "requested_check_size"); const requestedCheckSize = checkSize ? parseCheckSize(checkSize, fund.base_currency) : undefined;
        const result = this.createCompanyDeal({
          ...(requestedCheckSize !== undefined ? { requestedCheckSize } : {}),
          ...(input.fundId ? { fundId: input.fundId } : {}),
          ...(duplicate && input.duplicatePolicy === "use_existing" ? { existingCompanyId: duplicate.id } : { name }),
          ...(website ? { website } : {}), ...(sector ? { sector } : {}), ...(geography ? { geography } : {}),
          stage: value(row, "stage") ?? "",
          ...(roundName ? { roundName } : {}), ...(owner ? { owner } : {}), ...(nextAction ? { nextAction } : {}),
          actor: input.actor,
        });
        rows.push({ row: rowNumber, status: "created", companyName: name || "(blank)", companyId: result.companyId, dealId: result.dealId });
      } catch (error) {
        const known = error instanceof VcImportError ? error : new VcImportError("vc_csv_row_failed");
        rows.push({ row: rowNumber, status: "failed", companyName: name || "(blank)", error: known.code, ...(known.details?.duplicate && typeof known.details.duplicate === "object" && "id" in known.details.duplicate ? { duplicateCompanyId: String(known.details.duplicate.id) } : {}) });
      }
    });
    const created = rows.filter((row) => row.status === "created").length;
    return { total: rows.length, created, failed: rows.length - created, rows };
  }

  listMaterials(dealId: string): VcMaterialDto[] {
    const rows = this.sqlite.prepare(`SELECT dm.id,dm.deal_id,dm.title,dm.material_type,dm.source_kind,dm.current_version,dm.uploaded_by,dm.processing_status,dm.processing_error,dm.retry_count,dm.rights_class,dm.ai_processing_allowed,dm.storage_allowed,dm.created_at,dm.updated_at,
      sv.content_hash,sv.byte_size,sv.mime_type FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id AND sv.version=dm.current_version
      WHERE dm.deal_id=? AND dm.deleted_at IS NULL ORDER BY dm.created_at DESC,dm.id`).all(dealId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({ id: String(row.id), dealId: String(row.deal_id), title: String(row.title), materialType: String(row.material_type), sourceKind: String(row.source_kind), currentVersion: Number(row.current_version), contentHash: String(row.content_hash), byteSize: row.byte_size === null ? null : Number(row.byte_size), mimeType: row.mime_type === null ? null : String(row.mime_type), uploadedBy: row.uploaded_by === null ? null : String(row.uploaded_by), processingStatus: row.processing_status as VcMaterialDto["processingStatus"], processingError: row.processing_error === null ? null : String(row.processing_error), retryCount: Number(row.retry_count), rightsClass: row.rights_class as VcMaterialDto["rightsClass"], aiProcessingAllowed: Boolean(row.ai_processing_allowed), storageAllowed: Boolean(row.storage_allowed), createdAt: iso(Number(row.created_at)), updatedAt: iso(Number(row.updated_at)) }));
  }

  private readonly importQueues = new Map<string, Promise<void>>();

  // A queued upload may still need the PDF reader after asynchronous file storage.
  get hasActiveUploads() { return this.importQueues.size > 0; }

  private async inImportOrder<T>(dealId: string, run: () => Promise<T>): Promise<T> {
    const before = this.importQueues.get(dealId) ?? Promise.resolve();
    const result = before.then(run);
    const tail = result.then(() => undefined, () => undefined);
    this.importQueues.set(dealId, tail);
    try { return await result; }
    finally { if (this.importQueues.get(dealId) === tail) this.importQueues.delete(dealId); }
  }

  async uploadMaterial(input: { aiTicket?:string; dealId: string; filename: string; buffer: Buffer; mimeType?: string; uploadedBy: string; materialId?: string }): Promise<VcMaterialDto & { duplicate?: true }> {
    // One project may receive several requests in quick succession. Deduplication and the
    // next revision must see the file committed by the previous upload, not the same snapshot.
    return this.inImportOrder(input.dealId, () => this.uploadMaterialNow(input));
  }

  private async uploadMaterialNow(input: { aiTicket?:string; dealId: string; filename: string; buffer: Buffer; mimeType?: string; uploadedBy: string; materialId?: string }): Promise<VcMaterialDto & { duplicate?: true }> {
    this.checkDemoFile(input.buffer);
    this.prune()
    const prepared=input.aiTicket?this.pending.get(input.aiTicket):undefined
    if(input.aiTicket&&(!prepared||prepared.filename!==input.filename||prepared.hash!==createHash('sha256').update(input.buffer).digest('hex')))throw new VcImportError('review_expired',409)

    const deal = this.sqlite.prepare("SELECT id,fund_id FROM deals WHERE id=? AND deleted_at IS NULL").get(input.dealId) as { id: string; fund_id: string } | undefined;
    if (!deal) throw new VcImportError("vc_deal_not_found", 404);
    const extension = extname(input.filename).toLowerCase();
    if (!MATERIAL_EXTENSIONS.has(extension)) throw new VcImportError("vc_material_type_unsupported", 415);
    if (input.buffer.byteLength === 0) throw new VcImportError("vc_material_empty");
    // The same bytes again are the same source: a second copy would repeat every quote and look like more evidence.
    const contentHash = createHash("sha256").update(input.buffer).digest("hex");
    const same = this.sqlite.prepare(`SELECT dm.id,dm.processing_status status,dm.ai_processing_allowed,sv.metadata FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id AND sv.version=dm.current_version
      WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND sv.content_hash=? AND (? IS NULL OR dm.id=?) ORDER BY dm.created_at LIMIT 1`).get(input.dealId, contentHash, input.materialId ?? null, input.materialId ?? null) as { id: string; status: string; ai_processing_allowed: number; metadata: string } | undefined;
    if (same) {
      if (prepared && !same.ai_processing_allowed) throw new VcImportError("vc_ai_processing_not_allowed", 403);
      if (same.status === "failed"&&!prepared) return this.retryNow(same.id, input.uploadedBy);
      if(prepared&&same.status==="ready"){
        const meta=JSON.parse(same.metadata)
        if(meta.parsedText===prepared.markdown){
          this.sqlite.prepare("UPDATE source_versions SET metadata=?,updated_at=? WHERE deal_material_id=? AND version=(SELECT current_version FROM deal_materials WHERE id=?)").run(JSON.stringify({...meta,importReview:prepared.review}),Date.now(),same.id,same.id)
          return {...this.listMaterials(input.dealId).find(item=>item.id===same.id)!,duplicate:true}
        }
      }
      // A PDF read before AI page reading was on, or with pages that failed, is read again as a new version of the same material.
      const readable = extension !== ".pdf" || !this.pdfVisionParser || (JSON.parse(same.metadata) as { unreadPages?: number }).unreadPages === 0;
      if (!prepared&&readable) return { ...this.listMaterials(input.dealId).find((item) => item.id === same.id)!, duplicate: true };
      input = { ...input, materialId: same.id };
    }
    const existing = input.materialId ? this.sqlite.prepare("SELECT id,current_version,ai_processing_allowed FROM deal_materials WHERE id=? AND deal_id=? AND deleted_at IS NULL").get(input.materialId, input.dealId) as { id: string; current_version: number; ai_processing_allowed: number } | undefined : undefined;
    if (input.materialId && !existing) throw new VcImportError("vc_material_not_found", 404);
    if (prepared && existing && !existing.ai_processing_allowed) throw new VcImportError("vc_ai_processing_not_allowed", 403);
    // Replacing an unreadable original must not duplicate an already active source.
    if (existing && this.sqlite.prepare("SELECT 1 FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id AND sv.version=dm.current_version WHERE dm.deal_id=? AND dm.id<>? AND dm.deleted_at IS NULL AND sv.content_hash=?").get(input.dealId, existing.id, contentHash)) {
      throw new VcImportError("vc_material_already_present", 409);
    }
    const materialId = existing?.id ?? randomUUID();
    const version = (existing?.current_version ?? 0) + 1;
    const storageName = `${materialId}-v${version}-${input.filename}`;
    const uploaded = await this.files.upload({ filename: storageName, buffer: input.buffer, mime: input.mimeType, assetKind: AUDIO_EXTENSIONS.has(extension) ? "audio" : "document", originChannel: "vc-material", visibility: "private" });
    const now = Date.now();
    const sourceVersionId = randomUUID();
    this.sqlite.transaction(() => {
      if (existing) {
        this.sqlite.prepare("UPDATE deal_materials SET title=?,material_type=?,current_version=?,uploaded_by=?,processing_status='processing',processing_error=NULL,last_attempt_at=?,updated_at=? WHERE id=?")
          .run(input.filename, materialType(input.filename), version, input.uploadedBy, now, now, materialId);
      } else {
        this.sqlite.prepare("INSERT INTO deal_materials(id,deal_id,source_kind,source_ref,title,material_type,current_version,rights_class,ai_processing_allowed,storage_allowed,uploaded_by,processing_status,last_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(materialId, input.dealId, "upload", `file://${uploaded.fileId}`, input.filename, materialType(input.filename), version, "user_provided", 1, 1, input.uploadedBy, "processing", now, now, now);
      }
      this.sqlite.prepare("INSERT INTO source_versions(id,deal_material_id,version,content_hash,mime_type,byte_size,ingested_at,metadata,storage_file_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(sourceVersionId, materialId, version, uploaded.contentHash, input.mimeType ?? null, input.buffer.byteLength, now, JSON.stringify({ originalFilename: input.filename, storageName }), uploaded.fileId, now, now);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), deal.fund_id, input.dealId, input.uploadedBy, existing ? "material.version_uploaded" : "material.uploaded", "deal_material", materialId, JSON.stringify({ version, contentHash: uploaded.contentHash, storageFileId: uploaded.fileId }), now, now, now);
    })();
    let preview: string | undefined;
    if (!existing && !prepared && !this.pdfVisionParser && this.preview?.filename === input.filename &&
        this.preview.hash === contentHash && this.preview.expires > Date.now()) {
      preview = this.preview.markdown;
      this.clearPreview();
    }
    await this.process(materialId, input.buffer, input.filename, sourceVersionId, false, prepared, preview);
    return this.listMaterials(input.dealId).find((item) => item.id === materialId)!;
  }

  async retry(materialId: string, actor: string): Promise<VcMaterialDto> {
    const found = this.sqlite.prepare("SELECT deal_id FROM deal_materials WHERE id=? AND deleted_at IS NULL").get(materialId) as { deal_id: string } | undefined;
    if (!found) throw new VcImportError("vc_material_not_found", 404);
    return this.inImportOrder(found.deal_id, () => this.retryNow(materialId, actor));
  }

  private async retryNow(materialId: string, actor: string): Promise<VcMaterialDto> {
    const row = this.sqlite.prepare(`SELECT dm.id,dm.deal_id,dm.title,sv.id source_version_id,sv.storage_file_id FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id AND sv.version=dm.current_version WHERE dm.id=? AND dm.deleted_at IS NULL`).get(materialId) as { id: string; deal_id: string; title: string; source_version_id: string; storage_file_id: string | null } | undefined;
    if (!row) throw new VcImportError("vc_material_not_found", 404);
    if (!row.storage_file_id) throw new VcImportError("vc_material_original_missing", 409);
    const path = this.files.storagePathOf(row.storage_file_id);
    if (!path) throw new VcImportError("vc_material_original_missing", 409);
    const buffer = await readFile(path);
    const now = Date.now();
    this.sqlite.prepare("UPDATE deal_materials SET processing_status='processing',processing_error=NULL,retry_count=retry_count+1,last_attempt_at=?,updated_at=? WHERE id=?").run(now, now, materialId);
    await this.process(materialId, buffer, row.title, row.source_version_id, true);
    this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(randomUUID(), row.deal_id, actor, "material.processing_retried", "deal_material", materialId, JSON.stringify({ retainedOriginal: true }), now, now, now);
    return this.listMaterials(row.deal_id).find((item) => item.id === materialId)!;
  }

  // Pre-fill the form without writing the document to disk or creating a project.
  async previewProfile(filename: string, buffer: Buffer): Promise<DealProfileSuggestion & { duplicate: { id: string; name: string; dealCount: number } | null; defaultCheckSize: number | null }> {
    this.checkDemoFile(buffer);
    if (!MATERIAL_EXTENSIONS.has(extname(filename).toLowerCase()) || AUDIO_EXTENSIONS.has(extname(filename).toLowerCase())) throw new VcImportError("vc_profile_unsupported_file");
    let markdown: string;
    const vision = this.pdfVisionParser;
    try { markdown = await toMarkdown(buffer, filename, vision); } catch { throw new VcImportError("vc_profile_unreadable", 422); }
    const fund = this.sqlite.prepare("SELECT target_sectors,default_check_size FROM funds WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1").get() as { target_sectors: string | null; default_check_size: number | null } | undefined;
    const targetSectors = (() => { try { return JSON.parse(fund?.target_sectors ?? "[]") as string[]; } catch { return []; } })();
    const profile = extractDealProfile(markdown, filename, { targetSectors });
    if (!vision && !this.pdfVisionParser && /\.(pdf|pptx|docx|xlsx)$/i.test(filename) && markdown.length <= 4_000_000) {
      this.clearPreview();
      this.preview = { filename, hash: createHash("sha256").update(buffer).digest("hex"), markdown, expires: Date.now()+120_000 };
      this.previewTimer = setTimeout(() => this.clearPreview(), 120_000);
      this.previewTimer.unref();
    }
    return { ...profile, duplicate: profile.name ? this.duplicates(profile.name)[0] ?? null : null, defaultCheckSize: fund?.default_check_size ?? null };
  }

  private async process(materialId: string, buffer: Buffer, filename: string, sourceVersionId: string, retry: boolean, prepared?:PendingRead, preview?: string): Promise<void> {
    const extension = extname(filename).toLowerCase();
    const now = Date.now();
    if (AUDIO_EXTENSIONS.has(extension)) {
      this.sqlite.prepare("UPDATE deal_materials SET processing_status='stored',processing_error=NULL,updated_at=? WHERE id=?").run(now, materialId);
      return;
    }
    try {
      const rights = this.sqlite.prepare("SELECT ai_processing_allowed FROM deal_materials WHERE id=? AND deleted_at IS NULL").get(materialId) as { ai_processing_allowed: number } | undefined;
      const vision = rights?.ai_processing_allowed ? this.pdfVisionParser : null;
      if (prepared && !rights?.ai_processing_allowed) throw new VcImportError("vc_ai_processing_not_allowed", 403);
      const pages = extension === ".pdf" && vision ? { failedPages: 0 } : undefined;
      const markdown = prepared?.markdown ?? (vision ? undefined : preview) ?? await toMarkdown(buffer, filename, vision, pages);
      if(prepared&&pages)pages.failedPages=prepared.review.pagesFailed
      const current = this.sqlite.prepare("SELECT metadata FROM source_versions WHERE id=?").get(sourceVersionId) as { metadata: string };
      const metadata = { ...JSON.parse(current.metadata), parser: `vc-step4:${extension.slice(1)}`, parsedText: markdown, ...(prepared?{importReview:prepared.review}:{}), parsedCharacters: markdown.length, ...(pages ? { unreadPages: pages.failedPages } : {}), ...(retry ? { lastRetrySucceeded: true } : {}) };
      this.sqlite.prepare("UPDATE source_versions SET metadata=?,updated_at=? WHERE id=?").run(JSON.stringify(metadata), now, sourceVersionId);
      await this.evidencePipeline?.generateForSourceVersion(sourceVersionId);
      this.sqlite.prepare("UPDATE deal_materials SET processing_status='ready',processing_error=NULL,updated_at=? WHERE id=?").run(now, materialId);
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      this.sqlite.prepare("UPDATE deal_materials SET processing_status='failed',processing_error=?,updated_at=? WHERE id=?").run(message, now, materialId);
    }
  }
}
