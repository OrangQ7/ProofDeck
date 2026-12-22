import { test } from "node:test";
import { checkPublicPairs } from "./phase9-public-pairs.mjs";
import { gitlabContext, crowdstrikeContext } from "./phase7-review-context.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { auditTables, reconcileTables } from "../apps/gateway/src/modules/vc-screening/analyst-reconciliation.ts";
import { measureColumns, checkEquations } from "../apps/gateway/eval/finance-columns.ts";
import { prepareFinance } from "../apps/gateway/src/modules/vc-screening/financial-review.ts";
import { extractAllClaimFields } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";

function pool(lines, page = "4", version = "v1", material = "file") {
  return passages(lines.map((quotedText, blockIndex) => ({
    id: version + "-" + page + "-" + blockIndex, materialId: material, sourceVersionId: version,
    materialTitle: "Fictional.pdf", locationType: "page", locationValue: page,
    quotedText, blockIndex, aiProcessingAllowed: true
  })));
}
const audit = lines => auditTables(pool(lines), "crosscheck", "");
const dates = ["(in thousands)", "Three Months Ended July 31, Six Months Ended July 31,", "2026 2025 2026 2025"];
const bridge = [...dates,
  "GAAP loss from operations $ (90) $ (110) $ (160) $ (220)",
  "Stock-based compensation expense and related",
  "employer payroll taxes 115 125 202 243",
  "Costs associated with the July 19 Incident and related",
  "matters, net 11 9 13 8",
  "Non-GAAP income from operations $ 36 $ 24 $ 55 $ 31"
];
const change = (lines, i, value) => lines.map((v, n) => n === i ? value : v);
const cash = [
  "(in thousands)", "Three Months Ended July 31,", "2026 2025",
  "Net cash provided by operating activities 630 12",
  "Net cash used in investing activities (75) (10)",
  "Cash flows from financing activities:",
  "Proceeds from exercise of options 30 11",
  "Common stock repurchased (540) —",
  "Net cash provided by (used in) financing activities (510) 11",
  "Impact of foreign exchange on cash and cash equivalents (4) 2",
  "Net increase (decrease) in cash and cash equivalents 41 15",
  "Cash and cash equivalents at beginning of period 110 200",
  "Cash and cash equivalents at end of period $ 151 $ 215"
];

test("a share buyback is already in financing and is never deducted twice", () => {
  const { reconciliations, reconciliationIssues } = audit(cash);
  assert.deepEqual(reconciliationIssues, []);
  const [financing, ending] = reconciliations;
  assert.equal(financing.kind, "financing");
  assert.deepEqual(financing.terms, [30,-540]);
  assert.deepEqual(financing.totalValues, [-510,11]);
  assert.equal(ending.kind, "endingCash");
  assert.deepEqual(ending.terms, [110,630,-75,-510,-4]);
  assert.deepEqual(ending.totalValues, [151,215]);
  assert.ok(ending.sources.some(s => /Net increase/.test(s.quote)));
  assert.ok(!ending.sources.some(s => /repurchased/.test(s.quote)));
});

test("cash must agree with the reported net movement as well as the closing balance", () => {
  for (const [i, text] of [
    [10, cash[10].replace("41", "40")], [12, cash[12].replace("215", "216")],
    [11, cash[11].replace("equivalents", "equivalents and restricted cash")],
    [9, "Cash transferred into escrow (4) 2"],
  ]) {
    const r = audit(change(cash, i, text));
    assert.deepEqual(r.reconciliations.map(t => t.kind), ["financing"]);
    assert.equal(r.reconciliationIssues[0].kind, "endingCash");
  }
});

