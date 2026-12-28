import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { useLibrary } from "./stores/library";
import { useSettings } from "./stores/settings";
import { isTauri } from "./services/api";
import { isAndroidApp } from "./services/androidSystem";
import { lockInterfaceZoom } from "./lib/interfaceZoom";
import "./styles/globals.css";

if (isTauri()) lockInterfaceZoom(window);

// Block the browser's default file-drop behaviour (navigating to the file);
// Tauri delivers dropped files to us through its own drag-drop events.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// Start both reads before mounting. Android dispatches IPC replies through
// the UI thread, where painting a temporary dashboard can delay those replies.
const initialLoad = isTauri() ? Promise.all([useSettings.getState().load(), useLibrary.getState().loadAll()]) : null;

function mount() {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App initialLoad={initialLoad} />
    </React.StrictMode>,
  );
}

if (initialLoad && isAndroidApp()) {
  // Keep the static launch screen for fast reads. Slow reads still get the
  // interactive shell and loading state, even if IPC never returns.
  const fallback = new Promise<void>((resolve) => window.setTimeout(resolve, 250));
  void Promise.race([initialLoad, fallback]).then(mount, mount);
} else {
  mount();
}
