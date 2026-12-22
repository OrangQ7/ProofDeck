import { memo } from "react";
import { inDemo, webTrial } from "../case-mode";
import type { AnalystResult, AnalystSource, EvidenceItem } from "../api";

const labels: Record<string, [string, string]> = {
  disclosure: ["原文披露", "As disclosed"], calculation: ["计算结果", "Calculated"],
  monetization: ["谁付费，何时收款", "Payer and collection"],
  growth: ["增长靠什么", "Growth drivers"],
  cashCheck: ["现金能否持续", "Cash conversion"],
  competition: ["客户为何留下", "Customer alternatives"],
  depth_incomplete: ["推理或反证不完整，已暂缓结论。请核对原文和补件问题。", "Analysis withheld. Check the evidence and the diligence questions before deciding."],
  inference: ["分析推断", "Inference"], unresolved: ["待核实", "Unresolved"],
  financing: ["筹资现金流", "Financing cash flow"], operating: ["经营损益调节", "Operating income bridge"],
  cash: ["自由现金流调节", "Free cash flow bridge"],
  endingCash: ["期末现金", "Closing cash"], research: ["研发费用调节", "R&D expense bridge"],
  statement: ["财务报表", "Financial statement"], proceeds: ["募资净额与用途", "Net proceeds and uses"],
  missing_rows: ["缺少对账行", "Missing rows"], missing_label: ["科目名不完整", "Missing row label"],
  uncertain_columns: ["列数或表头不一致", "Inconsistent columns or headings"],
  unbalanced: ["金额未对平", "Amounts do not reconcile"], uncertain_value: ["金额不明确", "Unclear amount"],
  uncertain_currency: ["币种不明确", "Unclear currency"], uncertain_period: ["期间不明确", "Unclear reporting period"],
  missing_unit: ["缺少单位", "Missing units"],
  thesis: ["投资逻辑", "Investment thesis"], condition: ["成立条件", "Necessary condition"],
  falsifier: ["什么会推翻判断", "What would change the thesis"],
  tension: ["待核查的差异", "Potential tension"], consistent: ["可以相互解释", "Reconciled"],
  objection: ["反对理由", "Bear case"], rebuttal: ["什么能消除疑虑", "Counterevidence"],
  answer: ["分析", "Analysis"], gap: ["证据不足", "Evidence gap"],
  empty: ["暂无可分析的原文。请检查文件解析状态与 AI 授权。", "No eligible text. Check parsing and permissions."],
  one_file: ["跨文件核查需要至少两份有可读原文的材料。", "Cross-checking needs readable text from two files."],
  offline: ["离线检索结果。需要生成分析时，请在「基金与模型设置」中启用 AI。", "Local results. To generate an analysis, enable AI in Fund & Model Settings."],
  incomplete_receipt: ["模型调用记录不完整，已隐藏分析。", "Incomplete model receipt. Analysis withheld."],
  stale_config: ["模型配置已更改，请重新打开分析。", "Settings changed. Reopen analysis."],
  model_mismatch: ["返回的模型与指定模型不符，已隐藏分析。请核对接口地址。", "The responding model differed from the selected model. Analysis withheld. Check the endpoint."],
  model_unavailable: ["当前无法使用指定模型。请核对模型权限和接口地址。", "The selected model is unavailable. Check model access and the endpoint."],
  refused: ["模型未能回答本次问题。请缩小问题范围，或直接查看原文。", "The model declined the request. Narrow the question or inspect the source text."],
  timeout: ["模型超时，仅展示本地检索结果。", "Model timed out. Showing local results only."],
  provider_error: ["模型连接失败，请检查网络、模型和密钥。以下仅为本地结果。", "Model unavailable. Check connection, model and key. Local results only."],
  dns_error: ["无法解析模型服务地址，请检查网络与接口地址。仅展示本地结果。", "Model host could not be resolved. Check the network and endpoint. Local results only."],
  auth_error: ["模型服务拒绝访问，请核对密钥和模型权限。仅展示本地结果。", "Check the API key and model permissions. Local results only."],
  limit_error: ["模型服务限流或额度不足。仅展示本地结果。", "Rate limit or quota reached. Local results only."],
  endpoint_error: ["找不到模型或接口路径。仅展示本地结果。", "Model or endpoint not found. Local results only."],
  request_error: ["模型不接受本次请求，请核对模型配置和材料长度。仅展示本地结果。", "Model rejected the request. Check configuration and context size. Local results only."],
  budget_exhausted: ["本批次预算不足，下一次请求未发送。此前请求可能已计费。", "The next request was blocked by the batch budget. Earlier requests may have incurred charges."],
  unresolved_receipt: ["上次请求的费用尚未核实，请先核对用量。", "Usage for the previous request is unconfirmed. Check the usage log first."],
  invalid_response: ["分析未通过校验，已隐藏。仅展示本地结果。", "Analysis failed validation. Showing local results only."],
  review_failed: ["分析未通过独立复核或复核未完成。仅展示本地结果。", "Independent review failed or could not be completed. Showing local results only."],
};

