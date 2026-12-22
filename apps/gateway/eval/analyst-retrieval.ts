/** Development benchmark for public-analyst.ts --bench. This measures whether
 * the right source rows are retrieved. It does not evaluate model output.
 * The text markers distinguish even near-duplicate rows from different pages.
 * The labels only identify individual rows here, never runtime evidence IDs. */
import { search, selectReviewPassages, type Passage, type ReviewMode } from "../src/modules/vc-screening/analyst-tools.js";

const questions: Array<[string, string, number[]]> = [
 ["GitLab","两期净留存率分别是多少？",[63,473]],
 ["GitLab","Compare each period's total revenue and GAAP operating margin.",[6,407,7,409]],
 ["GitLab","经营现金流和调整后自由现金流的调节项包括退税吗？",[391,809]],
 ["GitLab","客户数量中按 ARR 超过 $100,000 统计的是多少？",[62,472]],
 ["Hesai","激光雷达与机器人执行器模组的出货量？",[5,6]],
 ["Hesai","How many employees were granted awards and how many RSUs?",[538]],
 ["Hesai","本季净收入和净利润各是多少？",[4,7]],
 ["Hesai","毛利率是多少，下降的原因是什么？",[158,159]],
 ["Hugy","视频广告收入已实现了吗？",[181,691]],
 ["Hugy","What were operating cash flow and financing cash flow?",[126,132]],
 ["Hugy","股东借款如何结清？是否发生债务豁免和债转股？",[142,143]],
 ["Hugy","Is there doubt about the company's ability to continue as a going concern?",[46]],
 ["CrowdStrike","期末ARR与净新增ARR分别是多少？",[5,6]],
 ["CrowdStrike","How is the module adoption rate calculated? Which customers are excluded?",[651]],
 ["CrowdStrike","本季度订阅收入多少？",[29]],
 ["CrowdStrike","What were cash flow from operations and free cash flow?",[8]],
 ["Li Auto","整车毛利率和综合毛利率分别是多少？",[19,25]],
 ["Li Auto","Net loss and free cash flow this quarter?",[36,47]],
 ["Li Auto","季度交付量及同比增速？",[9]],
 ["Li Auto","As of September, how many retail stores were there?",[14]],
];
const broad: Array<[string, ReviewMode, number[]]> = [
 ["GitLab","thesis",[6,407,63,473]],["GitLab","challenge",[7,409,340,757]],["GitLab","crosscheck",[8,410,391,809]],
 ["Hesai","thesis",[4,5,158]],["Hesai","challenge",[158,159,178]],["Hesai","crosscheck",[4,5,7,538]],
 ["Hugy","thesis",[181,691]],["Hugy","challenge",[46,126,132]],["Hugy","crosscheck",[142,143,181,691]],
 ["CrowdStrike","thesis",[5,6,29,47]],["CrowdStrike","challenge",[638,651]],
 ["Li Auto","thesis",[9,19,25]],["Li Auto","challenge",[36,47,153]],
];

