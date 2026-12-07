import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { RunSourceProvider, startupSource } from "./source";
import { applyTheme, initialTheme } from "./theme";
import "./styles.css";

// Before the first paint, so the page does not flash in the other theme.
applyTheme(initialTheme());

// The saved copy answers from the run embedded in its page; the dashboard asks the local API.
const source = startupSource();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RunSourceProvider value={source}>
      <App />
    </RunSourceProvider>
  </StrictMode>,
);
