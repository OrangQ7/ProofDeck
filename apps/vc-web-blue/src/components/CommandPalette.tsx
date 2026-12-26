import { sample, publicSite } from "../sample";
import { ArrowRight, BookMarked, Briefcase, Globe, Inbox, Layers, Plus, Search, Settings } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { DashboardDeal } from "../api";
import type { Locale } from "../i18n";

interface CommandItem {
  id: string;
  group: "deals" | "nav" | "actions";
  label: string;
  sub?: string;
  badge?: string;
  icon: "deal" | "nav" | "action";
  run: () => void;
}

export function CommandPalette({
  open,
  locale,
  deals,
  onClose,
  onSelectDeal,
  onNavigate,
  onNewDeal,
  onOpenIntake,
  onToggleLocale,
}: {
  open: boolean;
  locale: Locale;
  deals: DashboardDeal[];
  onClose: () => void;
  onSelectDeal: (deal: DashboardDeal) => void;
  onNavigate: (section: "deals" | "portfolio" | "memory" | "settings") => void;
  onNewDeal: () => void;
  onOpenIntake: () => void;
  onToggleLocale: () => void;
}) {
  const zh = locale === "zh";
  const [q, setQ] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const allItems = useMemo<CommandItem[]>(() => {
    const dealItems: CommandItem[] = deals.map((d) => ({
      id: `deal:${d.id}`,
      group: "deals",
      label: d.companyName,
      sub: [d.stage, d.sector, d.geography].filter(Boolean).join(" · "),
      badge: d.screeningScore != null ? `${Math.round(d.screeningScore)}` : undefined,
      icon: "deal",
      run: () => {
        onSelectDeal(d);
        onClose();
      },
    }));

    const navItems: CommandItem[] = [
      { id: "nav:deals", group: "nav", label: zh ? "前往项目库" : "Go to Deals", sub: zh ? "工作队列与组合概览" : "Deal queue & overview", icon: "nav", run: () => { onNavigate("deals"); onClose(); } },
      { id: "nav:portfolio", group: "nav", label: zh ? "前往基金组合模拟" : "Go to portfolio simulator", sub: zh ? "幂律组合与储备配置" : "Power-law portfolio simulation", icon: "nav", run: () => { onNavigate("portfolio"); onClose(); } },
      { id: "nav:memory", group: "nav", label: zh ? "前往机构记忆" : "Go to Institutional Memory", sub: zh ? "可复用投资规则与运行轨迹" : "Reusable rules & logs", icon: "nav", run: () => { onNavigate("memory"); onClose(); } },
      { id: "nav:settings", group: "nav", label: zh ? "前往基金设置" : "Go to Fund Settings", sub: zh ? "赛道策略、单笔额度与 API 配置" : "Mandate, check size & API", icon: "nav", run: () => { onNavigate("settings"); onClose(); } },
    ];

    const actionItems: CommandItem[] = [
      { id: "act:new", group: "actions", label: zh ? "手动新建项目" : "Add deal manually", sub: zh ? "录入公司信息" : "Enter company details", icon: "action", run: () => { onClose(); onNewDeal(); } },
      { id: "act:intake", group: "actions", label: zh ? "打开微信 / 飞书收件箱" : "Open WeChat / Feishu Intake", sub: zh ? "从收件箱导入项目材料" : "Import materials from the inbox", icon: "action", run: () => { onClose(); onOpenIntake(); } },
      { id: "act:lang", group: "actions", label: zh ? "切换为 English 界面" : "Switch to 中文界面", icon: "action", run: () => { onToggleLocale(); onClose(); } },
    ];

    return [...dealItems, ...actionItems, ...navItems].filter(item =>
      (!import.meta.env?.PD_WEB || !["act:intake","nav:settings"].includes(item.id)) &&
      (!publicSite || item.id !== "nav:memory") && (!sample || !["act:new", "act:intake", "nav:settings"].includes(item.id)));
  }, [deals, zh, onSelectDeal, onNavigate, onNewDeal, onOpenIntake, onToggleLocale, onClose]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return allItems.filter(item => item.id !== "nav:portfolio" && item.id !== "nav:memory").slice(0, 12);
    return allItems.filter((item) =>
      `${item.label} ${item.sub ?? ""}`.toLowerCase().includes(needle)
    ).slice(0, 12);
  }, [allItems, q]);

  useEffect(() => {
    setActiveIdx(0);
  }, [q]);

  if (!open) return null;

  const iconFor = (item: CommandItem) => {
    if (item.id === "nav:deals") return <Briefcase size={14} />;
    if (item.id === "nav:portfolio") return <Layers size={14} />;
    if (item.id === "nav:memory") return <BookMarked size={14} />;
    if (item.id === "nav:settings") return <Settings size={14} />;
    if (item.id === "act:new") return <Plus size={14} />;
    if (item.id === "act:intake") return <Inbox size={14} />;
    if (item.id === "act:lang") return <Globe size={14} />;
    return <ArrowRight size={14} />;
  };

  return (
    <div className="cmdk-backdrop" role="presentation" onClick={onClose}>
      <div
        className="cmdk-panel"
        role="dialog"
        aria-modal="true"
        aria-label={zh ? "快速命令面板" : "Command palette"}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
          } else if (e.key === "Enter" && filtered[activeIdx]) {
            e.preventDefault();
            filtered[activeIdx].run();
          }
        }}
      >
        <div className="cmdk-input-row">
          <Search size={16} style={{ color: "var(--ink-muted)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            className="cmdk-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={zh ? "搜索公司、赛道，或输入动作（如：新建、收件箱、设置）…" : "Search deals, sectors, or jump to an action…"}
          />
          <kbd className="kbd-pill">ESC</kbd>
        </div>

        <div className="cmdk-list" role="listbox">
          {filtered.length === 0 ? (
            <div className="cmdk-empty">{zh ? "没有匹配的项目或命令" : "No matching deals or commands"}</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === activeIdx}
                className={`cmdk-item ${idx === activeIdx ? "is-active" : ""}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={item.run}
              >
                <span className="cmdk-item-icon">{iconFor(item)}</span>
                <span className="cmdk-item-main">
                  <strong>{item.label}</strong>
                  {item.sub ? <small>{item.sub}</small> : null}
                </span>
                {item.badge ? <span className="cmdk-item-badge tabular">{item.badge}</span> : null}
              </button>
            ))
          )}
        </div>

        <div className="cmdk-foot">
          <span><kbd className="kbd-pill">↑</kbd> <kbd className="kbd-pill">↓</kbd> {zh ? "选择" : "Navigate"}</span>
          <span><kbd className="kbd-pill">↵</kbd> {zh ? "打开" : "Open"}</span>
          <span><kbd className="kbd-pill">Ctrl K</kbd> {zh ? "随时唤起" : "Toggle anytime"}</span>
        </div>
      </div>
    </div>
  );
}
