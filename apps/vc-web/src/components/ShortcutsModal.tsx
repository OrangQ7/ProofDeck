import { Keyboard, X } from "lucide-react";
import { useEffect } from "react";
import type { Locale } from "../i18n";

export function ShortcutsModal({ open, locale, onClose }: { open: boolean; locale: Locale; onClose: () => void }) {
  const zh = locale === "zh";

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const groups: Array<{ title: string; items: Array<{ keys: string[]; label: string }> }> = [
    {
      title: zh ? "全局导航" : "Global",
      items: [
        { keys: ["Ctrl", "K"], label: zh ? "打开快速命令面板（搜项目 / 切页面）" : "Open command palette" },
        { keys: ["/"], label: zh ? "聚焦项目库搜索框" : "Focus pipeline search" },
        { keys: ["?"], label: zh ? "打开 / 关闭快捷键面板" : "Toggle shortcuts cheatsheet" },
        { keys: ["Esc"], label: zh ? "关闭当前弹窗或原文抽屉" : "Close active modal or drawer" },
      ],
    },
    {
      title: zh ? "项目工作台（项目详情页内）" : "Deal Workspace",
      items: [
        { keys: ["1"], label: zh ? "切换到「简报」" : "Switch to Brief" },
        { keys: ["2"], label: zh ? "切换到「证据」" : "Switch to Evidence" },
        { keys: ["3"], label: zh ? "切换到「尽调」" : "Switch to Due Diligence" },
        { keys: ["4"], label: zh ? "切换到「上会」" : "Switch to IC" },
      ],
    },
  ];

  return (
    <div className="cmdk-backdrop" role="presentation" onClick={onClose}>
      <div className="cmdk-panel" style={{ width: "min(480px, 100%)" }} role="dialog" aria-modal="true" aria-label={zh ? "键盘快捷键" : "Keyboard shortcuts"} onClick={(e) => e.stopPropagation()}>
        <div className="cmdk-input-row" style={{ justifyContent: "space-between" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 14, color: "var(--ink-primary)" }}>
            <Keyboard size={16} color="var(--navy-700, #14306B)" />
            {zh ? "键盘快捷键" : "Keyboard Shortcuts"}
          </span>
          <button type="button" className="icon-btn" aria-label={zh ? "关闭" : "Close"} onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div style={{ padding: "14px 18px 18px", display: "grid", gap: 16 }}>
          {groups.map((g) => (
            <div key={g.title}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-muted)", marginBottom: 8 }}>{g.title}</div>
              <div style={{ display: "grid", gap: 8 }}>
                {g.items.map((item) => (
                  <div key={item.label} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, fontSize: 13 }}>
                    <span style={{ color: "var(--ink-primary)" }}>{item.label}</span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      {item.keys.map((k) => <kbd key={k} className="kbd-pill">{k}</kbd>)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
