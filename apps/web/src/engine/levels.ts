// The fleet is one place seen from four distances: every repository, one of them as its git tree, the agents at work in
// it, and one agent's own canvas. Each is drawn on a canvas of its own; what makes them one is that you arrive at a
// level from where you were. This is what a canvas needs to know of that as it appears.

/** What you came out of, so that the canvas you are back on can start from it. */
export interface Left {
  session?: string | undefined;
  repo?: string | undefined;
  branch?: string | undefined;
}
export type Arrival = { way: "in" } | { way: "out"; from: Left };

/** Long enough for the canvas to be drawn; after that it is no longer an arrival. */
const FRESH_MS = 900;
/** A pinch goes on after it has crossed into a level: what is left of it is not a zoom there. */
const HOLD_MS = 650;

let last: { at: number; arrival: Arrival } | null = null;

export function arrive(arrival: Arrival): void {
  last = { at: performance.now(), arrival };
}
export const arrival = (): Arrival | null => (last && performance.now() - last.at < FRESH_MS ? last.arrival : null);
export const zoomHeld = (): boolean => !!last && performance.now() - last.at < HOLD_MS;
