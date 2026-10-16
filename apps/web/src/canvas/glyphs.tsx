// One glyph per primitive. Shape, not colour, carries type.

import { TOOLKIT_ICONS } from "@argus/core";

export const GLYPH = {
  query:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="5" cy="5" r="3.3"/><path d="M7.5 7.5 10.5 10.5" stroke-linecap="round"/></svg>',
  source:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 1.5h4.5l2.5 2.5v6.5h-7z"/><path d="M7 1.5V4h2.5"/></svg>',
  extract:
    '<svg class="glyph" viewBox="0 0 12 12" fill="currentColor"><path d="M2 3h3v3.2c0 1.7-.9 2.7-2.4 3l-.3-.9c.8-.3 1.1-.8 1.1-1.6H2zM7 3h3v3.2c0 1.7-.9 2.7-2.4 3l-.3-.9c.8-.3 1.1-.8 1.1-1.6H7z"/></svg>',
  transform:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4 2.5 1.5 6 4 9.5M8 2.5 10.5 6 8 9.5"/></svg>',
  choice:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M6 1.2 10.8 6 6 10.8 1.2 6z"/></svg>',
  effect:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2 10 10 2M5 2h5v5"/></svg>',
  artifact:
    '<svg class="glyph" viewBox="0 0 12 12" fill="currentColor"><rect x="1.5" y="1.5" width="9" height="9" rx="2"/></svg>',
  thought:
    '<svg class="glyph" viewBox="0 0 12 12" fill="currentColor"><circle cx="3" cy="6" r="1.2"/><circle cx="6" cy="6" r="1.2"/><circle cx="9" cy="6" r="1.2"/></svg>',
  integration:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4.5 1.5v2.5M7.5 1.5v2.5M3 4h6v2a3 3 0 0 1-6 0zM6 9v2"/></svg>',
  skill:
    '<svg class="glyph" viewBox="0 0 12 12" fill="currentColor"><path d="M6.8 1 2.5 6.8h3L4.9 11l4.6-6H6.4z"/></svg>',
  agent:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="1.5" width="9" height="9" rx="2"/><rect x="4" y="4" width="4" height="4" rx="1"/></svg>',
  question:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4.2 4.3a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4"/><circle cx="6" cy="9.6" r=".5" fill="currentColor"/></svg>',
  plan: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4.5 3h6M4.5 6h6M4.5 9h4M1.8 3h.4M1.8 6h.4M1.8 9h.4"/></svg>',
  todo: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="1.5" width="9" height="9" rx="2"/><path d="M3.8 6.1 5.3 7.6 8.3 4.5"/></svg>',
  attach:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M9.6 5.6 5.9 9.3a2.3 2.3 0 0 1-3.3-3.3l4-4a1.5 1.5 0 0 1 2.2 2.2l-4 4a.8.8 0 0 1-1.1-1.1l3.6-3.6"/></svg>',
  mic: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="4.3" y="1" width="3.4" height="6" rx="1.7"/><path d="M2.5 5.8a3.5 3.5 0 0 0 7 0M6 9.3V11"/></svg>',
  consult:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.5 2.5h6v4h-3l-2 1.6V6.5h-1z"/><path d="M7.5 4.5h3v4h-1v1.5L7.8 8.5H5.5V6.5"/></svg>',
  send: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10V2M2.6 5.4 6 2l3.4 3.4"/></svg>',
  chevron:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 4.8 2.5 2.5 2.5-2.5"/></svg>',
  // toolkit icons (core TOOLKIT_ICONS): what `/setup` may give an integration
  ticket:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.5 3h9v1.8a1.2 1.2 0 0 0 0 2.4V9h-9V7.2a1.2 1.2 0 0 0 0-2.4z"/><path d="M7 3.5v5" stroke-dasharray="1 1"/></svg>',
  mail: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><rect x="1.5" y="2.5" width="9" height="7" rx="1.2"/><path d="m2 3.2 4 3 4-3"/></svg>',
  chat: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.8 2.2h8.4v5.6H5L2.8 9.8v-2h-1z"/></svg>',
  calendar:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="1.5" y="2.5" width="9" height="8" rx="1.2"/><path d="M1.5 5h9M4 1.5v2M8 1.5v2"/></svg>',
  doc: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.5 1.5h4.5l2.5 2.5v6.5h-7z"/><path d="M4.3 6.2h3.4M4.3 8.2h3.4"/></svg>',
  database:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3"><ellipse cx="6" cy="2.8" rx="4" ry="1.4"/><path d="M2 2.8v6.4c0 .8 1.8 1.4 4 1.4s4-.6 4-1.4V2.8M2 6c0 .8 1.8 1.4 4 1.4S10 6.8 10 6"/></svg>',
  code: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 3.5 1.5 6 4 8.5M8 3.5 10.5 6 8 8.5M6.8 2.2 5.2 9.8"/></svg>',
  chart:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M1.5 10.5h9M3 8.5V6M6 8.5V2.5M9 8.5V4.5"/></svg>',
  search:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="5" cy="5" r="3.3"/><path d="M7.5 7.5 10.5 10.5" stroke-linecap="round"/></svg>',
  link: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M5 7 7 5M4.2 5.6 3 6.8a1.7 1.7 0 0 0 2.4 2.4l1.2-1.2M7.8 6.4 9 5.2a1.7 1.7 0 0 0-2.4-2.4L5.4 4"/></svg>',
  cloud:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M3.4 9.2a2.2 2.2 0 0 1-.3-4.4 3 3 0 0 1 5.8.4 2 2 0 0 1-.3 4z"/></svg>',
  user: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="6" cy="4" r="2.2"/><path d="M2 10.5a4 4 0 0 1 8 0"/></svg>',
  bell: '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M3 8.5V5.5a3 3 0 0 1 6 0v3l1 1H2z"/><path d="M5 10.5h2" stroke-linecap="round"/></svg>',
  slash:
    '<svg class="glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M8 1.5 4 10.5"/></svg>',
  play: '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M3 1.8v8.4L10 6z"/></svg>',
  pause:
    '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><rect x="2.5" y="2" width="2.6" height="8" rx=".6"/><rect x="6.9" y="2" width="2.6" height="8" rx=".6"/></svg>',
  replay:
    '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 7a4.5 4.5 0 1 0 1.4-3.3"/><path d="M2.5 1.8v2.4h2.4"/></svg>',
  stop: '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><rect x="2.5" y="2.5" width="7" height="7" rx="1.2"/></svg>',
  sun: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="7" cy="7" r="2.6"/><path d="M7 1v1.4M7 11.6V13M1 7h1.4M11.6 7H13M2.8 2.8l1 1M10.2 10.2l1 1M2.8 11.2l1-1M10.2 3.8l1-1"/></svg>',
  moon: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M11.8 8.6A5 5 0 0 1 5.4 2.2a5 5 0 1 0 6.4 6.4z"/></svg>',
  auto: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7" cy="7" r="5.2"/><path d="M7 1.8v10.4A5.2 5.2 0 0 0 7 1.8z" fill="currentColor"/></svg>',
} as const;
export type GlyphName = keyof typeof GLYPH;

/** The glyph for a toolkit icon name, or undefined for one this build does not know. */
export const toolkitGlyph = (icon: string | undefined): GlyphName | undefined =>
  icon && icon in GLYPH && (TOOLKIT_ICONS as readonly string[]).includes(icon) ? (icon as GlyphName) : undefined;

export function Glyph({ name, className }: { name: GlyphName; className?: string }) {
  return (
    <span
      className={`glyph-wrap ${className ?? ""}`}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: GLYPH[name] }}
    />
  );
}

/** CSS colour token for each kind, shared by the legend and timeline ticks. */
export const KIND_COLOR: Record<string, string> = {
  query: "--agent",
  source: "--ink",
  extract: "--muted",
  transform: "--transform",
  choice: "--mixed",
  effect: "--effect",
  artifact: "--agent",
  thought: "--faint",
  control: "--no",
  integration: "--integration",
  skill: "--mixed",
  agent: "--agent",
  question: "--gate",
  plan: "--gate",
  todo: "--muted",
  attach: "--muted",
  mic: "--muted",
  consult: "--integration",
};
