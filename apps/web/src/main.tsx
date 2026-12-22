import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles/app.css";
import "./styles/canvas.css";
import "./styles/visuals.css";
import "./styles/board.css";
import "./styles/deliverable.css";
import "./styles/objects.css";
import "./styles/integrations.css";
import "./styles/frames.css";
import "./styles/sessions.css";
import "./styles/team.css";
import "./styles/fleet.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
