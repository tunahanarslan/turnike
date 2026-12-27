import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/overpass/index.css";
import "@fontsource-variable/overpass-mono/index.css";
import "./styles.css";
import { App } from "./App.tsx";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
