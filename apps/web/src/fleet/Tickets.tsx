// A repository's tickets as a flow, what blocks what from left to right. A ticket an agent is on goes to that agent; any
// other opens. Its number always opens the ticket itself.

import { type Addresses, statusLine, TICKET, type TicketCard, type TicketFlow, type TicketList } from "@argus/core";
import { Glyph } from "../canvas/glyphs.tsx";
import { lookInto, useApp } from "../engine/store.ts";

export function TicketFlowView({
  flow,
  list,
  repo,
  at,
  now,
  onToggle,
}: {
  flow: TicketFlow & { x: number; y: number };
  list: TicketList;
  repo: string;
  at: Addresses;
  now: number;
  onToggle: (key: string) => void;
}) {
  const facts = [
    [list.about, list.source].filter(Boolean).join(" in "),
    `${flow.done} of ${flow.total}${list.more ? "+" : ""} done`,
  ];
  return (
    <section
      className="tickets"
      aria-label="Tickets"
      style={{ transform: `translate(${flow.x}px, ${flow.y}px)`, width: flow.w, height: flow.h }}
    >
      <h3>
        Tickets <span>{facts.join(", ")}</span>
      </h3>
      <svg className="lines" aria-hidden="true">
        {flow.edges.map((e) => (
          <path key={e.id} d={e.d} className={e.live ? "live" : ""} />
        ))}
      </svg>
      {flow.cards.map((c) => (
        <Card key={c.ticket.id} c={c} repo={repo} at={at.write({ repo, ticket: c.ticket.id })} now={now} />
      ))}
      {flow.more > 0 && (
        <button
          type="button"
          className="row-more"
          style={{ left: 0, top: flow.h - 28 }}
          aria-expanded={false}
          onClick={() => onToggle(flow.toggle)}
        >
          {`${flow.more} more ${flow.more === 1 ? "ticket" : "tickets"}`}
        </button>
      )}
    </section>
  );
}

function Card({ c, repo, at, now }: { c: TicketCard; repo: string; at: string; now: number }) {
  const { ticket: t, agents } = c;
  const [agent] = agents;
  const looked = useApp((s) => !!s.look && "ticket" in s.look && s.look.ticket === t.id);
  const tone = agent && agent.attention !== "idle" ? agent.attention : t.kind;
  const others = agents.length > 1 ? `, +${agents.length - 1}` : "";
  const open = () => lookInto({ repo, ticket: t.id });
  return (
    <div
      data-at={at}
      className={`ticket ${tone}${looked ? " selected" : ""}`}
      style={{ left: c.x, top: c.y, width: TICKET.w, height: TICKET.h }}
    >
      <button
        type="button"
        className="ticket-go"
        title={agent ? `${t.title}\nGo to ${agent.session.title}` : t.title}
        onClick={() => (agent ? lookInto({ session: agent.session.id }) : open())}
      >
        <b>{t.title}</b>
        <span>{agent ? `${statusLine(agent, now)}${others}` : t.state}</span>
      </button>
      <button type="button" className="ticket-id" title={`Open ${t.id}`} onClick={open}>
        <Glyph name={t.kind === "done" ? "todo" : "ticket"} />
        {t.id}
      </button>
    </div>
  );
}
