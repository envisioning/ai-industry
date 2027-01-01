// What moved: series that changed unusually against their own past, and the events of the last 90 days.
// Prints views/moved.json, or writes it: node src/moved.ts --write
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Moved, type Mover, type Row, type Table } from "./schema.ts";
import { byText, parts, readPart, readSources, ROOT } from "./store.ts";

export const MOVED_FILE = join(ROOT, "views", "moved.json");

/** OpenRouter windows are this long. A maker must be on the list on MIN_DAYS of them, in both windows. */
const WINDOW = 30, MIN_DAYS = 24;
/** Earlier changes a series needs before we rank its newest one. */
const HISTORY = 8;
/** A quarter or month older than this is no news. */
const STALE_DAYS = 200;
const EVENT_DAYS = 90;
const HISTORY_SHOWN = 8;

const shift = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const between = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const round = (n: number, digits: number) => Number(n.toFixed(digits));
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const median = (ns: number[]) => {
  const s = [...ns].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
/** Median and MAD, so that one wild month in the past does not hide the next. Logs, so that halving counts like doubling. */
function unusual(now: number, earlier: number[]): number | null {
  if (earlier.length < HISTORY) return null;
  const mid = median(earlier), mad = median(earlier.map((c) => Math.abs(c - mid)));
  return mad ? round(Math.abs(now - mid) / (1.4826 * mad), 2) : null;
}

export function moved() {
  // Where parts disagree on a name, core wins, then Epoch, then Arena, then OpenRouter.
  const rank = (part: string) => ["core", "epoch", "arena", "openrouter"].findIndex((p) => part.startsWith(p)) + 1 || 9;
  const ranked = <T extends Table>(table: T) =>
    parts(table).sort((a, b) => rank(a) - rank(b) || byText(a, b)).flatMap((part) => readPart(table, part).map((r) => ({ ...r, part })));

  const sources = new Map(readSources().map((s) => [s.id, s]));
  const claims = new Map(ranked("claims").map((c) => [c.id, c]));
  const live = (id: string) => { const c = claims.get(id)!; return !c.replaced_by && !c.withdrawn; };
  const entities = new Map<string, Row<"entities">>();
  for (const e of ranked("entities")) if (!entities.has(e.id)) entities.set(e.id, e);
  const series = new Map(ranked("series").map((s) => [s.id, s]));
  const points = ranked("points").filter((p) => live(p.claim_id));
  const links = ranked("links").filter((l) => !l.valid_to && l.claim_ids.some(live));

  // The OpenRouter handle names the maker, so its link wins. Then hand-made links, then the others.
  const makers = new Map<string, string>();
  const order = (l: (typeof links)[number]) => (l.part === "openrouter" ? 0 : l.part === "core" ? 1 : 2) * 2 + (l.kind === "makes" ? 0 : 1);
  for (const l of links.filter((l) => l.kind === "makes" || l.kind === "designs").sort((a, b) => order(a) - order(b))) {
    if (!makers.has(l.to)) makers.set(l.to, l.from);
  }

  const row = (entity: string, claim: string, m: Pick<Mover, "series_ids" | "metric" | "unit" | "basis" | "before" | "after" | "compared_with" | "history" | "unusual" | "note">): Mover => {
    const e = entities.get(entity)!, c = claims.get(claim)!, s = sources.get(c.source_id)!;
    return {
      series_ids: m.series_ids, entity_id: e.id, entity_name: e.name, layer: e.layer, metric: m.metric, unit: m.unit, basis: m.basis,
      before: m.before, after: m.after, compared_with: m.compared_with,
      change: round(m.after.value / m.before.value - 1, 4), history: m.history, unusual: m.unusual, note: m.note,
      source_id: s.id, source_name: s.name, url: c.url, credit: s.attribution || null,
    };
  };
  const found: Mover[] = [];

  // OpenRouter: we compare a maker's SHARE of the listed tokens, not its sum. The tokens on the whole list
  // grew many times over in a year, so almost every sum rises and mostly shows how OpenRouter grew.
  // A day on which a maker has no model on the daily top-50 list is unknown, not zero: the share is taken
  // over the days on which it was listed, against the listed tokens of those same days.
  const listed = new Map<string, number>(); // day -> all listed tokens
  const byMaker = new Map<string, Map<string, { tokens: number; claim: string; series: string[] }>>();
  const noMaker = new Set<string>();
  let lastDay = "";
  for (const p of points) {
    const s = series.get(p.series_id)!;
    if (s.metric !== "openrouter_tokens") continue;
    const day = p.period_end, maker = makers.get(s.entity_id);
    if (day > lastDay) lastDay = day;
    listed.set(day, (listed.get(day) ?? 0) + p.value);
    if (!maker) { noMaker.add(s.entity_id); continue; }
    const days = byMaker.get(maker) ?? byMaker.set(maker, new Map()).get(maker)!;
    const d = days.get(day) ?? days.set(day, { tokens: 0, claim: p.claim_id, series: [] }).get(day)!;
    d.tokens += p.value;
    d.series.push(s.id);
  }
  let thin = 0;
  for (const [maker, days] of byMaker) {
    /** Window 0 ends on the newest day, window 1 ends where window 0 starts, and so on. */
    const window = (k: number) => {
      const end = shift(lastDay, -k * WINDOW), start = shift(end, 1 - WINDOW);
      const seen = Array.from({ length: WINDOW }, (_, i) => shift(start, i)).filter((d) => days.has(d));
      if (seen.length < MIN_DAYS) return null;
      const share = sum(seen.map((d) => days.get(d)!.tokens)) / sum(seen.map((d) => listed.get(d)!));
      return { share, seen, period_start: start, period_end: end };
    };
    const windows = Array.from({ length: Math.ceil(listed.size / WINDOW) }, (_, k) => window(k));
    const [after, before] = windows;
    if (!after || !before) { thin++; continue; }
    const earlier = windows.slice(1, -1).flatMap((w, i) => {
      const prior = windows[i + 2];
      return w && prior ? [Math.log(w.share / prior.share)] : [];
    });
    const value = (w: typeof after) => ({ value: round(w.share, 6), period_start: w.period_start, period_end: w.period_end });
    found.push(row(maker, days.get(after.seen.at(-1)!)!.claim, {
      series_ids: [...new Set([...before.seen, ...after.seen].flatMap((d) => days.get(d)!.series))].sort(byText),
      metric: "openrouter_token_share", unit: "share", basis: "measured",
      before: value(before), after: value(after), compared_with: "the 30 days before",
      history: windows.flatMap((w) => (w ? [{ value: round(w.share, 6), period_end: w.period_end }] : [])).slice(0, HISTORY_SHOWN).reverse(),
      unusual: unusual(Math.log(after.share / before.share), earlier),
      note: `Share of the tokens of the models on the daily top-50 list of OpenRouter, one service and not the whole market. Days with this maker on the list: ${before.seen.length} of ${WINDOW} before, ${after.seen.length} of ${WINDOW} after. Other days are unknown and not counted.`,
    }));
  }

  // Filed figures: the newest period against the same one a year earlier. One cadence per series, never mixed.
  const filed = points.filter((p) => {
    const s = series.get(p.series_id)!;
    return (s.source_id === "twse-monthly-revenue" && s.metric === "revenue" && s.cadence === "month")
      || (s.source_id === "sec-edgar" && (s.metric === "revenue" || s.metric === "capex") && s.cadence === "quarter");
  });
  const events = ranked("events").filter((e) => e.claim_ids.some(live));
  const asOf = [lastDay, ...filed.map((p) => p.period_end), ...events.map((e) => e.date)].sort(byText).at(-1)!;

  let stale = 0, alone = 0;
  for (const [id, all] of Map.groupBy(filed, (p) => p.series_id)) {
    // A later filing can restate a period. The newest statement counts.
    const published = (p: Row<"points">) => claims.get(p.claim_id)!.published_at ?? claims.get(p.claim_id)!.learned_at;
    const ends = [...new Map([...all].sort((a, b) => byText(published(a), published(b))).map((p) => [p.period_end, p])).values()]
      .sort((a, b) => byText(a.period_end, b.period_end));
    const newest = ends.at(-1)!;
    if (between(newest.period_end, asOf) > STALE_DAYS) { stale++; continue; }
    // Fiscal quarters of 52 and 53 weeks move their last day by up to two weeks.
    const yearBefore = (p: Row<"points">) => ends.find((q) => Math.abs(between(q.period_end, p.period_end) - 365) <= 20);
    const changes = ends.flatMap((p) => {
      const q = yearBefore(p);
      return q && q.value > 0 && p.value > 0 ? [{ p, q, log: Math.log(p.value / q.value) }] : [];
    });
    const now = changes.at(-1);
    if (now?.p !== newest) { alone++; continue; }
    const s = series.get(id)!;
    const value = (p: Row<"points">) => ({ value: p.value, period_start: p.period_start, period_end: p.period_end });
    found.push(row(s.entity_id, newest.claim_id, {
      series_ids: [id], metric: s.metric, unit: s.unit, basis: s.basis as Mover["basis"],
      before: value(now.q), after: value(newest), compared_with: "a year earlier",
      history: ends.slice(-HISTORY_SHOWN).map((p) => ({ value: p.value, period_end: p.period_end })),
      unusual: unusual(now.log, changes.slice(0, -1).map((c) => c.log)), note: null,
    }));
  }

  // Events. Releases are many: list those of the makers that the hand-made links name, and count the rest.
  // Kept: every maker that the hand-made links name, and every hand-made lab. Google DeepMind is a lab,
  // and OpenRouter books the same models under Google, so Google counts too.
  const core = new Set([
    ...links.filter((l) => l.part === "core").flatMap((l) => [l.from, l.to]),
    ...readPart("entities", "core").filter((e) => e.layer === "labs" || e.kind === "lab").map((e) => e.id),
    "google", "google-deepmind",
  ]);
  // A model can have more than one maker: those of its links, and those the event names.
  const allMakers = (ids: string[]) => [
    ...ids.filter((id) => entities.get(id)!.kind !== "model"),
    ...links.filter((l) => (l.kind === "makes" || l.kind === "designs") && ids.includes(l.to)).map((l) => l.from),
  ];
  const since = shift(asOf, -EVENT_DAYS);
  const rest = new Map<string | null, number>();
  const listedEvents = events.filter((e) => e.date > since && e.date <= asOf).flatMap((e) => {
    if (e.kind === "release") {
      const maker = e.entity_ids.map((id) => makers.get(id)).find(Boolean)
        ?? e.entity_ids.find((id) => entities.get(id)!.kind !== "model") ?? null;
      if (!allMakers(e.entity_ids).some((id) => core.has(id))) { rest.set(maker, (rest.get(maker) ?? 0) + 1); return []; }
    }
    const claim = claims.get(e.claim_ids.find(live)!)!;
    return [{
      id: e.id, date: e.date, kind: e.kind, title: e.title,
      entities: e.entity_ids.map((id) => ({ id, name: entities.get(id)!.name })),
      url: claim.url, source_name: sources.get(claim.source_id)!.name,
    }];
  });

  const key = (m: Mover) => `${m.entity_id} ${m.metric}`;
  const view = Moved.parse({
    as_of: asOf,
    movers: found.filter((m) => m.unusual !== null).sort((a, b) => b.unusual! - a.unusual! || byText(key(a), key(b))),
    new: found.filter((m) => m.unusual === null).sort((a, b) => byText(key(a), key(b))),
    events: listedEvents.sort((a, b) => byText(b.date, a.date) || byText(a.id, b.id)).map(({ id, ...e }) => e),
    other_releases: [...rest].map(([entity_id, count]) => ({ entity_id, name: entity_id && entities.get(entity_id)!.name, count }))
      .sort((a, b) => b.count - a.count || byText(a.entity_id ?? "", b.entity_id ?? "")),
  });
  const log = [
    `${noMaker.size} OpenRouter models without a maker in the record, left out of the makers but kept in the listed total`,
    `${thin} makers on the list on too few days`,
    `${stale} filed series older than ${STALE_DAYS} days`,
    `${alone} filed series without the same period a year earlier`,
  ];
  return { text: `${JSON.stringify(view, null, 2)}\n`, log };
}

if (import.meta.main) {
  const { text, log } = moved();
  for (const line of log) console.error(`moved: ${line}`);
  if (process.argv.includes("--write")) {
    mkdirSync(join(ROOT, "views"), { recursive: true });
    writeFileSync(MOVED_FILE, text);
  } else process.stdout.write(text);
}
