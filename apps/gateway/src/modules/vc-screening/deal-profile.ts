import { extractAllClaimFields } from "./claim-service.js";
import { transactionClauses } from "./transaction-terms.js";

// Rule-based first guess at a new deal's profile from its pitch deck. Every field is a suggestion the
// user confirms before the deal is created; a field that cannot be found stays null instead of being guessed.
export interface DealProfileSuggestion {
  name: string | null; stage: string | null; roundName: string | null; sector: string | null; geography: string | null;
  roundSize: { amount: number; currency: string } | null; website: string | null; description: string | null;
}

const DECK_WORDS = /(商业计划书|融资计划书?|融资\s*BP|项目简介|项目介绍|公司介绍|公司简介|路演|pitch\s*deck|business\s*plan|investor\s*presentation|\bBP\b|\bdeck\b)/giu;
// Order matters: the most specific round wins (later rounds & Pre-A before A, Series A before Seed).
const STAGES: Array<[RegExp, string, string]> = [
  ...[..."LKJIHGFEDCB"].map((letter): [RegExp, string, string] => [
    new RegExp("\\bseries\\s*" + letter + "\\b|(?<![a-z])" + letter + "\\s*轮","iu"), "Series " + letter, "Series " + letter,
  ]),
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
  ["United States", /美国|硅谷|\bUnited\s*States\b|\bUSA\b|\bSilicon\s*Valley\b|\bSan\s*Francisco\b|\bNew\s*York\b|\bCalifornia\b/giu],
  ["United Kingdom", /英国|伦敦|\b(?:United Kingdom|U\.?K|Great Britain|England|Scotland|Wales|Northern Ireland|Edinburgh|Cardiff|Belfast|London(?!\s*,?\s*(?:Ontario|ON\b|Canada)))\b/giu],
];
// Words that signal what a sector label means; a fund's own sector labels are matched through the words they contain.
const SECTOR_SIGNALS: Record<string, RegExp> = {
  ai: /人工智能|模型|\bAI\b|\bLLM\b|机器学习|深度学习|智能体|\bagent\b|算法/giu,
  // Treat ToB / To C as standalone labels, including next to Chinese text.
  // Ordinary phrases such as "to build" and "to continue" carry no sector signal.
  b2b: /企业|\bB2B\b|\bSaaS\b|商家|客户|\bto[ \t]*b\b|B端/giu,
  enterprise: /企业|\bB2B\b|\bSaaS\b|\bto[ \t]*b\b|B端|组织/giu,
  saas: /\bSaaS\b|订阅|企业软件|软件服务/giu,
  infrastructure: /算力|\bGPU\b|推理|训练|基础设施|infrastructure|数据中心|调度/giu,
  consumer: /消费者|C端|\bto[ \t]*c\b|\bconsumer (?:app|products?)\b|面向个人|个人用户|社交|社区/giu,
  social: /社交|社区|兴趣|内容/giu,
  hardware: /硬件|相机|芯片|机器人|传感器|设备|制造|\brobot(?:s|ics)?\b|\bhardware\b|\bdevices?\b|\bchips?\b/giu,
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
  const tokens = label.toLowerCase().split(/[^a-z0-9一-鿿]+/u).filter(Boolean);
  const hits = tokens.map((token) => Object.entries(SECTOR_SIGNALS).find(([key]) => token.startsWith(key) || key.startsWith(token))?.[1]).filter((pattern): pattern is RegExp => Boolean(pattern)).map((pattern) => count(text, pattern));
  // Every word of a multi-word label must be supported ("B2B AI" needs both enterprise and AI signals).
  return hits.length === tokens.length && hits.every((value) => value > 0) ? hits.reduce((sum, value) => sum + value, 0) : 0;
}

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DATE_LINE = new RegExp(`^(?:(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?,?\\s+\\d{4}|(?:${MONTHS})\\.?\\s+\\d{4}|\\d{4}\\s*年(?:\\s*\\d{1,2}\\s*月(?:\\s*\\d{1,2}\\s*日)?)?|\\d{4}[./-]\\d{1,2}(?:[./-]\\d{1,2})?|\\d{1,2}[./-]\\d{1,2}[./-]\\d{2,4})$`, "iu");
const NON_TITLE_LINE = /^(?:第\s*\d+\s*页|page\s*\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s*\/\s*\d+|\d{4}[年./-]\d{1,2}(?:[月./-]\d{1,2}日?)?|dear\s+.+|news\s+release|press\s+release|media\s+release\b.*|earnings\s+release|financial\s+results|shareholder\s+letter|annual\s+letter|for\s+immediate\s+release|exhibit\s+99\b.*|(?:private\s*(?:&|and)\s*|strictly\s+)?confidential(?:\s*(?:&|and)\s*proprietary)?|proprietary\s*(?:&|and)\s*confidential|management presentation|investor presentation|private placement memorandum|internal|draft|company|overview|summary|table\s+of\s+contents|contents|目录|机密|内部资料|公开资料整理)$/iu;
const EXCLUDED_ROUND_CONTEXT = /\bIPO\b|科创板|上市募资|累计融资|总融资|共融资|total\s+funding|raised\s+.*over\s+\d+\s+rounds/iu;
// A standalone ticker on the cover is an issuer badge, unlike a ticker
// mentioned in a later sentence about a customer or competitor.
const COVER_TICKER = /^(?:(?:listed[ \t]+on[ \t]+)?(?:NASDAQ|NYSE|HKEX|HKG|LSE|TSX)[ \t]*[:：][ \t]*[A-Z0-9.-]{1,12}|(?:ticker|stock[ \t]+symbol)[ \t]*[:：][ \t]*[A-Z0-9.-]{1,12}[ \t]*\([ \t]*(?:NASDAQ|NYSE|HKEX|HKG|LSE|TSX)[ \t]*\))[ \t]*$/i;


