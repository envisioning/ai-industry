// Looks for the licence sentence of every source on its terms page. When it is gone, the source
// stops: imports refuse it until someone reads the new terms and clears terms_changed_at.
import { writeFileSync } from "node:fs";
import { get, words } from "./lib.ts";
import { readSources, today } from "./store.ts";

const sources = readSources();
let unread = 0;
await Promise.all(sources.map(async (s) => {
  if (!s.terms_quote || s.terms_changed_at) return;
  let page: string;
  try {
    page = words(await (await get(s.terms_url)).text());
  } catch (e) {
    unread++;
    console.log(`${s.id}: could not read the terms (${e instanceof Error ? e.message : e})`);
    return;
  }
  if (page.includes(words(s.terms_quote))) { s.checked_at = today(); return; }
  s.terms_changed_at = today();
  console.log(`::error::${s.id}: the licence sentence is no longer on ${s.terms_url}`);
}));
writeFileSync("sources.json", `${JSON.stringify(sources, null, 2)}\n`);
for (const s of sources) if (s.terms_changed_at) console.log(`${s.id}: stopped since ${s.terms_changed_at}`);
console.log(`${sources.filter((s) => s.terms_quote && s.checked_at === today()).length} terms pages read today, ${unread} could not be read`);
