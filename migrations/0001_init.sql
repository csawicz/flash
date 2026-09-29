-- Content (agent-owned). `data` holds the contract object as JSON, including x- fields.
CREATE TABLE courses (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE topics (
  course_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (course_id, id)
);

CREATE TABLE decks (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  data TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE cards (
  id TEXT PRIMARY KEY,
  deck_id TEXT NOT NULL,
  data TEXT NOT NULL,
  -- changes when the right answer changes; used to reset spaced-repetition state
  answer_hash TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX cards_deck ON cards (deck_id);

CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
  plan_id TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  tz TEXT NOT NULL,
  -- `at` exactly as the agent sent it; `next_at` is the next notification time in UTC ISO
  at TEXT NOT NULL,
  next_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | notified | started | done | skipped
  notified_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  answered INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (plan_id, id)
);
CREATE INDEX sessions_due ON sessions (status, next_at);

CREATE TABLE unresolved (
  ref TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  source TEXT,
  generator TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Progress (app-owned).
CREATE TABLE card_state (
  card_id TEXT PRIMARY KEY,
  fsrs TEXT NOT NULL,
  due TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  last_at TEXT,
  last_correct INTEGER,
  wrong_choices TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL UNIQUE,
  card_id TEXT NOT NULL,
  session_key TEXT,
  at TEXT NOT NULL,
  rating INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  choice_id TEXT,
  ms INTEGER
);
CREATE INDEX reviews_at ON reviews (at);

CREATE TABLE flags (
  card_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE push_subs (
  endpoint TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  generator TEXT NOT NULL,
  summary TEXT NOT NULL
);
