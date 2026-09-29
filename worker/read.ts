import type { AppState, Card, CardStat, Course, Deck, SessionRow } from "../shared/types";

type SessionDbRow = {
  plan_id: string;
  id: string;
  data: string;
  plan_title: string;
  next_at: string | null;
  status: SessionRow["status"];
  answered: number;
  correct: number;
};

function toSession(r: SessionDbRow): SessionRow {
  return {
    ...JSON.parse(r.data),
    planId: r.plan_id,
    planTitle: r.plan_title,
    key: `${r.plan_id}/${r.id}`,
    nextAt: r.next_at,
    status: r.status,
    answered: r.answered,
    correctCount: r.correct,
  };
}

const SESSIONS_SQL = `SELECT s.plan_id, s.id, s.data, p.title AS plan_title, s.next_at, s.status, s.answered, s.correct
  FROM sessions s JOIN plans p ON p.id = s.plan_id AND p.archived = 0 ORDER BY s.at`;

/** Everything the app needs to work offline. */
export async function getState(env: Env): Promise<AppState> {
  const [courses, topics, decks, cards, stats, sessions, flags, unresolved] = await env.DB.batch([
    env.DB.prepare(`SELECT data FROM courses WHERE archived = 0`),
    env.DB.prepare(`SELECT course_id, id, name FROM topics`),
    env.DB.prepare(`SELECT data FROM decks WHERE archived = 0`),
    env.DB.prepare(`SELECT c.data FROM cards c JOIN decks d ON d.id = c.deck_id AND d.archived = 0 WHERE c.archived = 0`),
    env.DB.prepare(`SELECT card_id, due, attempts, correct, last_at, last_correct FROM card_state`),
    env.DB.prepare(SESSIONS_SQL),
    env.DB.prepare(`SELECT card_id, reason, note FROM flags WHERE resolved = 0`),
    env.DB.prepare(`SELECT ref, reason, source FROM unresolved ORDER BY ref`),
  ]);

  const topicsByCourse = new Map<string, { id: string; name: string }[]>();
  for (const t of topics.results as any[]) {
    if (!topicsByCourse.has(t.course_id)) topicsByCourse.set(t.course_id, []);
    topicsByCourse.get(t.course_id)!.push({ id: t.id, name: t.name });
  }

  return {
    serverTime: new Date().toISOString(),
    courses: (courses.results as any[]).map((r) => {
      const c: Course = JSON.parse(r.data);
      return { ...c, topics: topicsByCourse.get(c.id) ?? [] };
    }),
    decks: (decks.results as any[]).map((r) => JSON.parse(r.data) as Deck),
    cards: (cards.results as any[]).map((r) => JSON.parse(r.data) as Card),
    stats: Object.fromEntries(
      (stats.results as any[]).map((r): [string, CardStat] => [
        r.card_id,
        { due: r.due, attempts: r.attempts, correct: r.correct, lastAt: r.last_at, lastCorrect: r.last_correct === null ? null : !!r.last_correct },
      ]),
    ),
    sessions: (sessions.results as SessionDbRow[]).map(toSession),
    flags: Object.fromEntries((flags.results as any[]).map((r) => [r.card_id, { reason: r.reason, note: r.note ?? undefined }])),
    unresolved: (unresolved.results as any[]).map((r) => ({ ref: r.ref, reason: r.reason, source: r.source ? JSON.parse(r.source) : undefined })),
  };
}

/** What agents read to plan the next sessions (shape documented in contract/CONTRACT.md). */
export async function getProgress(env: Env, deckId: string | null, since: string | null) {
  const deckFilter = deckId ? `AND d.id = ?1` : "";
  const bind = (s: D1PreparedStatement) => (deckId ? s.bind(deckId) : s);
  const [decks, topics, cards, sessions, reviews, unresolved] = await env.DB.batch([
    bind(
      env.DB.prepare(
        `SELECT d.id, COUNT(c.id) AS cards, COUNT(cs.card_id) AS seen, SUM(cs.attempts) AS attempts, SUM(cs.correct) AS correct,
           SUM(CASE WHEN cs.due <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') THEN 1 ELSE 0 END) AS due
         FROM decks d JOIN cards c ON c.deck_id = d.id AND c.archived = 0 LEFT JOIN card_state cs ON cs.card_id = c.id
         WHERE d.archived = 0 ${deckFilter} GROUP BY d.id`,
      ),
    ),
    bind(
      env.DB.prepare(
        `SELECT d.id AS deck_id, t.value AS topic, SUM(COALESCE(cs.attempts, 0)) AS attempts, SUM(COALESCE(cs.correct, 0)) AS correct
         FROM decks d JOIN cards c ON c.deck_id = d.id AND c.archived = 0, json_each(c.data, '$.topics') t
         LEFT JOIN card_state cs ON cs.card_id = c.id
         WHERE d.archived = 0 ${deckFilter} GROUP BY d.id, t.value`,
      ),
    ),
    bind(
      env.DB.prepare(
        `SELECT c.id, cs.attempts, cs.correct, cs.last_at, cs.last_correct, cs.wrong_choices, cs.due, f.reason AS flag_reason, f.note AS flag_note
         FROM cards c JOIN decks d ON d.id = c.deck_id LEFT JOIN card_state cs ON cs.card_id = c.id
         LEFT JOIN flags f ON f.card_id = c.id AND f.resolved = 0
         WHERE c.archived = 0 AND (cs.card_id IS NOT NULL OR f.card_id IS NOT NULL) ${deckFilter}`,
      ),
    ),
    env.DB.prepare(SESSIONS_SQL),
    env.DB.prepare(`SELECT card_id, session_key, at, correct, rating, choice_id, ms FROM reviews WHERE at >= ?1 ORDER BY at`).bind(since ?? "9999"),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM unresolved`),
  ]);

  const byDeck = new Map<string, { id: string; attempts: number; accuracy: number | null }[]>();
  for (const t of topics.results as any[]) {
    if (!byDeck.has(t.deck_id)) byDeck.set(t.deck_id, []);
    byDeck.get(t.deck_id)!.push({ id: t.topic, attempts: t.attempts, accuracy: t.attempts ? t.correct / t.attempts : null });
  }

  return {
    contract: "flash/v1",
    asOf: new Date().toISOString(),
    decks: (decks.results as any[]).map((d) => ({
      id: d.id,
      cards: d.cards,
      seen: d.seen,
      due: d.due ?? 0,
      accuracy: d.attempts ? d.correct / d.attempts : null,
      topics: byDeck.get(d.id) ?? [],
    })),
    cards: (cards.results as any[]).map((c) => ({
      id: c.id,
      attempts: c.attempts ?? 0,
      correct: c.correct ?? 0,
      lastAt: c.last_at,
      lastCorrect: c.last_correct === null || c.last_correct === undefined ? null : !!c.last_correct,
      wrongChoices: c.wrong_choices ? JSON.parse(c.wrong_choices) : {},
      due: c.due,
      ...(c.flag_reason ? { flag: { reason: c.flag_reason, note: c.flag_note ?? undefined } } : {}),
    })),
    sessions: (sessions.results as SessionDbRow[]).map((s) => ({
      planId: s.plan_id,
      id: s.id,
      at: JSON.parse(s.data).at,
      status: s.status,
      answered: s.answered,
      correct: s.correct,
    })),
    ...(since ? { reviews: (reviews.results as any[]).map((r) => ({ cardId: r.card_id, sessionKey: r.session_key, at: r.at, correct: !!r.correct, rating: r.rating, choiceId: r.choice_id, ms: r.ms })) } : {}),
    unresolved: (unresolved.results as any[])[0].n,
  };
}
