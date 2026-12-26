import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/redesign.css";
import "./styles/blue.css";
import { App } from "./App";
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

import { sample } from "./sample";
import { openSample } from "./api";

const root = createRoot(document.getElementById("root")!);
async function start() {
  const url = new URL(window.location.href);
  const en = url.searchParams.get("lang") === "en";
  if (sample) {
    root.render(<div className="empty-state" role="status">{en ? "Opening sample…" : "正在打开示例…"}</div>);
    try {
      const id = await openSample();
      if (url.searchParams.has("deal") && url.searchParams.get("deal") !== id) {
        url.searchParams.set("deal", id);
        window.history.replaceState(null, "", url);
      }
    } catch {
      root.render(<div className="empty-state" role="alert">
        {en ? "Could not load the sample. " : "示例加载失败。"}
        <a href={url.href}>{en ? "Retry" : "重试"}</a> · <a href={en ? "/?lang=en" : "/"}>{en ? "Exit sample" : "返回工作区"}</a>
      </div>);
      return;
    }
  }
  root.render(<StrictMode><App /></StrictMode>);
}
void start();
