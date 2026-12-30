// Checks the hand-made claims (part `core`) against their pages: the quote must be there word for word.
// For the Federal Register the title and the dates are compared too, through its API.
import { z } from "zod";
import { get, words } from "./lib.ts";
import { readPart } from "./store.ts";

const Rule = z.object({ title: z.string(), publication_date: z.string(), effective_on: z.string().nullable(), body_html_url: z.string(), raw_text_url: z.string(), abstract: z.string().nullable() });
const claims = readPart("claims", "core").filter((c) => !c.replaced_by && !c.withdrawn);
let wrong = 0;
await Promise.all(claims.map(async (c) => {
  const no = (why: string) => { wrong++; console.log(`${c.id}: ${why}`); };
  try {
    const rule = /federalregister\.gov\/documents\/\d+\/\d+\/\d+\/([\w-]+)/.exec(c.url)?.[1];
    if (!rule) {
      if (!c.quote) return no("has no quote");
      if (!words(await (await get(c.url)).text()).includes(words(c.quote))) no("the quote is not on the page");
      return;
    }
    const r = Rule.parse(await (await get(`https://www.federalregister.gov/api/v1/documents/${rule}.json`)).json());
    if (r.publication_date !== c.published_at) no(`was published on ${r.publication_date}`);
    if (c.id.endsWith("-published") && !c.says.includes(r.title)) no(`the title is "${r.title}"`);
    if (c.id.endsWith("-published") && r.effective_on && r.effective_on !== c.true_from) no(`took effect on ${r.effective_on}`);
    if (c.quote && !words(`${r.abstract} ${await (await get(r.raw_text_url)).text()}`).includes(words(c.quote))) no("the quote is not in the rule");
  } catch (e) {
    no(`could not be read (${e instanceof Error ? e.message : e})`);
  }
}));
console.log(`${claims.length} hand-made claims read, ${wrong} to look at`);
if (wrong) process.exitCode = 1;
