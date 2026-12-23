// The conversation with the navigator: what was said, and where it went. It is kept by the page and by the bridge, and
// starts over with either.

import { create } from "zustand";
import { api, type NavEvent } from "../engine/api.ts";
import { canvasView, goPlaces } from "../engine/places.ts";
import { set } from "../engine/store.ts";

export type Said =
  | { who: "you" | "navigator" | "error"; text: string }
  | { who: "went"; places: { at: string; name: string }[] };

export const useNav = create<{ log: Said[]; busy: boolean; looking: string }>(() => ({
  log: [],
  busy: false,
  looking: "",
}));

const add = (x: Said) => useNav.setState((s) => ({ log: [...s.log, x], looking: "" }));
let stop: AbortController | null = null;

export async function ask(text: string): Promise<void> {
  const { busy, log } = useNav.getState();
  if (busy || !text.trim()) return;
  const mine = new AbortController();
  stop = mine;
  add({ who: "you", text });
  useNav.setState({ busy: true });
  const hear = async (ev: NavEvent) => {
    if ("say" in ev) add({ who: "navigator", text: ev.say });
    else if ("looking" in ev) useNav.setState({ looking: ev.looking });
    else if ("error" in ev) add({ who: "error", text: ev.error });
    else {
      add({ who: "went", places: ev.go });
      // on a phone the sheet would cover what it went to
      set({ sheetOpen: false });
      set({ following: null });
      await goPlaces(ev.go.map((p) => p.at));
    }
  };
  try {
    await api.navigate(text, await canvasView(), !log.length, hear, mine.signal);
  } catch (err) {
    if (!mine.signal.aborted) add({ who: "error", text: `Could not ask: ${(err as Error).message}` });
  }
  if (stop === mine) useNav.setState({ busy: false, looking: "" });
}

export function stopAsking(): void {
  stop?.abort();
}

export function startOver(): void {
  stopAsking();
  stop = null;
  useNav.setState({ log: [], busy: false, looking: "" });
}
