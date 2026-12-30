import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Metric, Source, TABLES, type NewRow, type Row, type Table } from "./schema.ts";

export const ROOT = join(import.meta.dirname, "..");
export const TABLE_NAMES = Object.keys(TABLES) as Table[];
export const today = () => new Date().toISOString().slice(0, 10);

const json = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
export const readSources = () => z.array(Source).parse(json("sources.json"));
export const readMetrics = () => z.array(Metric).parse(json("metrics.json"));

const file = (table: Table, part: string) => join(ROOT, "data", table, `${part}.jsonl`);

export function parts(table: Table): string[] {
  const dir = join(ROOT, "data", table);
  return existsSync(dir)
    ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => f.slice(0, -6)).sort()
    : [];
}

export function readPart<T extends Table>(table: T, part: string): Row<T>[] {
  const path = file(table, part);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line, i) => {
    const r = TABLES[table].safeParse(JSON.parse(line));
    if (!r.success) throw new Error(`${table}/${part}.jsonl line ${i + 1}: ${z.prettifyError(r.error)}`);
    return r.data as Row<T>;
  });
}

export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function sortKey(table: Table, row: unknown): string {
  if (table !== "points") return (row as { id: string }).id;
  const p = row as Row<"points">;
  return [p.series_id, p.period_end, p.period_start, p.claim_id].join(" ");
}

function writePart<T extends Table>(table: T, part: string, rows: Row<T>[]): void {
  const path = file(table, part);
  if (!rows.length && !existsSync(path)) return;
  mkdirSync(join(ROOT, "data", table), { recursive: true });
  const keyed = rows.map((r) => [sortKey(table, r), JSON.stringify(r)] as const);
  keyed.sort((a, b) => byText(a[0], b[0]));
  writeFileSync(`${path}.tmp`, keyed.map(([, l]) => `${l}\n`).join(""));
  renameSync(`${path}.tmp`, path);
}

export type Batch = {
  entities: NewRow<"entities">[]; links: NewRow<"links">[]; events: NewRow<"events">[];
  series: NewRow<"series">[]; points: NewRow<"points">[];
  claims: Omit<NewRow<"claims">, "learned_at">[];
};
export const emptyBatch = (): Batch => ({ entities: [], links: [], events: [], series: [], points: [], claims: [] });

/** Throws when we may not import in bulk from this source. */
export function assertOpen(...ids: string[]): void {
  const sources = new Map(readSources().map((s) => [s.id, s]));
  for (const id of ids) {
    const s = sources.get(id);
    if (!s) throw new Error(`Source ${id} is not in sources.json`);
    if (s.mode !== "open") throw new Error(`Source ${id} is "${s.mode}": bulk import is not allowed`);
    if (s.terms_changed_at) throw new Error(`The terms of ${id} changed on ${s.terms_changed_at}. Read them first`);
  }
}

const base = (id: string) => id.replace(/~\d+$/, "");
const version = (id: string) => Number(/~(\d+)$/.exec(id)?.[1] ?? 1);

function dedupe<T>(rows: T[], key: (r: T) => string, what: string): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rows) {
    const k = key(r);
    const seen = out.get(k);
    if (seen && JSON.stringify(seen) !== JSON.stringify(r)) throw new Error(`Two different ${what} rows for ${k}`);
    out.set(k, r);
  }
  return out;
}

/**
 * Merges what a source says today into the part that this importer owns.
 * Nothing is overwritten: a claim whose content changed gets a new version, and the old one points to it.
 * `whole` means the batch holds everything the source has, so a claim that is missing was withdrawn there.
 */
