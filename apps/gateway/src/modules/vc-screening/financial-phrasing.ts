// Only used on normalized parser input. Never rewrite a displayed quote, add a
// figure or infer a shared scale. Amounts must be self-contained on each side.
const cashLabel = /经营(?:活动)?(?:产生的)?净?现金流(?:量)?(?:净额)?|自由现金流(?:量)?|\b(?:operating cash flow|free cash flow|OCF|FCF)\b/i.source;
const unit = /(?:thousand|million|billion|[kmb])\b|(?:百万|十亿|千|万|亿)元?/i.source;
const currency = /(?:US\$|RMB|CNY|USD|GBP|EUR|人民币|美元|英镑|欧元|[$£¥€])/i.source;
const value = "(?:"+currency+")?\\s*\\d+(?:\\.\\d+)?\\s*(?:"+unit+")";
const pair = "("+cashLabel+")\\s*(?:和|与|及|、|and)\\s*("+cashLabel+")";
const amounts = "("+value+")\\s*(?:和|与|及|、|,|and)\\s*("+value+")";
const cnPair = new RegExp(pair+"\\s*分别(?:为|是|达|录得)\\s*"+amounts,"gi");
const enPair = new RegExp(pair+"\\s+(?:were|are|of)\\s+"+amounts+",?\\s+respectively\\b","gi");
// “positive (RMB2 billion)” states a sign explicitly. Do not remove bare
// accounting parentheses, negative signs, or parentheses around translations.
const explanation = new RegExp("((?:为正(?:数|值)?|\\bpositive)\\s*)\\(\\s*("+value+")\\s*\\)","gi");
export function financialPhrasing(text:string) {
  const explicit = text.replace(explanation,"$1 $2");
  if(!/分别|respectively/i.test(explicit))return explicit;
  return explicit.replace(cnPair,"$1为 $3, $2为 $4").replace(enPair,"$1 was $3, $2 was $4");
}

// “Net loss was” and “净亏损为” designate a loss even without a minus sign.
// A change in the loss or another amount in the sentence has its own sign.
const loss = new RegExp("(?:\\b(?:net loss|operating loss|loss from operations)(?:\\s+(?:of|was|is|totaled|amounted to))?|(?:净|经营|营业)?亏损(?:额)?(?:为|是|达|约)?)\\s*[:：]?\\s*(?:"+currency+")?\\s*$","i");
export function reportedLoss(before:string) { return loss.test(before); }
