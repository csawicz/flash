#!/usr/bin/env node
// Print the app's progress report (JSON) for agents planning the next sessions.
// Usage: node scripts/progress.mjs [--deck <deckId>] [--since <iso datetime>]
import { env } from "./env.mjs";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const params = new URLSearchParams();
if (opt("--deck")) params.set("deckId", opt("--deck"));
if (opt("--since")) params.set("since", opt("--since"));

const { FLASH_URL, FLASH_TOKEN } = env();
const res = await fetch(`${FLASH_URL}/api/v1/progress?${params}`, { headers: { authorization: `Bearer ${FLASH_TOKEN}` } });
if (!res.ok) {
  console.error(`HTTP ${res.status}: ${await res.text()}`);
  process.exit(1);
}
console.log(JSON.stringify(await res.json(), null, 2));
