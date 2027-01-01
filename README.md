# AI industry

An open, dated record of who makes, funds, supplies, uses and regulates AI. People can read it, and AI systems can use it to learn about the industry that builds them.

It runs from the machines that print chips to the products people use: chip makers, data centers, labs, models, investors and rules, in the United States, China, Taiwan, Europe and elsewhere. Every fact names its source and the day we learned it.

The record is not complete. Chinese companies are thin, because fewer of them publish data under an open license. A gap means we have no open source for it yet, and nothing more than that.

## Read the data

Each table is a folder in `data/`, with one JSON object per line. The files in a folder are parts of the same table, one per source. `core.jsonl` holds what we wrote by hand.

| Table | One row is |
| --- | --- |
| `entities` | A company, lab, investor, model, chip, data center, product, rule or public body |
| `links` | A relation between two entities, such as makes, designs, owns or hosts |
| `events` | Something that happened on a day |
| `series` | One measure of one entity, from one source |
| `points` | One number in a series, for one period |
| `powers` | One thing a personal agent can do for a person, such as pay or send mail, with the permission it needs and the day it started |
| `claims` | The statement behind a link, event, number or power, with its source, link and dates |

`sources.json` lists the sources and their licenses. `metrics.json` says what each measure means. `src/schema.ts` defines every field.

To load it with DuckDB:

```sql
SELECT e.name, p.period_end, p.value, s.unit
FROM 'data/points/*.jsonl' p
JOIN 'data/series/*.jsonl' s ON s.id = p.series_id
JOIN 'data/entities/core.jsonl' e ON e.id = s.entity_id
JOIN 'data/claims/*.jsonl' c ON c.id = p.claim_id
WHERE s.metric = 'revenue' AND s.cadence = 'quarter'
  AND c.replaced_by IS NULL AND c.withdrawn IS NULL
ORDER BY e.name, p.period_end;
```

## Personal agents

`powers` follows products that act for one person, in that person's own accounts, and can finish a task without a prompt at each step. A product enters on the day it passes that rule. Coding agents and agents made for a company stay out.

It starts with six: Muse, ChatGPT, Gemini, Claude, Microsoft Copilot and Doubao. The rows say what the makers and the press state. We did not test the agents. A missing row means we found no source, not that the agent cannot do it.

`pnpm -s grid` prints the same rows as one grid of products against powers.

## Read the numbers with care

Every claim and series has a `basis`:

- `filed`: in a filing or an official publication
- `measured`: counted by the service that publishes it
- `company_claim`: said by the company about itself
- `estimate`: worked out by a research group, often with a range in `low` and `high`
- `reported`: published by the press

We make no estimates of our own. When two sources disagree, both stay in the record.

A number can change after we record it. The old claim then stays, and its `replaced_by` points to the new one. When a source drops a statement, the claim is marked `withdrawn`. For the current value, use the claims where both fields are empty.

Some things to know before you compare:

- A US company files its last quarter only inside the full year, so that quarter is missing from the quarterly series.
- Fiscal years differ. Use `period_start` and `period_end`, not the name of a quarter.
- OpenRouter is one service. Its token counts show what its users choose, which is not the whole market.
- Metrics ending in `_planned` are about the future.
- An entity can appear in more than one part, with a different spelling of its name. Join on `id`.

The record holds no share prices, and names people only in their public roles.

## What moved

`views/moved.json` lists the series that moved unusually against their own past, and the events of the 90 days before its `as_of` date. It holds OpenRouter token shares by maker (the last 30 days against the 30 before), and filed revenue and capital spending against the same period a year earlier. A series with fewer than eight earlier changes is in `new`, without a rank. `pnpm -s moved` prints the file and `pnpm moved --write` writes it.

## Reuse it

The data is licensed under [CC BY 4.0](LICENSE-DATA). Credit "Envisioning, envisioning.com" and keep the credit lines in [ATTRIBUTION.md](ATTRIBUTION.md) for the sources whose rows you use. The code is under the [MIT license](LICENSE).

## Follow a chain

`pnpm trace` shows what one entity depends on, down to another, with the claim behind each step:

```sh
pnpm trace chatgpt asml
```

The same works for `claude`, `gemini`, `grok`, `muse`, `mistral`, `nebius`, `qwen`, `doubao` and `model-deepseek-v4-1-flash`. Some links hold for only part of an entity, such as the business plans of a product. Their `scope` says which part. A chain shows who supplies whom. It does not show which chip answered a given question. We have found no public source for that.

## Correct it

Open an issue with the `id` of the row and a link to a public page that shows the right value.

## Run it

You need Node 24 and pnpm.

```sh
pnpm install
pnpm check
pnpm import:sec
```

The scheduled jobs in `.github/workflows` refresh each source and commit only when the check passes.

Made by [Envisioning](https://envisioning.com).
