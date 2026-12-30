import { z } from "zod";

const id = z.string().regex(/^[a-z0-9][a-z0-9._~-]*$/, "lower case letters, digits, . _ ~ -");
const day = z.iso.date();
const url = z.url({ protocol: /^https?$/ });

export const ENTITY_KINDS = [
  "company", "lab", "investor", "model", "chip", "machine", "site", "product",
  "device", "benchmark", "dataset", "protocol", "rule", "public_body", "person",
  // A set that a source counts as one holder, such as "owners in China".
  "group",
] as const;

export const LINK_KINDS = [
  "designs", "makes", "supplies", "runs_on", "trained_on", "built_from", "hosts", "owns",
  "invests_in", "partners_with", "competes_with", "sells_through", "regulates", "works_at",
] as const;

export const LAYERS = ["machines", "chips", "compute", "labs", "tools", "products", "capital", "rules"] as const;
export const BASES = ["filed", "measured", "company_claim", "estimate", "reported"] as const;

export const Entity = z.strictObject({
  id,
  kind: z.enum(ENTITY_KINDS),
  name: z.string().min(1),
  names: z.array(z.string().min(1)).default([]),
  country: z.string().regex(/^[A-Z]{2}$/).nullable(),
  layer: z.enum(LAYERS),
  ids: z.strictObject({
    wikidata: z.string().regex(/^Q\d+$/).optional(),
    lei: z.string().regex(/^[A-Z0-9]{18}\d{2}$/).optional(),
    sec: z.string().regex(/^\d{10}$/).optional(),
    twse: z.string().regex(/^\d{4}$/).optional(),
    huggingface: z.string().optional(),
    openrouter: z.string().optional(),
  }).default({}),
  status: z.enum(["active", "announced", "ended"]).default("active"),
});

export const Link = z.strictObject({
  id, from: id, kind: z.enum(LINK_KINDS), to: id,
  valid_from: day.nullable(), valid_to: day.nullable(),
  // What the source says the link covers, when that is narrower than the two entities.
  scope: z.string().min(1).optional(),
  amount: z.strictObject({
    value: z.number(), unit: z.string(), says: z.enum(["paid", "committed", "up_to", "share"]),
  }).nullable().default(null),
  claim_ids: z.array(id).min(1),
});

export const Event = z.strictObject({
  id, kind: z.enum(["release", "launch", "funding", "listing", "deal", "rule", "merger", "site"]),
  date: day, title: z.string().min(1),
  entity_ids: z.array(id).min(1), claim_ids: z.array(id).min(1),
});

export const Series = z.strictObject({
  id, entity_id: id, metric: z.string(), unit: z.string(),
  // What the source says the number covers, when that is narrower than the entity.
  variant: z.string().nullable().default(null),
  basis: z.enum(BASES),
  cadence: z.enum(["once", "irregular", "day", "week", "month", "quarter", "year", "year_to_date"]),
  source_id: id,
});

export const Point = z.strictObject({
  series_id: id, value: z.number(),
  // The range the source gives around an estimate.
  low: z.number().optional(), high: z.number().optional(),
  period_start: day, period_end: day, claim_id: id,
});

export const Claim = z.strictObject({
  id, says: z.string().min(1), basis: z.enum(BASES), source_id: id, url,
  published_at: day.nullable(), quote: z.string().max(300).nullable().default(null),
  true_from: day.nullable().default(null), true_to: day.nullable().default(null),
  learned_at: day,
  replaced_by: id.nullable().default(null),
  withdrawn: z.strictObject({ on: day, why: z.string() }).nullable().default(null),
});

export const Source = z.strictObject({
  id, name: z.string(), url, terms_url: url, licence: z.string(),
  mode: z.enum(["open", "conditions", "cite_only"]),
  attribution: z.string(), checked_at: day,
  // How we read the terms: on the page itself, or through a search engine.
  read: z.enum(["page", "search"]),
  // The sentence that grants the reuse, word for word. The monthly terms job looks for it on terms_url.
  terms_quote: z.string().nullable(),
  // Set by the terms job. While it is set, imports from this source stop.
  terms_changed_at: day.nullable().default(null),
  // Some terms forbid scripts to read the pages. Then a person or an agent checks the quote by hand.
  quotes_by: z.enum(["script", "hand"]).default("script"),
});

export const Metric = z.strictObject({ id: z.string(), name: z.string(), means: z.string() });

export const TABLES = {
  entities: Entity, links: Link, events: Event, series: Series, points: Point, claims: Claim,
} as const;
export type Table = keyof typeof TABLES;
export type Row<T extends Table> = z.infer<(typeof TABLES)[T]>;
export type NewRow<T extends Table> = z.input<(typeof TABLES)[T]>;
export type Basis = (typeof BASES)[number];
