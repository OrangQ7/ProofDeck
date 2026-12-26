import {computeRankingScore, type DashboardDeal} from "./api";

export type PipelineGroup = "priority" | "watch" | "reject" | "unscreened";
export type DealScope = "all" | "owned" | "sample";
export type SortField = "rank" | "raw" | "coverage" | "risks";

export function isSample(d: DashboardDeal) {
  return d.sample === true || d.companyName.includes("核验样本") || Boolean(d.model?.includes("回测导入"));
}
export function isLocalResult(d: DashboardDeal) {
  return Boolean(d.model?.startsWith("local-")) && d.suggestedResult !== "check_only";
}

// Local criteria measure evidence strength. They cannot be compared to investment scores.
export function investmentView<T extends DashboardDeal>(d:T):T {
  if (!isLocalResult(d)) return d;
  return {...d, screeningScore:null, suggestedResult:d.fundFit === "fail" ? "reject" : null,
    spikes:[], dealBreakers:[], isOutlierSpike:false};
}

export function groupOf(d: DashboardDeal): PipelineGroup {
  if (d.suggestedResult === "proceed" || d.suggestedResult === "watch_requires_review") return "priority";
  if (d.suggestedResult === "watch" || d.suggestedResult === "reject") return d.suggestedResult;
  return "unscreened";
}

export function pipelineCounts(deals:DashboardDeal[]) {
  const counts={all:deals.length,priority:0,watch:0,reject:0,unscreened:0,openConflicts:0};
  let covered=0,sum=0;
  for (const deal of deals) {
    counts[groupOf(deal)]++;
    counts.openConflicts+=deal.openConflicts;
    if (deal.evidenceCoverage!=null) { covered++;sum+=deal.evidenceCoverage; }
  }
  return {...counts,avgCoverage:covered?Math.round(sum/covered):null};
}

export function compareDeals(a:DashboardDeal,b:DashboardDeal,field:SortField,ascending:boolean) {
  function value(d:DashboardDeal) {
    if (field==="risks") return d.redFlags.length+d.openConflicts;
    if (field==="coverage") return d.evidenceCoverage;
    if (field==="raw") return d.screeningScore;
    return d.screeningScore==null ? null : computeRankingScore(d);
  }
  const left=value(a),right=value(b);
  if (left==null || right==null) return Number(left==null)-Number(right==null);
  return (ascending?1:-1)*(left-right);
}
