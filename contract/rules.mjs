// Semantic rules for flash/v1 bundles that JSON Schema can't express.
// Shared by the CLI validator (contract/validate.mjs) and the server import (worker/import.ts).

/** Turn Ajv errors into readable {path, message} pairs. */
export function formatSchemaErrors(ajvErrors) {
  const out = [];
  for (const e of ajvErrors ?? []) {
    // if/then failures just repeat the real error underneath them
    if (e.keyword === "if") continue;
    let message = `${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ""}`;
    if (e.keyword === "not" && /^\/cards\/\d+$/.test(e.instancePath))
      message = "fields mixed across card types: basic cards take front/back; mcq cards take prompt/choices/shuffle";
    else if (e.keyword === "pattern" && e.params.pattern.includes("T\\d{2}"))
      message = "datetime needs ISO 8601 with an offset, e.g. 2026-09-29T20:00:00-04:00";
    else if (e.keyword === "contains" && e.instancePath.endsWith("/choices"))
      message = "mcq needs exactly one choice with correct: true";
    out.push({ path: e.instancePath || "/", message });
  }
  return out;
}

const ALL_NONE = /\b(all|none|both|neither) of the (above|following)\b|\b[a-f] and [a-f]\b/i;

/**
 * Check a schema-valid-ish bundle. Returns errors, warnings, and `refs`: ids the bundle
 * points at but doesn't define (they must already exist wherever the bundle is applied).
 */
export function checkRules(bundle, now = Date.now()) {
  const errors = [];
  const warnings = [];
  const refs = [];

  const courses = bundle.courses ?? [];
  const decks = bundle.decks ?? [];
  const cards = bundle.cards ?? [];
  const plans = bundle.plans ?? [];

  function dupes(list, label, base) {
    const seen = new Map();
    list.forEach((x, i) => {
      if (!x?.id) return;
      if (seen.has(x.id)) errors.push({ path: `/${base}/${i}/id`, message: `duplicate ${label} id "${x.id}" (also at index ${seen.get(x.id)})` });
      else seen.set(x.id, i);
    });
    return new Set(seen.keys());
  }

  const courseIds = dupes(courses, "course", "courses");
  const deckIds = dupes(decks, "deck", "decks");
  const cardIds = dupes(cards, "card", "cards");
  dupes(plans, "plan", "plans");

  const topicIds = new Set(courses.flatMap((c) => (c.topics ?? []).map((t) => `${c.id}:${t.id}`)));
  const deckCourse = new Map(decks.map((d) => [d.id, d.courseId]));

  function checkTime(value, path, { future } = {}) {
    if (typeof value !== "string") return;
    const t = Date.parse(value);
    if (Number.isNaN(t)) errors.push({ path, message: `unparseable datetime "${value}"` });
    else if (future && t < now) warnings.push({ path, message: `${value} is in the past` });
  }

  if (bundle.generatedAt) checkTime(bundle.generatedAt, "/generatedAt");

  decks.forEach((d, i) => {
    if (d.courseId && !courseIds.has(d.courseId)) refs.push({ kind: "course", id: d.courseId, path: `/decks/${i}/courseId` });
    if (d.examAt) checkTime(d.examAt, `/decks/${i}/examAt`, { future: true });
    if ((d.kind === "exam" || d.kind === "quiz") && !d.examAt)
      warnings.push({ path: `/decks/${i}`, message: `${d.kind} deck without examAt; the app cannot pace reviews toward the date` });
  });

  cards.forEach((c, i) => {
    const p = `/cards/${i}`;
    if (c.deckId && !deckIds.has(c.deckId)) refs.push({ kind: "deck", id: c.deckId, path: `${p}/deckId` });
    const courseId = deckCourse.get(c.deckId);
    for (const t of c.topics ?? []) {
      if (courseId && courseIds.has(courseId) && !topicIds.has(`${courseId}:${t}`))
        warnings.push({ path: `${p}/topics`, message: `topic "${t}" is not declared on course "${courseId}"; the app will create it with a placeholder name` });
    }
    if (c.type === "mcq" && Array.isArray(c.choices)) {
      const ids = c.choices.map((ch) => ch.id);
      if (new Set(ids).size !== ids.length) errors.push({ path: `${p}/choices`, message: "choice ids must be unique" });
      const texts = c.choices.map((ch) => (ch.text ?? "").trim().toLowerCase());
      if (new Set(texts).size !== texts.length) errors.push({ path: `${p}/choices`, message: "two choices have identical text" });
      if (c.shuffle !== false && c.choices.some((ch) => ALL_NONE.test(ch.text ?? "")))
        errors.push({ path: `${p}/choices`, message: 'a choice refers to other choices ("all of the above", "a and b", ...); set "shuffle": false' });
      c.choices.forEach((ch, j) => {
        if (ch.explanation && ch.text && ch.explanation.trim().toLowerCase() === ch.text.trim().toLowerCase())
          errors.push({ path: `${p}/choices/${j}/explanation`, message: "explanation just repeats the choice text; say why it is right or wrong" });
      });
    }
    if (!c.source) warnings.push({ path: p, message: "no source; add one so the student can check the card" });
  });

  plans.forEach((pl, i) => {
    const sessionIds = new Set();
    (pl.sessions ?? []).forEach((s, j) => {
      const p = `/plans/${i}/sessions/${j}`;
      if (sessionIds.has(s.id)) errors.push({ path: `${p}/id`, message: `duplicate session id "${s.id}" in plan "${pl.id}"` });
      sessionIds.add(s.id);
      checkTime(s.at, `${p}/at`, { future: !s.repeat });
      const sel = s.select ?? {};
      for (const id of sel.deckIds ?? []) if (!deckIds.has(id)) refs.push({ kind: "deck", id, path: `${p}/select/deckIds` });
      for (const id of sel.cardIds ?? []) if (!cardIds.has(id)) refs.push({ kind: "card", id, path: `${p}/select/cardIds` });
      if (sel.strategy === "listed" && !sel.cardIds) errors.push({ path: `${p}/select`, message: 'strategy "listed" needs cardIds' });
    });
  });

  const counts = {
    courses: courses.length,
    decks: decks.length,
    cards: cards.length,
    plans: plans.length,
    sessions: plans.reduce((n, p) => n + (p.sessions?.length ?? 0), 0),
    unresolved: bundle.unresolved?.length ?? 0,
  };
  return { errors, warnings, refs, counts };
}
