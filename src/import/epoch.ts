import type { Basis, NewRow } from "../schema.ts";
import { amount, csv, get, isDay, num, Skipped, slug } from "../lib.ts";
import { modelEntity, modelId, modelName, orgNamed, thingNamed } from "../names.ts";
import { commit, emptyBatch, today, type Batch } from "../store.ts";

type Rec = Record<string, string>;
const load = async (file: string) => csv(await (await get(`https://epoch.ai/data/${file}.csv`)).text());
const link = (s: string | undefined) => { try { return /^https?:/.test(s ?? "") ? new URL(s!.split(/\s/)[0]!).href : null; } catch { return null; } };
const usd = (n: number) => `$${amount(n)}`;
const short = (n: number) => {
  const [size, word] = n >= 1e12 ? [1e12, "trillion"] as const : n >= 1e9 ? [1e9, "billion"] as const : [1e6, "million"] as const;
  return `$${Number((n / size).toPrecision(3))} ${word}`;
};
/** A round as a headline. The exact amounts stay in its claim. */
const roundTitle = (name: string, r: Rec) => {
  const equity = num(r["Funding (equity)"]), debt = num(r["Funding (debt)"]), valuation = num(r["Valuation (post-money)"]);
  const sum = [equity && `${short(equity)}${debt ? " in equity" : ""}`, debt && `${short(debt)} in debt`].filter(Boolean).join(" and ");
  const what = r.Type === "Secondary" ? `${name} share sale${sum && ` of ${sum}`}` : sum ? `${name} raises ${sum}` : `${name} closes a funding round`;
  return valuation ? `${what}, valued at ${short(valuation)}` : what;
};

const [revenue, usage, staff, funding, compute, hardware, chipTypes, sales, owners, sites, timeline, notable, frontier] = await Promise.all([
  "ai_companies_revenue_reports", "ai_companies_usage_reports", "ai_companies_staff_reports", "ai_companies_funding_rounds",
  "ai_companies_compute_spend", "ml_hardware", "ai_chip_sales_chip_types", "ai_chip_sales_timelines_by_chip",
  "ai_chip_owners_cumulative_by_designer", "data_centers/data_centers", "data_centers/data_center_timelines",
  "notable_ai_models", "frontier_ai_models",
].map(load)) as [Rec[], Rec[], Rec[], Rec[], Rec[], Rec[], Rec[], Rec[], Rec[], Rec[], Rec[], Rec[], Rec[]];

type Claim = Batch["claims"][number];
type Pt = { series: NewRow<"series">; value: number; start: string; end: string; low?: number | null; high?: number | null };
function put(b: Batch, claim: Claim, pts: Pt[]) {
  b.claims.push(claim);
  for (const p of pts) {
    b.series.push(p.series);
    b.points.push({
      series_id: p.series.id, value: p.value, period_start: p.start, period_end: p.end, claim_id: claim.id,
      ...(p.low != null && p.high != null ? { low: p.low, high: p.high } : {}),
    });
  }
}
const serie = (entity_id: string, metric: string, unit: string, basis: Basis, cadence: NewRow<"series">["cadence"], source_id: string, variant: string | null = null): NewRow<"series"> => ({
  id: [entity_id, metric, variant && slug(variant), cadence, basis, source_id].filter(Boolean).join("."),
  entity_id, metric, unit, variant, basis, cadence, source_id,
});