test("refund, capex and non-recurring add-back keep printed signs and distinct quarter/YTD columns", () => {
  const lines = [...dates,
    "GAAP net cash provided by (used in) operating activities $ (5) $ 20 $ 95 $ 45",
    "Less: Additions to property and equipment (2) (1) (10) (4)",
    "Add: Non-recurring payments related to the",
    "formation of a subsidiary 15 — 15 —",
    "Less: Income tax refunds (4) (2) (7) (3)",
    "Non-GAAP adjusted free cash flow $ 4 $ 17 $ 93 $ 38"
  ];
  const [table] = reconcileTables(pool(lines), "ask", "核对退税");
  assert.equal(table.kind, "cash");
  assert.deepEqual(table.terms, [-5,-2,15,-4]);
  assert.deepEqual(table.totalValues, [4,17,93,38]);
  assert.deepEqual(table.header, dates);
  assert.deepEqual(table.rows[2].sources.map(s => s.quote), lines.slice(5,7));
  assert.deepEqual(reconcileTables(pool(lines), "ask", "客户总数？"), []);
  const unsigned = change(change(lines,7,lines[7].replace("(4)", "4")),8,lines[8].replace("$ 4 ", "$ 12 "));
  assert.equal(audit(unsigned).reconciliationIssues[0].reason, "uncertain_columns");
});

test("R&D and company-wide expenses reference their own repeated, wrapped labels", () => {
  const research = [
    "GAAP research and development operating expenses 40 36 85 79", bridge[4],
    "employer payroll taxes (8) (10) (13) (15)", bridge[6], "matters, net (3) (2) (4) (4)",
    "Non-GAAP research and development operating", "expenses 29 24 68 60"
  ];
  const { reconciliations: [rd, op], reconciliationIssues } = audit([...dates, ...research, ...bridge.slice(3)]);
  assert.deepEqual(reconciliationIssues, []);
  assert.equal(rd.kind, "research");
  assert.equal(op.kind, "operating");
  assert.deepEqual(rd.totalValues, [29,24,68,60]);
  assert.deepEqual(op.totalValues, [36,24,55,31]);
  assert.equal(rd.rows[1].label, op.rows[1].label);
  assert.notEqual(rd.rows[1].sources[0].evidenceId, op.rows[1].sources[0].evidenceId);
  assert.equal(rd.rows[1].values[0], -8);
  assert.equal(op.rows[1].values[0], 115);
  assert.deepEqual(op.rows[2].sources.map(s => s.quote), bridge.slice(6,8));
});

test("only a heading-only preceding page of the same source may supply units", () => {
  const current = pool(bridge.slice(1));
  for (const [title, permitted] of [
    [pool(["GAAP to Non-GAAP Reconciliations (continued)", "(in thousands)"], "3"), true],
    [pool(["GAAP to Non-GAAP Reconciliations", "(in thousands)", "Prior result 1 2"], "3"), false],
    [pool(["GAAP to Non-GAAP Reconciliations", "(in millions)"], "3", "v2"), false],
    [pool(["GAAP to Non-GAAP Reconciliations", "(in millions)"], "2"), false],
  ]) {
    const [table] = reconcileTables([...title, ...current], "thesis", "");
    assert.equal(table.sources.some(s => s.location === "3"), permitted);
    assert.equal(table.sources[0].location, "4");
    assert.ok(table.rows.every(r => r.sources.every(s => s.location === "4")));
  }
});

test("no amount or label can leak from another page, material, revision or filtered block", () => {
  const opening = pool(bridge.slice(0, 5));
  const rest = bridge.slice(5);
  for (const suffix of [pool(rest, "5"), pool(rest, "4", "v2"), pool(rest, "4", "v1", "other")]) {
    const r = auditTables([...opening, ...suffix], "challenge", "");
    assert.equal(r.reconciliations.length, 0);
    assert.equal(r.reconciliationIssues[0].reason, "missing_rows");
  }
  for (const change of [{aiProcessingAllowed:false}, {publicLead:true}, {disabledAt:"retired"}, {locatorMetadata:{aiTranscribed:true}}]) {
    const restricted = pool(bridge);
    Object.assign(restricted[5].item,change);
    const output = auditTables(restricted,"challenge","");
    assert.equal(output.reconciliations.length,0);
    assert.ok(output.reconciliationIssues.every(issue => issue.sources.every(s => s.evidenceId !== restricted[5].item.id)));
  }
  const omitted = pool(bridge).filter((_, i) => i !== 4);
  assert.equal(auditTables(omitted, "challenge", "").reconciliationIssues[0].reason, "missing_rows");
  const missing = audit(bridge.filter((_, i) => i !== 4));
  assert.equal(missing.reconciliationIssues[0].reason, "missing_label");
});

