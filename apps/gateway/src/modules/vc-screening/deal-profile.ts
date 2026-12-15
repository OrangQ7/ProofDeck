import { extractClaimFields } from "./claim-service.js";

// Rule-based first guess at a new deal's profile from its pitch deck. Every field is a suggestion the
// user confirms before the deal is created; a field that cannot be found stays null instead of being guessed.
export interface DealProfileSuggestion {
  name: string | null; stage: string | null; roundName: string | null; sector: string | null; geography: string | null;
  roundSize: { amount: number; currency: string } | null; website: string | null; description: string | null;
}

const DECK_WORDS = /(商业计划书|融资计划书?|融资\s*BP|项目简介|项目介绍|公司介绍|公司简介|路演|pitch\s*deck|business\s*plan|investor\s*presentation|\bBP\b|\bdeck\b)/giu;
// Order matters: the most specific round wins (later rounds & Pre-A before A, Series A before Seed).
const STAGES: Array<[RegExp, string, string]> = [
  [/\bseries\s*f\b|\bF\s*轮/iu, "Series F", "Series F"],
  [/\bseries\s*e\b|\bE\s*轮/iu, "Series E", "Series E"],
  [/\bseries\s*d\b|\bD\s*轮/iu, "Series D", "Series D"],
  [/\bseries\s*c\b|\bC\s*轮/iu, "Series C", "Series C"],
  [/\bseries\s*b\b|\bB\s*轮/iu, "Series B", "Series B"],
  [/\bseries\s*A\+|(?<![a-z])A\+\s*轮/iu, "Series A", "A+"],
  [/\bpre[-\s]?A\b|pre-?A\s*轮/iu, "Seed", "Pre-A"],
  [/\bseries\s*A\b|(?<![a-z])A\s*轮/iu, "Series A", "Series A"],
  [/\bpre[-\s]?seed\b|种子前/iu, "Pre-seed", "Pre-seed"],
  [/(?:融资阶段|融资轮次|本轮轮次|funding\s+stage|round)\s*[:：]\s*seed\b|\b(?:seed\s+(?:round|stage|funding|financing|investment|extension|deck)|raising\s+(?:a\s+)?seed)\b|种子轮|天使轮|\bangel\s+(?:round|funding|financing)\b/iu, "Seed", "Seed"],
];
const GEOGRAPHIES: Array<[string, RegExp]> = [
  ["China", /中国|北京|上海|深圳|杭州|广州|苏州|成都|南京|武汉|西安|合肥|\bChina\b|\bPRC\b|\bShanghai\b|\bBeijing\b|\bShenzhen\b|\bHangzhou\b|\bGuangzhou\b|\bRenminbi\b|\bRMB\s*\d/giu],
  ["Hong Kong", /香港|\bHong\s*Kong\b/giu],
  ["Singapore", /新加坡|\bSingapore\b/giu],
  ["Southeast Asia", /东南亚|印尼|印度尼西亚|越南|泰国|马来西亚|菲律宾|\bSoutheast\s*Asia\b|\bSEA\b|\bIndonesia\b|\bVietnam\b/giu],
  ["United States", /美国|硅谷|\bUnited\s*States\b|\bUSA\b|\bSilicon\s*Valley\b|\bSan\s*Francisco\b|\bNew\s*York\b/giu],
];
// Words that signal what a sector label means; a fund's own sector labels are matched through the words they contain.
const SECTOR_SIGNALS: Record<string, RegExp> = {
  ai: /人工智能|模型|\bAI\b|\bLLM\b|机器学习|深度学习|智能体|\bagent\b|算法/giu,
  b2b: /企业|\bB2B\b|\bSaaS\b|商家|客户|To\s*B|toB|B端/giu,
  enterprise: /企业|\bB2B\b|\bSaaS\b|To\s*B|toB|B端|组织/giu,
  saas: /\bSaaS\b|订阅|企业软件|软件服务/giu,
  infrastructure: /算力|\bGPU\b|推理|训练|基础设施|infrastructure|数据中心|调度/giu,
  consumer: /消费者|C端|To\s*C|toC|\bApp\b|用户|社交|社区/giu,
  social: /社交|社区|兴趣|内容/giu,
  hardware: /硬件|芯片|机器人|传感器|设备|制造|\brobot(?:s|ics)?\b|\bhardware\b|\bdevices?\b|\bchips?\b/giu,
  fintech: /支付|金融|信贷|保险|银行|财富/giu,
  health: /医疗|医药|健康|医院|诊断/giu,
  logistics: /物流|货运|供应链|仓储|配送/giu,
};
const GENERIC_FILE_NAMES = /^(?:notes?|deck|bp|document|untitled|未命名|新建[^ ]*|材料|资料|副本)?$/iu;
const GENERIC_SECTORS = ["B2B AI", "Enterprise AI", "AI infrastructure", "B2B SaaS", "Consumer", "Hardware", "Fintech", "Healthcare", "Logistics"];

