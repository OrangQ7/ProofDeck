import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reportedStep, extractAllClaimFields, updateExtractionContext } from "../apps/gateway/src/modules/vc-screening/claim-service.js";
import { extractDealProfile } from "../apps/gateway/src/modules/vc-screening/deal-profile.js";

import { normalizeGeography } from "../apps/gateway/src/modules/vc-screening/rubric-service.js";
import { quotedAmounts, quotedFields } from "../apps/gateway/src/modules/vc-screening/transaction-terms.js";

import { matchesSourceLine } from "../apps/vc-web/src/evidence-search.js";

function table(...lines) {
  let ctx = {};
  return lines.flatMap(line => {
    const facts = extractAllClaimFields(line, ctx);
    ctx = updateExtractionContext(ctx, line);
    return facts.filter(x=>x.metricKey).map(x=>[x.metricKey,x.periodLabel,x.normalizedValueNumeric,x.normalizedUnit]);
  });
}
describe("Industry suggestions", () => {
  const sector = text => extractDealProfile("# Grove\nGrove " + text, "deck.md").sector;
  it("does not infer an audience from English verb prefixes", () => {
    assert.equal(sector("builds software. To continue to serve its users, it is expanding."), null);
    assert.equal(sector("is an AI lab. Our approach is to build a new editor."), null);
    assert.equal(sector("is an AI lab building an automatic toolbox."), null);
  });
  it("retains standalone audience labels next to Chinese characters", () => {
    assert.equal(sector("是一家ToC应用公司。"), "Consumer");
    assert.equal(sector("是一家To B的AI公司。"), "B2B AI");
    assert.equal(sector("provides B2B AI tools."), "B2B AI");
  });
});
const quarter = ["2025 年第三季度报告","项目 本报告期 本报告期比上年同","期增减 年初至报告期末 年初至报告期末比上","年同期增减"];
const apple = ["CONDENSED CONSOLIDATED STATEMENTS OF OPERATIONS (Unaudited)",
  "(In millions of USD, except number of shares, which are reflected in thousands, and per-share amounts)",
  "Three Months Ended Twelve Months Ended", "September 27,", "2025", "September 28,", "2024"];
describe("Financial disclosure import", () => {
  it("only counts organisations with evidence of a customer relationship", () => {
    const customers = text => table(text).filter(row => row[0] === "customer_count").map(row=>row[2]);
    assert.deepEqual(customers("2024 年 9 月该轮融资，美团等 16 家机构入场。"), []);
    assert.deepEqual(customers("Fortune 500 customers nearly doubled year over year."), []);
    assert.deepEqual(customers("公司服务 85 家银行。"), [85]);
    assert.deepEqual(customers("已有 16 家企业客户。"), [16]);
    assert.deepEqual(customers("公司服务超过 85 家银行。"), []);
  });
  it("keeps standalone quarter, cumulative revenue and percent changes separate",()=>{
    assert.deepEqual(table(...quarter,"营业收入（千元） 104,185,734 12.90% 283,071,987 9.28%"),[
      ["revenue","2025-Q3",104185734000,"CNY"],["revenue","2025-YTD09",283071987000,"CNY"]]);
  });
  it("carries a wrapped attribution label onto a profit row",()=>{
    assert.deepEqual(table(...quarter,"归属于上市公司股东的","净利润（千元） 18,548,970 41.21% 49,034,109 36.20%"),[
      ["net_income_parent","2025-Q3",18548970000,"CNY"],["net_income_parent","2025-YTD09",49034109000,"CNY"]]);
  });
  it("preserves an adjusted earnings label split over multiple blocks",()=>{
    assert.deepEqual(table(...quarter,"归属于上市公司股东的","扣除非经常性损益的净","利润（千元）","16,421,757 35.47% 43,619,225 35.56%"),[
      ["net_income_adjusted","2025-Q3",16421757000,"CNY"],["net_income_adjusted","2025-YTD09",43619225000,"CNY"]]);
  });
  it("reads the multiplier from the previous page and skips change percentages",()=>{
    assert.deepEqual(table("2025 年年度报告摘要","单位：千元","5","2025 年 2024 年 本年比上年增减 2023 年","营业收入 456,451,731 407,149,600 12.11% 372,037,280").filter(r=>r[0]==="revenue"),[
      ["revenue","2025",456451731000,"CNY"],["revenue","2024",407149600000,"CNY"],["revenue","2023",372037280000,"CNY"]]);
  });
  it("maps repeated pairs of dates to each of the two period headers",()=>{
    assert.deepEqual(table(...apple,"Total net sales (1) 102,466 94,930 416,161 391,035").filter(r=>r[0]==="revenue"), [
      ["revenue","2025-09-3M",102466000000,"USD"],["revenue","2024-09-3M",94930000000,"USD"],
      ["revenue","2025",416161000000,"USD"],["revenue","2024",391035000000,"USD"]]);
  });
  it("does not turn gross profit dollars into a gross margin rate",()=>{
    assert.equal(table(...apple,"Gross margin 48,341 43,879 195,201 180,683").some(r=>r[0]==="gross_margin"),false);
  });
  it("separates cash flows and income statement profit",()=>{
    assert.equal(table(...apple,"CONDENSED CONSOLIDATED STATEMENTS OF CASH FLOWS","Net income 999 888 777 666").some(r=>r[0]==="net_income"),false);
  });
  it("does not infer company domicile from a reported market",()=>{
    const company=extractDealProfile("Apple Inc.\nCONDENSED CONSOLIDATED STATEMENTS OF OPERATIONS (Unaudited)\nGreater China  17,000  16,000","FY2025.pdf");
    assert.equal(company.name,"Apple Inc.");
    assert.equal(company.geography,null);
  });
  it("does not put exchange-listed companies into the Seed pipeline",()=>{
    const company=extractDealProfile("示例科技股份有限公司 2025 年第三季度报告\n证券代码：300750\n示例科技股份有限公司\n2025 年第三季度报告","test.pdf");
    assert.equal(company.stage,"已上市");
    assert.equal(company.name,"示例科技股份有限公司");
  });
  it("keeps parent-only statement amounts separate from consolidated revenue",()=>{
    assert.deepEqual(table("母公司利润表","单位：元","2025 年 2024 年","营业收入 200.00 180.00").filter(r=>r[1]==="2025"),[["revenue_standalone","2025",200,"CNY"]]);
  });
});


