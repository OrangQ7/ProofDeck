import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/redesign.css";
import "./styles/meeting.css";
import "./styles/demo.css";
import { inDemo } from "./case-mode";
import { DemoApp } from "./components/DemoCase";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {inDemo ? <DemoApp initial={new URLSearchParams(location.search).get("lang") === "en" ? "en" : "zh"}/> : <App />}
  </StrictMode>
);