export function commit(part: string, batch: Batch, opts: { whole: boolean }): void {
  assertOpen(...new Set([...batch.claims, ...batch.series].map((r) => r.source_id)));
  const now = today();

  const old = readPart("claims", part);
  const oldPoints = Map.groupBy(readPart("points", part), (p) => p.claim_id);
  const newPoints = Map.groupBy(batch.points.map((p) => TABLES.points.parse(p)), (p) => p.claim_id);
  const live = new Map<string, Row<"claims">>();
  const latest = new Map<string, number>();
  for (const c of old) {
    if (!c.replaced_by) live.set(base(c.id), c);
    latest.set(base(c.id), Math.max(latest.get(base(c.id)) ?? 0, version(c.id)));
  }

  const content = (c: Row<"claims">, pts: Row<"points">[]) => JSON.stringify([
    c.says, c.basis, c.source_id, c.url, c.published_at, c.quote, c.true_from, c.true_to,
    pts.map((p) => JSON.stringify([p.series_id, p.value, p.low, p.high, p.period_start, p.period_end])).sort(),
  ]);

  const incoming = dedupe(batch.claims, (c) => c.id, "claim");
  const liveCount = [...live.values()].filter((c) => !c.withdrawn).length;
  if (opts.whole && incoming.size < liveCount / 2) {
    throw new Error(`${part}: the source has ${incoming.size} claims and we hold ${liveCount}. Refusing a broken download`);
  }

  const finalId = new Map<string, string>();
  const claims = new Map(old.map((c) => [c.id, c]));
  const points = [...oldPoints.values()].flat();
  let added = 0, changed = 0, withdrawn = 0;
  for (const [key, raw] of incoming) {
    const claim = TABLES.claims.parse({ ...raw, learned_at: now });
    const pts = newPoints.get(key) ?? [];
    const prev = live.get(key);
    if (prev && !prev.withdrawn && content(prev, oldPoints.get(prev.id) ?? []) === content(claim, pts)) {
      finalId.set(key, prev.id);
      continue;
    }
    const n = (latest.get(key) ?? 0) + 1;
    const id = n === 1 ? key : `${key}~${n}`;
    if (prev) { claims.set(prev.id, { ...prev, replaced_by: id }); changed++; } else added++;
    claims.set(id, { ...claim, id });
    finalId.set(key, id);
    for (const p of pts) points.push({ ...p, claim_id: id });
  }
  if (opts.whole) {
    for (const [key, c] of live) {
      if (incoming.has(key) || c.withdrawn) continue;
      claims.set(c.id, { ...c, withdrawn: { on: now, why: "The source no longer holds this record." } });
      withdrawn++;
    }
  }

  const mapIds = (ids: string[]) => ids.map((id) => {
    const f = finalId.get(id);
    if (!f) throw new Error(`${part}: no claim ${id} in the batch`);
    return f;
  });
  const cited = <T extends "links" | "events">(table: T, rows: NewRow<T>[]): Row<T>[] => {
    const all = new Map(readPart(table, part).map((r) => [r.id, r]));
    for (const raw of dedupe(rows, (r) => r.id, table).values()) {
      const row = TABLES[table].parse(raw) as Row<T>;
      const ids = new Set([...(all.get(row.id)?.claim_ids ?? []), ...mapIds(row.claim_ids)]);
      all.set(row.id, { ...row, claim_ids: [...ids].sort(byText) });
    }
    return [...all.values()];
  };

  const entities = new Map(readPart("entities", part).map((e) => [e.id, e]));
  for (const raw of batch.entities) {
    const e = TABLES.entities.parse(raw);
    const prev = entities.get(e.id);
    const names = new Set([...(prev?.names ?? []), ...e.names, ...(prev ? [prev.name] : [])]);
    names.delete(e.name);
    entities.set(e.id, { ...e, names: [...names].sort(byText), ids: { ...prev?.ids, ...e.ids } });
  }
  const series = new Map(readPart("series", part).map((s) => [s.id, s]));
  for (const s of dedupe(batch.series.map((s) => TABLES.series.parse(s)), (s) => s.id, "series").values()) series.set(s.id, s);

  const links = cited("links", batch.links);
  const events = cited("events", batch.events);
  writePart("entities", part, [...entities.values()]);
  writePart("series", part, [...series.values()]);
  writePart("links", part, links);
  writePart("events", part, events);
  writePart("points", part, points);
  writePart("claims", part, [...claims.values()]);
  console.log(`${part}: ${added} new claims, ${changed} changed, ${withdrawn} withdrawn, ${claims.size} in total, ${points.length} points`);
}
