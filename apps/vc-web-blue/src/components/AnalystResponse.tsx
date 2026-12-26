import type { AnalystResult, AnalystSource } from "../api";

const labels: Record<string, [string, string]> = {
  financing: ["筹资现金流", "Financing cash flow"], operating: ["经营损益调节", "Operating income bridge"],
  cash: ["自由现金流调节", "Free cash flow bridge"],
  thesis: ["投资逻辑", "Investment thesis"], condition: ["成立条件", "Necessary condition"],
  falsifier: ["什么会推翻判断", "What would change the thesis"],
  tension: ["待核查的差异", "Potential tension"], consistent: ["可以相互解释", "Reconciled"],
  objection: ["反对理由", "Bear case"], rebuttal: ["什么能消除疑虑", "Counterevidence"],
  answer: ["分析", "Analysis"], gap: ["证据不足", "Evidence gap"],
  local_matches: ["已按关键词匹配原文，点击引文可核对出处。", "Keyword matches. Open a passage to check its source."],
  no_matches: ["没有匹配的原文，请换个关键词。", "No matching passages. Try a different keyword."],
  empty: ["暂无可分析的原文。请检查文件解析状态与 AI 授权。", "No eligible text. Check parsing and permissions."],
  one_file: ["跨文件核查需要至少两份有可读原文的材料。", "Cross-checking needs readable text from two files."],
  offline: ["离线检索结果。需要生成分析时，请在「基金与模型设置」中启用 AI。", "Local results. To generate an analysis, enable AI in Fund & Model Settings."],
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
  invalid_response: ["分析未通过校验，已隐藏。仅展示本地结果。", "Analysis failed validation. Showing local results only."],
  review_failed: ["分析未通过独立复核或复核未完成。仅展示本地结果。", "Independent review failed or could not be completed. Showing local results only."],
};

