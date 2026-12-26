#!/usr/bin/env node
// G42-B — daily page loads from the nginx access log, for the period before
// visit tracking existed. Read-only, aggregates only, no addresses.
//
//   node scripts/nginx-page-loads.mjs                 # every access.log* on disk
//   node scripts/nginx-page-loads.mjs --json
//   node scripts/nginx-page-loads.mjs --log /path/access.log --top 30
//
// The log is www-data:adm 0640: run it as a user in the `adm` group.

import { createReadStream, readdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createGunzip } from "node:zlib";
import { addLine, emptyTotals, summarise } from "./lib/nginx-traffic-core.mjs";

export const NOTE =
  "Page loads, not visitors: the addresses in this log are Cloudflare's, so visitors cannot be counted. " +
  "'Human-looking' means a browser user agent; scrapers that copy one are included, so real use is lower.";

export function parseArgs(argv) {
  const out = { json: false, log: "/var/log/nginx/access.log", top: 15 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") out.json = true;
    else if (argv[i] === "--log") out.log = argv[++i];
    else if (argv[i] === "--top") out.top = Math.max(0, Number(argv[++i]) || 0);
  }
  return out;
}

/** The log and its rotations (access.log, access.log.1, access.log.2.gz …). */
export function logFiles(log) {
  const base = path.basename(log);
  const rotated = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.\\d+)?(\\.gz)?$`);
  return readdirSync(path.dirname(log)).filter((f) => rotated.test(f)).sort().map((f) => path.join(path.dirname(log), f));
}

export async function main(argv = process.argv.slice(2), log = (m) => process.stdout.write(`${m}\n`)) {
  const args = parseArgs(argv);
  const files = logFiles(args.log);
  if (files.length === 0) throw new Error(`no log found at ${args.log}`);
  const totals = emptyTotals();
  for (const file of files) {
    const raw = createReadStream(file);
    const input = file.endsWith(".gz") ? raw.pipe(createGunzip()) : raw;
    // An unreadable file must fail the run: a silent gap would look like a quiet day.
    const failed = new Promise((_, reject) => { raw.on("error", reject); input.on("error", reject); });
    await Promise.race([failed, (async () => { for await (const line of createInterface({ input, crlfDelay: Infinity })) addLine(totals, line); })()]);
  }
  const s = { note: NOTE, files: files.length, ...summarise(totals, args.top) };
  if (args.json) {
    log(JSON.stringify(s));
    return s;
  }
  const row = (a, b, c, d) => `${String(a).padEnd(12)}${String(b).padStart(15)}${String(c).padStart(12)}${String(d).padStart(18)}`;
  log(NOTE);
  log("");
  log(row("Day (UTC)", "Human-looking", "Bots", "BlockID's tools"));
  for (const d of s.days) log(row(d.day, d.human, d.bot, d.own));
  log(row("Total", s.total.human, s.total.bot, s.total.own));
  if (s.top_human_looking_pages.length) {
    log("\nHuman-looking page loads by page");
    for (const p of s.top_human_looking_pages) log(`${String(p.loads).padStart(8)}  ${p.path}`);
  }
  log(`\nSkipped: ${s.skipped.not_a_page_load} requests that are not page loads, ${s.skipped.other_host} from other sites on this server, ${s.skipped.unparseable} unreadable lines.`);
  return s;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    process.stderr.write(`[nginx-page-loads] ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
