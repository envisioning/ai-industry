import { z } from "zod";
import { get, Skipped, slug } from "../lib.ts";
import { modelEntity, modelId, modelName, orgOnOpenRouter } from "../names.ts";
import { commit, emptyBatch, readPart, today } from "../store.ts";

const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error("OPENROUTER_API_KEY is not set");
const Body = z.object({ data: z.array(z.object({
  date: z.iso.date(), model_permaslug: z.string(), total_tokens: z.string().regex(/^\d+$/),
})) });

const back = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
// A year on the first run, then the last thirty days, so a missed run heals itself.
const start = readPart("claims", "openrouter").length ? back(30) : back(364);
const res = await get(`https://openrouter.ai/api/v1/datasets/rankings-daily?start_date=${start}&end_date=${back(1)}`, {
  headers: { Authorization: `Bearer ${key}` },
});
const batch = emptyBatch(), skipped = new Skipped();
const days = new Set<string>();
for (const r of Body.parse(await res.json()).data) {
  // The current day is not over, so its count still grows.
  if (r.date >= today()) { skipped.add("a day that is not over"); continue; }
  if (!r.model_permaslug.includes("/")) { skipped.add("the sum of all other models"); continue; }
  const maker = orgOnOpenRouter(r.model_permaslug.split("/")[0]!);
  const id = modelId(r.model_permaslug), claim = `openrouter-${r.date}`;
  const series = `${id}.openrouter-tokens.${slug(r.model_permaslug)}`;
  if (!maker) skipped.add(`the maker link of ${r.model_permaslug.split("/")[0]}, which is not a player yet`);
  days.add(r.date);
  batch.entities.push(modelEntity(id, modelName(r.model_permaslug.replace(/^.*\//, "").replace(/:.*$/, "")), maker));
  batch.series.push({ id: series, entity_id: id, metric: "openrouter_tokens", unit: "tokens", variant: r.model_permaslug, basis: "measured", cadence: "day", source_id: "openrouter-rankings" });
  batch.points.push({ series_id: series, value: Number(r.total_tokens), period_start: r.date, period_end: r.date, claim_id: claim });
  if (maker) batch.links.push({ id: `${maker.id}.makes.${id}`, from: maker.id, kind: "makes", to: id, valid_from: null, valid_to: null, claim_ids: [claim] });
}
for (const d of days) batch.claims.push({
  id: `openrouter-${d}`, says: `OpenRouter counted the tokens of its most used models on ${d}.`, basis: "measured",
  source_id: "openrouter-rankings", url: "https://openrouter.ai/rankings", published_at: d,
});
// One claim is enough to prove who makes a model: the first day we saw it.
const first = new Map<string, (typeof batch.links)[number]>();
for (const l of batch.links) if (!first.has(l.id) || l.claim_ids[0]! < first.get(l.id)!.claim_ids[0]!) first.set(l.id, l);
const known = new Set(readPart("links", "openrouter").map((l) => l.id));
batch.links = [...first.values()].filter((l) => !known.has(l.id));
skipped.print("openrouter");
commit("openrouter", batch, { whole: false });
