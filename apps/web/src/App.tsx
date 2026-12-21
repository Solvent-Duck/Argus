import { useEffect, useState } from "react";
import { BoardView } from "./board/BoardView.tsx";
import { isTyping } from "./canvas/camera.ts";
import { Viewport } from "./canvas/Viewport.tsx";
import { loadDraft } from "./chat/agents.ts";
import { ChatPanel } from "./chat/ChatPanel.tsx";
import { markSeen, seek, togglePlay, workspace } from "./engine/player.ts";
import { initRuns, openFile } from "./engine/runs.ts";
import { set, useApp } from "./engine/store.ts";
import { FleetView } from "./fleet/FleetView.tsx";
import { GlanceView } from "./glance/GlanceView.tsx";
import { Strip } from "./timeline/Strip.tsx";
import { TipLayer } from "./visuals/tip.tsx";

export function App() {
  const theme = useApp((s) => s.theme);
  const view = useApp((s) => s.view);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    set({ draft: loadDraft() });
    initRuns();
  }, []);

  // looking at an agent's work counts as reviewing it, so the board stops asking
  const agent = useApp((s) => s.agent);
  const rev = useApp((s) => s.rev);
  const hidden = useApp((s) => s.hidden);
  useEffect(() => {
    if (view === "board" || view === "fleet" || rev < 0) return;
    // the team canvas shows every agent not hidden, so all of them count as seen
    if (view === "team") {
      for (const a of workspace.roster) if (!hidden.has(a.id)) markSeen(a.id);
    } else markSeen(agent);
  }, [view, agent, rev, hidden]);

  // a blocked agent should be noticeable from another tab
  const status = useApp((s) => s.session?.status);
  useEffect(() => {
    document.title = status === "requires_action" ? "● Waiting for you · Argus" : "Argus";
  }, [status]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.dataset.theme = theme;
  }, [theme]);

  // playback shortcuts (video-editor convention: J/K/L)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "k" || e.key === "K") togglePlay();
      else if (e.key === "j" || e.key === "J") seek(workspace.vt - 5000);
      else if (e.key === "l" || e.key === "L") seek(workspace.vt + 5000);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // drop a stream-json recording anywhere to replay it
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      // a recording replays; anything else is attached to the next message
      const all = [...(e.dataTransfer?.files ?? [])];
      const run = all.find((f) => f.name.endsWith(".jsonl"));
      if (run) void openFile(run);
      else if (all.length) set({ incomingFiles: all });
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  return (
    <div id="app" data-view={view}>
      {view === "glance" ? (
        <GlanceView />
      ) : view === "board" ? (
        <BoardView />
      ) : view === "fleet" ? (
        <FleetView />
      ) : (
        <Viewport />
      )}
      <Strip />
      <ChatPanel />
      <TipLayer />
      {dragging && (
        <div className="dropzone" aria-hidden="true">
          Drop a <code>.jsonl</code> run to replay it, or files to attach
        </div>
      )}
    </div>
  );
}
