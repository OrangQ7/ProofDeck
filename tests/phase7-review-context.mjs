// Synthetic drafts and a deliberately negative reviewer over freshly imported,
// hash-checked PDFs. Check the reviewer's inputs, never score these as answers.
import assert from "node:assert/strict";
import { reviewProject } from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";

async function rejectedDraft(pool,mode,draft) {
  const sent=[];
  const result=await reviewProject(pool,[],{mode,locale:"zh",question:""},
    {provider:"openai",apiKey:"mock-only",independentReview:true},async(_,json)=>{
      const input=JSON.parse(json);
      sent.push(input);
      return JSON.stringify(input.findings ? {complete:false,checks:input.findings.map(({index})=>
        ({index,verdict:"missing_context"}))} : {findings:draft});
    });
  assert.equal(result.receipts.length,0);
  assert.deepEqual(result.findings,[]);
  return {result,sent};
}
function inspect({result,sent}){
  assert.equal(sent.length,2);
  assert.equal(result.reason,"review_failed",JSON.stringify(result.issues));
  const {findings,excerpts,financialEvidence}=sent[1], finding=findings[0];
  const refs=new Map(excerpts.map(e=>[e.ref,e]));
  for(const {ref,location,title,quote} of finding.sources){
    const e=refs.get(ref);
    assert.ok(e.text.includes(quote));
    assert.equal(e.location,location);
    assert.equal(e.file,title);
  }
  return {sources:finding.sources,linked:finding.linkedTotals.map(ref=>{
    const match=financialEvidence.equations.filter(eq=>eq.totalRefs.at(-1)===ref);
    assert.equal(match.length,1);
    const eq=match[0];
    assert.ok(eq.totalRefs.every(r=>eq.refs.includes(r)));
    assert.ok(eq.inputs.flat().every(r=>eq.refs.includes(r)));
    assert.ok(eq.refs.every(r=>refs.get(r).file===refs.get(ref).file));
    return {...eq,rows:eq.inputs.map(ids=>ids.map(r=>refs.get(r).text).join(" "))};
  })};
}
const whole=(pool,re)=>{
  const found=pool.filter(p=>re.test(p.text));
  assert.equal(found.length,1,String(re));
  return {ref:found[0].ref,whole:true};
};

export async function gitlabContext(pool){
  const sources=[/financing activities \(95,511\)/,/financing activities \(134,629\)/,
    /at end of period \$ 226,491/,/at end of period \$ 251,034/].map(re=>whole(pool,re));
  const comparison=unit=>[{kind:"consistent",analysis:
    "第二财季期末现金及现金等价物为 $ 226,491"+unit+"，第三财季期末现金及现金等价物为 $ 251,034"+unit+"。两季融资活动均为净流出。",
    verify:"核对回购款与各期现金流量表。",sources}];
  for(const unit of [""," 百万"]){
    const {result,sent}=await rejectedDraft(pool,"crosscheck",comparison(unit));
    assert.ok(result.issues.some(i=>i.code==="amount_mismatch"));
    assert.match(sent[1].retry.replace[0].hint,/scale/);
    assert.ok(!sent[1].findings);
  }
  const {sources:quotes,linked}=inspect(await rejectedDraft(pool,"crosscheck",comparison(" 千")));
  assert.equal(linked.length,4);
  assert.equal(quotes.filter(s=>s.quote.includes("Three Months Ended")).length,2);
  assert.equal(quotes.filter(s=>s.quote.includes("in thousands")).length,2);
  const first=kind=>linked.filter(t=>t.kind===kind).sort((a,b)=>a.scope[0][0].localeCompare(b.scope[0][0]));
  const [q2,q3]=first("financing"),[july,oct]=first("endingCash");
  assert.deepEqual([q2,july,q3,oct].map(e=>e.scope[0][0]),[
    "2026-05-01/2026-07-31","2026-05-01/2026-07-31","2026-08-01/2026-10-31","2026-08-01/2026-10-31"]);
  assert.ok(linked.every(e=>e.scope[0][2]===1000));
  assert.deepEqual([q2,q3,july,oct].map(t=>t.sumInPrintedUnits[0]),
    [2988+6886-104637-748,10927-144255-1301,226491,226491+63509+96106-134629-443]);
  assert.match(q2.rows.join(" "),/repurchased \(104,637\)/);
  assert.match(q3.rows.join(" "),/repurchased \(144,255\)/);
  assert.match(oct.rows[0],/beginning of period 226,491/);
}

export async function crowdstrikeContext(pool){
  // The same values occur in another table on page 22.
  const operating=pool.filter(p=>p.item.locationValue==="21");
  const header=operating.find(p=>/Three Months Ended.*Nine Months Ended/.test(p.text));
  const draft=[{kind:"objection",analysis:"若订阅扩张仍需承担高额股权薪酬，调整后利润可能高估可持续回报。",
    verify:"核对薪酬费用明细与经营利润调节表。",sources:[
      {ref:header.ref,quote:"Nine Months Ended October 31,"},whole(operating,/payroll taxes 371,783/),
      whole(operating,/matters, net 11,272/),whole(operating,/income from operations \$ 405,483/)]},
    {kind:"rebuttal",analysis:"若下一可比季度订阅回款改善，扣除薪酬成本后仍能提升每股现金流，会削弱反对理由。",
      verify:"核对下一季度订阅回款台账和薪酬费用明细。",sources:[whole(operating,/payroll taxes 371,783/)]}];
  const {linked,sources}=inspect(await rejectedDraft(pool,"challenge",draft));
  assert.deepEqual(linked.map(e=>e.kind),["operating"]);
  const [op]=linked;
  assert.equal(op.scope[0][0],"2026-08-01/2026-10-31");
  assert.match(op.rows[0],/\(756\).*\(62,222\)/);
  assert.match(op.rows[1],/Stock-based compensation expense and related employer payroll taxes 371,783 286,082/);
  assert.match(op.rows[5],/Costs associated with the July 19 Incident and related matters, net 11,272 26,173/);
  assert.deepEqual(sources.filter(s=>s.ref===header.ref).map(s=>s.quote),[header.text]);
  assert.ok(sources.some(s=>s.location==="20"&&s.quote.includes("in thousands")));
  for(const ix of [1,5])assert.ok(op.inputs[ix].every(ref=>sources.some(s=>s.ref===ref&&s.location==="21")));
}