const markers: Record<string, Record<number, string>> = {
  "GitLab": {
    "6": "1 • Total revenue of $286.3 million, up 21% yea",
    "7": "1 • GAAP operating margin of (20)%; non-GAAP op",
    "8": "1 • Operating cash flow of $(3.1) million and n",
    "62": "3 • Customers with more than $100,000 of ARR re",
    "63": "3 • Dollar-Based Net Retention Rate was 117%.",
    "340": "14 Restructuring charges 19,422 — 19,422 —",
    "391": "16 Less: Income tax refunds related to BAPA (98",
    "407": "1 • Total revenue of $293.6 million, up 20.2% y",
    "409": "1 • GAAP operating margin of (14)%; non-GAAP op",
    "410": "1 • Operating cash flow of $63.5 million and no",
    "472": "4 • Customers with more than $100,000 of ARR re",
    "473": "4 • Dollar-Based Net Retention Rate was 119%, a",
    "757": "14 Restructuring charges 3,099 — 22,521 —",
    "809": "16 Less: Income tax refunds related to BAPA (12"
  },
  "Hesai": {
    "4": "1 Quarterly net revenues were RMB1,068.3 millio",
    "5": "1 Quarterly lidar shipments were 729,673 units",
    "6": "1 Quarterly robotic actuation module shipments ",
    "7": "1 Quarterly net income was RMB80.8 million (US$",
    "158": "6  Gross margin was 41.0% for the third quarte",
    "159": "6 decrease in gross margin was mainly attributa",
    "178": "6  Net income was RMB80.8 million (US$12.1 mil",
    "538": "1 Number of Awards granted : A total of 3,490,0"
  },
  "Hugy": {
    "46": "3 Accordingly, substantial doubt is raised abou",
    "126": "7 Net cash used by operating activities (15,589",
    "132": "7 Net cash provided by financing activities 15,",
    "142": "7 Shareholder loans forgiven to paid‐in capital",
    "143": "7 Shareholder loans settled in common shares $ ",
    "181": "8 As of December 31, 2016, the Company has reco",
    "691": "10 website, the company plans to charge for vid"
  },
  "CrowdStrike": {
    "5": "1 • Delivers all-time record net new ARR of $41",
    "6": "1 • Ending ARR reaches $6.26 billion, accelerat",
    "8": "1 • Achieves all-time record cash flow from ope",
    "29": "1 Subscription revenue was $1.50 billion, a 29%",
    "47": "3 • CrowdStrike’s module adoption rates for sub",
    "638": "26 contraction and churn, and excludes revenue ",
    "651": "27 Module adoption rates are calculated by taki"
  },
  "Li Auto": {
    "9": "1  Total deliveries for the third quarter of 2",
    "14": "1  As of September 30, 2026, in China, the Com",
    "19": "1  Vehicle margin2 was 15.3% in the third quar",
    "25": "1  Gross margin was 16.7% in the third quarter",
    "36": "2  Net loss was RMB309.7 million (US$46.2 mill",
    "47": "2  Free cash flow5 was RMB2.0 billion (US$292.",
    "153": "6 quarter of 2026. The decrease in vehicle marg"
  }
};

export function analyzeRetrieval(name: string, pool: Passage[]) {
  const cases: Array<[ReviewMode, string, number[]]> = [];
  for (const [company, question, rows] of questions) if (company === name) cases.push(["ask", question, rows]);
  for (const [company, mode, rows] of broad) if (company === name) cases.push([mode, "", rows]);
  if (!cases.length) throw Error("No retrieval benchmarks defined for " + name);

  const counts = { targets: 0, top5: 0, context: 0, broadTargets: 0, broadContext: 0, chars: 0 };
  const reports = cases.map(([mode, question, labels]) => {
    const ranked = search(pool, question, 16, mode !== "ask", mode);
    const selected = selectReviewPassages(pool, mode, question, ranked);
    const chars = JSON.stringify(selected.map(p => ({ ref: p.ref, file: p.item.materialTitle,
      location: p.item.locationValue, type: p.item.evidenceType, text: p.text }))).length;
    counts.chars += chars;
    const targets = labels.map(label => {
      const prefix = markers[name]![label]!;
      // Some issuers repeat an identical adjustment in the operating and
      // net income bridges. The original two anchors measured operating margin.
      const operatingAdjustment=name==="GitLab" && (label===340 || label===757);
      const matches = pool.filter((p,i) => {
        if(!(p.item.locationValue + " " + p.text).startsWith(prefix))return false;
        if(!operatingAdjustment)return true;
        const head=pool.slice(Math.max(0,i-12),i).findLast(q=>q.item.sourceVersionId===p.item.sourceVersionId&&
          q.item.locationValue===p.item.locationValue&&/\bGAAP basis\b/i.test(q.text));
        return !!head && /from operations on GAAP basis/i.test(head.text);
      });
      if (matches.length !== 1) throw Error("Missing or ambiguous benchmark target in " + name + ": " + prefix);
      const p = matches[0]!;
      const top5 = ranked.slice(0,5).includes(p);
      const context = selected.includes(p);
      if (mode === "ask") {
        counts.targets++;
        if (top5) counts.top5++;
        if (context) counts.context++;
      } else {
        counts.broadTargets++;
        if (context) counts.broadContext++;
      }
      return { ref: p.ref, file: p.item.materialTitle, page: p.item.locationValue, prefix, top5, context };
    });
    return { mode, question, chars, targets };
  });
  return { name, ...counts, reports };
}