// Only describe the failed stage. A missing-context verdict cannot tell us
// whether the original document lacked the fact, or the answer omitted it.
function factWarning(result: AnalystResult, zh:boolean) {
  const issues=result.issues??[];
  const round=issues.at(-1)?.round;
  if(!issues.some(i=>i.round===round && ["metric_mismatch","unconfirmed_as_fact","period_mismatch","forecast_as_actual","amount_mismatch","negation_mismatch"].includes(i.code)))return null;
  return zh?"部分表述与引文的指标、金额、期间或业务状态不符，已暂缓展示。请核对原文。":
    "Some statements did not match the cited measure, amount, period or business status. They were withheld. Check the source.";
}

// Show only the latest unsuccessful stage. Earlier rejected drafts can have
// been repaired and never belong in the evidence drawer.
const thesisRoles:Record<string,[string,string]>={
  thesis:["核心论点","Core thesis"],condition:["成立条件","Required condition"],falsifier:["反证条件","Falsifier"]
};
function thesisFailure(result:AnalystResult,zh:boolean){
  if(!["depth_incomplete","review_failed","invalid_response"].includes(result.reason??""))return;
  const issues=result.issues??[];
  const last=issues.at(-1)?.round;
  const affected=issues.filter(i=>i.round===last&&i.kind&&Object.hasOwn(thesisRoles,i.kind));
  if(!affected.length)return;
  const roles=[...new Set(affected.map(i=>thesisRoles[i.kind!]![zh?0:1]))].join(zh?"、":", ");
  const has=(pattern:RegExp)=>affected.some(i=>pattern.test(i.code));
  const guidance=has(/amount_mismatch|metric_mismatch|period_mismatch|unsupported_number|financial_scope/)?
    ["请对照原表逐项核对指标、期间、正负号和单位。","Match each figure to its row, period, sign and units in the source table."]:
    has(/depth_not_falsifiable/)?
    ["请说明下个可比周期出现什么结果时应撤回判断，并列出核对记录。","Specify what would reverse the decision next period and which records would show it."]:
    has(/duplicate_finding|invalid_kind|missing_section/)?
    ["模型遗漏或重复了必要栏目。请核对论点、成立条件和反证是否各有一项。","Check for one thesis, one necessary condition and one test that would reverse it."]:
    has(/review_contradiction|unresolved_counterevidence/)?
    ["请对照有分歧的披露，核实适用范围和例外条件。","Compare conflicting disclosures and verify scope and exceptions."]:
    ["请打开原文，核对论据是否包含适用条件、例外和可比期间。","Check the original evidence for conditions, exceptions and comparable periods."];
  return zh?roles+"未通过核验，已暂缓整份投资论点。"+guidance[0]:
    "Investment thesis withheld. Check failed for "+roles+". "+guidance[1];
}

