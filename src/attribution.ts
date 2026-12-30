import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSources, ROOT } from "./store.ts";

/** Text of ATTRIBUTION.md. Written from sources.json, never by hand. */
export function attribution(): string {
  const sources = readSources();
  const section = (title: string, mode: string) => {
    const rows = sources.filter((s) => s.mode === mode);
    if (!rows.length) return "";
    return `## ${title}\n\n${rows.map((s) =>
      `- **[${s.name}](${s.url})** (\`${s.id}\`), ${s.licence} ([terms](${s.terms_url}), read ${s.checked_at}). ${s.attribution}`).join("\n")}\n\n`;
  };
  return `# Attribution

This file is generated from \`sources.json\`. Every row in the record names its source in \`source_id\`.

When you reuse the record, credit "Envisioning, envisioning.com" and keep the credit lines of the sources whose rows you use.

${section("Data we import", "open")}${section("Single facts we cite", "conditions")}${section("Pages we link to, one fact at a time", "cite_only")}We change the form of the data, not the figures: we map names to our ids, turn units into base units (thousands into single units), and join the files. Where we leave rows out, the importer says why.
`;
}

if (import.meta.main) writeFileSync(join(ROOT, "ATTRIBUTION.md"), attribution());
