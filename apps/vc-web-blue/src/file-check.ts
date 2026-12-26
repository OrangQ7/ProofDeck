import { extractAllClaimFields, isPeriodColumn, METRIC_LABEL_ZH, updateExtractionContext, reportedStep,
  type ExtractionContext } from "../../gateway/src/modules/vc-screening/claim-fields";

export type Passage = { location: string; text: string; cells?:string[]; sheet?:string };
export type DocumentText = { name: string; rows: Passage[]; size:number; digest?:string };
export type Figure = Passage & { filename:string; value:number; step:number; header?:string };
export type Check = { key:string; metric:string; label:string; period:string; unit:string; figures:Figure[]; gap:boolean };

function metricLabel(metric:string, zh:boolean) {
  return (zh ? METRIC_LABEL_ZH[metric] : null) ??
    (/^(arr|mrr|nrr)$/i.test(metric) ? metric.toUpperCase() : metric.replaceAll("_"," ").replace(/^./,s=>s.toUpperCase()));
}

function tableHeader(cells:string[]) {
  const metric = cells.findIndex(v=>/^(?:metric|item|指标|项目|科目)$/i.test(v));
  const periods = cells.flatMap((v,i)=>isPeriodColumn(v) ? [i] : []);
  if (metric < 0 && !(cells[0] === "" && periods.length)) return;
  const period = cells.findIndex(v=>/^(?:period|year|期间|年份|年度)$/i.test(v));
  const value = cells.findIndex(v=>/^(?:value|amount|数值|金额|实际数|实际值)$/i.test(v));
  const unit = cells.findIndex(v=>/^(?:units?|currency|单位|币种)$/i.test(v));
  if (!periods.length && (period < 0 || value < 0)) return;
  return {metric:Math.max(metric,0), periods, period, value, unit, cells};
}

// Use the same labelled-column parser as the desktop workbook reader. Keep
// notes out of the numeric scan, and leave blank cells in their own period.
function tableText(h:NonNullable<ReturnType<typeof tableHeader>>, cells:string[]) {
  const label = cells[h.metric] ?? "";
  const [,metric,inlineUnit] = /^(.+?)\s*[（(]([^()（）]{1,20})[)）]$/.exec(label) ?? ["",label];
  const unit = cells[h.unit] || inlineUnit || "";
  const periods = h.periods.length ? h.periods.map(i=>h.cells[i]) : [cells[h.period] || ""];
  const values = h.periods.length ? h.periods.map(i=>cells[i] || "") : [cells[h.value] || ""];
  if (!metric || periods.some(p=>!isPeriodColumn(p)) || new Set(periods).size !== periods.length ||
      [metric, unit, ...values].some(v=>/[|\r\n]/.test(v))) return "";
  return ["Metric: " + metric, ...periods.map((p,i)=>p + ": " + values[i]), "Unit: " + unit].join(" | ");
}

export function compareFiles(files:DocumentText[], zh:boolean): Check[] {
  const groups = new Map<string, Check>();
  for (const file of files) {
    let context: ExtractionContext = {};
    let sheet: string | undefined;
    let header: ReturnType<typeof tableHeader>;
    let headerText = "";
    for (const row of file.rows) {
      if (row.text.length > 4096) throw Error(file.name + " · " + row.location + " · " +
        (zh ? "请将超长段落拆分至每行 4096 个字符以内。" : "Split long paragraphs into lines of up to 4,096 characters."));
      if (row.sheet !== sheet) {
        context = {};
        header = undefined;
        sheet = row.sheet;
      }
      const heading = row.cells && tableHeader(row.cells);
      if (heading) {
        header = heading;
        headerText = row.text;
        continue;
      }
      const structured = header && row.cells;
      const text = header && row.cells ? tableText(header,row.cells) : row.cells?.join("  ") ?? row.text;
      if (!text) continue;
      const fields = extractAllClaimFields(text, context);
      if (!structured) context = updateExtractionContext(context, text);
      for (const f of fields) {
        const value = f.normalizedValueNumeric;
        if (!f.metricKey || value == null || !Number.isFinite(value)) continue;
        const metric = f.metricKey, period = f.periodLabel, unit = f.normalizedUnit ?? "";
        const key = JSON.stringify([metric,period,unit]);
        let g = groups.get(key);
        if (!g) {
          const label = metricLabel(metric,zh);
          g = {key, metric, label, period, unit, figures:[], gap:false};
          groups.set(key, g);
        }
        const step = reportedStep(text, value);
        // Compare different documents only, with a known period and unit. Allow for rounding.
        if (!g.gap && period && !/unspecified|unknown/i.test(period) && unit && !/unspecified|unknown/i.test(unit)) {
          g.gap = g.figures.some(prev => prev.filename !== file.name && prev.value !== value &&
            (unit === "count" && step <= 1 && prev.step <= 1 ||
             Math.abs(prev.value - value) > (step + prev.step) / 2 + 1e-7));
        }
        g.figures.push({location:row.location, text:row.text, ...(structured && {header:headerText}), filename:file.name, value, step});
      }
    }
  }
  return [...groups.values()].sort((a,b)=>Number(b.gap)-Number(a.gap));
}

export function describe(g:Check, zh:boolean) {
  const unit = g.unit === "percent" ? "%" : g.unit === "count" ? (zh?"数量":"count") :
    g.unit.replace("currency_unspecified", zh?"币种待核实":"currency unknown");
  return [metricLabel(g.metric,zh), g.period === "unspecified" ? (zh?"期间待核实":"period unknown"):g.period, unit].filter(Boolean).join(" · ");
}
export function sourceLocation(location:string, zh:boolean) {
  const names = [["Line","行"], ["Page","页"], ["Paragraph","段"], ["Slide","张幻灯片"], ["Row","行"]];
  for (const [en,cn] of names) {
    const match = new RegExp("(^| · )" + (zh ? en + " (\\d+)" : "第 (\\d+) " + cn) + "$").exec(location);
    if (match && (zh || cn !== "行" || (en === "Row") === Boolean(match[1]))) {
      return location.slice(0,match.index) + match[1] + (zh ? "第 " + match[2] + " " + cn : en + " " + match[2]);
    }
  }
  return location;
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
    for (const row of g.figures) lines.push("- " + display(row.value) + " · " + row.filename + " · " + sourceLocation(row.location,zh) +
      (row.header ? "\n  " + row.header : "") + "\n  " + row.text);
  }
  return lines.join("\n");
}