const back = (end: string, months: number) => {
  const d = new Date(`${end}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1); d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
};

// ---- Companies ----
{
  const b = emptyBatch(), out = new Skipped(), src = "epoch-companies";
  /** Epoch names who said it. A figure that only the press reports is not a company claim. */
  const basisOf = (r: Rec): Basis => ((r["Source type"] || r["Source Type"] || "").includes("Company disclosure") ? "company_claim" : "reported");
  const claimOf = (kind: string, r: Rec, basis: Basis, says: string): Claim => ({
    id: `epoch-${kind}-${slug(r.Company!)}-${slug(r.Id!)}-${r.Date || r["Close date"]}`, says, basis, source_id: src,
    url: link(r["Source 1"]) ?? "https://epoch.ai/data/ai-companies", published_at: isDay(r["Report date"]) ? r["Report date"]! : null,
  });
  /** The company and the date, or null with the reason counted. */
  const usable = (r: Rec, date: string | undefined) => {
    const org = orgNamed(r.Company!);
    if (!org) { out.add(`company ${r.Company} is not a player yet`); return null; }
    if (!isDay(date)) { out.add("no date"); return null; }
    if (date > (isDay(r["Report date"]) ? r["Report date"]! : today())) { out.add("a forecast: the period ends after the report"); return null; }
    return org;
  };

  for (const r of revenue) {
    const org = usable(r, r.Date);
    if (!org) continue;
    const type = r["Annualized revenue type"]!, date = r.Date!;
    const variant = r.Scope === "Full company" ? null : r.Scope!;
    const pts: Pt[] = [];
    const basis: Basis = type === "Period interpolation" ? "estimate" : basisOf(r);
    const yearly = num(r["Annualized revenue (USD)"]), period = num(r["Period revenue"]);
    const months = { Year: 12, "Half-year": 6, Quarter: 3 }[r["Period type"]!];
    if (yearly !== null && type) {
      const metric = type.startsWith("Annual recurring") ? "annual_recurring_revenue" : "revenue_run_rate";
      pts.push({ series: serie(org.id, metric, "USD", basis, "irregular", src, variant), value: yearly, start: date, end: date });
    }
    if (period !== null && months) {
      pts.push({ series: serie(org.id, "revenue_reported", "USD", basis, months === 12 ? "year" : months === 3 ? "quarter" : "irregular", src, variant), value: period, start: back(date, months), end: date });
    }
    if (!pts.length) { out.add("revenue without a type or a period"); continue; }
    put(b, claimOf("revenue", r, basis, yearly !== null && type
      ? `${org.name}: ${type.toLowerCase()} of ${usd(yearly)} on ${date}.` : `${org.name}: revenue of ${usd(period!)} in the period that ended on ${date}.`), pts);
  }
  for (const r of usage) {
    const org = usable(r, r.Date);
    if (!org) continue;
    const product = thingNamed(r.Product!), on = product ?? org, date = r.Date!, basis = basisOf(r);
    const variant = product ? null : r.Product || null;
    const users = num(r["Active users"]), tokens = num(r["Daily tokens"]), messages = num(r["Daily messages"]);
    const span = { Daily: "users_daily", Weekly: "users_weekly", Monthly: "users_monthly" }[r["Active users time period"]!];
    const pts: Pt[] = [], says: string[] = [];
    if (users !== null && span) { pts.push({ series: serie(on.id, span, "people", basis, "irregular", src, variant), value: users, start: date, end: date }); says.push(`${amount(users)} ${r["Active users time period"]!.toLowerCase()} users`); }
    if (tokens !== null) { pts.push({ series: serie(on.id, "tokens_per_day", "tokens", basis, "irregular", src, variant), value: tokens, start: date, end: date }); says.push(`${amount(tokens)} tokens a day`); }
    if (messages !== null) { pts.push({ series: serie(on.id, "messages_per_day", "messages", basis, "irregular", src, variant), value: messages, start: date, end: date }); says.push(`${amount(messages)} messages a day`); }
    if (!pts.length) { out.add("users without a period (daily, weekly or monthly)"); continue; }
    put(b, claimOf("usage", r, basis, `${r.Product || org.name}: ${says.join(", ")} on ${date}.`), pts);
  }
  for (const r of staff) {
    const org = usable(r, r.Date), n = num(r["Staff count"]);
    if (!org || n === null) { if (org) out.add("no staff count"); continue; }
    const variant = r.Type === "Full company" ? null : r.Type || "unspecified";
    put(b, claimOf("staff", r, basisOf(r), `${org.name}: ${amount(n)} staff on ${r.Date}.`),
      [{ series: serie(org.id, "staff", "people", basisOf(r), "irregular", src, variant), value: n, start: r.Date!, end: r.Date! }]);
  }
  for (const r of funding) {
    if (r.Status !== "Closed") { out.add(`a round that is not closed (${r.Status})`); continue; }
    const org = usable(r, r["Close date"]), date = r["Close date"]!;
    if (!org) continue;
    const pts: Pt[] = [], says: string[] = [];
    for (const [col, metric, word] of [["Funding (equity)", "funding_equity", "equity"], ["Funding (debt)", "funding_debt", "debt"], ["Valuation (post-money)", "valuation", "valuation after the round"]] as const) {
      const n = num(r[col]);
      if (!n) continue;
      pts.push({ series: serie(org.id, metric, "USD", "reported", "irregular", src, r.Type === "Secondary" ? "secondary sale" : null), value: n, start: date, end: date });
      says.push(`${word} ${usd(n)}`);
    }
    if (!pts.length) { out.add("a round without an amount"); continue; }
    const claim = claimOf("funding", r, "reported", `${org.name}, ${r.Type === "Secondary" ? "share sale" : "funding round"} closed on ${date}: ${says.join(", ")}.`);
    put(b, claim, pts);
    b.events.push({ id: claim.id, kind: r.Type === "Other" ? "deal" : "funding", date, title: roundTitle(org.name, r), entity_ids: [org.id], claim_ids: [claim.id] });
  }
  for (const r of compute) {
    const org = usable(r, r.Date), n = num(r.Amount), months = { Year: 12, "Half-year": 6, Quarter: 3 }[r["Period type"]!];
    if (!org) continue;
    if (n === null || !months) { out.add("compute spend without an amount or a period"); continue; }
    put(b, claimOf("compute", r, basisOf(r), `${org.name}: ${usd(n)} spent on ${r.Category} in the period that ended on ${r.Date}.`),
      [{ series: serie(org.id, "compute_spend", "USD", basisOf(r), months === 12 ? "year" : months === 3 ? "quarter" : "irregular", src, r.Category!), value: n, start: back(r.Date!, months), end: r.Date! }]);
  }
  out.print(src);
  commit(src, b, { whole: true });
}

// ---- Chips: what they are, how many shipped, who holds them ----
const chipId = (name: string) => `chip-${slug(name)}`;
const estimated = (r: Rec) => {
  const m = /generated on: (\d\d)-(\d\d)-(\d{4})/.exec(r.Notes ?? "");
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
};
{
  const b = emptyBatch(), out = new Skipped(), src = "epoch-hardware";
  for (const r of hardware) {
    const maker = orgNamed(r.Manufacturer!), name = r["Hardware name"]!, date = r["Release date"];
    if (!maker) { out.add(`chip maker ${r.Manufacturer || "(none)"} is not a player yet`); continue; }
    const id = chipId(name), claim = `epoch-hardware-${slug(name)}`, on = isDay(date) && date <= today() ? date : null;
    b.entities.push({ id, kind: "chip", name, country: maker.country, layer: "chips", status: on ? "active" : "announced" });
    const specs = on ? ([
      ["TDP (W)", "chip_power", "W"], ["Memory (bytes)", "chip_memory", "bytes"], ["Memory bandwidth (byte/s)", "chip_memory_bandwidth", "bytes/s"],
      ["FP16 (half precision) performance (FLOP/s)", "chip_fp16", "FLOP/s"], ["Release price (USD)", "chip_price", "USD"],
    ] as const).flatMap(([col, metric, unit]) => {
      const n = num(r[col]);
      return n ? [{ series: serie(id, metric, unit, "reported", "once", src), value: n, start: on, end: on }] : [];
    }) : [];
    put(b, { id: claim, says: `${name} is a chip by ${maker.name}${on ? `, released on ${on}` : ""}.`, basis: "reported", source_id: src, url: link(r["Link to datasheet"]) ?? "https://epoch.ai/data/machine-learning-hardware", published_at: null }, specs);
    b.links.push({ id: `${maker.id}.designs.${id}`, from: maker.id, kind: "designs", to: id, valid_from: null, valid_to: null, claim_ids: [claim] });
    for (const f of (r.Foundry ?? "").split(",").filter(Boolean)) {
      const foundry = orgNamed(f);
      if (foundry) b.links.push({ id: `${foundry.id}.makes.${id}`, from: foundry.id, kind: "makes", to: id, valid_from: null, valid_to: null, claim_ids: [claim] });
      else out.add(`foundry ${f} is not a player yet`);
    }
    if (on) b.events.push({ id: `${id}-release`, kind: "release", date: on, title: `${maker.name} releases ${name}`, entity_ids: [maker.id, id], claim_ids: [claim] });
  }
  out.print(src);
  commit(src, b, { whole: true });
}
{
  const b = emptyBatch(), out = new Skipped(), src = "epoch-chip-sales";
  const known = new Set(hardware.filter((r) => orgNamed(r.Manufacturer!)).map((r) => r["Hardware name"]));
  const linked = new Map(chipTypes.map((r) => [r.Name!, r["ML Hardware (linked)"]!]));
  for (const r of sales) {
    const maker = orgNamed(r["Chip manufacturer"]!), type = r["Chip type"]!, start = r["Start date"], end = r["End date"];
    if (!maker) { out.add(`chip maker ${r["Chip manufacturer"]} is not a player yet`); continue; }
    if (!isDay(start) || !isDay(end)) { out.add("no dates"); continue; }
    if (end > (estimated(r) ?? today())) { out.add("a forecast: the period ends after the estimate"); continue; }
    const hw = linked.get(type) ?? linked.get(`Instinct ${type}`);
    // "H100/H200" is counted as one type and fits no single chip.
    const id = hw && known.has(hw) ? chipId(hw) : chipId(`${maker.name} ${type}`);
    if (!(hw && known.has(hw))) b.entities.push({ id, kind: "chip", name: `${maker.name} ${type}`, country: maker.country, layer: "chips" });
    const units = num(r["Number of Units"]), h100 = num(r["Compute estimate in H100e (median)"]);
    const pts: Pt[] = [];
    if (units !== null) pts.push({ series: serie(id, "chips_shipped", "chips", "estimate", "quarter", src), value: units, start, end, low: num(r["Number of Units (5th percentile)"]), high: num(r["Number of Units (95th percentile)"]) });
    if (h100 !== null) pts.push({ series: serie(id, "chips_shipped_compute", "H100 equivalents", "estimate", "quarter", src), value: h100, start, end, low: num(r["H100e (5th percentile)"]), high: num(r["H100e (95th percentile)"]) });
    if (!pts.length) { out.add("no estimate"); continue; }
    put(b, { id: `epoch-sales-${slug(r["Chip manufacturer"]!)}-${slug(type)}-${start}-${end}`, says: `Epoch AI estimates how many ${maker.name} ${type} chips shipped from ${start} to ${end}.`, basis: "estimate", source_id: src, url: "https://epoch.ai/data/ai-chip-sales", published_at: estimated(r) }, pts);
  }
  out.print(src);
  commit(src, b, { whole: true });
}
{
  const b = emptyBatch(), out = new Skipped(), src = "epoch-chip-owners";
  const groups: Record<string, NewRow<"entities">> = {
    China: { id: "group-china-owners", kind: "group", name: "Owners in China", country: "CN", layer: "compute" },
    "China (smuggled)": { id: "group-china-smuggled", kind: "group", name: "Owners in China, smuggled chips", country: "CN", layer: "compute" },
    Other: { id: "group-other-owners", kind: "group", name: "All other owners", country: null, layer: "compute" },
  };
  for (const r of owners) {
    const maker = orgNamed(r["Chip manufacturer"]!), owner = groups[r.Owner!] ?? orgNamed(r.Owner!), start = r["Start date"], end = r["End date"], n = num(r["Compute estimate in H100e (median)"]);
    if (!maker || !owner) { out.add(`owner ${r.Owner} or maker ${r["Chip manufacturer"]} is not a player yet`); continue; }
    if (!isDay(start) || !isDay(end) || n === null) { out.add("no dates or no estimate"); continue; }
    if (end > (estimated(r) ?? today())) { out.add("a forecast: the period ends after the estimate"); continue; }
    if (groups[r.Owner!]) b.entities.push(groups[r.Owner!]!);
    put(b, { id: `epoch-owners-${slug(r.Owner!)}-${slug(r["Chip manufacturer"]!)}-${end}`, says: `Epoch AI estimates the ${maker.name} chips held by ${owner.name.replace(/^Owners/, "owners").replace(/^All/, "all")} by ${end}.`, basis: "estimate", source_id: src, url: "https://epoch.ai/data/ai-chip-owners", published_at: estimated(r) },
      [{ series: serie(owner.id, "chips_held", "H100 equivalents", "estimate", "quarter", src, `${maker.name} chips`), value: n, start, end, low: num(r["H100e (5th percentile)"]), high: num(r["H100e (95th percentile)"]) }]);
  }
  out.print(src);
  commit(src, b, { whole: true });
}

// ---- Data centers ----
{
  const b = emptyBatch(), out = new Skipped(), src = "epoch-data-centers", url = "https://epoch.ai/data/ai-data-centers";
  const COUNTRY: Record<string, string> = { "United States": "US", "United States of America": "US", China: "CN", "United Arab Emirates": "AE", "United Kingdom": "GB", France: "FR", Germany: "DE", Norway: "NO", Finland: "FI", Sweden: "SE", Malaysia: "MY", Japan: "JP", India: "IN", Canada: "CA", Brazil: "BR", "Saudi Arabia": "SA", "South Korea": "KR", Australia: "AU", Portugal: "PT", Spain: "ES", Indonesia: "ID", Singapore: "SG", Ireland: "IE", Netherlands: "NL", Denmark: "DK", Israel: "IL", Iceland: "IS" };
  const siteId = (name: string) => `site-${slug(name)}`, names = new Set<string>();
  for (const r of sites) {
    const id = siteId(r.Name!), claim = `epoch-site-${slug(r.Name!)}`, country = COUNTRY[r.Country!] ?? null;
    if (!country) out.add(`the country of a site: ${r.Country || "(none)"}`);
    names.add(r.Name!);
    b.entities.push({ id, kind: "site", name: r.Name!, country, layer: "compute" });
    const tie = (cell: string, kind: "owns" | "hosts") => cell.split(",").map((s) => s.trim()).filter(Boolean).map((part) => {
      const [name, sure] = part.split(" #") as [string, string | undefined], org = orgNamed(name);
      if (sure !== "confident" && sure !== "likely") { out.add(`a site ${kind === "owns" ? "owner" : "user"} that Epoch calls ${sure ?? "unrated"}`); return null; }
      if (!org) { out.add(`site ${kind === "owns" ? "owner" : "user"} ${name} is not a player yet`); return null; }
      const [from, to] = kind === "owns" ? [org.id, id] : [id, org.id];
      b.links.push({ id: `${from}.${kind}.${to}`, from, kind, to, valid_from: null, valid_to: null, claim_ids: [claim] });
      return `${org.name} (${sure})`;
    }).filter(Boolean).join(", ");
    const own = tie(r.Owner!, "owns"), use = tie(r.Users!, "hosts");
    b.claims.push({ id: claim, says: `${r.Name} is an AI data center.${own ? ` Owner: ${own}.` : ""}${use ? ` Users: ${use}.` : ""}`, basis: "estimate", source_id: src, url, published_at: null });
  }
  for (const r of timeline) {
    const name = r["Data center"]!, date = r.Date;
    if (!names.has(name) || !isDay(date)) { out.add("a site reading without a site or a date"); continue; }
    const id = siteId(name), planned = date > today() ? "_planned" : "";
    const pts = ([["Power (MW)", "site_power", "MW", 1], ["H100 equivalents", "site_compute", "H100 equivalents", 1], ["Total capital cost (2025 USD billions)", "site_cost", "USD of 2025", 1e9]] as const).flatMap(([col, metric, unit, by]) => {
      const n = num(r[col]);
      return n === null ? [] : [{ series: serie(id, metric + planned, unit, "estimate", "irregular", src), value: Math.round(n * by * 100) / 100, start: date, end: date }];
    });
    if (!pts.length) { out.add("a site reading without figures"); continue; }
    put(b, { id: `epoch-site-${slug(name)}-${date}`, says: `Epoch AI estimates the state of ${name} ${planned ? "expected" : ""} on ${date}.`.replace("  ", " "), basis: "estimate", source_id: src, url, published_at: null }, pts);
  }
  out.print(src);
  commit(src, b, { whole: true });
}

// ---- Models ----
{
  const b = emptyBatch(), out = new Skipped(), src = "epoch-models", seen = new Set<string>();
  for (const r of [...notable, ...frontier]) {
    const label = r.Model!, date = r["Publication date"];
    if (seen.has(label)) continue;
    seen.add(label);
    if (!isDay(date) || date < "2020-01-01") { out.add("a model from before 2020"); continue; }
    const makers = [...new Map((r.Organization ?? "").split(",").flatMap((o) => { const e = orgNamed(o); return e ? [[e.id, e] as const] : []; })).values()];
    if (!makers.length) { out.add("a model by nobody who is a player yet"); continue; }
    // Epoch uses the parentheses for a version, such as "GPT-4o (Aug 2024)". They are separate releases.
    const id = modelId(label.replace(/[()]/g, "").replaceAll("/", "-")), claim = `epoch-model-${slug(label)}`;
    b.entities.push(modelEntity(id, label, makers[0]));
    const basis: Basis = "estimate", size = num(r.Parameters), flop = num(r["Training compute (FLOP)"]), pts: Pt[] = [];
    if (size) pts.push({ series: serie(id, "model_parameters", "parameters", basis, "once", src), value: size, start: date, end: date });
    if (flop) pts.push({ series: serie(id, "model_training_compute", "FLOP", basis, "once", src), value: flop, start: date, end: date });
    put(b, { id: claim, says: `${label} is a model by ${makers.map((m) => m.name).join(" and ")}, published on ${date}.`, basis, source_id: src, url: link(r.Link) ?? "https://epoch.ai/data/ai-models", published_at: null }, pts);
    for (const m of makers) b.links.push({ id: `${m.id}.makes.${id}`, from: m.id, kind: "makes", to: id, valid_from: null, valid_to: null, claim_ids: [claim] });
    b.events.push({ id: `${claim}-release`, kind: "release", date, title: `${makers.map((m) => m.name).join(" and ")} ${makers.length > 1 ? "release" : "releases"} ${modelName(label)}`, entity_ids: [...makers.map((m) => m.id), id], claim_ids: [claim] });
  }
  out.print(src);
  commit(src, b, { whole: true });
}
