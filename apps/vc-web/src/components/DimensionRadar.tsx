import type { WorkspaceCriterion } from "../api";
import type { Locale } from "../i18n";

const DIMENSION_ORDER = [
  "team",
  "problem",
  "market",
  "product",
  "traction",
  "business_gtm",
  "competition_moat",
  "financing_deal",
] as const;

const DIM_LABELS: Record<string, { zh: string; en: string }> = {
  team: { zh: "团队", en: "Team" },
  problem: { zh: "痛点", en: "Problem" },
  market: { zh: "市场", en: "Market" },
  product: { zh: "产品", en: "Product" },
  traction: { zh: "增长留存", en: "Traction" },
  business_gtm: { zh: "商业与渠道", en: "GTM" },
  competition_moat: { zh: "竞争壁垒", en: "Moat" },
  financing_deal: { zh: "融资交易", en: "Deal" },
};

export function dimensionLabel(key: string, locale: Locale): string {
  return DIM_LABELS[key]?.[locale] ?? key;
}

export function DimensionRadar({ locale, criteria }: { locale: Locale; criteria: WorkspaceCriterion[] }) {
  const dimStats = DIMENSION_ORDER.map((key) => {
    const items = criteria.filter((c) => c.dimensionKey === key);
    const scored = items.filter((c) => c.rawScore !== null);
    const avg = scored.length ? scored.reduce((s, c) => s + (c.rawScore ?? 0), 0) / scored.length : null;
    const weightPct = items.reduce((s, c) => s + (c.weightBps ?? 0), 0) / 100;
    return { key, label: dimensionLabel(key, locale), avg, weightPct, unknown: scored.length === 0 };
  });

  const cx = 145;
  const cy = 128;
  const maxR = 84;
  const angleOf = (i: number) => (Math.PI * 2 * i) / DIMENSION_ORDER.length - Math.PI / 2;
  const pt = (i: number, ratio: number): [number, number] => [
    cx + Math.cos(angleOf(i)) * maxR * ratio,
    cy + Math.sin(angleOf(i)) * maxR * ratio,
  ];

  const polygonPoints = dimStats
    .map((d, i) => pt(i, d.avg === null ? 0.08 : d.avg / 4))
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");

  return (
    <div className="radar-wrap">
      <svg viewBox="0 0 290 256" className="radar-svg" role="img" aria-label="8-dimension radar">
        {[0.25, 0.5, 0.75, 1].map((ring) => (
          <polygon
            key={ring}
            points={DIMENSION_ORDER.map((_, i) => pt(i, ring).join(",")).join(" ")}
            fill="none"
            stroke="#E2E6EC"
            strokeWidth="1"
          />
        ))}
        {DIMENSION_ORDER.map((key, i) => {
          const [x2, y2] = pt(i, 1);
          const [lx, ly] = pt(i, 1.24);
          const stat = dimStats[i]!;
          return (
            <g key={key}>
              <line x1={cx} y1={cy} x2={x2} y2={y2} stroke="#E2E6EC" strokeWidth="1" />
              <text
                x={lx}
                y={ly + 3}
                textAnchor="middle"
                fontSize="10.5"
                fontWeight="500"
                fill={stat.unknown ? "#7B8497" : "#2F394B"}
              >
                {stat.label}
              </text>
            </g>
          );
        })}
        <polygon
          points={polygonPoints}
          fill="rgba(29, 78, 216, 0.14)"
          stroke="#14306B"
          strokeWidth="2"
        />
        {dimStats.map((d, i) => {
          const [x, y] = pt(i, d.avg === null ? 0.08 : d.avg / 4);
          return (
            <circle
              key={d.key}
              cx={x}
              cy={y}
              r={d.unknown ? 3.5 : 4}
              fill={d.unknown ? "#ffffff" : "#14306B"}
              stroke={d.unknown ? "#7B8497" : "#14306B"}
              strokeWidth="1.5"
            />
          );
        })}
      </svg>

      <div className="radar-bars">
        {dimStats.map((d) => (
          <div key={d.key} className="radar-bar-row">
            <span className="radar-bar-label">
              {d.label}
              <small>{d.weightPct.toFixed(0)}%</small>
            </span>
            <div className="radar-bar-track">
              {d.avg !== null ? (
                <div
                  className={`radar-bar-fill ${d.avg >= 3 ? "is-strong" : d.avg <= 1.5 ? "is-weak" : ""}`}
                  style={{ width: `${(d.avg / 4) * 100}%` }}
                />
              ) : null}
            </div>
            <span className="radar-bar-val tabular">
              {d.avg === null ? (locale === "zh" ? "缺失" : "N/A") : `${d.avg.toFixed(1)}/4`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
