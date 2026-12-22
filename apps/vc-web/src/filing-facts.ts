import type { CompanyWorkspace } from "./api";
import { formatNativeMoney } from "./text";

export function filingRows(data: CompanyWorkspace, zh: boolean) {
  const labels: Record<string,string> = zh
    ? { revenue:"营业收入", net_income_parent:"归母净利润", net_income:"合并净利润", net_income_adjusted:"扣非净利润", gross_margin:"毛利率" }
    : { revenue:"Revenue", net_income_parent:"Net income attributable to parent", net_income:"Net income", net_income_adjusted:"Adjusted net income", gross_margin:"Gross margin" };
  return (data.filingFacts ?? []).flatMap(f=>{
    const e = data.evidence.find(e=>e.id===f.evidenceId && !e.disabledAt && !e.publicLead);
    if (!e || !labels[f.metric]) return [];
    const p = f.period;
    const ytd = /^(\d{4})-YTD0?(\d+)$/.exec(p);
    const span = /^(\d{4})-(\d{2})-(3|6|9|12)M$/.exec(p);
    const period = ytd ? (zh ? ytd[1]+" 年 1–"+ytd[2]+" 月" : ytd[1]+" YTD "+ytd[2]+"M")
      : span ? (zh ? "截至 "+span[1]+" 年 "+Number(span[2])+" 月的 "+span[3]+" 个月" : span[3]+"M to "+span[1]+"-"+span[2])
      : p.length===4 ? (zh ? p+" 财年" : "FY "+p) : p.replace("-Q"," Q");
    const value = f.unit === "percent" ? f.amount+"%" : formatNativeMoney(f.amount,f.unit,zh);
    const source = e.materialTitle + " · " + (e.locationType==="page" ? "p." : "") + e.locationValue;
    const title = f.metric === "net_income" && e.locationType === "paragraph" && !/合并|consolidated/i.test(e.quotedText)
      ? (zh ? "净利润（未注明归属）" : "Net income (attribution unspecified)") : labels[f.metric];
    return [{metric:f.metric,label:title+" · "+period,value,source,evidenceId:e.id,
      exact:f.amount.toLocaleString("en-US",{maximumFractionDigits:6})+" "+(f.unit==="percent"?"%":f.unit)}];
  });
}

export function filingSummary(data: CompanyWorkspace, zh: boolean) {
  return filingRows(data,zh).map(r=>r.label+"  "+r.exact+" · "+r.source);
}