describe("Mandate and transaction checks",()=>{
  it("compares localized geographies but does not infer regional membership",()=>{
    assert.equal(normalizeGeography("中国"),normalizeGeography("China"));
    assert.equal(normalizeGeography("新加坡"),normalizeGeography("Singapore"));
    assert.notEqual(normalizeGeography("Greater China"), normalizeGeography("中国"));
  });
  it("does not count one investor cheque as another round size",()=>{
    const amounts=table("本轮融资金额为人民币 3,000,000 元，全部为新增股权。",
      "模拟认购方案中，单家机构拟投入人民币 1,500,000 元，包含在本轮融资中。");
    assert.deepEqual(amounts.filter(x=>x[0]==="funding_raised").map(x=>x[2]),[3000000]);
  });
  it("keeps the currency of the pre-money ask and of the new round",()=>{
    const terms="投前估值为人民币 12,000,000 元。本轮融资金额为人民币 3,000,000 元。";
    assert.deepEqual(quotedAmounts(terms,quotedFields.askingPreMoney),[{amount:12000000,currency:"CNY",millions:12}]);
    assert.deepEqual(quotedAmounts(terms,quotedFields.roundRaiseAmount),[{amount:3000000,currency:"CNY",millions:3}]);
  });
});

describe("PDF source line matching",()=>{
  it("keeps superscript notes out of exact amount comparisons",()=>{
    const q="Total net sales (1) 102,466 94,930 416,161 391,035";
    assert.ok(matchesSourceLine(q,"Total net sales 102,466 94,930 416,161 391,035"));
    assert.ok(!matchesSourceLine(q,"Total net sales 102,466 94,930 416,166 391,035"));
  });
  it("supports short currency KPI tiles without matching a longer amount",()=>{
    assert.ok(matchesSourceLine("$562","31% $562 74%"));
    assert.ok(!matchesSourceLine("$562","31% $562,300 74%"));
  });
});

it("respects explicitly labeled Seed in a plain-text brief without inferring it from the name",()=>{
  assert.equal(extractDealProfile("公司名称：澄川云服\n融资阶段：Seed","demo.txt").stage,"Seed");
  assert.notEqual(extractDealProfile("Seed Technologies\nCloud services","demo.txt").stage,"Seed");
});

