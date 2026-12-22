import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateMicros, inspectJournal } from "./sol-budget.js";
import { VC_OPENAI_MODEL as model, isSolModel as isSol } from "../src/modules/vc-screening/openai-model.js";

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
type Receipt = { generation: boolean; status: unknown; returned?: unknown; input?: unknown; output?: unknown };

// Only the legacy raw receipts enter the estimate. Baseline and status totals overlap them.
export function auditSolHistory(directory: string) {
  const issues = new Set<string>();
  const receipts = new Map<string, Receipt>();
  const conflicts = new Set<string>();
  const runIds = new Set<string>();
  let duplicateReceipts = 0, unresolvedGenerations = 0, accessChecks = 0, accessFailures = 0;
  let completedRows: number | null = null, inFlight: boolean | null = null;
  function read(kind: string, ...parts: string[]) {
    try {
      let path = directory;
      for (const [index,part] of parts.entries()) {
        path = join(path,part);
        const stat = lstatSync(path);
        if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw Error();
      }
      return readFileSync(path,"utf8").replace(/^\uFEFF/,"");
    } catch {
      issues.add("unreadable_" + kind);
      return "";
    }
  }
  function parse(kind: string, line: string): Row | undefined {
    try {
      const row: unknown = JSON.parse(line);
      if (object(row)) return row;
    } catch { /* Never print parser errors, source text, IDs or paths. */ }
    issues.add("malformed_" + kind);
  }
  function record(id: unknown, row: Receipt, fromRun = false) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(id) || id.includes("sk-")) {
      issues.add("missing_or_invalid_request_id");
      if (row.generation) unresolvedGenerations++;
      return;
    }
    if (fromRun) runIds.add(id);
    const previous = receipts.get(id);
    if (!previous) receipts.set(id,row);
    else if (previous.generation === row.generation && previous.status === row.status &&
      previous.input === row.input && previous.output === row.output && previous.returned === row.returned) {
      duplicateReceipts++;
    } else {
      issues.add("conflicting_receipts");
      conflicts.add(id);
      if (row.generation) receipts.set(id,row);
    }
  }
  let probes: string[] = [];
  try { probes = readdirSync(directory).filter(name => /^probe-[\w-]+\.json$/.test(name)).sort(); }
  catch { issues.add("unreadable_directory"); }
  if (!probes.length) issues.add("missing_probes");
  for (const name of probes) {
    const probe = parse("probe",read("probe",name));
    if (!probe) continue;
    if (probe.model !== model || !Array.isArray(probe.requests)) {
      issues.add("invalid_probe");
      continue;
    }
    const posts = probe.requests.filter(r => object(r) && r.method === "POST").length;
    // The old probe stores just one token pair at the top level.
    if (probe.attemptedGenerations === 1 && !posts) unresolvedGenerations++;
    if (!probe.requests.length || posts > 1 || posts !== probe.attemptedGenerations ||
        (!posts && (probe.inputTokens != null || probe.outputTokens != null)) ||
        probe.verified !== (posts === 1 && isSol(probe.returned))) issues.add("invalid_probe");
    for (const r of probe.requests) {
      if (object(r) && r.method === "GET" && r.path === "/models") {
        record(r.requestId,{generation:false,status:r.http});
      } else if (object(r) && r.method === "POST" && r.path === "/chat/completions") {
        record(r.requestId,{generation:true,status:r.http,returned:probe.returned,
          input:posts === 1 ? probe.inputTokens : null,output:posts === 1 ? probe.outputTokens : null});
      } else issues.add("invalid_probe_request");
    }
  }

  const lines = read("run","run.jsonl").split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) issues.add("empty_run");
  let sequence = 0;
  for (const line of lines) {
    const r = parse("run",line);
    if (!r) continue;
    if (r.type !== "generation" && r.type !== "access") { issues.add("unknown_request_type"); continue; }
    const generation = r.type === "generation";
    if (r.expected !== model) issues.add("unexpected_model");
    if (!generation && (r.input != null || r.output != null || r.returned != null)) issues.add("invalid_access_usage");
    const duplicate = typeof r.requestId === "string" && runIds.has(r.requestId);
    if (!duplicate) sequence = generation ? sequence+1 : 0;
    if (!count(r.sequence) || (!duplicate && r.sequence !== sequence)) issues.add("run_sequence_gap");
    record(r.requestId,{generation,status:r.status,returned:r.returned,input:r.input,output:r.output},true);
  }
  let calls = 0, inputTokens = 0, outputTokens = 0, cost = 0;
  let runCalls = 0, runInput = 0, runOutput = 0;
  for (const [id,r] of receipts) {
    if (!r.generation) {
      accessChecks++;
      if (!count(r.status) || r.status < 100 || r.status > 599) issues.add("invalid_access_status");
      if (r.status !== 200) accessFailures++;
      continue;
    }
    if (conflicts.has(id) || r.status !== 200 || !isSol(r.returned) ||
        !count(r.input) || !r.input || !count(r.output) || !r.output) {
      issues.add("unverified_generation");
      unresolvedGenerations++;
      continue;
    }
    try {
      // Long-context pricing is per request, never per run.
      const next = cost + estimateMicros(r.input,r.output);
      if (!count(next)) throw Error();
      cost = next;
    } catch {
      issues.add("invalid_cost");
      unresolvedGenerations++;
      continue;
    }
    calls++; inputTokens += r.input; outputTokens += r.output;
    if (runIds.has(id)) { runCalls++; runInput += r.input; runOutput += r.output; }
  }

  const status = parse("status",read("status","public","sol-v1","status.json"));
  if (status) {
    if (status.action !== "--live" || status.model !== model || typeof status.done !== "boolean" ||
        !Array.isArray(status.rows) || !status.rows.every(object)) issues.add("invalid_status");
    else completedRows = status.rows.length;
    if (status.inFlight === null) inFlight = false;
    else if (object(status.inFlight) && status.inFlight.model === model &&
             typeof status.inFlight.key === "string" && status.inFlight.key) {
      // The old runner wrote each receipt only after fetch returned. A task can be
      // open between calls as well as during one, so never invent an extra charge.
      inFlight = true;
      issues.add("in_flight_task");
    } else issues.add("invalid_in_flight");
    if (status.done === true && inFlight) issues.add("invalid_status");
    if (status.done === false && !inFlight && !status.stop) issues.add("unfinished_run");
    const t = status.totals;
    if (!object(t) || t.attempted !== completedRows || !count(t.calls) || !count(t.inputTokens) || !count(t.outputTokens) ||
        t.calls > runCalls || t.inputTokens > runInput || t.outputTokens > runOutput ||
        (!inFlight && (t.calls !== runCalls || t.inputTokens !== runInput || t.outputTokens !== runOutput))) {
      issues.add("status_receipts_mismatch");
    }
  }
  return {
    estimateOnly:true, billingVerified:false, estimateMicros:cost, calls, inputTokens, outputTokens,
    accessChecks, accessFailures, duplicateReceipts, unresolvedGenerations, completedRows, inFlight,
    reconciliationRequired:issues.size > 0, issues:[...issues].sort(),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = process.argv[2]==="--journal"
    ? inspectJournal(join(resolve(process.argv[3]??"."),"budget.jsonl"))
    : auditSolHistory(resolve(process.argv[2] ?? join(import.meta.dirname,"../../../..")));
  console.log(JSON.stringify(report,null,2));
  if (report.reconciliationRequired) process.exitCode = 2;
}
