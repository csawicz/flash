import { useMemo, useRef, useState } from "react";
import type { AppState, Card, Choice } from "../shared/types";
import { Md } from "./Md";
import { flagCard, recordReview, setSessionStatus } from "./store";

export type QuizSpec = {
  key: string; // plan session key, or "adhoc:..." for practice started from a deck
  title: string;
  note?: string;
  cards: Card[];
};

type Item = { card: Card; choices: Choice[] | null; retry: boolean };
type Answer = { choiceId?: string; correct: boolean };

const PROVENANCE: Record<Card["provenance"], string> = {
  official: "Instructor question",
  derived: "From course material",
  generated: "AI-written practice",
};

function order(card: Card): Choice[] | null {
  if (card.type !== "mcq") return null;
  if (card.shuffle === false) return card.choices;
  return [...card.choices].sort(() => Math.random() - 0.5);
}

const isPlanSession = (key: string) => !key.startsWith("adhoc:");

export function Quiz({ spec, state, onExit }: { spec: QuizSpec; state: AppState; onExit: () => void }) {
  const [started, setStarted] = useState(false);
  const [queue, setQueue] = useState<Item[]>(() => spec.cards.map((card) => ({ card, choices: order(card), retry: false })));
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [results, setResults] = useState<{ card: Card; correct: boolean }[]>([]);
  const [flagging, setFlagging] = useState(false);
  const shownAt = useRef(Date.now());

  const topicName = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of state.courses) for (const t of c.topics ?? []) m.set(t.id, t.name);
    return (id: string) => m.get(id) ?? id;
  }, [state.courses]);

  const firstTries = results.filter((r, i) => results.findIndex((x) => x.card.id === r.card.id) === i);
  const score = firstTries.filter((r) => r.correct).length;
  const done = started && index >= queue.length;

  function start() {
    setStarted(true);
    shownAt.current = Date.now();
    if (isPlanSession(spec.key)) setSessionStatus(spec.key, "started");
  }

  function answerWith(correct: boolean, rating: 1 | 2 | 3 | 4, choiceId?: string) {
    const item = queue[index];
    setAnswer({ choiceId, correct });
    setResults((r) => [...r, { card: item.card, correct }]);
    recordReview({
      clientId: crypto.randomUUID(),
      cardId: item.card.id,
      sessionKey: spec.key,
      at: new Date().toISOString(),
      rating,
      correct,
      choiceId,
      ms: Date.now() - shownAt.current,
    });
    // A miss comes back once at the end of the session.
    if (!correct && !item.retry) setQueue((q) => [...q, { card: item.card, choices: order(item.card), retry: true }]);
  }

  function next() {
    const nextIndex = index + 1;
    setAnswer(null);
    setFlagging(false);
    setIndex(nextIndex);
    shownAt.current = Date.now();
    if (nextIndex >= queue.length && isPlanSession(spec.key)) {
      setSessionStatus(spec.key, "done", firstTries.length, score);
    }
  }

  if (!started) {
    return (
      <div className="screen quiz">
        <button className="link back" onClick={onExit}>
          ← Back
        </button>
        <h1>{spec.title}</h1>
        {spec.note && <Md className="note" text={spec.note} />}
        <p className="muted">{spec.cards.length ? `${spec.cards.length} questions. Misses come back once at the end.` : "No questions available for this session yet."}</p>
        {spec.cards.length > 0 && (
          <button className="primary big" onClick={start}>
            Start
          </button>
        )}
      </div>
    );
  }

  if (done) {
    const missed = firstTries.filter((r) => !r.correct);
    const missedTopics = [...new Set(missed.flatMap((r) => r.card.topics ?? []))];
    return (
      <div className="screen quiz">
        <h1>Done</h1>
        <p className="score">
          {score} / {firstTries.length} right on the first try
        </p>
        {missedTopics.length > 0 && (
          <p className="muted">Review next: {missedTopics.map(topicName).join(", ")}</p>
        )}
        <div className="actions">
          {missed.length > 0 && (
            <button
              className="secondary"
              onClick={() => {
                setQueue(missed.map((r) => ({ card: r.card, choices: order(r.card), retry: true })));
                setIndex(0);
                setResults([]);
                shownAt.current = Date.now();
              }}
            >
              Redo the {missed.length} missed
            </button>
          )}
          <button className="primary" onClick={onExit}>
            Finish
          </button>
        </div>
      </div>
    );
  }

  const item = queue[index];
  const card = item.card;

  return (
    <div className="screen quiz">
      <div className="quiz-head">
        <button className="link" onClick={onExit}>
          ✕
        </button>
        <div className="progress">
          <div style={{ width: `${(index / queue.length) * 100}%` }} />
        </div>
        <span className="muted small">
          {index + 1}/{queue.length}
        </span>
      </div>

      {item.retry && <p className="chip warn">Second try</p>}

      {card.type === "mcq" ? (
        <>
          <Md className="prompt" text={card.prompt} />
          <ol className="choices">
            {item.choices!.map((ch, i) => {
              const picked = answer?.choiceId === ch.id;
              const cls = !answer ? "" : ch.correct ? "right" : picked ? "wrong" : "other";
              return (
                <li key={ch.id}>
                  <button className={`choice ${cls}`} disabled={!!answer} onClick={() => answerWith(ch.correct, ch.correct ? 3 : 1, ch.id)}>
                    <span className="letter">{answer ? (ch.correct ? "✓" : picked ? "✗" : String.fromCharCode(65 + i)) : String.fromCharCode(65 + i)}</span>
                    <span className="choice-body">
                      <Md inline text={ch.text} />
                      {answer && <Md className="why" text={ch.explanation} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <>
          <Md className="prompt" text={card.front} />
          {!answer ? (
            <BasicReveal card={card} onRate={(rating) => answerWith(rating > 1, rating)} />
          ) : (
            <Md className="back" text={card.back} />
          )}
        </>
      )}

      {answer && (
        <div className="reveal">
          <p className={answer.correct ? "verdict right" : "verdict wrong"}>{answer.correct ? "Correct" : "Not quite"}</p>
          {card.explanation && <Md className="explain" text={card.explanation} />}
          <p className="meta">
            {PROVENANCE[card.provenance]}
            {card.source && (
              <>
                {" · "}
                {card.source.url ? (
                  <a href={card.source.url} target="_blank" rel="noopener noreferrer">
                    {card.source.label}
                    {card.source.page ? `, p. ${card.source.page}` : ""}
                  </a>
                ) : (
                  <>
                    {card.source.label}
                    {card.source.page ? `, p. ${card.source.page}` : ""}
                  </>
                )}
              </>
            )}
          </p>
          {flagging ? (
            <FlagForm
              onCancel={() => setFlagging(false)}
              onSubmit={async (reason, note) => {
                await flagCard(card.id, reason, note).catch(() => {});
                setFlagging(false);
                next();
              }}
            />
          ) : (
            <div className="actions">
              <button className="secondary" onClick={() => setFlagging(true)}>
                Flag
              </button>
              <button className="primary" onClick={next} autoFocus>
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BasicReveal({ card, onRate }: { card: Extract<Card, { type: "basic" }>; onRate: (rating: 1 | 3 | 4) => void }) {
  const [shown, setShown] = useState(false);
  if (!shown)
    return (
      <button className="primary big" onClick={() => setShown(true)}>
        Show answer
      </button>
    );
  return (
    <>
      <Md className="back" text={card.back} />
      <div className="rate">
        <button className="rate-again" onClick={() => onRate(1)}>
          Missed it
        </button>
        <button className="rate-good" onClick={() => onRate(3)}>
          Got it
        </button>
        <button className="rate-easy" onClick={() => onRate(4)}>
          Easy
        </button>
      </div>
    </>
  );
}

function FlagForm({ onSubmit, onCancel }: { onSubmit: (reason: string, note?: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState("wrong-answer");
  const [note, setNote] = useState("");
  return (
    <div className="flag-form">
      <p className="muted small">Flagged cards stop appearing until an agent fixes them.</p>
      <select value={reason} onChange={(e) => setReason(e.target.value)}>
        <option value="wrong-answer">The answer is wrong</option>
        <option value="confusing">Confusing question or explanation</option>
        <option value="not-on-exam">Not what we covered</option>
        <option value="duplicate">Duplicate</option>
      </select>
      <textarea placeholder="What's off? (optional)" value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
      <div className="actions">
        <button className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button className="primary" onClick={() => onSubmit(reason, note.trim() || undefined)}>
          Flag and skip
        </button>
      </div>
    </div>
  );
}