import { arrBasisLabel } from "../apps/vc-web/src/transaction-display.js";
it("does not present the lower disputed value even if its FX is missing",()=>{
  const disputed = { originalAmount:900000,originalCurrency:"CNY",citation:"conflicting-file" };
  for(const label of [
    arrBasisLabel({...disputed,kind:"unverified_conflict"},true),
    arrBasisLabel({...disputed,kind:"fx_missing",settled:"unverified_conflict"},true)
  ]) {
    assert.match(label,/差异/);
    assert.doesNotMatch(label,/900|90 万|conflicting-file/);
  }
});

describe("Source attribution and financing history", () => {
  it("follows the round on the cover and ignores newer links and prior rounds", () => {
    const round = extractDealProfile("# Meridian Series B Deck\nThis post is from our Series B round. Read our latest Series D here!\nWe raised $35M, bringing total funding to $42M.", "deck.md");
    assert.equal(round.name, "Meridian");
    assert.equal(round.stage, "Series B");
    assert.deepEqual(round.roundSize, { amount: 35000000, currency: "USD" });
    const history = extractDealProfile("# Lantern\nSeries D Feb 2024 $20M $2.2B\nSeries F Jun 10, 2025 $75M $7B", "history.md");
    assert.equal(history.stage, "Series F");
    assert.equal(history.roundSize.amount, 75000000);
    assert.deepEqual(table("Series F Jun 10, 2025 $75M $7B")[0], ["funding_raised","2025-06",75000000,"USD"]);
    assert.deepEqual(table("Since early 2024 the company has raised $610M.", "Total funding $78M", "We raised $50M over 8 rounds.", "IPO 科创板 计划募资约 42 亿元"), []);
  });
  it("does not treat an employee tender as a primary financing", () => {
    const profile = extractDealProfile("# Sharing Lantern’s growth\nWe completed a $40 million tender offer. Our Series C took place last year.", "notes.md");
    assert.equal(profile.name, "Lantern");
    assert.equal(profile.stage, null);
    assert.equal(profile.roundSize, null);
  });
  it("uses the issuer's own name and website, not references to exchanges and customers", () => {
    const profile = extractDealProfile("公司全称：示例有限公司。公司简介\n交易所网址 www.example.org\n公司网址 https://issuer.example/\nA client based in California launched a new service.", "report.txt");
    assert.equal(profile.name, "示例有限公司");
    const diversified = extractDealProfile("明光股份有限公司\n证券代码：600000\n明光是一家覆盖智能家居、工业技术、机器人、医疗健康和物流的集团。","report.pdf");
    assert.equal(diversified.sector, null);
    assert.equal(profile.website, "https://issuer.example/");
    assert.equal(profile.geography, null);
    assert.equal(extractDealProfile("# Demo\nHeadquartered in Palo Alto, California", "test.md").geography, "United States");
  });
  it("excludes customer milestones and bounds from exact run rates", () => {
    assert.deepEqual(table("The number of companies reaching $10 million ARR doubled.", "We passed $90 million in annual recurring revenue.", "Our product grew to over $40 million in ARR.", "Annualized revenue has passed $20 million."), []);
    assert.equal(table("ARR $40 million December 2025")[0][2], 40000000);
  });
  it("distinguishes transactions, subsidiaries and adjusted income from consolidated financials", () => {
    assert.deepEqual(table("Total transaction revenue was $1.0 billion.", "The acquisition contributed $52 million of revenue.", "Adjusted Net Income was $421 million.", "Stablecoin revenue was $245 million."), []);
    const facts = table("Condensed Consolidated Statements of Operations","(In thousands of USD, except per share data)",
      "Three Months Ended September 30, Nine Months Ended September 30,", "2025 2024 2025 2024",
      "Total revenue ............................................. 1,850 1,250 5,400 4,200");
    assert.deepEqual(facts.map(f => f.slice(1,3)), [["2025-09-3M",1850000],["2024-09-3M",1250000],["2025-09-9M",5400000],["2024-09-9M",4200000]]);
  });
  it("distinguishes customer and employee counts from labels, investors and participation limits", () => {
    assert.deepEqual(table("Q3, and Example customers accounted for the increase.", "18 people investing", "Our HQ passing 100 employees", "本次员工持股计划涉及不超过 2.5 万名员工"), []);
    assert.deepEqual(table("224 total employees in May 2026")[0], ["headcount","2026-05",224,"count"]);
  });
  it("uses row-level precision and never assumes a unitless growth table is yuan", () => {
    assert.equal(reportedStep("归母净利润（亿元） -0.11 0.95 2.78", 95000000), 1000000);
    assert.equal(reportedStep("净利润为 9547.47 万元", 95474700), 100);
    assert.deepEqual(table("单位：万元","项目 2025 年 2024 年 本年比上年增减","扣除非经常性损益后净利润 2,944,570.00 3,698,289.00 -20.38%"), []);
  });
});

