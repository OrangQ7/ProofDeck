import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * Spring-physics sliding active indicator for tab bars (Design Spells signature).
 * Measures the active `[data-active="true"]` child and glides smoothly to it.
 */
export function SlidingTabContainer({
  activeKey,
  className = "",
  role = "tablist",
  style,
  children,
}: {
  activeKey: string;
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
      // An overview shortcut can select a tab outside the visible strip on a phone.
      // Move only the strip, leaving the page and the focused shortcut in place.
      if (el.scrollWidth > el.clientWidth && el.clientWidth > 0) {
        const tab = target.getBoundingClientRect();
        const strip = el.getBoundingClientRect();
        if (tab.left < strip.left) el.scrollLeft += tab.left - strip.left;
        else if (tab.right > strip.right) el.scrollLeft += tab.right - strip.right;
      }
      setIndicator({ left: target.offsetLeft, width: target.offsetWidth, ready: true });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.querySelectorAll("button").forEach(button => ro.observe(button));
    return () => ro.disconnect();
  }, [activeKey]);

  return (
    <div
      ref={containerRef}
      role={role}
      className={`sliding-tabs is-pill ${className}`.trim()}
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
