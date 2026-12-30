import { z } from "zod";
import { get } from "../lib.ts";
import { coreWith } from "../names.ts";
import { commit, emptyBatch } from "../store.ts";

const URL = "https://openapi.twse.com.tw/v1/opendata/t187ap05_L";
const Row = z.object({
  出表日期: z.string().regex(/^\d{7}$/), 資料年月: z.string().regex(/^\d{5}$/), 公司代號: z.string(),
  "營業收入-當月營收": z.coerce.number(), "營業收入-上月營收": z.coerce.number(), "營業收入-去年當月營收": z.coerce.number(),
});

/** Days of a month counted from a Taiwan year, where 115 is 2026. */
function month(roc: string, back: number) {
  const m = (Number(roc.slice(0, 3)) + 1911) * 12 + Number(roc.slice(3)) - 1 - back;
  const y = Math.floor(m / 12), mm = (m % 12) + 1, p = (n: number) => String(n).padStart(2, "0");
  return { start: `${y}-${p(mm)}-01`, end: `${y}-${p(mm)}-${p(new Date(Date.UTC(y, mm, 0)).getUTCDate())}` };
}

const companies = new Map(coreWith("twse").map((e) => [e.ids.twse!, e]));
const batch = emptyBatch();
for (const raw of z.array(z.looseObject({ 公司代號: z.string() })).parse(await (await get(URL)).json())) {
  const e = companies.get(raw.公司代號);
  if (!e) continue;
  companies.delete(raw.公司代號);
  const r = Row.parse(raw), now = month(r.資料年月, 0), d = r.出表日期;
  const published = `${Number(d.slice(0, 3)) + 1911}-${d.slice(3, 5)}-${d.slice(5)}`;
  const claim = `twse-${e.id}-${now.end.slice(0, 7)}`, series = `${e.id}.revenue.month.filed`;
  batch.series.push({ id: series, entity_id: e.id, metric: "revenue", unit: "TWD", basis: "filed", cadence: "month", source_id: "twse-monthly-revenue" });
  batch.claims.push({
    id: claim, says: `${e.name} reported its revenue of ${now.end.slice(0, 7)} to the Taiwan Stock Exchange.`, basis: "filed",
    source_id: "twse-monthly-revenue", url: URL, published_at: published,
  });
  // The file gives thousands of dollars, and the same row holds the month before and the same month a year ago.
  for (const [back, key] of [[0, "營業收入-當月營收"], [1, "營業收入-上月營收"], [12, "營業收入-去年當月營收"]] as const) {
    const p = month(r.資料年月, back);
    batch.points.push({ series_id: series, value: r[key] * 1000, period_start: p.start, period_end: p.end, claim_id: claim });
  }
}
if (companies.size) throw new Error(`Not in the Taiwan file: ${[...companies.values()].map((e) => e.id).join(", ")}`);
commit("twse", batch, { whole: false });
