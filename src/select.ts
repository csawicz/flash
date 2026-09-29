// Pick which cards a session asks (strategies are defined in contract/CONTRACT.md).
import type { AppState, Card, Select } from "../shared/types";

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Cards a selection could draw from: explicit cardIds plus deck cards matching the topics. */
export function pool(state: AppState, sel: Select): Card[] {
  const byId = new Map(state.cards.map((c) => [c.id, c]));
  const out = new Map<string, Card>();
  for (const id of sel.cardIds ?? []) if (byId.has(id)) out.set(id, byId.get(id)!);
  const decks = new Set(sel.deckIds ?? []);
  const topics = sel.topics?.length ? new Set(sel.topics) : null;
  for (const c of state.cards) {
    if (!decks.has(c.deckId)) continue;
    if (topics && !(c.topics ?? []).some((t) => topics.has(t))) continue;
    out.set(c.id, c);
  }
  // A card the student flagged as wrong isn't asked until an agent fixes it.
  return [...out.values()].filter((c) => !state.flags[c.id]);
}

export function pickCards(state: AppState, sel: Select, now = Date.now()): Card[] {
  const count = sel.count ?? 10;
  const strategy = sel.strategy ?? "mixed";
  if (strategy === "listed") {
    const byId = new Map(state.cards.map((c) => [c.id, c]));
    return (sel.cardIds ?? []).map((id) => byId.get(id)).filter((c): c is Card => !!c && !state.flags[c.id]).slice(0, count);
  }

  const cards = pool(state, sel);
  const stat = (c: Card) => state.stats[c.id];
  const unseen = shuffle(cards.filter((c) => !stat(c)));
  const seen = cards.filter((c) => stat(c));
  // Misses weigh more than successes, and a miss last time weighs most.
  const weakness = (c: Card) => {
    const s = stat(c)!;
    return (s.attempts - s.correct + (s.lastCorrect === false ? 2 : 0)) / (s.attempts + 1);
  };
  const weakest = shuffle(seen)
    .filter((c) => weakness(c) > 0)
    .sort((a, b) => weakness(b) - weakness(a));
  const due = seen.filter((c) => Date.parse(stat(c)!.due) <= now).sort((a, b) => Date.parse(stat(a)!.due) - Date.parse(stat(b)!.due));
  const rest = shuffle(seen);

  const order =
    strategy === "new"
      ? [...unseen, ...weakest, ...due, ...rest]
      : strategy === "due"
        ? [...due, ...unseen, ...weakest, ...rest]
        : strategy === "weakest"
          ? [...weakest, ...due, ...unseen, ...rest]
          : [
              // mixed: about 40% weakest, 30% due, the rest unseen
              ...weakest.slice(0, Math.ceil(count * 0.4)),
              ...due.slice(0, Math.ceil(count * 0.3)),
              ...unseen,
              ...weakest,
              ...due,
              ...rest,
            ];

  const picked = new Map<string, Card>();
  for (const c of order) {
    if (picked.size >= count) break;
    picked.set(c.id, c);
  }
  // Not enough cards on these topics yet (e.g. the agent hasn't sent them): top up from
  // the rest of the decks rather than running a short or empty session.
  if (picked.size < count && sel.topics?.length) {
    const more = pickCards(state, { ...sel, topics: undefined, cardIds: undefined, count: count + picked.size }, now);
    for (const c of more) {
      if (picked.size >= count) break;
      picked.set(c.id, c);
    }
  }
  return shuffle([...picked.values()]);
}
