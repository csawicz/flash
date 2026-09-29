#!/usr/bin/env node
// Validate a bundle locally, then import it into the live app.
// Usage: node scripts/push.mjs <bundle.json> [--dry-run]
// Reads FLASH_URL / FLASH_TOKEN from the environment or from flash/.env.local.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { env } from "./env.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("usage: node scripts/push.mjs <bundle.json> [--dry-run]");
  process.exit(2);
}

const validator = fileURLToPath(new URL("../contract/validate.mjs", import.meta.url));
const local = spawnSync(process.execPath, [validator, file], { stdio: "inherit" });
if (local.status !== 0) process.exit(local.status ?? 1);

const { FLASH_URL, FLASH_TOKEN } = env();
const dry = args.includes("--dry-run") ? "?dryRun=1" : "";
const res = await fetch(`${FLASH_URL}/api/v1/import${dry}`, {
  method: "POST",
  headers: { authorization: `Bearer ${FLASH_TOKEN}`, "content-type": "application/json" },
  body: readFileSync(file),
});
const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
for (const e of body.errors ?? []) console.log(`SERVER ERROR ${e.path}: ${e.message}`);
if (body.ok) console.log(`${body.dryRun ? "DRY RUN OK" : "IMPORTED"}: ${JSON.stringify(body.counts)}`);
else if (!body.errors) console.log(`FAILED: ${JSON.stringify(body)}`);
process.exit(body.ok ? 0 : 1);
