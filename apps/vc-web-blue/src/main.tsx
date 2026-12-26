import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/redesign.css";
import "./styles/blue.css";
import { App } from "./App";
import { ModuleBoundary, ModuleFailure } from "./components/ModuleBoundary";
import "./styles/editorial.css";
import "./styles/review.css";
import "./styles/pipeline-editorial.css";
import "./styles/models-editorial.css";
import "./styles/studio.css";
import "./styles/proof.css";
import "./styles/finance-paper.css";
import "./styles/probability.css";
import "./styles/screening-basis.css";
import "./styles/valuation-lens.css";
import "./styles/forensics-lens.css";
import "./styles/returns-lens.css";

import { sample, publicSite, siteLocale } from "./sample";
import { openSample } from "./api";

const root = createRoot(document.getElementById("root")!);
async function start() {
  const url = new URL(window.location.href);
  if (publicSite) {
    const lang = siteLocale(url, navigator.language);
    url.searchParams.set("lang", lang);
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
    await import("./styles/public-site.css");
    if (url.pathname === "/review") {
      const { FileReview } = await import("./FileReview");
      root.render(<ModuleBoundary zh={lang==="zh"}><FileReview zh={lang === "zh"} /></ModuleBoundary>);
      return;
    }
    window.history.replaceState(null, "", url);
  }
  const en = url.searchParams.get("lang") === "en";
  if (sample) {
    root.render(<div className="empty-state" role="status">{en ? "Opening sample…" : "正在打开示例…"}</div>);
    try {
      const id = await openSample();
      if ((url.searchParams.has("deal") || publicSite && (url.searchParams.has("tab") || url.pathname === "/demo")) && url.searchParams.get("deal") !== id) {
        url.searchParams.set("deal", id);
        window.history.replaceState(null, "", url);
      }
    } catch {
      root.render(<div className="empty-state" role="alert">
        {en ? "Could not load the sample. " : "示例加载失败。"}
        <a href={url.href}>{en ? "Retry" : "重试"}</a> · <a href={publicSite ? "/review?lang=" + (en ? "en" : "zh") : en ? "/?lang=en" : "/"}>{publicSite ? (en ? "Check my files" : "核对我的文件") : (en ? "Exit sample" : "返回工作区")}</a>
      </div>);
      return;
    }
  }
  root.render(<StrictMode><ModuleBoundary zh={!en}><App /></ModuleBoundary></StrictMode>);
}
void start().catch(()=>{
  root.render(<ModuleFailure zh={document.documentElement.lang.startsWith("zh")} />);
});