function count(text: string, pattern: RegExp): number { return text.match(pattern)?.length ?? 0; }

const REPORT_WORDS = /\b(?:annual\s+letter|annual\s+report|annual\s+update|shareholder\s+letter|letter\s+to\s+shareholders|investor\s+update|press\s+release|media\s+release|earnings\s+release|financial\s+results|quarterly\s+results|announcement|funding(?:\s+round)?|raises?|fundraise)\b|年度信|年报|(?:半?年度|第[一二三四1234]季度)报告(?:摘要)?|业绩公告|致股东信|投资人更新|新闻稿/giu;
function cleanName(value: string): string | null {
  const name = value
    .replace(/^#+\s*/u, "")
    .replace(REPORT_WORDS, " ")
    .replace(/(?<![\d.])(?:19|20)\d{2}[-_./\s]\d{1,2}(?:[-_./\s]\d{1,2})?(?![\d.])/gu, " ")
    .replace(/(?<![\d.])(?:19|20)\d{2}(?:\s*年)?(?![\d.])/gu, " ")
    .replace(/\s{2,}/gu, " ")
    .replace(/[（(][^）)]*[）)]/gu, "")
    .replace(DECK_WORDS, "")
    .split(/[·|｜:：—–-]{1}\s/u)[0]!
    .replace(/[·|｜:：—–\-_\s]+$/u, "")
    .trim();
  return name && name.length <= 40 ? name : null;
}

function sectorScore(label: string, text: string): number {
  const tokens = label.toLowerCase().split(/[^a-z一-鿿]+/u).filter(Boolean);
  const hits = tokens.map((token) => Object.entries(SECTOR_SIGNALS).find(([key]) => token.startsWith(key) || key.startsWith(token))?.[1]).filter((pattern): pattern is RegExp => Boolean(pattern)).map((pattern) => count(text, pattern));
  // Every word of a multi-word label must be supported ("B2B AI" needs both enterprise and AI signals).
  return hits.length === tokens.length && hits.every((value) => value > 0) ? hits.reduce((sum, value) => sum + value, 0) : 0;
}

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DATE_LINE = new RegExp(`^(?:(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?,?\\s+\\d{4}|(?:${MONTHS})\\.?\\s+\\d{4}|\\d{4}\\s*年(?:\\s*\\d{1,2}\\s*月(?:\\s*\\d{1,2}\\s*日)?)?|\\d{4}[./-]\\d{1,2}(?:[./-]\\d{1,2})?|\\d{1,2}[./-]\\d{1,2}[./-]\\d{2,4})$`, "iu");
const NON_TITLE_LINE = /^(?:第\s*\d+\s*页|page\s*\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s*\/\s*\d+|\d{4}[年./-]\d{1,2}(?:[月./-]\d{1,2}日?)?|dear\s+.+|news\s+release|press\s+release|media\s+release\b.*|earnings\s+release|financial\s+results|shareholder\s+letter|annual\s+letter|for\s+immediate\s+release|exhibit\s+99\b.*|confidential|strictly\s+confidential|internal|draft|overview|summary|table\s+of\s+contents|contents|目录|机密|内部资料|公开资料整理)$/iu;
const EXCLUDED_ROUND_CONTEXT = /\bIPO\b|科创板|上市募资|累计融资|总融资|共融资|total\s+funding|raised\s+.*over\s+\d+\s+rounds/iu;

