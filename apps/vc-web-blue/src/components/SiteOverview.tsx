import { useEffect, useState } from "react";
import { vcApi } from "../api";
import { ProofBands } from "./ProofFigure";
import { sample } from "../sample";

export function SiteOverview({id,zh,open}:{id:string;zh:boolean;open:()=>void}) {
  const [pair,setPair] = useState<[number,number] | null>(null);
  useEffect(()=>{
    let alive = true;
    void vcApi.companyWorkspace(id).then(ws=>{
      const conflict = ws.conflicts.find(c=>c.metricKey==="arr");
      const value = (suffix:string) => conflict?.members.find(m=>m.evidence.some(e=>e.materialTitle.endsWith(suffix)))?.normalizedValueNumeric;
      const deck = value("-Seed.pdf"), matched = value("-Finance.pdf");
      if (alive && deck && matched && deck > matched) setPair([deck,matched]);
    });
    return ()=>{alive=false;};
  },[id]);
  if (!pair) return null;
  const [deck, matched] = pair;
  const money = (n:number) => new Intl.NumberFormat(zh?"zh-CN":"en-GB",{
    style:"currency",currency:sample === "uk" ? "GBP" : "USD",maximumFractionDigits:1,notation:"compact"
  }).format(n);
  const pdf = "/cases/" + (sample === "uk" ? "Brackenfield" : "Chengchuan");
  return <section className="site-case">
    <div>
      <div className="site-dateline">
        <span>{zh?"案例核查  /  2026 年 11 月":"CASE REVIEW  /  NOV 2026"}</span>
        <a href={(sample==="uk"?"/cn?sample=cn":"/en?sample=uk")+"&lang="+(zh?"zh":"en")} target="_blank" rel="noopener noreferrer">
          {sample==="uk" ? (zh?"打开中国案例":"View China case") : (zh?"打开英国案例":"View UK case")} ↗
        </a>
      </div>
      <h2>{zh?"同一个月，为什么有两个 ARR？":"Why are there two ARR figures for November?"}</h2>
      <p>{zh?"商业计划书把当月订阅收入年化，财务说明只统计了能对应到已签合同的订阅。哪些客户还需要补证？":"The deck annualises monthly subscriptions. Finance counts only those matched to signed contracts. Which accounts need follow-up?"}</p>
    </div>
    <div className="site-bridge">
      <a href={pdf+"-Seed.pdf#page=2"} target="_blank" rel="noopener noreferrer">
        {zh?"商业计划书 ↗":"Deck ARR ↗"}<b>{money(deck)}</b>
      </a>
      <ProofBands ratio={matched/deck}/>
      <a href={pdf+"-Finance.pdf#page=1"} target="_blank" rel="noopener noreferrer">
        {zh?"财务说明 ↗":"Finance ARR ↗"}<b>{money(matched)}</b>
      </a>
      <button type="button" onClick={open}>{zh?"待核对差额 →":"Review gap →"}<b>{money(deck-matched)}</b></button>
    </div>
  </section>;
}
