import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { useLibrary } from "./stores/library";
import { useSettings } from "./stores/settings";
import { isTauri } from "./services/api";
import { lockInterfaceZoom } from "./lib/interfaceZoom";
import "./styles/globals.css";

if (isTauri()) lockInterfaceZoom(window);

// Block the browser's default file-drop behaviour (navigating to the file);
// Tauri delivers dropped files to us through its own drag-drop events.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// Start IPC before the first React render. Both stores handle errors and expose
// their own loading state, so even a slow library never blocks the shell.
const initialLoad = isTauri()
  ? Promise.all([useSettings.getState().load(), useLibrary.getState().loadAll()])
  : null;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App initialLoad={initialLoad} />
  </React.StrictMode>,
);
