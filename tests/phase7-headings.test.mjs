import { test } from "node:test";
import assert from "node:assert/strict";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import { normalizeFinancialTables } from "../apps/gateway/src/modules/vc-screening/financial-tables.ts";

const lines = [
  "GAAP to Non-GAAP Reconciliations (continued) (USD in thousands) (unaudited)",
  "Three Months Ended October 31, Nine Months Ended October 31,",
  "2026 2025 2026 2025",
  "GAAP loss from operations $ (756) $ (62,222) $ (64,588) $ (286,392)",
  "Stock-based compensation expense and related",
  "employer payroll taxes 371,783 286,082 1,088,411 828,375",
];
const clipped = [
  {ref:"E1",quote:"(unaudited)"},
  {ref:"E2",quote:"Nine Months Ended October 31,"},
  {ref:"E5",quote:"and related"},
  {ref:"E6",quote:"employer payroll taxes 371,783"},
];
function check(overrides = {}, mutate = () => {}) {
  const pool = passages(lines.map((quotedText,i)=>({
    id:"item-"+i, materialId:"report", materialTitle:"Statements.pdf", sourceVersionId:"v1",
    locationType:"page", locationValue:i===0?"20":"21", aiProcessingAllowed:true, blockIndex:i, quotedText,
  })));
  const financialRows = normalizeFinancialTables(pool).facts;
  assert.deepEqual(financialRows.at(-1).refs,["E5","E6"]);
  const sent = new Map(pool.map(p=>[p.ref,p]));
  mutate(sent);
  return validateRows([{kind:"answer", analysis:"The adjustment includes stock-based compensation.",
    verify:"Check the reconciliation.", sources:clipped, ...overrides}],{sent,mode:"ask",financialRows})[0];
}

test("Short quotes cannot suppress the complete period, unit, section or split row label", () => {
  const row = check();
  assert.ok(row.finding,row.code);
  const {sources} = row.finding;
  assert.equal(sources.length,6);
  for (const [i,text] of lines.entries()) {
    const s = sources.find(s=>s.ref==="E"+(i+1));
    assert.equal(s.quote,i===5?clipped[3].quote:text);
    assert.equal(s.location,i===0?"20":"21");
    assert.equal(s.evidenceId,"item-"+i);
    assert.equal(s.sourceVersionId,"v1");
  }
  const repeated = check({sources:[clipped[2],{ref:"E5",quote:"Stock-based compensation"},
    {ref:"E4",quote:"(64,588) $ (286,392)"},clipped[3]]});
  assert.ok(repeated.finding,repeated.code);
  assert.deepEqual(repeated.finding.sources.filter(s=>s.ref==="E5").map(s=>s.quote),[lines[4]]);
  assert.equal(repeated.finding.sources.find(s=>s.ref==="E4").quote,lines[3]);
});

test("Only the submitted quotes can support facts and numbers", () => {
  assert.equal(check({analysis:"The 2026 adjustment includes stock-based compensation."}).code,"unsupported_number");
  assert.equal(check({verify:"Check the other amount of 286,082."}).code,"unsupported_number");
  assert.equal(check({analysis:"Stock-based compensation expense and related"}).finding.basis,"inference");
  assert.equal(check({sources:[{ref:"E5",quote:"unrelated expense"},clipped[3]]}).code,"quote_mismatch");
});

test("Do not attach missing, unauthorized, misplaced, altered or oversized context", () => {
  for (const mutate of [
    m=>m.delete("E2"),
    m=>{m.get("E1").item.aiProcessingAllowed=false;},
    m=>{m.get("E3").item.sourceVersionId="another";},
    m=>{m.get("E5").item.locationValue="19";},
    m=>{m.set("E5",m.get("E2"));},
    m=>{m.get("E2").text="A fabricated period";},
    m=>{const p=m.get("E1");p.item.quotedText=p.text="Long paragraph. ".repeat(15)+p.text;},
  ]) assert.equal(check({sources:[clipped[3]]},mutate).code,"missing_table_context",String(mutate));
});
