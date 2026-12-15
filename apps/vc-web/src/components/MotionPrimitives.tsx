import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Smooth count-up / number transition (React Bits CountUp inspired).
 */
export function AnimatedNumber({
  value,
  duration = 460,
  animateOnMount = false,
  format = (n) => String(Math.round(n)),
  className,
}: {
  value: number;
  duration?: number;
  animateOnMount?: boolean;
  format?: (n: number) => string;
  className?: string;
}) {
  const [display, setDisplay] = useState<number>(animateOnMount && !prefersReducedMotion() ? 0 : value);
  const fromRef = useRef<number>(animateOnMount && !prefersReducedMotion() ? 0 : value);

  useEffect(() => {
    if (!Number.isFinite(value) || !Number.isFinite(duration) || duration <= 0 || prefersReducedMotion()) {
      fromRef.current = value;
      setDisplay(value);
      return;
    }
    const startVal = Number.isFinite(fromRef.current) ? fromRef.current : 0;
    const delta = value - startVal;
    if (Math.abs(delta) < 1e-6) {
      setDisplay(value);
      return;
    }
    let rafId = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      // The first frame timestamp can precede effect setup within the same paint.
      const elapsed = Math.max(0, now - t0);
      const p = Math.min(1, elapsed / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const current = startVal + delta * eased;
      setDisplay(current);
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        fromRef.current = value;
        setDisplay(value);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      fromRef.current = value;
    };
  }, [value, duration]);

  return <span className={`tabular ${className ?? ""}`.trim()}>{format(display)}</span>;
}

/**
 * Cursor-follow Spotlight + Optional Subtle 3D Tilt (React Bits SpotlightCard + TiltedCard).
 * Pure CSS custom properties (--spot-x, --spot-y, --tilt-x, --tilt-y) — zero React re-renders.
 */
export function SpotlightSurface({
  as = "div",
  tone = "light",
  tilt = false,
  className = "",
  style,
  ariaLabel,
  children,
}: {
  as?: "div" | "section";
  tone?: "light" | "navy";
  tilt?: boolean;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  const handleMove = (e: React.MouseEvent<HTMLElement>) => {
    const el = ref.current;
    if (!el || prefersReducedMotion()) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    el.style.setProperty("--spot-x", `${x}px`);
    el.style.setProperty("--spot-y", `${y}px`);
    if (tilt && rect.width > 0 && rect.height > 0) {
      const nx = (x / rect.width - 0.5) * 2; // -1..1
      const ny = (y / rect.height - 0.5) * 2; // -1..1
      const maxDeg = tone === "navy" ? 3.2 : 1.6;
      el.style.setProperty("--tilt-x", `${(-ny * maxDeg).toFixed(2)}deg`);
      el.style.setProperty("--tilt-y", `${(nx * maxDeg).toFixed(2)}deg`);
    }
  };

  const handleLeave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty("--tilt-x", "0deg");
    el.style.setProperty("--tilt-y", "0deg");
  };

  const cls = `spotlight-surface is-${tone} ${tilt ? "has-tilt" : ""} ${className}`.trim();
  if (as === "section") {
    return (
      <section
        ref={ref as React.RefObject<HTMLElement>}
        className={cls}
        style={style}
        aria-label={ariaLabel}
        onMouseMove={handleMove}
        onMouseLeave={handleLeave}
      >
        {children}
      </section>
    );
  }
  return (
    <div
      ref={ref}
      className={cls}
      style={style}
      aria-label={ariaLabel}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
    >
      {children}
    </div>
  );
}

/**
 * Spring-physics sliding active indicator for tab bars (Design Spells signature).
 * Measures the active `[data-active="true"]` child and glides smoothly to it.
 */
export function SlidingTabContainer({
  activeKey,
  variant = "pill",
  className = "",
  role = "tablist",
  style,
  children,
}: {
  activeKey: string;
  variant?: "pill" | "underline";
  className?: string;
  role?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({ left: 0, width: 0, ready: false });

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const target = el.querySelector<HTMLElement>('[data-active="true"], .is-active');
      if (!target) {
        setIndicator((cur) => ({ ...cur, ready: false }));
        return;
      }
      setIndicator({ left: target.offsetLeft, width: target.offsetWidth, ready: true });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeKey]);

  return (
    <div
      ref={containerRef}
      role={role}
      className={`sliding-tabs is-${variant} ${className}`.trim()}
      style={style}
    >
      {indicator.ready ? (
        <span
          className="sliding-tabs-indicator"
          aria-hidden="true"
          style={{
            transform: `translateX(${indicator.left}px)`,
            width: `${indicator.width}px`,
          }}
        />
      ) : null}
      {children}
    </div>
  );
}

/**
 * Razor-thin top scroll progress hairline for long diligence / valuation pages.
 */
export function ScrollProgressBar() {
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = barRef.current;
      if (!el) return;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const progress = max > 40 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      el.style.transform = `scaleX(${progress})`;
      el.style.opacity = progress > 0.01 ? "1" : "0";
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  return <div ref={barRef} className="scroll-progress-bar" aria-hidden="true" />;
}

/**
 * Spring-physics vertical sliding indicator for the left sidebar navigation rail.
 */
export function SlidingVerticalNav({
  activeKey,
  className = "",
  ariaLabel,
  children,
}: {
  activeKey: string;
  className?: string;
  ariaLabel?: string;
  children: ReactNode;
}) {
  const navRef = useRef<HTMLElement>(null);
  const [box, setBox] = useState<{ top: number; height: number; ready: boolean }>({ top: 0, height: 0, ready: false });

  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const measure = () => {
      const target = el.querySelector<HTMLElement>('[data-active="true"], .is-active');
      if (!target) {
        setBox((cur) => ({ ...cur, ready: false }));
        return;
      }
      setBox({ top: target.offsetTop, height: target.offsetHeight, ready: true });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeKey]);

  return (
    <nav ref={navRef} className={`sliding-vnav ${className}`.trim()} aria-label={ariaLabel}>
      {box.ready ? (
        <span
          className="sliding-vnav-indicator"
          aria-hidden="true"
          style={{
            transform: `translateY(${box.top}px)`,
            height: `${box.height}px`,
          }}
        />
      ) : null}
      {children}
    </nav>
  );
}

/**
 * Animated radial score ring for compact hero badges.
 */
export function MiniScoreRing({
  score,
  size = 44,
  stroke = 4,
}: {
  score: number | null;
  size?: number;
  stroke?: number;
}) {
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const pct = score != null ? Math.min(100, Math.max(0, score)) : 0;
  const offset = circ * (1 - pct / 100);
  const color =
    score == null
      ? "var(--border-strong)"
      : score >= 70
        ? "var(--navy-700, #14306B)"
        : score >= 55
          ? "var(--watch-fg)"
          : "var(--reject-fg)";

  return (
    <div style={{ position: "relative", width: size, height: size, display: "grid", placeItems: "center", flexShrink: 0 }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: "rotate(-90deg)" }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(15, 37, 84, 0.1)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          className="mini-ring-arc"
        />
      </svg>
      <span className="tabular" style={{ position: "absolute", fontSize: 13.5, fontWeight: 700, color: "var(--ink-primary)" }}>
        {score != null ? <AnimatedNumber value={Math.round(score)} animateOnMount /> : "—"}
      </span>
    </div>
  );
}
