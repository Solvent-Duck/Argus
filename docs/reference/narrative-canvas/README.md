# Narrative Canvas

A canvas that draws what an AI agent does while it works, next to the chat. It reads Claude Code's event stream and turns each event into one of a small set of shapes, so you can see at a glance how an answer was put together: what was searched, what was read, which sources agreed, what was computed, and which numbers made it into the answer.

It is passive. The agent works as it normally would. The only extra request is two rare markers (below).

## Run it

You need Node 18 or later and Claude Code (`claude`) installed and signed in.

```sh
node bridge.mjs                       # open http://localhost:8787
node bridge.mjs "Is oil and gas a good sector to invest in right now?"
```

Type a question in the chat box, or pass one on the command line. Every run is saved to `runs/` and appears in the run menu for replay.

Optional flags:

| Flag | Effect |
| --- | --- |
| `--allow-code` | lets the agent run `python3` for calculations (shown as Computation) |
| `--allow-write` | lets the agent write files in its work folder (shown as Changed files) |
| `--port 8787` | port to serve on |
| `--no-stance` | turn off source scoring |
| `--stance-model claude-haiku-5-5` | model used for source scoring |

By default the agent can only search, fetch pages and read files. Each run works in its own folder under `runs/work/`.

**Source scoring** needs `ANTHROPIC_API_KEY` in the environment. When set, a small model reads each fetched source and labels where it stands on each claim the agent is weighing (support, dispute, mixed or silent) and which organization the data really comes from. That is what fills the tally on each claim card, including the count of independent sources. Without a key, everything else still works and the tallies stay empty.

To replay any recording, choose it from the run menu or drop a `.jsonl` file onto the page. Raw output from `claude -p --output-format stream-json --verbose` works too; it just has no timing, so events play at an even pace.

## What you see

| Shape | Meaning | Drawn from |
| --- | --- | --- |
| Pill | Search | `WebSearch`, `Grep`, `Glob` calls |
| Dot | A search result (filled once read) | the search result |
| Page card | A source the agent read | `WebFetch`, `Read` |
| Quote chip | The passage it pulled | the fetch result |
| Diamond card | A claim being weighed, with its tally | `[[axis: …]]` marker plus source scoring |
| Notched box | A computation | `Bash` and other tools |
| Dashed box | A change to files | `Write`, `Edit`, or a shell command that writes |
| Blue card | A key figure in the answer | `[[fig: …]]` marker |
| Dark bubble, then a grey dot | Thinking | thinking blocks (Claude Code returns these in summary form) |

The canvas fills left to right in four columns: searches, sources read, claims weighed, and work and results. The agent's cursor moves to whatever it is working on. Once the agent starts weighing a claim, finished searches fold down so the sources and claims take focus.

Each key figure shows where it came from. If its source was read, the card says so and links to it. If the source only appeared in search results, the card is marked amber. If it points at nothing the agent saw, it is marked red as untraced. This is the one place the canvas checks accuracy.

In the chat, point at a sentence to light up the sources behind it on the canvas. Point at a source card to find the sentences it fed.

## The two markers

The bridge adds a short instruction to Claude Code's system prompt asking for:

- `[[axis: <claim>]]` on its own line when the agent settles on a claim worth weighing sources against (at most four per run);
- `[[fig: <label> | <value> | <source url or tool:<id>>]]` after a paragraph in the final answer that uses a key figure (at most six).

The canvas removes both from the text you read. Everything else comes from the stream as it is.

## Files

- `bridge.mjs`: runs Claude Code, streams events to the page over server-sent events, records runs, scores sources. No dependencies.
- `canvas.html`: the page. Self-contained apart from D3 and Google Fonts. Opens on a recorded sample run.
- `src/canvas.src.html` and `build.mjs`: the page source; `node build.mjs` writes `canvas.html` with the sample run inlined.
- `runs/sample-oil-gas.jsonl`: the sample. Its sources, titles and figures come from real searches made on October 14, 2026; the timing and thinking text were written to match.

## Known limits

- Search results are parsed from the text Claude Code returns for `WebSearch` (the `Links: [...]` list). If that format changes, the parser falls back to any URLs in the text.
- Layout is tuned for runs of up to about a dozen searches and twenty sources. Larger runs still work but get tall.
- The tally counts only sources the agent read, not every search result.
- Stance labels are a small model's reading. Claim cards show them as counts, and each source card shows the origin the model assigned, so you can check either.
