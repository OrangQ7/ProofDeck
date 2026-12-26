import type { JudgmentSourceDto, JudgmentSubjectDto } from "./api";
import { metricLabel } from "./text";

export interface StorySource {
  src: JudgmentSourceDto;
  file: string;
  label: string;
  number: string;
  unit: string;
  /** Original unscaled amount, never a recommendation or an adopted value. */
  amount: number | null;
}
export interface StoryGap { number: string; unit: string; ratio: number; label: string }
export interface EvidenceStory {
  sources: StorySource[];
  gap: StoryGap | null;
  observation: string;
  question: string;
  next: string;
  implication: string;
}

const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 12 });
const countKeys = new Set(["customer_count", "headcount", "employees"]);
const currencies = /^(USD|CNY|RMB|EUR|GBP|JPY|SGD|HKD|AUD|CAD)(?:\s*\/\s*(year|yr|month|mo))?$/i;

function fileType(title: string | null): "deck" | "finance" | "other" {
  if (/^(?:Brackenfield|Chengchuan)-Seed\.pdf$/i.test(title ?? "")) return "deck";
  const name = (title ?? "").replace(/[_-]/g, " ");
  if (/商业计划书|融资路演|路演材料|\b(?:deck|bp|business plan)\b/i.test(name)) return "deck";
  if (/财务|财报|利润表|损益表|\b(?:finance|financials?|income statement|p&l)\b/i.test(name)) return "finance";
  return "other";
}

// The API supplies a normalized value and unit. Never extract a missing figure from the excerpt.
function parse(src: JudgmentSourceDto, key: string) {
  const raw = src.value?.trim() || "—";
  const match = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([^\d.,]*)$/.exec(raw);
  const value = Number(match?.[1].replace(/,/g, ""));
  const unit = match?.[2]?.trim() ?? "";
  const money = currencies.exec(unit);
  const noCurrency = /^currency_unspecified(?:\/(year|month))?$/i.exec(unit);
  const count = countKeys.has(key) && /^(?:count)?$/i.test(unit) && Number.isInteger(value);
  const pct = /^(?:percent|%|％)$/i.test(unit);
  const valid = Math.abs(value) <= Number.MAX_SAFE_INTEGER && (count || pct || !!money || !!noCurrency || !unit);
  const currency = money?.[1].toUpperCase().replace("RMB", "CNY");
  const per = (money?.[2] || noCurrency?.[1])?.toLowerCase();
  const period = !per ? "" : per.startsWith("y") ? "year" : "month";
  return { src, raw, amount: valid ? value : null, count, pct, currency, period, noCurrency, file: fileType(src.materialTitle) };
}

function customerBasis(src: JudgmentSourceDto) {
  const text = src.quote.split(/(?:备注|notes?)\s*[:：]/i)[0];
  const paid = /(?<![未非不])付费(?:企业)?客户|\b(?:paying|paid) (?:enterprise )?customers?\b/i.test(text);
  const cumulative = /累计.{0,20}客户|累计服务|\bcumulative (?:enterprise )?customers?\b/i.test(text);
  return paid === cumulative ? null : paid ? "paid" : "cumulative";
}

function describe(src: JudgmentSourceDto, key: string, zh: boolean) {
  if (key === "customer_count") {
    const basis = customerBasis(src);
    if (basis === "paid") return zh ? "付费客户" : "Paying customers";
    if (basis === "cumulative") return zh ? "累计服务" : "Customers served";
  }
  if (key === "arr") {
    if (/仅含标准订阅收入|标准订阅收入合计|\bstandard subscriptions? only\b/i.test(src.quote)) return zh ? "标准订阅" : "Standard subscriptions";
    const origin = fileType(src.materialTitle);
    if (origin === "deck") return zh ? "路演材料 ARR" : "Pitch deck ARR";
    if (origin === "finance") return zh ? "财务材料 ARR" : "Finance ARR";
    return zh ? "披露 ARR" : "Reported ARR";
  }
  return metricLabel(key, zh) || (zh ? "披露值" : "Reported figure");
}

function countExplanation(quote: string, diff: number, total: number) {
  const m = /([\d,]+)\s*家(?:客户)?(?:中)?\s*(?:含|包含|包括|有)\s*([\d,]+)\s*(?:家|个)(?:免费)?试用(?:账号|账户|客户|用户)/.exec(quote);
  return !!m && Number(m[1].replace(/,/g, "")) === total && Number(m[2].replace(/,/g, "")) === diff;
}

