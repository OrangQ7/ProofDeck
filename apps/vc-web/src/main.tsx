import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/redesign.css";
import "./styles/meeting.css";
import "./styles/demo.css";
import "./styles/web.css";
import { TrialExpiry } from "./components/WebStart";
import { inDemo, initialLocale } from "./case-mode";
import { DemoApp } from "./components/DemoCase";
import { App } from "./App";

document.documentElement.lang = initialLocale === "zh" ? "zh-CN" : "en-GB";
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TrialExpiry/>
    {inDemo ? <DemoApp initial={initialLocale}/> : <App />}
  </StrictMode>
);
