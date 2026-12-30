import { z } from "zod";
import { get, Skipped } from "../lib.ts";
import { coreWith } from "../names.ts";
import { commit, emptyBatch } from "../store.ts";
import { setTimeout as sleep } from "node:timers/promises";

const SINCE = "2018-01-01";
const Fact = z.object({
  start: z.iso.date().optional(), end: z.iso.date(), val: z.number(),
  accn: z.string(), form: z.string(), filed: z.iso.date(),
});
const Facts = z.object({ facts: z.record(z.string(), z.record(z.string(), z.object({ units: z.record(z.string(), z.array(Fact)) }))) });

// The first tag that covers a period wins. Companies changed tags when the revenue standard changed in 2018.
const METRICS = {
  revenue: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "Revenue"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"],
  rd_expense: ["ResearchAndDevelopmentExpense"],
} as const;
// Reporting currency. Filings also hold a US dollar translation, which is not the company's own figure.
const CURRENCY: Record<string, string> = { tsmc: "TWD", asml: "EUR", alibaba: "CNY", baidu: "CNY" };

const FORMS = /^(10-Q|10-K|20-F|40-F|6-K|S-1|F-1|8-K)(\/A)?$/;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000 + 1;
function cadence(form: string, start: string, end: string): "quarter" | "year" | "year_to_date" | null {
  const n = days(start, end);
  if (n >= 80 && n <= 100) return "quarter";
  if (n >= 350 && n <= 380) return form.startsWith("10-Q") ? null : "year";
  if (n >= 165 && n <= 290) return "year_to_date";
  return null;
}

const batch = emptyBatch(), skipped = new Skipped();
for (const company of coreWith("sec")) {
  const cik = company.ids.sec!;
  const { facts } = Facts.parse(await (await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`)).json());
  await sleep(150);
  const tags = { ...facts["ifrs-full"], ...facts["us-gaap"] };
  const unit = CURRENCY[company.id] ?? "USD";
  let found = 0;
  for (const [metric, names] of Object.entries(METRICS)) {
    const taken = new Set<string>();
    for (const tag of names) {
      const periods = new Map<string, z.infer<typeof Fact>[]>();
      for (const f of tags[tag]?.units[unit] ?? []) {
        if (!f.start || f.end < SINCE || !FORMS.test(f.form)) continue;
        const key = `${f.start} ${f.end}`;
        if (!taken.has(key)) periods.set(key, [...(periods.get(key) ?? []), f]);
      }
      for (const [key, rows] of periods) {
        taken.add(key);
        rows.sort((a, b) => (a.filed + a.accn < b.filed + b.accn ? -1 : 1));
        const kind = rows.map((r) => cadence(r.form, r.start!, r.end)).find(Boolean);
        if (!kind) { skipped.add("a period that is not a quarter, a year or a year to date"); continue; }
        const id = `${company.id}.${metric}.${kind}.filed`;
        batch.series.push({ id, entity_id: company.id, metric, unit, basis: "filed", cadence: kind, source_id: "sec-edgar" });
        let last: number | undefined;
        // A later filing repeats old periods. Keep it only when it restates the figure.
        for (const r of rows) {
          if (r.val === last) continue;
          last = r.val;
          const claim = `sec-${company.id}-${r.accn}`;
          batch.claims.push({
            id: claim, says: `${company.name} filed form ${r.form} on ${r.filed}.`, basis: "filed", source_id: "sec-edgar",
            url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${r.accn.replaceAll("-", "")}/`, published_at: r.filed,
          });
          batch.points.push({ series_id: id, value: r.val, period_start: r.start!, period_end: r.end, claim_id: claim });
          found++;
        }
      }
    }
  }
  console.log(`${company.id}: ${found} figures`);
}
skipped.print("sec");
commit("sec", batch, { whole: false });