export function extractDealProfile(rawText: string, filename: string, options: { targetSectors?: string[] } = {}): DealProfileSuggestion {
  const text = rawText.replace(/[\u2E80-\u2FDF]/g, (ch) => ch.normalize("NFKC"));
  const lines = text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  // A title is a markdown heading or a short line that is not a sentence or page marker; otherwise fall back to a meaningful file name.
  const isCandidateTitle = (line: string) => {
    const stripped = line.replace(/^#+\s*/u, "").trim();
    return Boolean(stripped) && !/^[●•➔▪]/.test(stripped) && !NON_TITLE_LINE.test(stripped) && !COVER_TICKER.test(stripped) && !DATE_LINE.test(stripped) && /[A-Za-z\u4e00-\u9fff]/u.test(stripped);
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
  const explicitName = labeled(/^(?:公司全称|公司名称|企业名称|项目名称|company name)\s*[:：]\s*([^：:。；;|]{2,75})/i)
    ?.replace(/\s*[,，]\s*(?:以下简称|简称|亦称|下称|hereinafter\b|also known as\b).*$/i,"").trim();
  const explicitSector = labeled(/^(?:行业|所属行业|赛道|sector|industry)\s*[:：]\s*([^:：，,。；;|]{2,32})$/i);
  const cover = lines.slice(0, 12).join("\n");
  // Company decks often lead with a product list or a decorative ticker glyph.
  const listedName = /^([A-Z][\w .&'-]{1,60}?),?\s+(?:Inc\.?|Corp\.?|Ltd\.?|Corporation)\s*[\uE000-\uF8FF(]?(?:NYSE|NASDAQ|HKEX)[:\uE000-\uF8FF]/im.exec(cover)?.[1];
  // Customer lists can also contain UK legal names. Prefer the issuer's title.
  const ukTitle = /^([A-Z][\w .&'-]{1,55} (?:Ltd\.?|Limited|plc))(?=$|\s+is\s+(?:an?\s+)?(?:based in|headquartered|[\w-]+[- ]based)\b)/i;
  const legalTitle = ukTitle.exec((lines[0] ?? "").replace(/^#+\s*/,""))?.[1]
    ?? ukTitle.exec((heading ?? "").replace(/^#+\s*/,""))?.[1]
    ?? /^([A-Z][\w .&'-]{1,55}(?:,? Inc\.| Corp\.))\s*$/im.exec(cover)?.[1];
  // News headlines often combine a company name, a round and a site byline.
  const title = (lines[0] ?? "").replace(/^#+\s*/, "");
  const subject = /^([A-Z][\w&.-]*(?: [A-Z][\w&.-]*){0,2}?)(?:[’']s)?\s+(?:Series [A-L]\b|(?:[Rr]aises?|has raised|announces?|is [Rr]aising|[Ss]urpasses)\s+(?:[$£€¥￥]|\d[\d,.]*\s*(?:[KMBkmb]|million|billion)?\s*[$£€¥￥]|(?:a )?Series\b|(?:a )?new round\b))/.exec(title)?.[1];
  const brand = /(?:[·|\\]|\s[–—])\s*([A-Z][\w.-]*)(?: Blog)?\s*$/.exec(title)?.[1]
    ?? /^Sharing ([A-Z][\w.-]*)[’']s growth\b/.exec(title)?.[1];
  const article = /^(?:Announcing|Sharing|Series [A-L]\b)/i.test(title);
  const product = article ? /\busing ([A-Z][\w.-]*) to\b/.exec(cover)?.[1] : undefined;
  const headlineName = [subject,brand,product].find(v => v && !/^(?:our|the|announcing|new|series)$/i.test(v)
    && (v === subject || v.toLowerCase() === fileStem.toLowerCase() || title.startsWith("Sharing ") || text.slice(lines[0]?.length ?? 0).includes(v)));
  const name = listedName ?? (explicitName && !onlyStage(explicitName) ? explicitName : null) ?? legalTitle ?? headlineName ?? (article ? null : heading ? cleanName(heading) : null) ?? (GENERIC_FILE_NAMES.test(fileStem.replace(DECK_WORDS, "").trim()) ? null : cleanName(fileStem));

  const publicTicker = coverLines.some(line => COVER_TICKER.test(line.replace(/^[#*\s-]+/,""))) || /(?:证券|股票|公司)代码\s*[:：]\s*\d{6}\b|[\uE000-\uF8FF](?:NYSE|NASDAQ|HKEX)[\uE000-\uF8FF:]\s*[A-Z.-]+\)/i.test(cover) || /\(\s*(?:NASDAQ|NYSE|HKEX|HKG|LSE|TSX)\s*[:：]\s*[A-Z0-9.-]+(?:\s*(?:;|,|\/|\band\b)\s*(?:NASDAQ|NYSE|HKEX|HKG|LSE|TSX)\s*[:：]\s*[A-Z0-9.-]+)*\s*\)|\b(?:HKEX\s+)?Stock\s+Code\s*[:：]\s*\d{4,6}\b/i.test(text);
  const roundContext = /round|raise|raising|funding|financing|investment brief|轮|融资|募资|领投|跟投/iu;
  // Listed public companies (with exchange tickers like NASDAQ:RKLB / NYSE:TOST) must never be misclassified as Series A because of preferred share classes.
  const coverClauses = cover.split(/[;；。\n]|\.\s+(?=[A-Z])/);
  const separatePrimary = coverClauses.some(clause => !/\btender offer\b|\bsecondary\b|老股|回购/i.test(clause) &&
    /\b(?:we|company)\s+(?:(?:have|has|are|is)\s+)?rais(?:ed|ing|es?)\s+(?:an?\s+)?(?:series\b|[$£€¥￥]|\b(?:GBP|USD|SGD|EUR)\b)/i.test(clause));
  const tender = /\btender offer\b/i.test(cover) && !separatePrimary;
  const headlineRound = (title.length < 120 && !/\b(?:previous|last|prior)\b/i.test(title) && (title.match(/\bseries\s+[A-L]\b/gi) ?? []).length === 1
    ? /\bseries\s+[A-L]\b/i.exec(title)?.[0] : undefined)
    ?? /this post is from our (series\s+[A-L])\b/i.exec(cover)?.[1];
  // A specific answer in the issuer's current profile outranks in-passing
  // references to previous teams, partners or customers' financing history.
  const explicitStage = labeled(/^(?:融资阶段|融资轮次|本轮轮次|funding\s+(?:stage|round)|financing\s+stage|current\s+round)\s*[:：]\s*([^；;，,。|\n]{1,35})/i);
  const declared = explicitStage && STAGES.find(([pattern]) => pattern.test("融资阶段：" + explicitStage));
  const stage: [RegExp, string, string] | undefined = publicTicker
    ? [/public/, "已上市", "已上市"]
    : tender ? undefined : declared || STAGES.find(([pattern, label]) => {
        if (headlineRound && !/preferred\b/i.test(title)) return pattern.test(headlineRound);
        if (label !== "Seed" && label !== "Pre-seed") {
          const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
          for (const m of text.matchAll(global)) {
            const index = m.index ?? 0;
            const after = text.slice(index + m[0].length, index + m[0].length + 45);
            if (/^\s+(?:convertible\s+)?(?:participating\s+)?(?:preferred|notes?|bonds?|debentures?)\b/i.test(after)) continue;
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

  const domicile = lines.flatMap((raw,index) => {
    const line = raw.replace(/^[-*•#\s]+/,"");
    const coverLocation = index < 5 && /^(?:London|Edinburgh|Cardiff|Belfast|Manchester|Bristol|Cambridge|Oxford)\s*,\s*(?:United Kingdom|UK)\s*(?=$|[|/·])/i.exec(line);
    if (coverLocation) return [coverLocation[0]];
    const own = name && line.toLowerCase().startsWith(name.toLowerCase()+" ") ? line.slice(name.length).trimStart() : line;
    const based = /^(?:is |we are |the company is )?(?:an? )?(UK|London|Edinburgh|Cardiff|Belfast)[- ]based\b/i.exec(own);
    if (based && (own !== line || /^(?:we are|the company is)\b/i.test(own))) return [based[1]!];
    const marker = /(?:总部(?:设在|位于)?|注册地(?:址)?|办公地址|所在地|公司地址|^地区|^国家|^geography|^location|\bheadquarter(?:s|ed)\b|^(?:head|registered) office\b|\bHQ\b|^(?:is |we are |the company is )?based in\b)/i.exec(own);
    if (!marker || /greater china|net sales by|(?:regional|geographic) (?:sales|revenue)|按地区|区域收入/i.test(line)) return [];
    // Read the destination of this HQ marker, not a market from the
    // previous bullet/pipe-delimited segment. Also allow "Singapore HQ".
    const prefix = own.slice(0,marker.index).split(/[。；;|]|\.\s+/).at(-1)!.trim();
    if (/\b(?:clients?|customers?|investors?|partners?)\b/i.test(prefix)) return [];
    if (/历史变更|迁址|原注册地址/.test(line)) return [];
    const start = marker.index + marker[0].length;
    const suffix = own.slice(start,start+65).split(/[。；;|]|\.\s|\b(?:with|serving|customers?|clients?|offices?|markets?)\b/i)[0]!;
    return [suffix.trim() || (/\bHQ\b/i.test(marker[0]) ? prefix.slice(-35) : "")];
  }).join("\n");
  const geography = GEOGRAPHIES.map(([label, pattern]) => ({ label, hits: count(domicile, pattern) })).sort((left, right) => right.hits - left.hits)[0];

  const targets = options.targetSectors ?? [];
  const companyStem = name?.replace(/(?:股份)?有限公司$/, "");
  const describesCompany = (line: string) => {
    const body = line.replace(/^[#>*\-\s]+/, "");
    return !/[?？]/.test(line) && (/^(?:本公司|本集团|公司|我们|We (?:are|help|build|develop|provide|make|sell)\b|Our company |The company )/i.test(body)
      || (companyStem && body.startsWith(companyStem))
      || /^[\u4e00-\u9fff]{2,12}是一家/.test(body));
  };
  // A sector is only suggested from the company's own description of itself; mentions elsewhere (customers, partners, market commentary) are not evidence.
  const selfDescription = lines.filter(describesCompany).filter((line) => /是一家|致力于|专注于|为[^。]{0,30}提供|我们(?:做|为|帮助|提供)|\bis an?\b|\bhelps\b|\bprovides\b|\bbuilds\b|\bsells\b|\bmakes?\b|\bdevelops\b/iu.test(line)).slice(0, 3).join("\n");
  // Full public filings cover multiple divisions and customer markets.
  const firstDescription = selfDescription.split("\n")[0] ?? "";
  const diversified = /(?:覆盖|涵盖|业务包括|operates (?:in|across))/i.test(firstDescription) &&
    firstDescription.split(/[、,，;]/).length >= 4;
  const sectorText = diversified ? "" : publicTicker ? firstDescription : selfDescription;
  const sector = sectorText ? [...targets, ...GENERIC_SECTORS.filter((item) => !targets.includes(item))].map((label, index) => ({ label, score: sectorScore(label, sectorText), target: index < targets.length })).filter((item) => item.score > 0).sort((left, right) => right.score - left.score || Number(right.target) - Number(left.target))[0] : undefined;

  // Prefer the round being raised now over past rounds, IPO plans, or cumulative funding totals.
  const paragraphs = lines.flatMap(transactionClauses)
    .filter(item => item.scope === "current" || item.scope === "completed")
    .map(item => item.clause.split(/,\s*bringing\b/i)[0]!)
    .filter(item => !EXCLUDED_ROUND_CONTEXT.test(item) && !/\bsince (?:early |late )?20\d\d\b/i.test(item))
    .filter(item => {
      const named = item.match(/\bseries\s+[a-l]\b|(?<![a-z])[a-l]\s*轮/gi) ?? [];
      return !named.length || (stage && named.every(v => stage[0].test(v)));
    });
  const funding = (pattern: RegExp) => {
    for (const item of paragraphs) {
      if (!pattern.test(item)) continue;
      const found = extractAllClaimFields(item).find(fields => fields.metricKey === "funding_raised" && fields.normalizedValueNumeric !== null);
      if (found) return found;
    }
    return undefined;
  };
  const round = publicTicker || tender ? undefined : funding(/本轮|拟融|正在融资|计划融资|raising|this round|round (?:size|target)/iu)
    ?? (stage && funding(stage[0])) ?? funding(/融资|raise|funding|series\s+[a-l]|round\s+of/iu);

  // Listed filings and decks often cite exchanges, media and customer sites first.
  const website = lines.map(line => {
    const clean = line.replace(/^[#*\s-]+/, "");
    const labeled = /^(?:公司(?:网址|官网|网站|互联网网址)|官方网站|官网|网址|(?:company |official )?(?:website|homepage|url))\s*[:：]?\s*/i;
    const link = /^(?:https?:\/\/|www\.)[^\s)）\]]+/i.exec(clean.replace(labeled,""))?.[0]?.replace(/[.,;:。]+$/, "");
    if (!link || /[-_…]$/.test(link)) return null;
    if (labeled.test(clean)) return link;
    const brand = companyStem?.toLowerCase().replace(/[^a-z0-9]/g,"");
    return brand && brand.length >= 3 && clean === link && /^(?:https?:\/\/)?(?:www\.)?([^./]+)\.[^/]+\/?$/i.exec(link)?.[1]?.toLowerCase() === brand ? link : null;
  }).find(Boolean) ?? null;
  const boilerplateDesc = /\b(?:impairment|amortization|intangible|reconciliation|non-gaap|forward-looking|safe\s+harbor|exhibit\s+99|commission|sec\s+filings?|generally\s+accepted|accounting\s+principles)\b/i;
  const descriptionLine = lines.filter(describesCompany).find((line) => line !== heading && !boilerplateDesc.test(line) && /^[A-Z\u4e00-\u9fff"“]/.test(line.replace(/^[#>*\-\s]+/u, "")) && /是一家|致力于|专注于|我们(?:做|为|帮助|提供)|\bis an?\b|\bthe\s+[a-z-]+\s+(?:platform|leader|provider)\b|\bhelps\b|\bprovides\b|\bbuilds\b/iu.test(line))?.replace(/^[#>*\-\s]+/u, "");
  const description = descriptionLine
    ? (descriptionLine.length > 160 || (/[\u4e00-\u9fff]/.test(descriptionLine) && !/[。！]$/.test(descriptionLine))
      ? descriptionLine.slice(0, 159).replace(/[，,；;][^，,；;]{0,12}$/u, "") + "…"
      : descriptionLine)
    : null;

  return {
    name, stage: stage?.[1] ?? null, roundName: stage?.[2] ?? null,
    sector: explicitSector ?? sector?.label ?? null, geography: geography && geography.hits > 0 ? geography.label : null,
    roundSize: round?.normalizedValueNumeric != null ? { amount: round.normalizedValueNumeric, currency: (round.normalizedUnit ?? "").replace(/\/.*$/u, "") || "currency_unspecified" } : null,
    website, description,
  };
}
