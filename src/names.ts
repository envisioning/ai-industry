import type { NewRow, Row } from "./schema.ts";
import { slug } from "./lib.ts";
import { readPart } from "./store.ts";

const ORG = new Set(["company", "lab", "investor"]);
const THING = new Set(["product", "device", "protocol"]);
const core = readPart("entities", "core");

function index(kinds: Set<string>): Map<string, Row<"entities">> {
  const out = new Map<string, Row<"entities">>();
  for (const e of core) {
    if (!kinds.has(e.kind)) continue;
    for (const n of new Set([e.name, ...e.names].map((n) => slug(n) || n))) {
      const seen = out.get(n);
      if (seen) throw new Error(`The name "${n}" belongs to both ${seen.id} and ${e.id}`);
      out.set(n, e);
    }
  }
  return out;
}
const orgs = index(ORG), things = index(THING);
const routers = new Map(core.flatMap((e) => (e.ids.openrouter ? [[e.ids.openrouter, e] as const] : [])));

// Second handles of a player that already has one.
const HANDLES: Record<string, string> = { "meta-llama": "Meta", "microsoft-ai": "Microsoft" };
export const orgNamed = (name: string) => orgs.get(slug(HANDLES[name] ?? name));
export const thingNamed = (name: string) => things.get(slug(name));
export const orgOnOpenRouter = (name: string) => routers.get(name) ?? orgNamed(name);
export const coreWith = (id: "sec" | "twse" | "wikidata") => core.filter((e) => e.ids[id]);

/**
 * One id per model across sources. "GPT-6.3 Astra (Max)", "openai/gpt-6.3-astra-20261201" and
 * "gpt-6.3-astra:free" are one model. The exact label a source used stays in the series variant.
 */
export function modelId(label: string): string {
  const key = slug(label.replace(/^[^/]+\//, "").replace(/:[a-z-]+$/, "").replace(/\s*\([^)]*\)\s*$/, ""))
    .replace(/-(20\d{2}-?[01]\d-?[0-3]\d)$/, "")
    .replace(/(\d)\.(?=\d)/g, "$1-"); // Sources write both 4.5 and 4-5.
  return `model-${key || slug(label)}`;
}

/** The release a label names, with the effort setting and the date taken off. */
export const modelName = (label: string) => label.replace(/\s*\([^)]*\)\s*$/, "")
  .replace(/[- ]20\d{2}-?[01]\d-?[0-3]\d$/, "");

export const modelEntity = (id: string, name: string, maker?: Row<"entities">, names: string[] = []): NewRow<"entities"> => ({
  id, kind: "model", name, names, country: maker?.country ?? null, layer: "labs",
});
