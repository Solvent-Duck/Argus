import { get, set } from "../engine/store.ts";

/** Scrolls a control card into view in the chat, flashes it, and focuses its first action. */
export function revealControl(id: string): void {
  // on phones the chat is a bottom sheet; open it first so the card has somewhere to be
  if (!get().sheetOpen) {
    set({ sheetOpen: true });
    requestAnimationFrame(() => reveal(id));
  } else reveal(id);
}

function reveal(id: string): void {
  const el = document.querySelector<HTMLElement>(`#chat [data-control="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({
    block: "center",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
  el.querySelector<HTMLElement>(
    ".control-actions button:not(:disabled), .control-options button:not(:disabled)",
  )?.focus({ preventScroll: true });
}
