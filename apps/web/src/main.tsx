import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/app.css";
import { App } from "./App";
import { applySeedFromUrl } from "./lib/api";

applySeedFromUrl();

const container = document.getElementById("root");
if (!container) throw new Error("缺少 #root");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