export function AnalystResponse({ result: r, zh, eligible, onEvidence, onRetry }: {
  result: AnalystResult; zh: boolean; eligible: ReadonlySet<string>; onEvidence: (id: string) => void; onRetry?: () => void;
}) {
  const label = (key: string) => labels[key]?.[zh ? 0 : 1] ?? (zh ? "请核对原文" : "Check sources");
  const tables = r.reconciliations ?? [];
  if ([...r.matches, ...r.findings.flatMap(f => f.sources), ...tables.flatMap(t=>t.sources), ...(r.terms?.sources ?? [])].some(s => !eligible.has(s.evidenceId))) {
    return <div className="copilot-hint">{zh ? "引用材料已更改，请重新分析。" : "Sources changed. Run again."}</div>;
  }
  const links = (sources: AnalystSource[]) => sources.map((s, i) => (
    <button className="analyst-source" key={i} type="button" title={zh ? "打开原文" : "Open source"} onClick={() => onEvidence(s.evidenceId)}>
      <b>{s.title}{s.location && " · "}{s.locationType === "page" && /^\d+$/.test(s.location)
        ? zh ? `第 ${s.location} 页` : `p. ${s.location}` : s.location} ↗</b>
      {s.quote && <span>{s.quote}</span>}
    </button>
  ));
  const t = r.terms;
  const partial = r.partial || r.reason === "incomplete";
  const hasFindings = r.findings.length > 0;
  const canRetry = !hasFindings && ["timeout", "provider_error", "dns_error", "invalid_response", "review_failed"].includes(r.reason ?? "");
  const reviewIssue = partial && r.issues?.some(i => i.code.startsWith("review_"));
  const attemptedModel = !hasFindings && r.receipts?.find(receipt => receipt.model)?.model;
  return <div className="analyst-response">
    {partial && <p role="status" className="copilot-error">
      <strong>{zh ? "分析不完整" : "Incomplete analysis"}</strong>
      {hasFindings && (zh ? "，仅展示已通过校验的部分" : ". Only validated findings are shown")}
      {reviewIssue
        ? (zh ? "。部分内容未通过独立复核或复核未完成，请核对原文。" : ". Some findings failed or lack independent review. Check the sources.")
        : (zh ? "。请核对原文后再作判断。" : ". Check the sources before drawing a conclusion.")}
    </p>}
    {r.skipped?.length ? <p className="analyst-verify">{zh
      ? "以下 PDF 疑似只识别到标题或声明，已跳过。请核对原页或补传可搜索的文件。"
      : "These PDFs appear to contain only headings or disclaimers. Check the pages or upload searchable copies."}
      {" "}{r.skipped.join(" · ")}</p> : null}
    {r.reason && !partial && <p>{label(r.reason)}{canRetry && onRetry && <RetryAnalysis zh={zh} onRetry={onRetry} />}</p>}
    {r.findings.map((f, i) => <section key={i}>
      <strong>{label(f.kind)}</strong>
      <p>{f.analysis}</p>
      <p className="analyst-verify">{zh ? "下一步 · " : "Verify · "}{f.verify}</p>
      {f.sources.length === 1 ? links(f.sources) :
        <details><summary>{zh ? "查看引文" : "Sources"} · {f.sources.length}</summary>{links(f.sources)}</details>}
    </section>)}
    {t && <section>
      <strong>{zh ? "同价同轮测算" : "Same-price equity round"}</strong>
      {t.postMoney != null ? <>
        <p>{zh ? "投后估值" : "Post-money"} · {t.currency} {t.postMoney.toLocaleString()}</p>
        {t.entryPct != null && <p>{zh ? "基金入场股比" : "Fund entry stake"} · {t.entryPct}%</p>}
        {links(t.sources)}
      </> : <p>{zh ? "缺少可一致核对的投前和整轮金额，未计算。" : "No unambiguous pre-money and round size. Calculation withheld."}</p>}
    </section>}
    {tables.length>0 && <details className="analyst-reconciliations">
      <summary>{zh ? "查看原表复算" : "Recheck source totals"} · {tables.length}</summary>
      <p className="analyst-verify">{zh ? "按原表单位显示首列算式。括号表示负数，破折号按零计入合计。仅核对加总。" :
        "First numeric column in reported units. Parentheses are negative and dashes count as zero in the sum. Arithmetic check only."}</p>
      {tables.map((table,i)=><section key={i}>
        <strong>{label(table.kind)} · {zh ? table.columns+" 列合计一致" : table.columns+" columns balanced"}</strong>
        <p>{table.terms.map((n,j)=>(n<0?" − ":j?" + ":"")+Math.abs(n).toLocaleString("en-US")).join("").trim()} = {table.total.toLocaleString("en-US")}</p>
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
      {r.cache === "hit" && (zh ? " · 已复用上次结果" : " · Reused previous result")}
      {r.cache === "shared" && (zh ? " · 已合并相同请求" : " · Shared request")}
      {" · "}{hasFindings
        ? (zh ? `在 ${r.files} 份材料中选取 ${r.reviewed}/${r.total} 段` : `${r.reviewed}/${r.total} excerpts across ${r.files} files`)
        : (zh ? `共 ${r.files} 份材料，展示 ${r.matches.length} 段原文` : `Showing ${r.matches.length} excerpts from a pool of ${r.files} files`)}
      {r.tools.includes("search_more") && (zh ? " · 已追加检索" : " · Expanded search")}
      {r.conflicts > 0 && (zh ? ` · ${r.conflicts} 组冲突待核查` : ` · ${r.conflicts} open conflicts`)}
    </div>}
  </div>;
}

export function RetryAnalysis({ zh, onRetry }: { zh: boolean; onRetry: () => void }) {
  return <button type="button" className="analyst-switch analyst-retry" onClick={onRetry}
    title={zh ? "重新发送本次请求，可能产生 API 费用" : "Resend this request. API charges may apply."}>
    {zh ? "重试分析" : "Retry analysis"}
  </button>;
}
