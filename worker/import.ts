// Apply a flash/v1 bundle atomically. Each table gets one set-based statement fed by a
// JSON array (json_each), which keeps a whole import inside D1's per-request query limit.
import { checkRules, formatSchemaErrors, type Issue } from "../contract/rules.mjs";
import validateSchema from "./generated/validate-bundle.mjs";
import { nextOccurrence } from "./time";
import type { Card, Session } from "../shared/types";

export type ImportResult =
  | { ok: true; dryRun: boolean; counts: Record<string, number>; warnings: Issue[] }
  | { ok: false; errors: Issue[]; warnings: Issue[] };

async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Changes only when what counts as the right answer changes. */
function answerKey(card: Card) {
  if (card.type === "basic") return card.back;
  const right = card.choices.find((c) => c.correct);
  return JSON.stringify([right?.id, right?.text]);
}

export async function importBundle(env: Env, bundle: any, dryRun: boolean): Promise<ImportResult> {
  validateSchema(bundle);
  const rules = checkRules(bundle);
  const errors = [...formatSchemaErrors((validateSchema as any).errors), ...rules.errors];
  const warnings = [...rules.warnings];
  if (errors.length) return { ok: false, errors, warnings };

  // References to things not in this bundle must already exist here.
  if (rules.refs.length) {
    const want = (kind: string) => JSON.stringify(rules.refs.filter((r) => r.kind === kind).map((r) => r.id));
    const { results } = await env.DB.prepare(
      `SELECT 'course' AS kind, id FROM courses WHERE archived = 0 AND id IN (SELECT value FROM json_each(?1))
       UNION ALL SELECT 'deck', id FROM decks WHERE archived = 0 AND id IN (SELECT value FROM json_each(?2))
       UNION ALL SELECT 'card', id FROM cards WHERE archived = 0 AND id IN (SELECT value FROM json_each(?3))`,
    )
      .bind(want("course"), want("deck"), want("card"))
      .all<{ kind: string; id: string }>();
    const found = new Set(results.map((r) => `${r.kind}:${r.id}`));
    for (const r of rules.refs)
      if (!found.has(`${r.kind}:${r.id}`)) errors.push({ path: r.path, message: `${r.kind} "${r.id}" is neither in this bundle nor in the app` });
    if (errors.length) return { ok: false, errors, warnings };
  }

  if (dryRun) return { ok: true, dryRun: true, counts: rules.counts, warnings };

  const now = new Date();
  const ts = now.toISOString();
  const tz: string = bundle.timezone ?? env.DEFAULT_TZ;
  const db = env.DB;
  const stmts: D1PreparedStatement[] = [];

  const courses = bundle.courses ?? [];
  if (courses.length) {
    const rows = courses.map((c: any) => ({ id: c.id, data: JSON.stringify(c) }));
    const topics = courses.flatMap((c: any) => (c.topics ?? []).map((t: any) => ({ courseId: c.id, id: t.id, name: t.name })));
    stmts.push(
      db.prepare(
        `INSERT INTO courses (id, data, archived, updated_at)
         SELECT value ->> '$.id', value ->> '$.data', 0, ?2 FROM json_each(?1) WHERE true
         ON CONFLICT (id) DO UPDATE SET data = excluded.data, archived = 0, updated_at = excluded.updated_at`,
      ).bind(JSON.stringify(rows), ts),
      db.prepare(
        `INSERT INTO topics (course_id, id, name)
         SELECT value ->> '$.courseId', value ->> '$.id', value ->> '$.name' FROM json_each(?1) WHERE true
         ON CONFLICT (course_id, id) DO UPDATE SET name = excluded.name`,
      ).bind(JSON.stringify(topics)),
    );
  }

  const decks = bundle.decks ?? [];
  if (decks.length) {
    const rows = decks.map((d: any) => ({ id: d.id, courseId: d.courseId, data: JSON.stringify(d) }));
    stmts.push(
      db.prepare(
        `INSERT INTO decks (id, course_id, data, archived, updated_at)
         SELECT value ->> '$.id', value ->> '$.courseId', value ->> '$.data', 0, ?2 FROM json_each(?1) WHERE true
         ON CONFLICT (id) DO UPDATE SET course_id = excluded.course_id, data = excluded.data, archived = 0, updated_at = excluded.updated_at`,
      ).bind(JSON.stringify(rows), ts),
    );
  }

  const cards: Card[] = bundle.cards ?? [];
  if (cards.length) {
    const rows = await Promise.all(
      cards.map(async (c) => ({ id: c.id, deckId: c.deckId, data: JSON.stringify(c), hash: await sha256(answerKey(c)), topics: JSON.stringify(c.topics ?? []) })),
    );
    const json = JSON.stringify(rows);
    stmts.push(
      // A changed card answers its flag.
      db.prepare(
        `UPDATE flags SET resolved = 1 WHERE resolved = 0 AND card_id IN (
           SELECT c.id FROM cards c JOIN json_each(?1) j ON c.id = j.value ->> '$.id' WHERE c.data != j.value ->> '$.data')`,
      ).bind(json),
      // A changed answer invalidates what was memorized.
      db.prepare(
        `DELETE FROM card_state WHERE card_id IN (
           SELECT c.id FROM cards c JOIN json_each(?1) j ON c.id = j.value ->> '$.id' WHERE c.answer_hash != j.value ->> '$.hash')`,
      ).bind(json),
      db.prepare(
        `INSERT INTO cards (id, deck_id, data, answer_hash, archived, updated_at)
         SELECT value ->> '$.id', value ->> '$.deckId', value ->> '$.data', value ->> '$.hash', 0, ?2 FROM json_each(?1) WHERE true
         ON CONFLICT (id) DO UPDATE SET deck_id = excluded.deck_id, data = excluded.data, answer_hash = excluded.answer_hash,
           archived = 0, updated_at = excluded.updated_at`,
      ).bind(json, ts),
      // Undeclared topics get a placeholder name (their id).
      db.prepare(
        `INSERT OR IGNORE INTO topics (course_id, id, name)
         SELECT d.course_id, t.value, t.value FROM json_each(?1) j
         JOIN decks d ON d.id = j.value ->> '$.deckId', json_each(j.value ->> '$.topics') t`,
      ).bind(json),
    );
  }

  const plans = bundle.plans ?? [];
  if (plans.length) {
    const planRows = plans.map((p: any) => ({ id: p.id, title: p.title, replace: p.replace !== false }));
    const sessionRows = plans.flatMap((p: any) =>
      p.sessions.map((s: Session) => ({
        key: `${p.id}/${s.id}`,
        planId: p.id,
        id: s.id,
        data: JSON.stringify(s),
        tz,
        at: s.at,
        nextAt: nextOccurrence(s.at, s.repeat, tz, now)?.toISOString() ?? null,
      })),
    );
    stmts.push(
      db.prepare(
        `INSERT INTO plans (id, title, archived, updated_at)
         SELECT value ->> '$.id', value ->> '$.title', 0, ?2 FROM json_each(?1) WHERE true
         ON CONFLICT (id) DO UPDATE SET title = excluded.title, archived = 0, updated_at = excluded.updated_at`,
      ).bind(JSON.stringify(planRows), ts),
      // replace: sessions not yet started that the agent left out are dropped.
      db.prepare(
        `DELETE FROM sessions WHERE status IN ('pending', 'notified')
           AND plan_id IN (SELECT value ->> '$.id' FROM json_each(?1) WHERE value ->> '$.replace' = 1)
           AND plan_id || '/' || id NOT IN (SELECT value ->> '$.key' FROM json_each(?2))`,
      ).bind(JSON.stringify(planRows), JSON.stringify(sessionRows)),
      // A moved session is re-armed; one already started or done keeps its status.
      db.prepare(
        `INSERT INTO sessions (plan_id, id, data, tz, at, next_at, status, updated_at)
         SELECT value ->> '$.planId', value ->> '$.id', value ->> '$.data', value ->> '$.tz', value ->> '$.at', value ->> '$.nextAt', 'pending', ?2
         FROM json_each(?1) WHERE true
         ON CONFLICT (plan_id, id) DO UPDATE SET
           data = excluded.data,
           tz = excluded.tz,
           status = CASE WHEN sessions.at != excluded.at AND sessions.status IN ('pending', 'notified') THEN 'pending' ELSE sessions.status END,
           notified_at = CASE WHEN sessions.at != excluded.at THEN NULL ELSE sessions.notified_at END,
           next_at = CASE WHEN sessions.at != excluded.at OR sessions.next_at IS NULL THEN excluded.next_at ELSE sessions.next_at END,
           at = excluded.at,
           updated_at = excluded.updated_at`,
      ).bind(JSON.stringify(sessionRows), ts),
    );
  }

  const unresolved = bundle.unresolved ?? [];
  if (unresolved.length) {
    stmts.push(
      db.prepare(
        `INSERT INTO unresolved (ref, reason, source, generator, updated_at)
         SELECT value ->> '$.ref', value ->> '$.reason', value -> '$.source', ?2, ?3 FROM json_each(?1) WHERE true
         ON CONFLICT (ref) DO UPDATE SET reason = excluded.reason, source = excluded.source, generator = excluded.generator, updated_at = excluded.updated_at`,
      ).bind(JSON.stringify(unresolved), bundle.generator, ts),
    );
  }

  const archive = bundle.archive ?? {};
  for (const table of ["courses", "decks", "cards", "plans"] as const) {
    if (archive[table]?.length)
      stmts.push(db.prepare(`UPDATE ${table} SET archived = 1, updated_at = ?2 WHERE id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(archive[table]), ts));
  }
  if (archive.unresolved?.length)
    stmts.push(db.prepare(`DELETE FROM unresolved WHERE ref IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(archive.unresolved)));

  stmts.push(
    db.prepare(`INSERT INTO imports (at, generator, summary) VALUES (?1, ?2, ?3)`).bind(ts, bundle.generator, JSON.stringify({ counts: rules.counts, warnings: warnings.length })),
  );

  await db.batch(stmts);
  return { ok: true, dryRun: false, counts: rules.counts, warnings };
}
