// Manually transcribed from the rendered PDF pages in the public replay.
// Each row is in printed column order, in thousands. Exclude convenience
// translations, EPS, noncontrolling interests and guidance.
const oct=["2026-10-3M","2025-10-3M","2026-10-9M","2025-10-9M"];
const tables=[
  ["GitLab","GitLab_Earnings_Release_2026-09-01.pdf",10,"USD",
   ["2026-07-3M","2025-07-3M","2026-07-6M","2025-07-6M"],{
     revenue:[286254,235960,550412,450469], net_income:[-36132,-9996,-41711,-46254],
     net_income_parent:[-36844,-9208,-41816,-45083]}],
  ["GitLab","GitLab_Earnings_Release_2026-12-01.pdf",11,"USD",oct,{
     revenue:[293608,244353,844020,694822], net_income:[-19254,-8797,-60965,-55051],
     net_income_parent:[-19496,-8276,-61312,-53359]}],
  ["CrowdStrike","CrowdStrike_Earnings_Release.pdf",10,"USD",oct,{
     revenue:[1583419,1234244,4439945,3506630], net_income:[24433,-26767,75705,-201940],
     net_income_parent:[24856,-26776,57936,-201193]}],
  ["Li Auto","Li_Auto_Financial_Results_2026-11-25.pdf",11,"CNY",
    ["2025-09-3M","2026-06-3M","2026-09-3M"],{
     revenue:[27364662,25666890,28834429], net_income:[-624396,-1705257,-309705]}],
  ["Hesai","Hesai_Group_Financial_Results_2026-11-10.pdf",12,"CNY",["2025-09-3M","2026-09-3M"],{
     revenue:[795395,1068293],net_income:[256173,80792]}],
  ["Hesai","Hesai_Group_Financial_Results_2026-11-10.pdf",14,"CNY",["2025-09-9M","2026-09-9M"],{
     revenue:[2027085,2609675],net_income:[282710,169657]}],
];
export const cells=tables.flatMap(([company,file,page,unit,periods,rows])=>
  Object.entries(rows).flatMap(([metric,values])=>values.map((value,i)=>({
    company,file,page:String(page),unit,period:periods[i],metric,amount:value*1000
  }))));
export function matchCell(claims,x,withUnit=true) {
  return claims.find(c=>c.metricKey===x.metric && c.periodLabel===x.period &&
    c.normalizedValueNumeric===x.amount && (!withUnit||c.normalizedUnit===x.unit) &&
    c.evidence.some(r=>r.relationship==="supports"&&r.materialTitle===x.file&&r.locationValue===x.page));
}