describe("Comparative statements and financing announcements", () => {
  it("keeps the December end month on a single pair of quarter columns", () => {
    const facts = table("CONDENSED CONSOLIDATED STATEMENTS OF OPERATIONS (Unaudited)",
      "(In millions of USD, except share data)", "Three Months Ended", "December 28,", "2024", "December 30,", "2023",
      "Total net sales (1) 120 115", "Net income ! 31 ! 28",
      "CONDENSED CONSOLIDATED STATEMENTS OF CASH FLOWS", "Three Months Ended", "Net income 31 28");
    assert.deepEqual(facts, [
      ["revenue","2024-12-3M",120000000,"USD"],["revenue","2023-12-3M",115000000,"USD"],
      ["net_income","2024-12-3M",31000000,"USD"],["net_income","2023-12-3M",28000000,"USD"],
    ]);
  });

  it("matches the issuer, round and amount without mixing translated amounts", () => {
    const p = extractDealProfile("# Canyon has raised a new round of funding\nCanyon has raised a $240 million (€200 million) funding round at a $4B valuation.", "brief.md");
    assert.equal(p.name,"Canyon");
    assert.deepEqual(p.roundSize,{currency:"USD",amount:240000000});
    const europe = extractDealProfile("# North AI raises 1.2B€ for research\nWe announce a Series C funding round of 1.2B€ at a 4B€ post-money valuation.", "annual.md");
    assert.equal(europe.name,"North AI");
    assert.deepEqual(europe.roundSize,{currency:"EUR",amount:1200000000});
    assert.equal(europe.stage,"Series C");
    assert.equal(extractDealProfile("# New funding to grow | Grove\nWe raised $30 million.", "Grove.md").name,"Grove");
  });

  it("recognizes later rounds, excludes preferred stock and keeps partial closings separate", () => {
    for (const letter of ["G","H","I","J","K"]) {
      const p = extractDealProfile("# Grove raises $30M Series "+letter+" at $280M valuation\nWe raised $30 million in Series "+letter+" funding.", "brief.md");
      assert.equal(p.stage,"Series "+letter);
      assert.equal(p.name,"Grove");
      assert.equal(p.roundSize.amount,30000000);
    }
    assert.equal(extractDealProfile("Grove\nSeries I preferred stock", "brief.md").stage, null);
    const planned = table("The company is raising $40 million and has completed $28 million to date.");
    assert.deepEqual(planned, [["funding_raised","unspecified",40000000,"USD"]]);
    assert.deepEqual(table("Since early 2024 the company has raised $91 million."), []);
    // Only the raise is bounded. Keep the independently quoted valuation.
    assert.deepEqual(table("We signed a Series I fundraise of more than $6 billion (€5.4 billion) at a $50 billion valuation."),
      [["valuation","unspecified",50000000000,"USD"]]);
  });

  it("keeps run rates and upper or lower bounds out of precise filing metrics", () => {
    assert.deepEqual(table("Run-rate revenue is $10 billion.", "Revenue run-rate reached $9 million.", "Our run rate revenue grew to $8 million in 2025 from $5 million in 2024.", "Over 300,000 business customers", "Net retention rate sustaining >140%.", "Non-GAAP subscription gross margins above 80%", "This financing values the company at >$10 billion.", "投前估值超过 10 亿元人民币。"), []);
    assert.equal(table("Net revenue retention 118%")[0][2],118);
    assert.equal(table("FY2025 total revenue $600 million")[0][2],600000000);
    assert.deepEqual(quotedAmounts("More than $80M pre-money valuation",quotedFields.askingPreMoney),[]);
    assert.deepEqual(quotedAmounts("$80M pre-money valuation",quotedFields.askingPreMoney),[{amount:80000000,currency:"USD",millions:80}]);
  });
});

import { companyKey, importMaterials, incompleteImport, importMessage, validateMaterials } from "../apps/vc-web/src/material-import.js";
import { metricEvidence } from "../apps/vc-web/src/metric-evidence.js";
import { stageLabel } from "../apps/vc-web/src/text.js";

