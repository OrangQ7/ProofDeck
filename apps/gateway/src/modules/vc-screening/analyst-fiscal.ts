import type { Passage } from "./analyst-tools.js";
import type { FinancialRow } from "./financial-tables.js";

// A quarter ending in October may be fiscal Q3 of the following year.
// Require an explicit quarter, fiscal year and end date in the same statement.
const declared = /\b(first|second|third|fourth) quarter (?:of )?fiscal (?:year )?((?:19|20)\d\d),? (?:which )?ended ([A-Za-z]+) (\d{1,2}),? ((?:19|20)\d\d)\b/i;
const months = "january february march april may june july august september october november december".split(" ");
type Anchor = {ref:string; calendar:number; fiscal:number; quarter:number; month:number};
const identity = (p:Passage) => JSON.stringify([p.item.materialId,p.item.sourceVersionId]);

export function bindFiscalPeriods(pool:Passage[], facts:FinancialRow[]) {
  if (!facts.length) return;
  const sources = new Map<string, Anchor[]>(), byRef = new Map<string,Passage>();
  for (const p of pool) {
    const e = p.item;
    if (!e.aiProcessingAllowed || e.storageAllowed===false || e.disabledAt || e.publicLead ||
        e.evidenceType==="analyst_note" || e.locatorMetadata?.aiTranscribed ||
        !e.sourceVersionId || !e.materialId || e.locationType!=="page") continue;
    byRef.set(p.ref,p);
    if (p.text.length>160) continue;
    const m = declared.exec(p.text);
    if (!m) continue;
    const month = months.indexOf(m[3]!.toLowerCase())+1;
    const calendar = Number(m[5]), fiscal = Number(m[2]);
    if (!month || Math.abs(calendar-fiscal)>1 || Number(m[4])!==new Date(Date.UTC(calendar,month,0)).getUTCDate()) continue;
    const quarter = ["first","second","third","fourth"].indexOf(m[1]!.toLowerCase())+1;
    const key = identity(p);
    const anchors = sources.get(key) ?? [];
    anchors.push({ref:p.ref,calendar,fiscal,quarter,month});
    sources.set(key,anchors);
  }
  if (!sources.size) return;
  for (const row of facts) {
    const p = byRef.get(row.refs.at(-1)!);
    if (!p) continue;
    const anchors = sources.get(identity(p));
    if (!anchors) continue;
    for (const col of row.columns) {
      const [start,end] = col.period.split("/");
      if (!start || !end) continue;
      const year = Number(end.slice(0,4)), month = Number(end.slice(5,7));
      if (new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)!==end ||
          new Date(Date.UTC(year,month-3,1)).toISOString().slice(0,10)!==start) continue;
      // Only a prior-year comparator printed next to the declared period
      // can inherit its fiscal offset. Never propagate into a different file.
      const matches = anchors.filter(a=>a.month===month && (a.calendar===year ||
        (a.calendar===year+1 && row.columns.some(c=>c.period.endsWith("/"+new Date(Date.UTC(a.calendar,month,0)).toISOString().slice(0,10))))));
      if (!matches.length || new Set(matches.map(a=>[a.fiscal-a.calendar,a.quarter].join("/"))).size!==1) continue;
      const a = matches.find(m=>m.calendar===year) ?? matches[0]!;
      col.fiscalYear = String(year + a.fiscal - a.calendar);
      col.fiscalQuarter = a.quarter;
      if (!row.headingRefs.includes(a.ref)) row.headingRefs = [...row.headingRefs,a.ref];
    }
  }
}