export function extractDealProfile(rawText: string, filename: string, options: { targetSectors?: string[] } = {}): DealProfileSuggestion {
  const text = rawText.replace(/[\u2E80-\u2FDF]/g, (ch) => ch.normalize("NFKC"));
  const lines = text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  // A title is a markdown heading or a short line that is not a sentence or page marker; otherwise fall back to a meaningful file name.
  const isCandidateTitle = (line: string) => {
    const stripped = line.replace(/^#+\s*/u, "").trim();
    return Boolean(stripped) && !/^[●•➔▪]/.test(stripped) && !NON_TITLE_LINE.test(stripped) && !DATE_LINE.test(stripped) && /[A-Za-z\u4e00-\u9fff]/u.test(stripped);
  };
  // A bare stage word ("Seed deck", "B 轮融资") names the round, not the company.
  const onlyStage = (line: string) => { const n = cleanName(line); return !n || STAGES.some(([pattern]) => pattern.test(n) && n.replace(pattern, "").replace(/\s/g, "").length <= 2); };
  const shortTitle = (line: string) => line.length <= 30 && !/[。！？.!?，,；;]/u.test(line);
  // "Glean — Work AI Platform | Company Overview": the part before a title separator is the name.
  const separatedTitle = (line: string) => line.length <= 90 && !/[。！？]/u.test(line) && /^[^。.!?]{1,30}?\s[—–|｜:：-]\s/u.test(line.replace(/^#+\s*/u, ""));
  const coverLines = lines.slice(0, 6);
  const heading = lines.find((line) => /^#\s/u.test(line) && isCandidateTitle(line) && !onlyStage(line))
    ?? coverLines.find((line) => (shortTitle(line) || separatedTitle(line)) && isCandidateTitle(line) && !onlyStage(line));
  const fileStem = filename
    .replace(/\.[^.]+$/u, "")
    .replace(/(?<![\d.])(?:19|20)\d{2}[-_./]\d{1,2}(?:[-_./]\d{1,2})?(?![\d.])/gu, " ")
    .replace(/[_-]+/gu, " ")
    .replace(/\b(?:company|overview|public|final|draft|v\d+|annual\s+letter|annual\s+report|financial\s+results|earnings\s+release|fy\s*20\d{2}|q[1-4]|en\s+gb|en\s+us|20\d{2})\b/giu, " ")
    .replace(/\s{2,}/gu, " ")
    .trim();
  const labeled = (label: RegExp) => lines.slice(0, 24).map(line =>
    label.exec(line.replace(/^[#*\s-]+/, ""))?.[1]?.trim()).find(Boolean);
  const explicitName = labeled(/^(?:公司名称|企业名称|项目名称|company name)\s*[:：]\s*([^：:，,。；;|]{2,60})$/i);
  const explicitSector = labeled(/^(?:行业|所属行业|赛道|sector|industry)\s*[:：]\s*([^:：，,。；;|]{2,32})$/i);
  const cover = lines.slice(0, 12).join("\n");
  // Company decks often lead with a product list or a decorative ticker glyph.
  const listedName = /^([A-Z][\w .&'-]{1,60}?),?\s+(?:Inc\.?|Corp\.?|Ltd\.?|Corporation)\s*[\uE000-\uF8FF(]?(?:NYSE|NASDAQ|HKEX)[:\uE000-\uF8FF]/im.exec(cover)?.[1];
  const legalTitle = /^([A-Z][\w .&'-]{1,55}(?:,? Inc\.| Corp\.| Ltd\.))\s*$/im.exec(cover)?.[1];
  const name = listedName ?? legalTitle ?? (explicitName && !onlyStage(explicitName) ? explicitName : null) ?? (heading ? cleanName(heading) : null) ?? (GENERIC_FILE_NAMES.test(fileStem.replace(DECK_WORDS, "").trim()) ? null : cleanName(fileStem));

  const publicTicker = /(?:证券|股票|公司)代码\s*[:：]\s*\d{6}\b|[\uE000-\uF8FF](?:NYSE|NASDAQ|HKEX)[\uE000-\uF8FF:]\s*[A-Z.-]+\)/i.test(cover) || /\(\s*(?:NASDAQ|NYSE|HKEX|HKG|LSE|TSX)\s*[:：]\s*[A-Z0-9.-]+(?:\s*(?:;|,|\/|\band\b)\s*(?:NASDAQ|NYSE|HKEX|HKG|LSE|TSX)\s*[:：]\s*[A-Z0-9.-]+)*\s*\)|\b(?:HKEX\s+)?Stock\s+Code\s*[:：]\s*\d{4,6}\b/i.test(text);
  const roundContext = /round|raise|raising|funding|financing|轮|融资|募资|领投|跟投/iu;
  // Listed public companies (with exchange tickers like NASDAQ:RKLB / NYSE:TOST) must never be misclassified as Series A because of preferred share classes.
  const stage: [RegExp, string, string] | undefined = publicTicker
    ? [/public/, "已上市", "已上市"]
    : STAGES.find(([pattern, label]) => {
        if (label !== "Seed" && label !== "Pre-seed") {
          const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
          for (const m of text.matchAll(global)) {
            const index = m.index ?? 0;
            const after = text.slice(index + m[0].length, index + m[0].length + 45);
            if (/^\s+(?:convertible\s+)?(?:participating\s+)?preferred\b/i.test(after)) continue;
            return true;
          }
          return false;
        }
        const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
        for (const m of text.matchAll(global)) {
          const index = m.index ?? 0;
          const around = text.slice(Math.max(0, index - 30), index + m[0].length + 30);
          if (roundContext.test(around) || /[—–-]\s*$/u.test(text.slice(Math.max(0, index - 4), index))) return true;
        }
        return false;
      });

  const domicile = text.split(/\r?\n/).filter(line => !/greater china|net sales by|(?:regional|geographic) (?:sales|revenue)|按地区|区域收入/i.test(line)).join("\n");
  const geography = GEOGRAPHIES.map(([label, pattern]) => ({ label, hits: count(domicile, pattern) })).sort((left, right) => right.hits - left.hits)[0];

  const targets = options.targetSectors ?? [];
  // A sector is only suggested from the company's own description of itself; mentions elsewhere (customers, partners, market commentary) are not evidence.
  const selfDescription = lines.filter((line) => /是一家|致力于|专注于|为[^。]{0,30}提供|我们(?:做|为|帮助|提供)|\bis an?\b|\bhelps\b|\bprovides\b|\bbuilds\b|\bsells\b|\bmakes?\b|\bdevelops\b/iu.test(line)).slice(0, 3).join("\n");
  const sector = selfDescription ? [...targets, ...GENERIC_SECTORS.filter((item) => !targets.includes(item))].map((label, index) => ({ label, score: sectorScore(label, selfDescription), target: index < targets.length })).filter((item) => item.score > 0).sort((left, right) => right.score - left.score || Number(right.target) - Number(left.target))[0] : undefined;

  // Prefer the round being raised now over past rounds, IPO plans, or cumulative funding totals.
  const paragraphs = text.split(/\n\s*\n|\r?\n/u).filter((item) => !EXCLUDED_ROUND_CONTEXT.test(item));
  const funding = (pattern: RegExp) => paragraphs.filter((item) => pattern.test(item)).map(extractClaimFields).find((fields) => fields.metricKey === "funding_raised" && fields.normalizedValueNumeric !== null);
  const round = funding(/本轮|拟融|正在融资|计划融资|raising|this round/iu) ?? funding(/融资|raise|funding|series\s+[a-f]|round\s+of/iu);

  const website = (/\bhttps?:\/\/[^\s)）]+|\bwww\.[^\s)）]+/iu.exec(text)?.[0] ?? null)?.replace(/[.,;:]+$/u, "") ?? null;
  const boilerplateDesc = /\b(?:impairment|amortization|intangible|reconciliation|non-gaap|forward-looking|safe\s+harbor|exhibit\s+99|commission|sec\s+filings?|generally\s+accepted|accounting\s+principles)\b/i;
  const description = lines.find((line) => line !== heading && !boilerplateDesc.test(line) && /^[A-Z\u4e00-\u9fff"“]/.test(line.replace(/^[#>*\-\s]+/u, "")) && /是一家|致力于|专注于|我们(?:做|为|帮助|提供)|\bis an?\b|\bthe\s+[a-z-]+\s+(?:platform|leader|provider)\b|\bhelps\b|\bprovides\b|\bbuilds\b/iu.test(line))?.replace(/^[#>*\-\s]+/u, "").slice(0, 160) ?? null;

  return {
    name, stage: stage?.[1] ?? null, roundName: stage?.[2] ?? null,
    sector: explicitSector ?? sector?.label ?? null, geography: geography && geography.hits > 0 ? geography.label : null,
    roundSize: round?.normalizedValueNumeric != null ? { amount: round.normalizedValueNumeric, currency: (round.normalizedUnit ?? "").replace(/\/.*$/u, "") || "currency_unspecified" } : null,
    website, description,
  };
}
