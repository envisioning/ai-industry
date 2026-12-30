import { asyncBufferFromUrl, parquetReadObjects } from "hyparquet";
import { z } from "zod";
import type { NewRow } from "../schema.ts";
import { Skipped, slug } from "../lib.ts";
import { modelEntity, modelId, modelName, orgNamed } from "../names.ts";
import { commit, emptyBatch, readPart, today } from "../store.ts";

const TOP = 50;
const Row = z.object({
  model_name: z.string().min(1), organization: z.string().nullable(), rating: z.number(), rating_lower: z.number().nullable(),
  rating_upper: z.number().nullable(), rank: z.coerce.number(), leaderboard_publish_date: z.iso.date(),
});
const url = (split: string) => `https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/refs%2Fconvert%2Fparquet/text/${split}/0000.parquet`;
const week = (d: string) => Math.floor((Date.parse(d) / 86_400_000 + 3) / 7);

const held = readPart("claims", "arena");
// The whole history once, then only the newest leaderboard.
const file = await asyncBufferFromUrl({ url: url(held.length ? "latest" : "full") });
const rows = (await parquetReadObjects({
  file, columns: [...Object.keys(Row.shape), "category"], filter: { category: { $eq: "overall" } },
})).map((r) => Row.parse(r));

// One leaderboard a week, the last one, so the record grows at a steady pace.
const pick = new Map<number, string>();
for (const { leaderboard_publish_date: d } of rows) if (d > (pick.get(week(d)) ?? "")) pick.set(week(d), d);
for (const c of held) if (c.published_at) { const w = week(c.published_at); if (pick.has(w)) pick.delete(w); }
const dates = new Set(pick.values());

const batch = emptyBatch(), skipped = new Skipped(), first = new Map<string, string>();
const labels = new Map<string, NewRow<"series">>();
rows.sort((a, b) => (a.leaderboard_publish_date < b.leaderboard_publish_date ? -1 : 1));
for (const r of rows) {
  const date = r.leaderboard_publish_date;
  if (!dates.has(date) || date > today()) continue;
  if (r.rank > TOP) { skipped.add(`a rating below rank ${TOP}`); continue; }
  const maker = r.organization ? orgNamed(r.organization) : undefined;
  if (!maker) skipped.add(`the maker link of ${r.organization || "a model without one"}, which is not a player yet`);
  const id = modelId(r.model_name), claim = `arena-text-${date}`, series = `${id}.arena-rating.${slug(r.model_name)}`;
  batch.entities.push(modelEntity(id, modelName(r.model_name), maker));
  // Arena respells labels ("muse-spark-1.2 (xhigh)", "Muse Spark 1.2 (xHigh)"). The newest spelling wins.
  labels.set(series, { id: series, entity_id: id, metric: "arena_rating", unit: "rating", variant: r.model_name, basis: "measured", cadence: "week", source_id: "arena-leaderboard" });
  batch.points.push({
    series_id: series, value: Math.round(r.rating * 10) / 10, period_start: date, period_end: date, claim_id: claim,
    ...(r.rating_lower !== null && r.rating_upper !== null ? { low: Math.round(r.rating_lower * 10) / 10, high: Math.round(r.rating_upper * 10) / 10 } : {}),
  });
  if (maker) {
    const link = `${maker.id}.makes.${id}`;
    if (!first.has(link)) { first.set(link, claim); batch.links.push({ id: link, from: maker.id, kind: "makes", to: id, valid_from: null, valid_to: null, claim_ids: [claim] }); }
  }
}
for (const d of dates) batch.claims.push({
  id: `arena-text-${d}`, says: `Arena published its text leaderboard on ${d}.`, basis: "measured", source_id: "arena-leaderboard",
  url: "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset", published_at: d,
});
batch.series = [...labels.values()];
const known = new Set(readPart("links", "arena").map((l) => l.id));
batch.links = batch.links.filter((l) => !known.has(l.id));
skipped.print("arena");
commit("arena", batch, { whole: false });
