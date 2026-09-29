#!/usr/bin/env node
// Validate a flash/v1 bundle: JSON Schema first, then the semantic rules in CONTRACT.md.
// Usage: node contract/validate.mjs <bundle.json> [--json]
// Exit code 0 = valid (warnings allowed), 1 = invalid, 2 = usage/IO error.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { checkRules, formatSchemaErrors } from "./rules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("usage: node validate.mjs <bundle.json> [--json]");
  process.exit(2);
}

let bundle;
try {
  bundle = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`cannot read ${file}: ${e.message}`);
  process.exit(2);
}

const schema = JSON.parse(readFileSync(join(here, "flash-v1.schema.json"), "utf8"));
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
validate(bundle);

const rules = checkRules(bundle);
const errors = [...formatSchemaErrors(validate.errors), ...rules.errors];
// Locally we can't see the app's database, so dangling references are only warnings here;
// the server rejects the import if they don't exist there.
const warnings = [
  ...rules.refs.map((r) => ({ path: r.path, message: `${r.kind} "${r.id}" not in this bundle; it must already exist in the app` })),
  ...rules.warnings,
];
const summary = { valid: errors.length === 0, counts: rules.counts, errors, warnings };

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  for (const e of errors) console.log(`ERROR   ${e.path}: ${e.message}`);
  for (const w of warnings) console.log(`warning ${w.path}: ${w.message}`);
  const c = summary.counts;
  console.log(`${summary.valid ? "VALID" : "INVALID"}: ${c.courses} courses, ${c.decks} decks, ${c.cards} cards, ${c.plans} plans / ${c.sessions} sessions, ${c.unresolved} unresolved; ${errors.length} errors, ${warnings.length} warnings`);
}
process.exit(summary.valid ? 0 : 1);
