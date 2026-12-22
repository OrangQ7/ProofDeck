// Run with tsx eval/run-analyst.ts [--live] Company document1.pdf document2.pdf ...
// Use only public or authorized files. No API call unless --live is explicit.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename, resolve } from "node:path";
import { createDatabase } from "../src/infrastructure/database/client.js";
import { FilesService } from "../src/modules/files/service.js";
import { VcEvidenceService } from "../src/modules/vc-screening/evidence-service.js";
import { VcImportService } from "../src/modules/vc-screening/import-service.js";
import { VcClaimService } from "../src/modules/vc-screening/claim-service.js";
import { VcScreeningRepository } from "../src/modules/vc-screening/repository.js";
import { VcRubricService } from "../src/modules/vc-screening/rubric-service.js";
import { VcCompanyWorkspaceService } from "../src/modules/vc-screening/workspace-service.js";
import { VcAnalystService } from "../src/modules/vc-screening/analyst-service.js";
import { checkAccess, evaluationConfig, measure, rejectComparison } from "./analyst-eval.js";

const args = process.argv.slice(2);
rejectComparison(args);
const live = args[0] === "--live";
if (live || args[0] === "--offline") args.shift();
if (args.some(arg => arg.startsWith("--"))) throw Error("Unexpected option. No request sent.");
const [name, ...paths] = args;
if (!name || !paths.length) throw new Error("Supply company and files");
const key = live ? await checkAccess(process.env.OPENAI_API_KEY) : "";
const dir = await mkdtemp(join(tmpdir(), "proofdeck-analyst-"));
const { db, sqlite } = createDatabase(join(dir, "test.sqlite"), resolve(import.meta.dirname, "../drizzle"));
try {
  const files = new FilesService(db, dir); files.initializeCatalog();
  const repo = new VcScreeningRepository(sqlite); repo.ensureDefaultFund();
  const evidence = new VcEvidenceService(sqlite, files);
  const imports = new VcImportService(sqlite, files); imports.setEvidencePipeline(evidence);
  new VcRubricService(sqlite).ensureTemplates("eval");
  const claims = new VcClaimService(sqlite);
  const workspace = new VcCompanyWorkspaceService(sqlite, repo, claims, evidence);
  const analyst = new VcAnalystService(sqlite, workspace, () => live ? evaluationConfig(key) : { provider: "local" });
  const { dealId } = imports.createCompanyDeal({ name, stage: "Seed", actor: "eval" });
  for (const path of paths) {
    await imports.uploadMaterial({ dealId, filename: basename(path), buffer: await readFile(path), uploadedBy: "eval" });
  }
  claims.analyzeDeal(dealId, "eval");
  const snapshot = workspace.company(dealId);
  const results = [];
  const seenIds = new Set<string>();
  for (const mode of ["thesis","crosscheck","challenge","ask"] as const) {
    const question = mode === "ask" ? process.env.EVAL_QUESTION || "哪些证据能说明当前收入和现金能否支撑经营？" : "";
    const result = await analyst.review(dealId, { mode, question, locale: "zh" });
    const metrics = measure(result, snapshot.evidence, live, seenIds);
    results.push({ mode, ...result, metrics });
    if (live && !metrics.valid) process.exitCode = 1;
    if (metrics.stop) break;
  }
  console.log(JSON.stringify({ name, liveRequested: live, results }, null, 2));
} finally {
  sqlite.close();
  await rm(dir, { recursive: true, force: true });
}
