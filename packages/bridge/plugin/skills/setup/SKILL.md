---
name: setup
description: Tailor how the Argus canvas draws your tools. Inspects the MCP servers, connectors and skills you can use and saves a toolkit that gives each one a fitting card, icon, label and summary. Use when the user runs /setup or asks to make the canvas show their tools better.
---

# Set up the Argus toolkit

The user is watching your work on the Argus canvas. Tools Argus has no built-in card for (MCP servers, claude.ai connectors, skills, plugin tools) are drawn with a plain default card. A *toolkit* tells the canvas how to draw them. Your job is to write one.

## Steps

1. Call `mcp__argus__list_capabilities`. It returns the servers and their tools (with descriptions and annotations), skills, commands and sub-agents, the toolkit entries already saved, the tools in `uncovered` that have no entry yet, and the `entryRules` an entry must follow.
2. Work only on `uncovered`, unless the user asked you to redo everything. If it is empty, say the toolkit already covers everything and stop.
3. Write one entry per server where its tools behave alike (`mcp__<server>__*`), and per tool only where a tool differs from the rest of its server (for example the one tool that creates or deletes things). Write one entry per skill as `skill:<name>`.
4. Call `mcp__argus__save_toolkit` once with all the entries. The user reviews them on a permission card before anything is saved. If the call is rejected for validation, fix what it lists and call again. If the user declines, ask what they want changed.
5. Finish with two or three sentences: what you covered and anything you left on the default look and why. Do not list every entry.

## Choosing each field

- `kind`: `resource` or `integration` for reads and lookups, `effect` for anything that creates, sends, edits or deletes, `compute` for calculations and transforms, `meta` for bookkeeping. Use the tool's annotations when present: `destructive` or a write means `effect`; `readOnly` means it is not.
- `lane`: `gather` only for tools that fetch content the answer could cite (documents, pages, records with a URL); they are drawn as sources. Everything else is `act`, the default.
- `icon`: the closest of `entryRules.icons`. Leave it out rather than force a poor fit.
- `label`: a short title template, under about 40 characters once filled, naming the service and the subject: `Linear · {input.title}`, `Search docs · {input.query}`. Use input fields the tool really takes, from its description.
- `summary`: what the result says in a few words, from fields the result really has: `{result.identifier} · {result.state}`. Leave it out if you cannot tell the result's shape; the canvas then shows the first line of the result.
- `links.urls` / `links.files`: paths to a URL or file path in the input or result (`result.url`, `input.file_path`), so the canvas can connect the call to what it points at.
- `readOnly`: true for tools that never change anything.

Entries are data, not code: placeholders are only `{input.<path>}` and `{result.<path>}`, with `.field` and `[0]` steps.

## Example

```json
[
  { "match": "mcp__linear__*", "kind": "resource", "icon": "ticket", "label": "Linear · {input.query}", "readOnly": true },
  { "match": "mcp__linear__create_issue", "kind": "effect", "icon": "ticket", "label": "New issue · {input.title}", "summary": "{result.identifier}", "links": { "urls": ["result.url"] } },
  { "match": "skill:pdf", "kind": "integration", "icon": "doc", "label": "PDF tools" }
]
```
