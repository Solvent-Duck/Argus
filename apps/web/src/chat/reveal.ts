/** Scrolls a control card into view in the chat, flashes it, and focuses its first action. */
export function revealControl(id: string): void {
  const el = document.querySelector<HTMLElement>(`[data-control="${CSS.escape(id)}"]`);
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
