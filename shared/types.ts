// Contract object shapes (see contract/flash-v1.schema.json) plus the app's own API payloads.

export type Source = { label: string; url?: string; page?: string };
export type Topic = { id: string; name: string };

export type Course = {
  id: string;
  name: string;
  code?: string;
  term?: string;
  canvasCourseId?: string;
  color?: string;
  topics?: Topic[];
};

export type Deck = {
  id: string;
  courseId: string;
  title: string;
  kind: "exam" | "quiz" | "unit" | "ongoing";
  examAt?: string;
  description?: string;
  sources?: Source[];
};

export type Choice = { id: string; text: string; correct: boolean; explanation: string };

type CardBase = {
  id: string;
  deckId: string;
  topics?: string[];
  difficulty?: 1 | 2 | 3;
  provenance: "official" | "derived" | "generated";
  source?: Source;
  explanation?: string;
};
export type BasicCard = CardBase & { type: "basic"; front: string; back: string };
export type McqCard = CardBase & { type: "mcq"; prompt: string; choices: Choice[]; shuffle?: boolean };
export type Card = BasicCard | McqCard;

export type Strategy = "mixed" | "due" | "weakest" | "new" | "listed";
export type Select = { cardIds?: string[]; deckIds?: string[]; topics?: string[]; count?: number; strategy?: Strategy };

export type Session = {
  id: string;
  title: string;
  at: string;
  durationMin?: number;
  note?: string;
  repeat?: { freq: "daily" | "weekly"; byDay?: string[]; until?: string };
  select: Select;
  notify?: { enabled?: boolean; title?: string; body?: string };
};

export type SessionStatus = "pending" | "notified" | "started" | "done" | "skipped";

// ---- API payloads ----

export type CardStat = {
  due: string;
  attempts: number;
  correct: number;
  lastAt: string | null;
  lastCorrect: boolean | null;
};

export type SessionRow = Session & {
  planId: string;
  planTitle: string;
  key: string; // `${planId}/${id}`
  nextAt: string | null;
  status: SessionStatus;
  answered: number;
  correctCount: number;
};

export type Unresolved = { ref: string; reason: string; source?: Source };

export type AppState = {
  serverTime: string;
  courses: Course[];
  decks: Deck[];
  cards: Card[];
  stats: Record<string, CardStat>;
  sessions: SessionRow[];
  flags: Record<string, { reason: string; note?: string }>;
  unresolved: Unresolved[];
};

export type ReviewIn = {
  clientId: string;
  cardId: string;
  sessionKey?: string;
  at: string;
  rating: 1 | 2 | 3 | 4; // FSRS: again, hard, good, easy
  correct: boolean;
  choiceId?: string;
  ms?: number;
};

export type PushMessage = { title: string; body: string; url: string; tag: string };
