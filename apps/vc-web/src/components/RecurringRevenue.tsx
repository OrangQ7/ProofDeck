import type { CompanyWorkspace } from "../api";

export function RecurringRevenue({ points, zh, onInspect }: {
  points: CompanyWorkspace["mrrHistory"]; zh: boolean; onInspect: (id: string) => void;
}) {
  if (!points || points.length < 2) return null;
  const start = points[0]!, last = points[points.length - 1]!;
  const rate = start.amount > 0 ? (last.amount / start.amount - 1) * 100 : null;
  const color = last.amount === start.amount ? "#264981" : last.amount > start.amount ? "#007568" : "#b94b2e";
  const max = Math.max(...points.map(p => p.amount), 1);
  const display = (n: number) => n.toLocaleString(zh ? "zh-CN" : "en-US", { maximumFractionDigits: 2 });
  const period = (s: string) => zh ? s.slice(0, 4) + " 年 " + Number(s.slice(-2)) + " 月" : new Intl.DateTimeFormat("en-GB", {month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(s+"-01T00:00:00Z"));
  const rateText = rate == null ? "—" : rate === 0 ? (zh ? "持平" : "Flat")
    : (rate > 0 ? "+" : "−") + (Math.abs(rate) < 0.05 ? "<0.05" : display(Math.round(Math.abs(rate) * 10) / 10)) + "%";
  const x = (i: number) => (i + 0.5) * (1000 / points.length);
  const y = (n: number) => 122 - (n / max) * 86;
  const path = points.map((p, i) => x(i) + "," + y(p.amount)).join(" ");
  return <section className="panel mrr-history">
    <div className="mrr-total">
      <h3>{zh ? "月经常性收入" : "Monthly recurring revenue"} · MRR</h3>
      <span>{period(last.period)} · {zh && last.currency === "CNY" ? "人民币元" : last.currency}</span>
      <strong>{display(last.amount)}</strong>
      <div>{zh ? "较 " + period(start.period) : "vs " + period(start.period)} <b style={{color}}>{rateText}</b></div>
      <small>{zh ? "材料披露值，待核实" : "Reported amounts, subject to review"}</small>
    </div>
    <div>
      <div className="mrr-plot">
        <svg aria-hidden viewBox="0 0 1000 130" preserveAspectRatio="none">
          <path fill={color} fillOpacity=".07" d={"M" + x(0) + ",122 L" + path + " L" + x(points.length - 1) + ",122 Z"} />
          <polyline points={path} stroke={color} vectorEffect="non-scaling-stroke" strokeWidth="2.5" fill="none" />
        </svg>
        {points.map(p => <button type="button" key={p.period} onClick={() => onInspect(p.evidenceId)}
          aria-label={(zh ? "查看原文 " : "View source ") + p.period + " MRR " + display(p.amount)}>
          <b style={{top: y(p.amount) - 29, color}}>{display(p.amount)}</b>
          <i style={{top: y(p.amount) - 5, background: color}} />
          <span>{zh ? Number(p.period.slice(-2)) + " 月" : period(p.period)}</span>
        </button>)}
      </div>
      <div className="mrr-tip">{zh ? "点击月份，查看对应原文" : "Select a month to inspect the source"}</div>
    </div>
  </section>;
}