function failureDetail(result: AnalystResult, zh: boolean) {
  const detail=thesisFailure(result,zh);
  if(detail)return detail;
  const problems=result.issues??[];
  const latest=problems.at(-1)?.round;
  const has=(code:string)=>problems.some(i=>i.round===latest&&i.code===code);
  if(result.reason==="invalid_response"&&has("invalid_kind"))
    return zh?"模型返回的栏目类型不符合要求，未生成可展示的分析。":"The response used an invalid section type. No analysis was released.";
  if(result.reason==="depth_incomplete"&&has("depth_not_falsifiable"))
    return zh?"论点缺少可验证的反证条件，已暂缓结论。":"The thesis was withheld because it lacks a test that could disprove it.";
  if(result.reason==="review_failed"&&has("review_unsupported"))
    return zh?"复核发现引文不足以支持结论，请先查看原文。":"The reviewer found that the cited excerpts did not support the conclusion. Check the source text.";
  if(["depth_incomplete","review_failed"].includes(result.reason??"")&&has("review_missing_context"))
    return zh?"复核发现论据或回答范围不完整，已暂缓结论。":"The conclusion was withheld because the review found missing context or incomplete coverage.";
  return factWarning(result,zh);
}

export const AnalystResponse = memo(function AnalystResponse({ result: r, zh, eligible, evidence, onEvidence, onRetry }: {
  evidence?: EvidenceItem[];
  result: AnalystResult; zh: boolean; eligible: ReadonlySet<string> | ReadonlyMap<string, EvidenceItem>;
  onEvidence: (id: string) => void; onRetry?: () => void;
}) {
  const label = (key: string) => key==="offline" && r.diligence?.length
    ? (zh ? "离线检索 · 已按原文整理核验问题。" : "Offline search · Review questions matched to your sources.")
    : key === "offline" && (webTrial || inDemo)
    ? (zh ? "仅展示离线检索结果。" : "Offline evidence search only.") : labels[key]?.[zh ? 0 : 1] ?? (zh ? "请核对原文" : "Check sources");
  const tables = r.reconciliations ?? [];
  const held = r.reconciliationIssues ?? [];
  const differences=r.differences??[];
  const diligence=r.diligence??[];
  // The drawer builds one index per evidence snapshot for all answers.
  const live = evidence ? new Map(evidence.map(e=>[e.id,e])) : "get" in eligible ? eligible : undefined;
  const stale=(s:AnalystSource)=>{
    if(!eligible.has(s.evidenceId))return true;
    if(!live)return false;
    const item=live.get(s.evidenceId);
    return !item || !!item.disabledAt || !item.aiProcessingAllowed || item.storageAllowed === false || item.publicLead ||
      s.title!==item.materialTitle || s.locationType!==item.locationType || s.location!==item.locationValue ||
      (s.sourceVersionId && s.sourceVersionId!==item.sourceVersionId) ||
      (s.contentHash && s.contentHash!==item.contentHash) ||
      !s.quote.trim() || !item.quotedText.replace(/\s+/g," ").includes(s.quote.replace(/\s+/g," "));
  };
  if ([...r.matches, ...r.findings.flatMap(f => f.sources), ...tables.flatMap(t=>t.sources), ...held.flatMap(t=>t.sources),
    ...differences.flatMap(d=>d.sources), ...diligence.flatMap(d=>d.sources), ...(r.terms?.sources ?? [])].some(stale)) {
    return <div className="copilot-hint">{zh ? "引用材料已更改，请重新分析。" : "Sources changed. Run again."}</div>;
  }
  const links = (sources: AnalystSource[]) => sources.map((s, i) => (
    <button className="analyst-source" key={i} type="button" title={zh ? "打开原文" : "Open source"} onClick={() => onEvidence(s.evidenceId)}>
      {s.quote && <span>{s.quote}</span>}
      <b>{s.title}{s.location && " · "}{s.locationType === "page" && /^\d+$/.test(s.location)
        ? zh ? `第 ${s.location} 页` : `p. ${s.location}` : s.location} ↗</b>
    </button>
  ));
  const t = r.terms;
  const partial = r.partial || r.reason === "incomplete";
  const hasFindings = r.findings.length > 0;
  const canRetry = !hasFindings && ["timeout", "provider_error", "dns_error", "invalid_response", "review_failed","depth_incomplete"].includes(r.reason ?? "");
  const reviewIssue = partial && r.issues?.some(i => i.code.startsWith("review_"));
  const attemptedModel = !hasFindings && r.receipts?.find(receipt => receipt.model)?.model;
  return <div className="analyst-response">
    {r.cache === "hit" && <div className="copilot-engine" role="status">
      {zh ? "已复用上次结果，未再次调用模型。" : "Reused the previous result without another model call."}
    </div>}
    {r.cache === "shared" && <div className="copilot-engine" role="status">
      {zh ? "已合并相同请求。" : "Combined identical requests."}
    </div>}
    {partial && <p role="status" className="copilot-error">
      <strong>{zh ? "分析不完整" : "Incomplete analysis"}</strong>
      {hasFindings && (zh ? "，仅展示已通过校验的部分" : ". Only validated findings are shown")}
      {reviewIssue
        ? (zh ? "。部分内容未通过独立复核或复核未完成，请核对原文。" : ". Some findings failed or lack independent review. Check the sources.")
        : (zh?"。":". ")+(factWarning(r,zh)??(zh?"请核对原文后再作判断。":"Check the sources before drawing a conclusion."))}
    </p>}
    {r.skipped?.length ? <p className="analyst-verify">{zh
      ? "以下 PDF 疑似只识别到标题或声明，已跳过。请核对原页或补传可搜索的文件。"
      : "These PDFs appear to contain only headings or disclaimers. Check the pages or upload searchable copies."}
      {" "}{r.skipped.join(" · ")}</p> : null}
    {r.reason && !partial && <p role={["model_unavailable","model_mismatch","incomplete_receipt","auth_error","stale_config"].includes(r.reason) ? "alert" : "status"}>{failureDetail(r,zh)??label(r.reason)}{canRetry && onRetry &&
      <RetryAnalysis zh={zh} onRetry={onRetry} received={r.receipts?.filter(x=>x.status===200).length} />}</p>}
    {differences.length>0 && <details className="analyst-reconciliations">
      <summary>{zh ? "披露有分歧，查看双方原文" : "Conflicting disclosures · check both sources"} · {differences.length}</summary>
      {differences.map((d,i)=><section key={i}>{links(d.sources)}</section>)}
    </details>}
    {r.findings.map((f, i) => <section key={i}>
      <strong>{f.basis && f.kind==="answer" ? label(f.basis) : label(f.kind)}</strong>
      {f.basis && f.kind!=="answer" && !["gap","tension"].includes(f.kind) &&
        <span className="analyst-verify"> · {label(f.basis)}</span>}
      <p>{f.analysis}</p>
      <p className="analyst-verify">{zh ? "下一步 · " : "Verify · "}{f.verify}</p>
      {f.sources.length === 1 ? links(f.sources) :
        <details><summary>{zh ? "查看引文" : "Sources"} · {f.sources.length}</summary>{links(f.sources)}</details>}
    </section>)}
    {!!r.missingFields?.length && <p role="status" className="analyst-verify">
      {zh?"以下问题仍缺少经核实的回答，请核对原文或补充材料。":"These topics still need a verified answer. Review the original evidence or add supporting documents. "}
      <strong>{r.missingFields.join(zh?"、":", ")}</strong>
    </p>}
    {!!r.depthGaps?.length && <p className="analyst-verify">
      {zh?"待核实 · ":"Open checks · "}
      {r.depthGaps.map(g=>g==="alternatives"
        ? zh?"客户为何不选替代品":"Why buyers reject alternatives"
        : zh?"到哪个可比期或里程碑重审判断":"When to revisit the decision").join(zh?"、":" · ")}
    </p>}
    {!!diligence.length && <details className="analyst-reconciliations">
      <summary>{zh ? "下一步核验" : "Diligence questions"} · {diligence.length}</summary>
      <p className="analyst-verify">{zh ? "按原文匹配的追问，涉及的假设仍待核实。" : "Rule-based follow-ups. The hypotheses still need verification."}</p>
      {diligence.map(d=><section key={d.topic}>
        <strong>{label(d.topic==="cash"?"cashCheck":d.topic)}</strong>
        <p>{d.question}</p>
        <details><summary>{zh ? "相关原文" : "Related excerpts"}</summary>{links(d.sources)}</details>
      </section>)}
    </details>}
    {t && <section>
      <strong>{zh ? "同价同轮测算" : "Same-price equity round"}</strong>
      {t.postMoney != null ? <>
        <p>{zh ? "投后估值" : "Post-money"} · {t.currency} {t.postMoney.toLocaleString()}</p>
        {t.entryPct != null && <p>{zh ? "基金入场股比" : "Fund entry stake"} · {t.entryPct}%</p>}
        {links(t.sources)}
      </> : <p>{zh ? "缺少可一致核对的投前和整轮金额，未计算。" : "No unambiguous pre-money and round size. Calculation withheld."}</p>}
    </section>}
    {held.length>0 && <details className="analyst-reconciliations">
      <summary>{zh ? "待核实，未用于计算" : "Pending verification · excluded from calculations"} · {held.length}</summary>
      {held.map((issue,i)=><section key={i}>
        <strong>{label(issue.kind)} · {label(issue.reason)}</strong>
        {links(issue.sources)}
      </section>)}
    </details>}
    {tables.length>0 && <details className="analyst-reconciliations">
      <summary>{zh ? "查看原表复算" : "Recheck source totals"} · {tables.length}</summary>
      <p className="analyst-verify">{zh ? "按原表单位和列序复算，仅核对加总。括号表示负数，表内破折号仅在对账时按零计。" :
        "Printed units and column order. Parentheses indicate negatives. Dashes count as zero only when reconciling totals."}</p>
      {tables.map((table,i)=><section key={i}>
        <strong>{label(table.kind)} · {zh ? table.columns+" 列合计一致" : table.columns+" columns balanced"}</strong>
        {(table.totalValues??[table.total]).map((total,col)=>{
          const scope=table.scope?.[col];
          const inputs=table.rows?.map(row=>row.values[col]!)??table.terms;
          return <p key={col}>
            <span className="analyst-verify">{scope
              ? [scope.period.replace("/", " – "), scope.currency+(scope.currencyBasis==="context"?(zh?"（推定）":" (inferred)"):""), "× "+scope.scale.toLocaleString("en-US")].join(" · ")
              : (zh ? "原表第 "+(col+1)+" 列" : "Source column "+(col+1))}</span><br/>
            {inputs.map((n,j)=>(n<0?" − ":j?" + ":"")+Math.abs(n).toLocaleString("en-US")).join("").trim()} = {total.toLocaleString("en-US")}
          </p>;
        })}
        <details><summary>{table.sources[0]?.title} · {zh ? "第 "+table.sources[0]?.location+" 页" : "p. "+table.sources[0]?.location}</summary>{links(table.sources)}</details>
      </section>)}
    </details>}
    {links(r.matches)}
    {r.total > 0 && <div className="copilot-engine">
      {hasFindings ? r.engine : (zh ? "本地检索" : "Local search")}
      {attemptedModel && (zh ? ` · 已调用 ${attemptedModel}` : ` · Called ${attemptedModel}`)}
      {r.reviewedBy && (r.reviewedBy === r.engine
        ? (zh ? " · 同模型独立复核" : " · Separate review by the same model")
        : (zh ? ` · 独立复核 ${r.reviewedBy}` : ` · Independent review by ${r.reviewedBy}`))}
      {" · "}{hasFindings
        ? (zh ? `在 ${r.files} 份材料中选取 ${r.reviewed}/${r.total} 段` : `${r.reviewed}/${r.total} excerpts across ${r.files} files`)
        : (zh ? `共 ${r.files} 份材料，展示 ${r.matches.length} 段原文` : `Showing ${r.matches.length} excerpts from a pool of ${r.files} files`)}
      {r.tools.includes("search_more") && (zh ? " · 已追加检索" : " · Expanded search")}
      {r.conflicts > 0 && (zh ? ` · ${r.conflicts} 组冲突待核查` : ` · ${r.conflicts} open conflicts`)}
    </div>}
  </div>;
});

export function RetryAnalysis({ zh, onRetry, received }: { zh: boolean; onRetry: () => void; received?:number }) {
  return <span className="analyst-retry-note">
    {received ? (zh ? `已收到 ${received} 次模型响应。` : `Received ${received} model response${received===1?"":"s"}. `) :
      (zh ? "上次请求的计费情况未知。" : "Prior charges are unconfirmed. ")}
    {zh ? "重试会重新发起分析，可能产生 API 费用。" : "Retrying starts a new analysis. API charges may apply."}
    <button type="button" className="analyst-switch analyst-retry" onClick={onRetry}>
      {zh ? "重试分析" : "Retry analysis"}
    </button>
  </span>;
}