function oneTimeExplanation(quote: string, diff: number) {
  const m = /(?:另有|其中|包括|包含)\s*([\d,]+(?:\.\d+)?)\s*(万|亿)?(?:元|人民币)?\s*(?:为|是|属于)?一次性(?:外包|定制|开发|实施|项目|收入|费用)/.exec(quote);
  return !!m && Number(m[1].replace(/,/g, "")) * (m[2] === "亿" ? 1e8 : m[2] === "万" ? 1e4 : 1) === diff;
}

/** Same source order, units and explanation for diligence and the committee memo. */
export function evidenceStory(s: JudgmentSubjectDto, zh: boolean): EvidenceStory {
  const key = (s.metricKey ?? "").toLowerCase();
  const metric = metricLabel(key, zh) || (zh ? "这一指标" : "this metric");
  const ranks = { deck: 0, finance: 1, other: 2 };
  const rows = s.sources.map(src => parse(src, key)).sort((a,b) => ranks[a.file] - ranks[b.file]);
  const [a,b] = rows;
  const sameMoney = !!a?.currency && rows.every(r => r.currency === a.currency && r.period === a.period);
  // Only use a shared scale if every displayed value can be restored exactly.
  // The source API emits up to three decimals. Subtract in integer thousandths
  // when safe so a difference of 0.001 never renders as 0.00100000016.
  const pair = rows.length === 2 && a.amount != null && b.amount != null;
  const high = pair ? Math.max(a.amount!,b.amount!) : 0;
  const low = pair ? Math.min(a.amount!,b.amount!) : 0;
  const precise = [low,high].every(n => Number.isSafeInteger(Math.round(n*1000)) && Math.round(n*1000)/1000 === n);
  const diff = precise ? (Math.round(high*1000)-Math.round(low*1000))/1000 : high-low;
  const sharedScale = (size: number) => {
    if (!sameMoney || !pair || low < size || !precise) return false;
    return [low,high,diff].every(n => Math.round(Number(fmt.format(n/size).replace(/,/g,""))*size*1000) === Math.round(n*1000));
  };
  const wan = zh && a?.currency === "CNY" && sharedScale(1e4);
  const scale = wan ? 1e4 : !zh && sharedScale(1e6) ? 1e6 : !zh && sharedScale(1e3) ? 1e3 : 1;
  const scaleText = scale === 1e6 ? " M" : scale === 1e3 ? " K" : "";
  const pounds = !zh && sameMoney && a.currency === "GBP" && scale !== 1;
  const display = (amount: number) => {
    if (!pounds) return fmt.format(amount / scale);
    // Keep the magnitude on every operand, including the difference in the source comparison.
    const size = Math.abs(amount) >= 1e6 && sharedScale(1e3) &&
      Math.round(Number(fmt.format(amount / 1e6).replace(/,/g, "")) * 1e9) === Math.round(amount * 1000)
      ? 1e6 : Math.abs(amount) >= 1e3 ? 1e3 : 1;
    return "£" + fmt.format(amount / size) + (size === 1e6 ? "m" : size === 1e3 ? "k" : "");
  };
  const sources = rows.map(({src, raw, amount, count, pct, currency, period, noCurrency, file}) => {
    const suffix = period === "year" ? (zh ? "/年" : "/yr") : period === "month" ? (zh ? "/月" : "/mo") : "";
    const unit = count ? key === "customer_count" ? (zh ? "家" : "customers") : (zh ? "人" : "people")
      : pct ? "%" : noCurrency ? (zh ? "币种待确认" : "Currency unknown") + suffix
      : pounds ? suffix : currency ? (wan ? "万元" : zh && currency === "CNY" ? "元" : currency + scaleText) + suffix : "";
    return {
      src, file: file === "deck" ? (zh ? "商业计划书" : "Pitch deck") : file === "finance" ? (zh ? "财务表" : "Financials") : src.materialTitle || (zh ? "原文" : "Source"),
      label: describe(src,key,zh), number: amount == null ? raw : display(amount), unit: amount == null ? "" : unit, amount,
    };
  });

  const customers = key === "customer_count";
  const arr = key === "arr";
  const recurring = arr || key === "mrr";
  const story: EvidenceStory = {
    sources, gap: null,
    question: zh ? "各份材料如何计算" + metric + "？" : "How is " + metric + " measured in each source?",
    observation: zh ? "先确认统计期间、单位与纳入范围，再比较原文数字。" : "Check the period, units and scope before comparing the source figures.",
    next: customers ? (zh ? "客户名单与付款记录" : "Customer list and payment records")
      : recurring ? (zh ? "订阅合同与收入明细" : "Subscription contracts and revenue breakdown")
      : (zh ? metric + "的计算明细与原始凭证" : "Calculation and source records for " + metric),
    implication: customers ? (zh ? "付费客户规模影响对商业化进展的判断。" : "The paying customer base informs the assessment of commercial traction.")
      : recurring ? (zh ? "经常性收入的口径会影响估值倍数。" : "The recurring revenue definition affects the valuation multiple.")
      : (zh ? "口径不明时，无法据此判断" + metric + "的变化。" : "A consistent definition is needed to assess changes in " + metric + "."),
  };
  if (rows.length !== 2 || a.amount == null || b.amount == null || !s.periodLabel || /unspecified|unknown|未注明/i.test(s.periodLabel)) return story;
  if (!(a.count && b.count) && !(sameMoney && !countKeys.has(key))) return story;
  if (recurring && a.period !== (arr ? "year" : "month")) return story;
  if (low < 0 || high === low || (!precise && (!Number.isSafeInteger(low) || !Number.isSafeInteger(high)))) return story;
  story.gap = { number: display(diff), unit: sources[0].unit, ratio: low / high, label: a.count ? (zh ? "数量差" : "Count gap") : (zh ? "差额" : "Difference") };
  story.observation = zh ? "两份材料相差 " + display(diff) + " " + story.gap.unit + "，原因需对照原始明细。" : "Check the underlying records to explain the difference between the two sources.";
  // Only a directly cited explanation whose quantity reconciles may suggest a specific cause.
  if (!a.src.evidenceId || !b.src.evidenceId || a.src.evidenceId === b.src.evidenceId) return story;
  const lower = a.amount < b.amount ? a : b;
  const upper = a.amount < b.amount ? b : a;
  if (customers && customerBasis(lower.src) === "paid" && customerBasis(upper.src) === "cumulative") {
    story.question = zh ? "有多少客户已付费？" : "How many customers have paid?";
    story.observation = zh ? "一份材料按累计服务统计，另一份只列付费客户。" : "One source counts customers served, the other counts paying customers.";
    story.implication = zh ? "累计服务数包含的客户范围更广，计算客单价前需确认付费名单。" : "Confirm the paying customer list before calculating revenue per customer.";
    if (countExplanation(lower.src.quote,diff,high)) {
      story.implication = zh ? "备注提到 " + display(diff) + " 个试用账号。核对名单前，不能把累计服务的 " + display(high) + " 家都算作付费客户。" : "The note lists " + display(diff) + " trial accounts. Verify the customer list before treating all " + display(high) + " as paying customers.";
      story.observation = zh ? "备注中的 " + display(diff) + " 个试用账号与差额一致，需按客户名单核对。" : "The " + display(diff) + " trial accounts in the note match the gap. Check them against the customer list.";
      story.next = zh ? "付费客户名单与试用账号明细" : "Paying customer list and trial account records";
    }
  }
  if (arr && a.currency === "CNY" && oneTimeExplanation(lower.src.quote,diff)) {
    story.question = zh ? "一次性项目是否计入 ARR？" : "Does ARR include one-off projects?";
    story.observation = zh ? "备注列出 " + display(diff) + (wan ? " 万元" : " 元") + "一次性项目，与差额相符，是否计入仍需核对。" : "The one-off amount in the note matches the gap. Check the renewal clauses.";
    story.next = zh ? "订阅合同与项目收入明细" : "Subscription contracts and project revenue breakdown";
    story.implication = zh
      ? "若披露的 ARR 包含备注中的 " + display(diff) + (wan ? " 万元" : " 元") + "一次性收入，按该口径算出的估值倍数会偏低。"
      : "If reported ARR includes the " + display(diff) + " " + story.gap.unit.split("/")[0] + " in one-off revenue, the valuation multiple will look artificially low.";
  }
  return story;
}
