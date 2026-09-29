// Record answers from the app and advance each card's spaced-repetition state.
// Idempotent on clientId, so the app can safely resend its offline queue.
import type { ReviewIn } from "../shared/types";
import { reviewCard } from "./srs";

type StateRow = { id: string; fsrs: string | null; attempts: number | null; correct: number | null; wrong_choices: string | null; exam_at: string | null };

export async function recordReviews(env: Env, reviews: ReviewIn[]) {
  if (!reviews.length) return { recorded: 0 };
  const db = env.DB;
  const ids = JSON.stringify(reviews.map((r) => r.clientId));
  const cardIds = JSON.stringify([...new Set(reviews.map((r) => r.cardId))]);
  const [seen, states] = await db.batch([
    db.prepare(`SELECT client_id FROM reviews WHERE client_id IN (SELECT value FROM json_each(?1))`).bind(ids),
    db.prepare(
      `SELECT c.id, cs.fsrs, cs.attempts, cs.correct, cs.wrong_choices, d.data ->> '$.examAt' AS exam_at
       FROM cards c JOIN decks d ON d.id = c.deck_id LEFT JOIN card_state cs ON cs.card_id = c.id
       WHERE c.id IN (SELECT value FROM json_each(?1))`,
    ).bind(cardIds),
  ]);

  const already = new Set((seen.results as any[]).map((r) => r.client_id));
  const fresh = reviews.filter((r) => !already.has(r.clientId)).sort((a, b) => a.at.localeCompare(b.at));
  if (!fresh.length) return { recorded: 0 };

  const byCard = new Map((states.results as StateRow[]).map((s) => [s.id, s]));
  const next = new Map<string, { card_id: string; fsrs: string; due: string; attempts: number; correct: number; last_at: string; last_correct: number; wrong_choices: string }>();
  for (const r of fresh) {
    const s = byCard.get(r.cardId);
    if (!s) continue; // card was removed; keep the review, skip the state
    const prev = next.get(r.cardId);
    const wrong: Record<string, number> = JSON.parse(prev?.wrong_choices ?? s.wrong_choices ?? "{}");
    if (!r.correct && r.choiceId) wrong[r.choiceId] = (wrong[r.choiceId] ?? 0) + 1;
    const { fsrs, due } = reviewCard(prev?.fsrs ?? s.fsrs, new Date(r.at), r.rating, s.exam_at ?? undefined);
    next.set(r.cardId, {
      card_id: r.cardId,
      fsrs,
      due: due.toISOString(),
      attempts: (prev?.attempts ?? s.attempts ?? 0) + 1,
      correct: (prev?.correct ?? s.correct ?? 0) + (r.correct ? 1 : 0),
      last_at: r.at,
      last_correct: r.correct ? 1 : 0,
      wrong_choices: JSON.stringify(wrong),
    });
  }

  const stmts = [
    db.prepare(
      `INSERT OR IGNORE INTO reviews (client_id, card_id, session_key, at, rating, correct, choice_id, ms)
       SELECT value ->> '$.clientId', value ->> '$.cardId', value ->> '$.sessionKey', value ->> '$.at', value ->> '$.rating',
         value ->> '$.correct', value ->> '$.choiceId', value ->> '$.ms'
       FROM json_each(?1)`,
    ).bind(JSON.stringify(fresh)),
  ];
  if (next.size)
    stmts.push(
      db.prepare(
        `INSERT INTO card_state (card_id, fsrs, due, attempts, correct, last_at, last_correct, wrong_choices)
         SELECT value ->> '$.card_id', value ->> '$.fsrs', value ->> '$.due', value ->> '$.attempts', value ->> '$.correct',
           value ->> '$.last_at', value ->> '$.last_correct', value ->> '$.wrong_choices'
         FROM json_each(?1) WHERE true
         ON CONFLICT (card_id) DO UPDATE SET fsrs = excluded.fsrs, due = excluded.due, attempts = excluded.attempts,
           correct = excluded.correct, last_at = excluded.last_at, last_correct = excluded.last_correct, wrong_choices = excluded.wrong_choices`,
      ).bind(JSON.stringify([...next.values()])),
    );
  await db.batch(stmts);
  return { recorded: fresh.length };
}
