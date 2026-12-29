import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./style.css";
import { App } from "./app.tsx";
import { applyLook } from "./settings.tsx";
import { connect } from "./store.ts";

// The colours of the last time, so that the page doesn't flash in the wrong ones.
try { const look = JSON.parse(localStorage.getItem("look") ?? "null"); if (look) applyLook(look); } catch {}
connect();
createRoot(document.getElementById("root")!).render(<App />);
