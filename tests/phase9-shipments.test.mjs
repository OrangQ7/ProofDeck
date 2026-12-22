import {test} from "node:test";
import assert from "node:assert/strict";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {validateRows} from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import {shipmentContext,shipmentIssue} from "../apps/gateway/src/modules/vc-screening/analyst-shipments.ts";

function rows(texts) {
  return passages(texts.map((quotedText,blockIndex)=>({
    id:"row-"+blockIndex,materialId:"device-report",sourceVersionId:"v3",materialTitle:"Device Report.pdf",
    blockIndex,locationType:"page",locationValue:"7",evidenceType:"founder_claim",
    aiProcessingAllowed:true,storageAllowed:true,quotedText,
  })));
}
function validate(pool,chosen,analysis,verify="Check the shipment register.",quote){
  const sent=new Map(chosen.map(p=>[p.ref,p]));
  const sources=chosen.map((p,i)=>({ref:p.ref,quote:i===0&&quote?quote:p.text}));
  return validateRows([{kind:"answer",analysis,verify,sources}],{mode:"ask",sent,pool})[0].code;
}
function columns(){
  return rows(["Three months Nine months","ended ended","September September","30, 2024 30, 2024",
    "Industrial sensor shipments 10,000 30,000","Total sensor shipments 21,370 68,912"]);
}

test("The printed shipment column applies even when the model quotes only a row or only a value",()=>{
  const pool=columns(),row=pool.at(-1);
  for(const [analysis,expected] of [
    ["Third quarter sensor shipments were 21,370 units.",undefined],
    ["前三季度传感器出货量为68,912件。",undefined],
    ["前三季度传感器出货量为21,370件。","period_mismatch"],
    ["第三季度传感器出货量为68,912件。","period_mismatch"],
    ["第三季传感器出货量为68,912件。","period_mismatch"],
    ["前三季传感器出货量为21,370件。","period_mismatch"],
    ["第二季度传感器出货量为21,370件。","period_mismatch"],
    ["Sensor shipments were 68,912 in the third quarter.","period_mismatch"],
    ["Sensor shipments for the nine months were 68,912 units.",undefined],
  ])assert.equal(validate(pool,[row],analysis),expected,analysis);
  assert.equal(validate(pool,[row],"Review shipments.","Were third quarter shipments 68,912?","68,912"),"period_mismatch");
  assert.equal(validate(pool,[row],"2024年第三季度出货量为21,370件。"),"unsupported_number");
  assert.equal(validate(pool,[row],"Third quarter shipments were 21,370.","Verify the count.","68,912"),"unsupported_number");
});

test("Shipment scope follows the headings, including a different order and language",()=>{
  const pool=rows(["前九个月 当季三个月","设备出货量 52,333 18,500"]);
  assert.equal(validate(pool,[pool[1]],"第三季度设备出货量为18,500件。"),undefined);
  assert.equal(validate(pool,[pool[1]],"第三季度设备出货量为52,333件。"),"period_mismatch");
  const english=columns();
  const quote=english.at(-1);
  const ctx=shipmentContext(english,new Map([[quote.ref,quote]]));
  const check=text=>shipmentIssue(text,[{passage:quote,quote:quote.text}],ctx);
  assert.equal(check("Shipments in the nine months ended September 30, 2024 were 68,912."),null);
  assert.equal(check("Shipments in the nine months ended September 30, 2024 were 21,370."),"period_mismatch");
  assert.equal(check("截至2024年9月30日止第三季度出货量21,370件。"),null);
  assert.equal(check("Q3 2023 shipments were 21,370 units."),"period_mismatch");
});

test("The following line resolves prior-year and sequential shipment comparators",()=>{
  for(const [continuation,good] of [
    ["corresponding period of 2023.","Q3 2023 shipments were 12,310 units."],
    ["second quarter of 2024.","Second quarter shipments were 12,310 units."],
  ]){
    const pool=rows(["Q3 2024 sensor shipments were 21,370 units, an increase of 73.6% from 12,310 units in the",continuation]);
    const compare=[pool[0],pool[1]];
    assert.equal(validate(pool,[pool[0]],"Q3 2024 shipments were 21,370 units."),undefined);
    assert.equal(validate(pool,compare,good),undefined);
    assert.equal(validate(pool,[pool[0]],"Q3 2024 shipments were 12,310 units."),"period_mismatch");
    assert.equal(validate(pool,[pool[0]],"2024年第三季度，出货量为12,310台。"),"period_mismatch");
    assert.equal(validate(pool,[pool[0]],"本季度设备出货量为12,310件。"),"period_mismatch");
    assert.equal(validate(pool,[pool[0]],"Review shipments.","Were 12,310 units shipped in Q3 2024?"),"period_mismatch");
    assert.equal(validate(pool,[pool[0]],"Q3 2024 shipments were 21,370 units, up from 12,310 units."),undefined);
  }
});

test("A heading is a constraint, never a new citation or an authority across files, pages, or revisions",()=>{
  for(const changes of [{sourceVersionId:"v2"},{materialId:"other"},{disabledAt:"2024-12-01"},{aiProcessingAllowed:false},
    {storageAllowed:false},{locationValue:"6"},{publicLead:true}]){
    const pool=columns(),p=pool.at(-1);
    Object.assign(pool[0].item,changes);
    const sent=new Map([[p.ref,p]]);
    const ctx=shipmentContext(pool,sent);
    assert.equal(sent.size,1);
    assert.equal(ctx.has(pool[0].ref),false);
    assert.equal(validate(pool,[p],"Third quarter shipments were 68,912."),"financial_scope_unverified");
    assert.equal(validate(pool,[p],"Compare the shipment totals."),undefined);
  }
});
