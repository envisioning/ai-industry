import { setTimeout as sleep } from "node:timers/promises";
import { extractText } from "unpdf";

const AGENT = "open-data-check/1.0";

export async function get(url: string, init: RequestInit = {}): Promise<Response> {
  let last = "";
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(url, {
        ...init, headers: { "User-Agent": AGENT, ...init.headers }, signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) return res;
      last = `HTTP ${res.status}`;
      await res.body?.cancel();
      if (res.status !== 429 && res.status < 500) break;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await sleep(2000 * 2 ** i);
  }
  throw new Error(`${url}: ${last}`);
}

/** RFC 4180 CSV with a header row. */
export function csv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (quoted) throw new Error("CSV ends inside a quoted cell");
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() ?? [];
  return rows.filter((r) => r.length > 1 || r[0]).map((r) => {
    if (r.length !== head.length) throw new Error(`CSV row has ${r.length} cells, the header has ${head.length}`);
    return Object.fromEntries(head.map((h, i) => [h, r[i]!.trim()]));
  });
}

export const slug = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/\+/g, "-plus").replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");

export const num = (s: string | undefined): number | null => {
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

export const isDay = (s: string | undefined): s is string => /^\d{4}-\d{2}-\d{2}$/.test(s ?? "");
export const amount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** Counts what an importer left out, so that a run never drops rows in silence. */
export class Skipped {
  #n = new Map<string, number>();
  add(why: string) { this.#n.set(why, (this.#n.get(why) ?? 0) + 1); }
  print(part: string) {
    for (const [why, n] of [...this.#n].sort((a, b) => b[1] - a[1])) console.log(`${part}: left out ${n} (${why})`);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", nbsp: " ", lt: "<", gt: ">", rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d", ndash: "\u2013", mdash: "\u2014" };
/** The words of a page without its markup, for looking up a quote. Spaces and quote marks are made equal. */
export const words = (html: string) => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
  .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m)
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, "").toLowerCase();

/** The words of a web page or a PDF. */
export async function pageWords(url: string): Promise<string> {
  const res = await get(url);
  if (!res.headers.get("content-type")?.includes("pdf")) return words(await res.text());
  const { text } = await extractText(new Uint8Array(await res.arrayBuffer()), { mergePages: true });
  return words(text.replace(/[<>&]/g, (c) => `&${{ "<": "lt", ">": "gt", "&": "amp" }[c]};`));
}
