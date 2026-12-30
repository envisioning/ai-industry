// Shows what one entity depends on, down to another: node src/trace.ts chatgpt zeiss-smt
import { parts, readPart } from "./store.ts";
import type { Row } from "./schema.ts";

/** Which end of a link needs the other. Links that are not about supply are left out. */
const NEEDS: Partial<Record<Row<"links">["kind"], "to" | "from">> = {
  runs_on: "to", trained_on: "to", built_from: "to", supplies: "from", makes: "from", designs: "from", hosts: "from",
};
type Step = { on: string; link: Row<"links"> };

/** The shortest chains from `start` to `end`. Empty when the record has none. */
export function trace(start: string, end: string): Step[][] {
  const gone = new Set(all("claims").filter((c) => c.replaced_by || c.withdrawn).map((c) => c.id));
  const next = new Map<string, Step[]>();
  for (const link of all("links")) {
    const end = NEEDS[link.kind];
    if (!end || link.valid_to || link.claim_ids.every((id) => gone.has(id))) continue;
    const by = end === "to" ? link.from : link.to, steps = next.get(by) ?? next.set(by, []).get(by)!;
    if (!steps.some((s) => s.link.id === link.id)) steps.push({ on: link[end], link });
  }
  const seen = new Set([start]);
  let paths: Step[][] = [[]];
  while (paths.length) {
    const longer = paths.flatMap((p) => (next.get(p.at(-1)?.on ?? start) ?? []).filter((s) => !seen.has(s.on)).map((s) => [...p, s]));
    const found = longer.filter((p) => p.at(-1)!.on === end);
    if (found.length) return found;
    for (const p of longer) seen.add(p.at(-1)!.on);
    paths = longer;
  }
  return [];
}
const all = <T extends "links" | "claims">(t: T): Row<T>[] => parts(t).flatMap((p) => readPart(t, p));

if (import.meta.main) {
  const [start, end] = process.argv.slice(2);
  if (!start || !end) throw new Error("Give two entity ids: node src/trace.ts chatgpt zeiss-smt");
  const found = trace(start, end);
  const says = new Map(all("claims").map((c) => [c.id, c]));
  for (const path of found) console.log([start, ...path.map((s) => s.link.scope ? `${s.on} (${s.link.scope})` : s.on)].join(" > "));
  const used = new Set(found.flat().flatMap((s) => s.link.claim_ids));
  for (const id of used) { const c = says.get(id)!; console.log(`- ${c.says} (${c.basis}, ${c.published_at ?? "no date"}) ${c.url}`); }
  if (!found.length) { console.log(`The record has no chain from ${start} to ${end}`); process.exitCode = 1; }
}