describe("Analyst import workflow", () => {
  it("checks every file before sending a batch", () => {
    const valid = {name: "First.PDF", size: 64};
    assert.equal(validateMaterials([valid], false), null);
    for (const file of [{name:"bad.txt",size:0},{name:"other.zip",size:7},{name:"large.pdf",size:101*1024*1024}])
      assert.ok(validateMaterials([valid,file], true).includes(file.name));
  });

  it("matches names consistently with the gateway and localizes non-template stages", () => {
    assert.equal(companyKey("  Ａcme-Holdings "), companyKey("ACME._ Holdings"));
    assert.notEqual(companyKey("Acme"), companyKey("Acme UK"));
    assert.equal(stageLabel("阶段未确认",false),"Unconfirmed");
    assert.equal(stageLabel("已上市",false),"Listed");
  });

  it("accounts for unreadable, failed, pending, repeated and ready files independently", async () => {
    const log=[];
    const result=await importMaterials({
      uploadMaterial:async (id,f)=>{
        log.push(f.name);
        if(f.name==="offline") throw new Error("connection lost");
        if(f.name==="same") return {processingStatus:"ready",duplicate:true};
        return {processingStatus:f.name};
      },
      analyzeClaims:async()=>log.push("analyze"),
      startScreening:async()=>log.push("screen"),
    },"deal",["offline","failed","processing","same","ready"].map(name=>({name})),true);
    assert.deepEqual(log,["offline","failed","processing","same","ready","analyze"]);
    assert.deepEqual(result,{added:1,duplicates:1,unconfirmed:["offline","processing"],unreadable:["failed"],analysisFailed:false,screeningFailed:false});
    assert.equal(incompleteImport(result),true);
    assert.match(importMessage(result,true),/已读取 1 份/);
    assert.match(importMessage(result,false),/Duplicates skipped: 1/);
  });

  it("does not analyze unreadable originals or screen incomplete results",async()=>{
    let checks=0, screens=0;
    const api={
      uploadMaterial:async()=>({processingStatus:"failed",duplicate:true}),
      analyzeClaims:async()=>{checks++; throw new Error("interrupted");},
      startScreening:async()=>{screens++;},
    };
    const submit=()=>importMaterials(api,"deal",[{name:"deck"}],true);
    assert.deepEqual((await submit()).unreadable,["deck"]);
    assert.equal(checks,0);
    api.uploadMaterial=async()=>({processingStatus:"ready",duplicate:true});
    assert.equal((await submit()).analysisFailed,true);
    assert.equal(checks,1);
    assert.equal(screens,0);
    api.analyzeClaims=async()=>{checks++;};
    assert.equal(incompleteImport(await submit()),false);
    assert.equal(checks,2);
    assert.equal(screens,1);
  });

  it("keeps a rejected screening distinct from a successful import",async()=>{
    const result=await importMaterials({
      uploadMaterial:async()=>({processingStatus:"ready"}),
      analyzeClaims:async()=>{},
      startScreening:async()=>{throw new Error("not available");}
    },"deal",[{name:"deck"}],true);
    assert.equal(result.added,1);
    assert.equal(result.screeningFailed,true);
    assert.equal(result.analysisFailed,false);
  });

  it("prioritizes sourced filing figures and excludes deferred revenue, withdrawn and public leads",()=>{
    const rows=[
      {id:"1",quotedText:"Deferred revenue 5"},
      {id:"2",quotedText:"Net sales 100"},
      {id:"3",quotedText:"Net income 25"},
      {id:"4",quotedText:"Total net sales 200",disabledAt:"2026-01-01"},
      {id:"5",quotedText:"Revenue 100",publicLead:true},
      {id:"6",quotedText:"Turnover 120"},
      {id:"7",quotedText:"递延收入 3"},
    ];
    const data={filingFacts:[{metric:"revenue",evidenceId:"6"},{metric:"revenue",evidenceId:"4"}]};
    assert.deepEqual(metricEvidence(data,rows,"arr").map(r=>r.id),["6","2"]);
    assert.deepEqual(metricEvidence(data,rows,"margin").map(r=>r.id),["3"]);
  });
});

import { roundLabels } from "../apps/vc-web/src/round-labels.js";
it("distinguishes the same issuer's rounds before opening the deal", () => {
  const deals = ["Series E","Series F","Series E"].map((stage,i)=>({companyId:"A",id:String(i),stage}));
  const labels=roundLabels([...deals,{companyId:"B",id:"3",stage:"Seed"}],false);
  assert.notEqual(labels.get("0"),labels.get("2"));
  assert.equal(labels.get("1"),"Series F");
  assert.equal(labels.has("3"),false);
});
