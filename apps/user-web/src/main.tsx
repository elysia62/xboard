import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xboard/ui/styles";
import { initializeAppearance } from "@xboard/ui";
import { App } from "./App";
initializeAppearance("user");
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
