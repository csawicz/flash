// Spaced repetition (FSRS) plus exam pacing: before a deck's exam, no card is scheduled
// past the halfway point to the exam, so everything comes back around at least once more.
import { createEmptyCard, fsrs, generatorParameters, type Card as FsrsCard, type Grade } from "ts-fsrs";

const scheduler = fsrs(generatorParameters({ enable_fuzz: false, enable_short_term: true }));

export function reviewCard(stored: string | null, at: Date, rating: Grade, examAt?: string): { fsrs: string; due: Date } {
  const card: FsrsCard = stored ? revive(JSON.parse(stored)) : createEmptyCard(at);
  const next = scheduler.next(card, at, rating).card;
  let due = next.due;
  if (examAt) {
    const exam = Date.parse(examAt);
    if (exam > at.getTime()) {
      const cap = new Date(at.getTime() + (exam - at.getTime()) / 2);
      if (due > cap) due = cap;
    }
  }
  next.due = due;
  return { fsrs: JSON.stringify(next), due };
}

function revive(raw: any): FsrsCard {
  return { ...raw, due: new Date(raw.due), last_review: raw.last_review ? new Date(raw.last_review) : undefined };
}
