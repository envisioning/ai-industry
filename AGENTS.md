# AI industry: rules for agents

A public dataset. Everything here is read by people and machines we do not know.

- Public facts only. Never add anything from clients, meetings, mail, private maps or paid databases.
- No fact without a claim, no claim without a source in `sources.json` and a link. No estimates of our own.
- Import only from sources with `mode: "open"`. For `cite_only` sources, write one fact and one short quote by hand.
- An importer owns its parts of each table (`data/<table>/<part>.jsonl`). Never edit them by hand. `core.jsonl` is made by hand.
- Never delete or rewrite a published claim. Add a new one and set `replaced_by`, or set `withdrawn`. `commit()` in `src/store.ts` does this for importers.
- `terms_changed_at` on a source stops its imports. Read the terms page, correct `licence` and `terms_quote`, then clear the field.
- A source with `quotes_by: "hand"` forbids scripts in its terms. Never read it with a script. Open the page yourself and copy the one quote.
- Read the terms of a source before the first script reads a page of it.
- When a site refuses the script, stop. Never disguise it. Use a copy the company hosts elsewhere, or leave the link out.
- A link says no more than its page. When the page covers only part of an entity or an older year, set `scope`. A plan is not a `runs_on`. Check who speaks a quote: a partner in a press release is not the company.
- When no public page states a link, leave it out. Never infer one.
- `powers` holds only products that act for one person, in that person's own accounts, and finish a task without a prompt at each step. No coding agents, no company agents.
- A power needs a page that names it. Never conclude one power from another. When a maker withdraws a power, set `status` to `ended`, with `valid_to` only when a source gives the day. A change of permission is a new row.
- People only in their public roles. No share prices.
- One id per model across sources: `modelId` in `src/names.ts`. The label a source used stays in the series `variant`.
- When parts disagree on a name, prefer core, then Epoch, then Arena, then OpenRouter.
- A second run of an importer must report 0 new and 0 changed claims.

## Commands

- `pnpm check`: types, schema, references, attribution. This is the gate for every change.
- `pnpm quotes`: checks the hand-made claims against their pages. Run it after a change to `core`.
- `pnpm moved --write`: rebuilds `views/moved.json` after a change to `data` or `sources.json`. `pnpm check` fails while it is stale.
- `pnpm trace <from> <to>`: shows the shortest supply chains between two ids, and their claims.
- `pnpm terms`: looks for the licence sentence of each source.
- `pnpm attribution`: writes `ATTRIBUTION.md` after a change to `sources.json`.
- `pnpm import:<source>`: `import:openrouter` needs `OPENROUTER_API_KEY`.

## Traps

- `www.sec.gov` can refuse scripts. `data.sec.gov` serves the figures.
- The investor sites of TSMC, ASML, CoreWeave, Micron and Broadcom refuse scripts. Annual reports as PDF on a company host work.
- Epoch uses one record id for more than one date, so claim ids hold the date.
- Arena changes the spelling of model labels. The newest spelling wins and the series id stays.
- OpenRouter serves at most 366 days per request.
- Taiwan publishes the revenue of a month around the 10th of the next month.
