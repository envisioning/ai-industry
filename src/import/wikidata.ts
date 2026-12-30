import { z } from "zod";
import { get, Skipped } from "../lib.ts";
import { coreWith } from "../names.ts";
import { commit, emptyBatch } from "../store.ts";
import { setTimeout as sleep } from "node:timers/promises";

const Statement = z.object({
  rank: z.string(),
  mainsnak: z.object({ datavalue: z.object({ value: z.unknown() }).optional() }),
  qualifiers: z.record(z.string(), z.array(z.object({ datavalue: z.object({ value: z.unknown() }).optional() }))).optional(),
});
const Body = z.object({ entities: z.record(z.string(), z.object({ claims: z.record(z.string(), z.array(z.unknown())) })) });
const Item = z.object({ id: z.string() }), Time = z.object({ time: z.string(), precision: z.number() });

const players = new Map(coreWith("wikidata").map((e) => [e.ids.wikidata!, e]));
const day = (v: unknown) => { const t = Time.safeParse(v); return t.success && t.data.precision >= 11 ? t.data.time.slice(1, 11) : null; };
// Property of the child or the product, and the link that runs from the other side to it.
const PROPS = { P749: "owns", P178: "makes" } as const;

const batch = emptyBatch(), skipped = new Skipped(), ids = [...players.keys()];
for (let i = 0; i < ids.length; i += 50) {
  if (i) await sleep(3000);
  const res = await get(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${ids.slice(i, i + 50).join("%7C")}`);
  for (const [qid, entity] of Object.entries(Body.parse(await res.json()).entities)) {
    const child = players.get(qid);
    if (!child) continue;
    for (const [prop, kind] of Object.entries(PROPS)) {
      if (kind === "makes" && !["product", "device", "protocol"].includes(child.kind)) continue;
      for (const raw of entity.claims[prop] ?? []) {
        const s = Statement.parse(raw), item = Item.safeParse(s.mainsnak.datavalue?.value);
        if (s.rank === "deprecated" || !item.success) continue;
        const owner = players.get(item.data.id);
        if (!owner) { skipped.add(`a ${kind === "owns" ? "parent" : "maker"} that is not a player yet`); continue; }
        const from = day(s.qualifiers?.P580?.[0]?.datavalue?.value), to = day(s.qualifiers?.P582?.[0]?.datavalue?.value);
        if (s.qualifiers?.P582 && !to) { skipped.add("a tie that ended on a date Wikidata does not give to the day"); continue; }
        const id = `${owner.id}.${kind}.${child.id}`, claim = `wikidata-${id}`;
        batch.links.push({ id, from: owner.id, kind, to: child.id, valid_from: from, valid_to: to, claim_ids: [claim] });
        batch.claims.push({
          id: claim, says: kind === "owns" ? `${owner.name} is the parent of ${child.name}.` : `${owner.name} develops ${child.name}.`, basis: "reported",
          source_id: "wikidata", url: `https://www.wikidata.org/wiki/${qid}#${prop}`, published_at: null, true_from: from, true_to: to,
        });
      }
    }
  }
}
skipped.print("wikidata");
commit("wikidata", batch, { whole: true });
