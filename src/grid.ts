// Prints the powers of the personal agents as one grid of products against powers, for a map: node src/grid.ts > grid.json
import { PERMISSIONS, POWERS, type Row } from "./schema.ts";
import { parts, readPart } from "./store.ts";

const COLUMNS: Record<(typeof POWERS)[number], string> = {
  read_mail: "Read mail", send_mail: "Send mail", book: "Book", pay: "Pay", use_screen: "Click in apps", background: "Keep working",
};
// From the least to the most the agent does without the person. Zero: the source does not say.
const LEVELS: Record<(typeof PERMISSIONS)[number], { name: string; strength: number }> = {
  not_stated: { name: "Approval not stated", strength: 0 },
  asks: { name: "Asks you every time", strength: 0.1 },
  can_skip: { name: "You can allow it ahead", strength: 0.5 },
  granted: { name: "Starts once you give access", strength: 1 },
};
const ORDER = ["muse", "chatgpt", "gemini", "claude", "copilot", "doubao"];

const all = <T extends "powers" | "claims" | "entities">(table: T): Row<T>[] => parts(table).flatMap((part) => readPart(table, part));
const claims = new Map(all("claims").map((c) => [c.id, c]));
const names = new Map(all("entities").map((e) => [e.id, e.name]));
const powers = all("powers");

/** The version that counts today: one that still works before one that ended, then the newest. */
const learned = (p: Row<"powers">) => p.valid_from ?? claims.get(p.claim_ids[0]!)?.learned_at ?? "";
const current = (rows: Row<"powers">[]) =>
  [...rows].sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || learned(b).localeCompare(learned(a)))[0]!;

const products = [...new Set(powers.map((p) => p.product))].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
const rows = products.map((product) => {
  const cells = Object.fromEntries(
    POWERS.flatMap((power) => {
      const versions = powers.filter((p) => p.product === product && p.power === power);
      if (!versions.length) return [];
      const now = current(versions);
      const since = versions.flatMap((p) => p.valid_from ?? []).sort()[0];
      return [[power, {
        level: now.permission,
        version: now.variant,
        ...(since && { since }),
        ...(now.status === "ended" && { ended: true }),
        ...(now.valid_to && { until: now.valid_to }),
        evidence: now.claim_ids.map((id) => {
          const c = claims.get(id)!;
          return { says: c.says, url: c.url, ...(c.quote && { quote: c.quote }) };
        }),
      }]];
    }),
  );
  return { name: names.get(product)!, node_id: product, cells };
});

console.log(JSON.stringify({
  title: "What each personal agent can do, and when it still asks you",
  note: "The dates are the first day a source shows the power in any version. Makers and the press say this. We did not test the agents.",
  columns: POWERS.map((id) => ({ id, name: COLUMNS[id] })),
  levels: PERMISSIONS.map((id) => ({ id, ...LEVELS[id] })).sort((a, b) => a.strength - b.strength),
  rows,
  record: { url: "https://github.com/envisioning/ai-industry#personal-agents", title: "Open the data" },
}, null, 2));