test("a bad comparison column, sign, currency, percentage or year span withholds the whole table", () => {
  for (const [i, text] of [
    [8, bridge[8].replace("31", "32")], [8, bridge[8].replace("36", "(36)")],
    [0, "(in thousands of EUR)"], [5, bridge[5].replace("125", "N/A")], [3, bridge[3].replace("$", "€")],
    [5, bridge[5].replace("125", "125%")], [2, "2026 2025 2026"],
    [5, bridge[5].replace("125", "9007199254740992")], [5, bridge[5].replace("125", "125.5")],
    [8, bridge[8].replace("Non-GAAP", "GAAP")], [5, bridge[5].replace("115", "− 115")],
  ]) {
    const r = audit(change(bridge, i, text));
    assert.equal(r.reconciliations.length, 0, text);
    assert.ok(r.reconciliationIssues.length > 0, text);
  }
});

test("different currencies and translated columns keep original order and widths", () => {
  const lines = ["Reconciliation of U.S. GAAP and Non-GAAP results", "(All amounts in thousands)",
    "For the Three Months Ended October 31,", "2025 2026", "RMB RMB US$",
    "Income from operations 90 70 10", "Add: Share-based compensation 11 14 2",
    "Non-GAAP income from operations 101 84 12"];
  const [table] = audit(lines).reconciliations;
  assert.deepEqual(table.totalValues, [101,84,12]);
  assert.equal(table.header.at(-1), "RMB RMB US$");
  assert.equal(audit(change(lines, 4, "RMB US$")).reconciliationIssues[0].reason, "uncertain_columns");
});

