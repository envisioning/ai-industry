import { byText, parts, readMetrics, readPart, readSources, sortKey, TABLE_NAMES, today } from "./store.ts";
import { attribution } from "./attribution.ts";
import { moved, MOVED_FILE } from "./moved.ts";
import { existsSync, readFileSync } from "node:fs";
import type { Row, Table } from "./schema.ts";

const problems: string[] = [];
const bad = (s: string) => { problems.push(s); };

const sources = new Map(readSources().map((s) => [s.id, s]));
const metrics = new Set(readMetrics().map((m) => m.id));
const all: { [T in Table]: (Row<T> & { part: string })[] } = {
  entities: [], links: [], events: [], series: [], points: [], powers: [], claims: [],
};
for (const t of TABLE_NAMES) {
  for (const part of parts(t)) {
    const rows = readPart(t, part);
    let last = "";
    for (const r of rows) {
      const k = sortKey(t, r);
      if (byText(k, last) <= 0) bad(`${t}/${part}: ${k} is a duplicate or out of order`);
      last = k;
      if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(JSON.stringify(r))) bad(`${t}/${part}: ${k} holds an email address`);
    }
    (all[t] as unknown[]).push(...rows.map((r) => ({ ...r, part })));
  }
}

// Sources may describe the same entity, but must agree on what it is. Events, series and claims exist once.
const entities = new Map<string, Row<"entities">>();
for (const e of all.entities) {
  const seen = entities.get(e.id);
  if (seen && seen.kind !== e.kind) bad(`entity ${e.id} is both ${seen.kind} and ${e.kind}`);
  entities.set(e.id, e);
}
const unique = <T extends "events" | "series" | "powers" | "claims">(t: T) => {
  const m = new Map<string, Row<T>>();
  for (const r of all[t]) { if (m.has(r.id)) bad(`${t}: ${r.id} exists twice`); m.set(r.id, r as Row<T>); }
  return m;
};
const claims = unique("claims"), series = unique("series");
unique("events"); unique("powers"); // Several sources may prove the same link, so a link id can appear in more than one part.

const needEntity = (id: string, by: string) => { if (!entities.has(id)) bad(`${by}: no entity ${id}`); };
const needClaims = (ids: string[], by: string) => { for (const id of ids) if (!claims.has(id)) bad(`${by}: no claim ${id}`); };

for (const c of all.claims) {
  const s = sources.get(c.source_id);
  if (!s) bad(`claim ${c.id}: no source ${c.source_id}`);
  else if (s.mode !== "open" && c.part !== "core") bad(`claim ${c.id}: bulk row from "${s.mode}" source ${s.id}`);
  if (c.replaced_by && !claims.has(c.replaced_by)) bad(`claim ${c.id}: replaced by missing ${c.replaced_by}`);
  if (c.published_at && c.published_at > c.learned_at) bad(`claim ${c.id}: learned before it was published`);
  if (c.learned_at > today()) bad(`claim ${c.id}: learned in the future`);
}
for (const l of all.links) {
  needEntity(l.from, `link ${l.id}`); needEntity(l.to, `link ${l.id}`); needClaims(l.claim_ids, `link ${l.id}`);
  if (l.from === l.to) bad(`link ${l.id} ties an entity to itself`);
  if (l.valid_from && l.valid_to && l.valid_from > l.valid_to) bad(`link ${l.id} ends before it starts`);
}
for (const p of all.powers) {
  const at = `power ${p.id}`, kind = entities.get(p.product)?.kind;
  if (kind !== "product") bad(`${at}: ${p.product} is ${kind ? `a ${kind}, not a product` : "missing"}`);
  needClaims(p.claim_ids, at);
  if (p.valid_from && p.valid_to && p.valid_from > p.valid_to) bad(`${at} ends before it starts`);
  if (p.valid_to && p.status !== "ended") bad(`${at} has an end day but is not ended`);
}
for (const e of all.events) {
  for (const id of e.entity_ids) needEntity(id, `event ${e.id}`);
  needClaims(e.claim_ids, `event ${e.id}`);
}
for (const s of all.series) {
  needEntity(s.entity_id, `series ${s.id}`);
  if (!metrics.has(s.metric)) bad(`series ${s.id}: metric ${s.metric} is not in metrics.json`);
  if (!sources.has(s.source_id)) bad(`series ${s.id}: no source ${s.source_id}`);
}

const current = new Map<string, number>();
for (const p of all.points) {
  const s = series.get(p.series_id), c = claims.get(p.claim_id), at = `point ${p.series_id} ${p.period_end}`;
  if (!s) { bad(`${at}: no such series`); continue; }
  if (!c) { bad(`${at}: no claim ${p.claim_id}`); continue; }
  if (s.basis !== c.basis) bad(`${at}: series is ${s.basis}, claim is ${c.basis}`);
  if (s.source_id !== c.source_id) bad(`${at}: series and claim name different sources`);
  if (p.period_start > p.period_end) bad(`${at}: the period ends before it starts`);
  if (p.low !== undefined && p.high !== undefined && p.low > p.high) bad(`${at}: low is above high`);
  if (!s.metric.endsWith("_planned") && p.period_end > (c.published_at ?? c.learned_at)) bad(`${at}: ends after its claim was published`);
  if (c.replaced_by || c.withdrawn) continue;
  const key = `${p.series_id} ${p.period_start} ${p.period_end} ${c.published_at ?? c.learned_at}`;
  const seen = current.get(key);
  if (seen !== undefined && seen !== p.value) bad(`${at}: two current values, ${seen} and ${p.value}`);
  current.set(key, p.value);
}

if (readFileSync(new URL("../ATTRIBUTION.md", import.meta.url), "utf8") !== attribution()) bad("ATTRIBUTION.md is stale: run pnpm attribution");
// Only over sound tables: the view follows the ids that the checks above prove.
if (!problems.length && (!existsSync(MOVED_FILE) || readFileSync(MOVED_FILE, "utf8") !== moved().text)) bad("views/moved.json is stale: run pnpm moved --write");

for (const t of TABLE_NAMES) console.log(`${t.padEnd(9)} ${t === "entities" ? entities.size : all[t].length}`);
if (problems.length) {
  console.error(`\n${problems.length} problems`);
  for (const p of problems.slice(0, 50)) console.error(`- ${p}`);
  process.exit(1);
}
