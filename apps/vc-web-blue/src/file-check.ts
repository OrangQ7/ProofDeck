import { extractAllClaimFields, METRIC_LABEL_ZH, updateExtractionContext, reportedStep,
  type ExtractionContext } from "../../gateway/src/modules/vc-screening/claim-fields";

export type Passage = { location: string; text: string };
export type DocumentText = { name: string; rows: Passage[]; size:number };
export type Figure = Passage & { filename:string; value:number; step:number };
export type Check = { key:string; metric:string; label:string; period:string; unit:string; figures:Figure[]; gap:boolean };

export function compareFiles(files:DocumentText[], zh:boolean): Check[] {
  const groups = new Map<string, Check>();
  for (const file of files) {
    let context: ExtractionContext = {};
    for (const row of file.rows) {
      if (row.text.length > 4096) throw Error(zh ? "请将超长段落拆分至每行 4096 个字符以内。" : "Split long paragraphs into lines of up to 4,096 characters.");
      const fields = extractAllClaimFields(row.text, context);
      context = updateExtractionContext(context, row.text);
      for (const f of fields) {
        const value = f.normalizedValueNumeric;
        if (!f.metricKey || value == null || !Number.isFinite(value)) continue;
        const metric = f.metricKey, period = f.periodLabel, unit = f.normalizedUnit ?? "";
        const key = JSON.stringify([metric,period,unit]);
        let g = groups.get(key);
        if (!g) {
          const label = (zh ? METRIC_LABEL_ZH[metric] : null) ??
            (/^(arr|mrr|nrr)$/i.test(metric) ? metric.toUpperCase() : metric.replaceAll("_"," ").replace(/^./,s=>s.toUpperCase()));
          g = {key, metric, label, period, unit, figures:[], gap:false};
          groups.set(key, g);
        }
        const step = reportedStep(row.text, value);
        // Compare different documents only, with a known period and unit. Allow for rounding.
        if (!g.gap && period && !/unspecified|unknown/i.test(period) && unit && !/unspecified|unknown/i.test(unit)) {
          g.gap = g.figures.some(prev => prev.filename !== file.name && prev.value !== value &&
            Math.abs(prev.value - value) > (step + prev.step) / 2 + 1e-7);
        }
        g.figures.push({...row, filename:file.name, value, step});
      }
    }
  }
  return [...groups.values()].sort((a,b)=>Number(b.gap)-Number(a.gap));
}

export function describe(g:Check, zh:boolean) {
  const unit = g.unit === "percent" ? "%" : g.unit === "count" ? (zh?"数量":"count") :
    g.unit.replace("currency_unspecified", zh?"币种待核实":"currency unknown");
  return [g.label, g.period === "unspecified" ? (zh?"期间待核实":"period unknown"):g.period, unit].filter(Boolean).join(" · ");
}
export function display(n:number) { return n.toLocaleString("en-US",{maximumFractionDigits:6}); }

export function question(g:Check, zh:boolean) {
  const label = describe(g,zh);
  return zh ? "请提供 " + label + " 的计算明细，说明各份材料的统计范围和截止日。" :
    "Please reconcile " + label + " across the documents, including the calculation, scope and cut-off date.";
}

export function memo(files:DocumentText[], checks:Check[], questions:Record<string,string>, note:string, zh:boolean) {
  const gaps = checks.filter(g=>g.gap);
  const lines = ["# ProofDeck · " + (zh ? "投委会核对简报":"IC review memo"), "",
    zh ? "按文件中的可读文本自动核对，差异和范围仍需人工确认。" :
      "Rule-based checks of readable text. Verify differences and scope against the original documents.", "",
    ...(files.map(f=>"- "+f.name)), "",
    zh ? "## 待核对差异与补件" : "## Differences and follow-up requests", ""];
  if (!gaps.length) lines.push(zh ? "未识别到可比差异，仍需人工核对。" : "No comparable differences flagged. Manual review is still needed.");
  for (const g of gaps) lines.push("### " + describe(g,zh), questions[g.key] ?? question(g,zh), "");
  lines.push(zh ? "## 核查意见" : "## Review notes", note || "—", "", zh ? "## 数字与原文" : "## Figures and sources");
  for (const g of checks) {
    lines.push("", "### " + describe(g,zh));
    for (const row of g.figures) lines.push("- " + display(row.value) + " · " + row.filename + " · " + row.location + "\n  " + row.text);
  }
  return lines.join("\n");
}