// Opt in with PROOFDECK_PUBLIC_PDFS pointing at the SHA-pinned public PDFs.
// No raw PDF, extracted customer text or model receipt is stored in Git.
const fixtures = process.env.PROOFDECK_PUBLIC_PDFS;
if (fixtures) test("public PDF round-trip: five companies, original amounts and evidence IDs survive storage", async t => {
  const directory = await mkdtemp(join(tmpdir(), "proofdeck-cash-"));
  const app = await buildServer(directory);
  t.after(async () => { await app.close(); await rm(directory, {recursive:true,force:true,maxRetries:3}); });
  async function send(url, payload) {
    const result = await app.inject({ url, method:payload ? "POST" : "GET", payload,
      headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":"test"} });
    assert.ok(result.statusCode >= 200 && result.statusCode < 300, url+" "+result.statusCode);
    return result.json();
  }
  const manifest = await readFile(new URL("../apps/gateway/eval/public-analyst.ts", import.meta.url), "utf8");
  const files = [...manifest.matchAll(/"([^"\n]+\.pdf)"\s*:\s*"([a-f0-9]{64})"/g)];
  assert.equal(files.length, 8);
  // The independently annotated reference remains outside the repository.
  const ref = process.env.PROOFDECK_FINANCE_GOLD;
  const raw=ref?await readFile(ref):null;
  if(raw)assert.equal(createHash("sha256").update(raw).digest("hex"),"04661080eb887ac3a0c631c09ac29f939637fa2620c0b67aef51c1dc14a04529");
  const gold=raw?JSON.parse(raw):null, samples=[];
  let tables = 0, columns = 0;
  for (const prefix of ["GitLab", "CrowdStrike", "Li_Auto", "Hesai", "a-"]) {
    const { dealId } = await send("/v1/vc/companies",{name:prefix,stage:"Seed",actor:"test"});
    const root = "/v1/vc/deals/" + dealId;
    for (const [, filename, hash] of files.filter(([,f])=>f.startsWith(prefix))) {
      const buffer = await readFile(join(fixtures, filename));
      assert.equal(createHash("sha256").update(buffer).digest("hex"), hash);
      const response = await send(root+"/materials",{filename,contentBase64:buffer.toString("base64"),uploadedBy:"test"});
      assert.equal(response.processingStatus, "ready");
    }
    const { evidence } = await send(root+"/workspace");
    const output = await send(root+"/analysis", {mode:"thesis", locale:"en"});
    assert.equal(output.reason, "offline");
    assert.equal(output.receipts.length, 0);
    const byID = new Map(evidence.map(e => [e.id,e]));
    const actual = output.reconciliations;
    const pool=passages(evidence);
    await t.test(prefix+" · four original PDF pairs and their verification text",()=>checkPublicPairs(prefix,pool));
    if(prefix==="GitLab")await t.test("Cash bridges reach review only at the printed scale",()=>gitlabContext(pool));
    if(prefix==="CrowdStrike")await t.test("Operating adjustments retain the correct labels, period and units",()=>crowdstrikeContext(pool));
    if(prefix==="Hesai"){
      const grants=pool.filter(p=>/147.+employees/i.test(p.text));
      assert.ok(grants.length>=4);
      for(const p of grants)assert.ok(!extractAllClaimFields(p.text).some(c=>c.metricKey==="headcount"));
      const prices=prepareFinance(pool).facts.filter(f=>f.section==="market prices");
      assert.deepEqual(prices.map(r=>[r.label.toLowerCase(),r.columns[0].currency,r.columns[0].period,r.amounts[0]]),[
        ["class b ordinary share","HKD","2026-11-16",13.43],["ads","USD","2026-11-13",14.42]]);
    }
    if(prefix==="a-"){
      const mismatch=output.reconciliationIssues.find(i=>i.kind==="proceeds");
      assert.equal(mismatch?.reason,"unbalanced");
      assert.equal(mismatch.sources.length,2);
      assert.ok(mismatch.sources.every(s=>s.location==="6"&&s.title==="a-offeringstatement.pdf"));
    }
    if(gold){
      const score=measureColumns(pool,gold.facts.filter(f=>f.file.startsWith(prefix)));
      assert.deepEqual(score.results.filter(x=>!x.pass),[]);
      samples.push(...score.results);
    }
    for (const table of actual) {
      tables++;
      columns += table.columns;
      const { title, location } = table.sources[0];
      const expected = prefix === "a-" ? ["2016-11-16/2016-12-31 USD"]
        : prefix === "Hesai" && location === "17" ? ["2025-01-01/2025-09-30 CNY","2026-01-01/2026-09-30 CNY","2026-01-01/2026-09-30 USD"]
        : prefix === "Hesai" ? ["2025-07-01/2025-09-30 CNY","2026-07-01/2026-09-30 CNY","2026-07-01/2026-09-30 USD"]
        : prefix === "Li_Auto" ? ["2025-07-01/2025-09-30 CNY","2026-04-01/2026-06-30 CNY","2026-07-01/2026-09-30 CNY","2026-07-01/2026-09-30 USD"]
        : title.includes("09-01") ? ["2026-05-01/2026-07-31 USD","2025-05-01/2025-07-31 USD","2026-02-01/2026-07-31 USD","2025-02-01/2025-07-31 USD"]
        : prefix === "CrowdStrike" && location === "17" ? ["2026-02-01/2026-10-31 USD","2025-02-01/2025-10-31 USD"]
        : ["2026-08-01/2026-10-31 USD","2025-08-01/2025-10-31 USD","2026-02-01/2026-10-31 USD","2025-02-01/2025-10-31 USD"];
      assert.deepEqual(table.scope?.map(c=>c.period+" "+c.currency),expected,title+" p."+location);
      assert.ok(table.scope.every(c => c.scale === (prefix === "a-" ? 1 : 1000)));
      for (const s of table.sources) {
        const e = byID.get(s.evidenceId);
        assert.equal(e.locationValue, s.location);
        assert.equal(e.materialTitle, s.title);
        assert.ok(e.quotedText.replace(/\s+/g," ").includes(s.quote), s.title+" p."+s.location);
      }
    }
    const lookup = (kind, page, title = "") => {
      const found = actual.filter(t => t.kind === kind && t.sources[0].location === String(page)
        && t.sources[0].title.includes(title));
      assert.equal(found.length, 1, prefix + " " + kind + " " + page);
      return found[0];
    };
    if (prefix === "GitLab") {
      assert.deepEqual(lookup("financing",11).terms,[2988,6886,-104637,-748]);
      assert.deepEqual(lookup("financing",12).terms,[10927,0,-144255,-1301]);
      assert.deepEqual(lookup("endingCash",11).totalValues,[226491,261371,226491,261371]);
      assert.deepEqual(lookup("endingCash",12).totalValues,[251034,224231,251034,224231]);
      assert.deepEqual(lookup("cash",16,"09-01").terms,[-3092,-213,14036,-981]);
      assert.deepEqual(lookup("cash",16,"12-01").terms,[63509,-95,0,-12375]);
      assert.deepEqual(lookup("cash",16,"09-01").totalValues,[9750,46453,156477,150550]);
      assert.deepEqual(lookup("cash",16,"12-01").totalValues,[51039,27244,207516,177794]);
      assert.deepEqual(lookup("operating",14,"12-01").totalValues,[43395,43680,123495,109374]);
      assert.deepEqual(lookup("operating",14,"09-01").totalValues,[42566,39572,80100,65694]);
      assert.deepEqual(lookup("research",14,"09-01").totalValues,[65166,52291,123018,103429]);
      assert.deepEqual(lookup("research",14,"12-01").totalValues,[60733,53155,183751,156584]);
      assert.deepEqual(lookup("financing",11).totalValues,[-95511,12351,-143346,15679]);
      assert.deepEqual(lookup("financing",12).totalValues,[-134629,7653,-277975,23332]);
    } else if (prefix === "CrowdStrike") {
      const op = lookup("operating",21), rd = lookup("research",21);
      assert.deepEqual(op.totalValues,[405483,264586,1102802,720661]);
      assert.deepEqual(rd.totalValues,[305358,232386,863516,667871]);
      assert.deepEqual(op.terms,[-756,371783,19843,3394,-53,11272,0]);
      assert.deepEqual(op.rows[1].values,[371783,286082,1088411,828375]);
      assert.deepEqual(op.rows[5].values,[11272,26173,14872,101556]);
      assert.equal(op.rows[1].sources.length,2);
      assert.notEqual(op.rows[1].sources[0].evidenceId,rd.rows[1].sources[0].evidenceId);
      assert.ok(op.sources.some(s => s.location==="20" && /thousands/.test(s.quote)));
      assert.deepEqual(lookup("endingCash",17).totalValues,[5529465,4886054]);
      assert.deepEqual(lookup("financing",17).totalValues,[-107600,81094]);
      assert.deepEqual(lookup("cash",24).totalValues,[474411,295880,1320281,858911]);
    } else if (prefix === "Hesai") {
      assert.deepEqual(lookup("operating",16).totalValues,[108916,100836,15040]);
      assert.deepEqual(lookup("operating",17).totalValues,[153703,154676,23071]);
    } else if (prefix === "Li_Auto") {
      assert.deepEqual(lookup("cash",14).totalValues,[-8912187,-1300765,1961932,292629]);
      assert.deepEqual(lookup("endingCash",14).totalValues,[51323386,40132564,42878366,6395461]);
      assert.deepEqual(lookup("research",15).totalValues,[-2810324,-2648700,-3020903,-450578]);
      assert.deepEqual(lookup("operating",15).totalValues,[-912502,-2094119,-502789,-74993]);
    } else {
      assert.deepEqual(lookup("financing",7).totalValues,[15589]);
    }
  }
  assert.equal(tables,22);
  assert.equal(columns,79);
  if(gold){
    const equations=checkEquations(samples,gold.checks);
    assert.equal(samples.length,98);
    assert.equal(samples.filter(x=>x.currencyBasis==="explicit").length,34);
    assert.equal(equations.length,20);
    assert.deepEqual(equations.filter(x=>!x.pass),[]);
    t.diagnostic("98 amounts/prices · 34 explicit + 64 contextual currencies · 20 independent checks · 22 tables/79 column totals · 3 negative cases");
  }
});
