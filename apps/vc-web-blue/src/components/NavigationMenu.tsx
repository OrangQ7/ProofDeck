import { ChevronDown, Ellipsis, ChartNoAxesColumn, GitFork, ListChecks, Scale, Sheet, Check } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

const glyphs = { matrix: ListChecks, valuation: ChartNoAxesColumn, waterfall: Scale, forensics: Sheet, strategy: GitFork };
interface MenuItem<T> {
  key: T;
  label: string;
  note?: string;
}

export function NavigationMenu<T extends string>({ label, items, current, onSelect, compact, hint }: {
  label: string;
  items: MenuItem<T>[];
  current: string;
  onSelect: (key: T) => void;
  compact?: boolean;
  hint?: string;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const active = items.find(item => item.key === current);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const Icon = compact && active ? glyphs[active.key as keyof typeof glyphs] : null;
  return (
    <div className={compact ? "nav-menu analysis-tools" : "nav-menu"} ref={root}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => {
        if (e.key === "Escape" && open) { e.stopPropagation(); close(); return; }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        if (!open) { setOpen(true); return; }
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        const i = buttons.findIndex(button => button === document.activeElement);
        const target = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1
          : (i + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
        buttons[target]?.focus();
      }}
    >
      <button ref={trigger} type="button" className={compact ? "tool-trigger" : "rail-item"}
        aria-label={active ? `${label} · ${active.label}` : label} aria-current={active ? "page" : undefined}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <span>{Icon && <Icon size={16} className="tool-glyph" aria-hidden="true"/>}{compact && active ? active.label : label}</span>
        <ChevronDown size={14} />
        {compact && <Ellipsis size={19} />}
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className="nav-popup">
          {items.map((item, index) => {
            const Mark = compact && glyphs[item.key as keyof typeof glyphs];
            return (
            <button type="button" role="menuitem" key={item.key} tabIndex={-1}
              autoFocus={active ? active === item : index === 0} aria-current={active === item ? "page" : undefined}
              onClick={() => { close(); onSelect(item.key); }}>
              {Mark && <Mark size={17} aria-hidden="true"/>}
              <span>{item.label}</span>
              {compact && active === item && !item.note && <Check size={15} aria-hidden="true"/>}
              {item.note && <small>{item.note}</small>}
            </button>
          )})}
          {hint && <p>{hint}</p>}
        </div>
      )}
    </div>
  );
}
