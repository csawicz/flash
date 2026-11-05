import { useEffect, useMemo, useState } from "react";
import type { AppState, Deck, Select, SessionRow } from "../shared/types";
import { api, getKey, setKey } from "./api";
import { Md } from "./Md";
import { Quiz, type QuizSpec } from "./Quiz";
import { pickCards, pool } from "./select";
import { resetLocal, sync, unflagCard, useStore } from "./store";

type Route =
  | { name: "home" }
  | { name: "deck"; deckId: string }
  | { name: "session"; key: string }
  | { name: "practice"; key: string; title: string; select: Select }
  | { name: "settings" };

function routeFromUrl(): Route {
  const s = new URLSearchParams(location.search).get("s");
  return s ? { name: "session", key: s } : { name: "home" };
}

export function App() {
  const store = useStore();
  const [hasKey, setHasKey] = useState(() => {
    // A setup link carries the key in the fragment: /#key=xxxxx-...
    const m = location.hash.match(/key=([\w-]+)/);
    if (m) {
      setKey(m[1]);
      history.replaceState(null, "", location.pathname + location.search);
    }
    return !!getKey();
  });
  const [route, setRoute] = useState<Route>(routeFromUrl);

  useEffect(() => {
    if (!hasKey) return;
    sync();
    const onVisible = () => document.visibilityState === "visible" && sync();
    const onPop = (e: PopStateEvent) => setRoute((e.state as Route) ?? { name: "home" });
    // Tapping a notification while the app is open.
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "open") {
        const s = new URL(e.data.url, location.origin).searchParams.get("s");
        if (s) go({ name: "session", key: s });
        sync();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", sync);
    window.addEventListener("popstate", onPop);
    navigator.serviceWorker?.addEventListener("message", onMessage);
    const timer = setInterval(sync, 5 * 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", sync);
      window.removeEventListener("popstate", onPop);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      clearInterval(timer);
    };
  }, [hasKey]);

  function go(next: Route) {
    history.pushState(next, "", next.name === "session" ? `/?s=${encodeURIComponent(next.key)}` : "/");
    setRoute(next);
    window.scrollTo(0, 0);
  }
  const home = () => go({ name: "home" });

  if (!hasKey || store.authFailed)
    return (
      <Setup
        failed={store.authFailed}
        onDone={() => {
          setHasKey(true);
          sync();
        }}
      />
    );

  const state = store.state;
  if (!state) return <div className="screen center muted">{store.error ?? "Loading…"}</div>;

  switch (route.name) {
    case "session": {
      const s = state.sessions.find((x) => x.key === route.key);
      if (!s) return <Missing onBack={home} />;
      return <QuizFor key={s.key} state={state} spec={{ key: s.key, title: s.title, note: s.note }} select={s.select} onExit={home} />;
    }
    case "practice":
      return <QuizFor key={route.key} state={state} spec={{ key: route.key, title: route.title }} select={route.select} onExit={() => history.back()} />;
    case "deck": {
      const deck = state.decks.find((d) => d.id === route.deckId);
      if (!deck) return <Missing onBack={home} />;
      return <DeckScreen state={state} deck={deck} onBack={home} onPractice={(title, select) => go({ name: "practice", key: `adhoc:${deck.id}:${Date.now()}`, title, select })} />;
    }
    case "settings":
      return <Settings onBack={home} />;
    default:
      return <Home state={state} onOpen={go} />;
  }
}

/** Freeze the card selection when the session opens, so syncing mid-quiz can't reshuffle it. */
function QuizFor({ state, spec, select, onExit }: { state: AppState; spec: Omit<QuizSpec, "cards">; select: Select; onExit: () => void }) {
  const [cards] = useState(() => pickCards(state, select));
  return <Quiz spec={{ ...spec, cards }} state={state} onExit={onExit} />;
}

function Missing({ onBack }: { onBack: () => void }) {
  return (
    <div className="screen">
      <button className="link back" onClick={onBack}>
        ← Back
      </button>
      <p className="muted">That session or deck isn't here anymore. It may have been rescheduled.</p>
    </div>
  );
}

// ---------- home ----------

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

function whenLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (sameDay(d, now)) return fmtTime(iso);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, tomorrow)) return `Tomorrow ${fmtTime(iso)}`;
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + " " + fmtTime(iso);
}

function countdown(iso: string) {
  const ms = Date.parse(iso) - Date.now();
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (h >= 48) return `in ${Math.round(h / 24)} days`;
  return h > 0 ? `in ${h}h ${m}m` : `in ${m}m`;
}

function sessionTime(s: SessionRow) {
  return s.nextAt ?? s.at;
}

// A session stays startable for 90 minutes after its time, matching the "Up next" card.
const GRACE_MS = 90 * 60_000;

function statusLabel(s: SessionRow, now: number) {
  if (s.status === "done") return `✓ ${s.correctCount}/${s.answered}`;
  if (s.status === "started") return "in progress";
  const t = Date.parse(sessionTime(s));
  if (t > now) return "";
  return now - t < GRACE_MS ? "now" : "missed";
}

function Home({ state, onOpen }: { state: AppState; onOpen: (r: Route) => void }) {
  const store = useStore();
  const now = Date.now();
  const courseName = new Map(state.courses.map((c) => [c.id, c.name]));

  const exams = state.decks
    .filter((d) => (d.kind === "exam" || d.kind === "quiz") && d.examAt && Date.parse(d.examAt) > now && Date.parse(d.examAt) - now < 14 * 86_400_000)
    .sort((a, b) => Date.parse(a.examAt!) - Date.parse(b.examAt!));

  // Today's sessions plus anything coming up in the next 3 days.
  const sessions = state.sessions
    .filter((s) => {
      const t = Date.parse(sessionTime(s));
      return sameDay(new Date(t), new Date()) || (t > now && t - now < 3 * 86_400_000);
    })
    .sort((a, b) => Date.parse(sessionTime(a)) - Date.parse(sessionTime(b)));
  const upNext = sessions.find((s) => (s.status === "pending" || s.status === "notified") && Date.parse(sessionTime(s)) > now - GRACE_MS);

  return (
    <div className="screen">
      <header className="top">
        <h1>flash</h1>
        <div className="top-right">
          <span className={`dot ${store.syncing ? "busy" : store.error ? "bad" : "ok"}`} title={store.error ?? "Synced"} />
          <button className="link" onClick={() => onOpen({ name: "settings" })} aria-label="Settings">
            ⚙︎
          </button>
        </div>
      </header>

      <SetupBanners />
      {store.error && <p className="chip warn">{store.error}</p>}

      {exams.map((d) => (
        <div key={d.id} className="exam">
          <span className="muted small">{courseName.get(d.courseId)}</span>
          <strong>{d.title}</strong>
          <span className="countdown">{countdown(d.examAt!)}</span>
        </div>
      ))}

      {upNext && (
        <button className="hero" onClick={() => onOpen({ name: "session", key: upNext.key })}>
          <span className="muted small">{Date.parse(sessionTime(upNext)) <= now ? "Ready now" : `Up next · ${whenLabel(sessionTime(upNext))}`}</span>
          <strong>{upNext.title}</strong>
          <span className="small">
            {upNext.select.count ?? 10} questions{upNext.durationMin ? ` · ~${upNext.durationMin} min` : ""}
          </span>
          <span className="hero-go">Start →</span>
        </button>
      )}

      {sessions.length > 0 && (
        <section>
          <h2>Schedule</h2>
          <ul className="timeline">
            {sessions.map((s) => (
              <li key={s.key}>
                <button className={`row status-${s.status}`} onClick={() => onOpen({ name: "session", key: s.key })}>
                  <span className="time">{whenLabel(sessionTime(s))}</span>
                  <span className="grow">{s.title}</span>
                  <span className="chip">{statusLabel(s, now)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {state.courses.map((course) => {
        const decks = state.decks.filter((d) => d.courseId === course.id);
        if (!decks.length) return null;
        return (
          <section key={course.id}>
            <h2 style={course.color ? { borderColor: course.color } : undefined} className="course">
              {course.name}
            </h2>
            {decks.map((d) => (
              <DeckRow key={d.id} state={state} deck={d} onOpen={() => onOpen({ name: "deck", deckId: d.id })} />
            ))}
          </section>
        );
      })}

      {!state.decks.length && <p className="muted center">No flashcards yet. Your study agent will send them here.</p>}
    </div>
  );
}

function deckStats(state: AppState, deckId: string) {
  const cards = state.cards.filter((c) => c.deckId === deckId);
  let seen = 0,
    attempts = 0,
    correct = 0,
    due = 0;
  for (const c of cards) {
    const s = state.stats[c.id];
    if (!s) continue;
    seen++;
    attempts += s.attempts;
    correct += s.correct;
    if (Date.parse(s.due) <= Date.now()) due++;
  }
  return { total: cards.length, seen, due, accuracy: attempts ? Math.round((correct / attempts) * 100) : null };
}

function DeckRow({ state, deck, onOpen }: { state: AppState; deck: Deck; onOpen: () => void }) {
  const s = deckStats(state, deck.id);
  return (
    <button className="row deck" onClick={onOpen}>
      <span className="grow">
        <strong>{deck.title}</strong>
        <span className="muted small">
          {s.total} cards · {s.seen} seen{s.accuracy !== null ? ` · ${s.accuracy}% right` : ""}
          {s.due ? ` · ${s.due} due` : ""}
        </span>
      </span>
      <span className="muted">›</span>
    </button>
  );
}

// ---------- deck ----------

function DeckScreen({ state, deck, onBack, onPractice }: { state: AppState; deck: Deck; onBack: () => void; onPractice: (title: string, select: Select) => void }) {
  const course = state.courses.find((c) => c.id === deck.courseId);
  const s = deckStats(state, deck.id);
  const practiceCount = pool(state, { deckIds: [deck.id] }).length;
  const flagged = state.cards.filter((c) => c.deckId === deck.id && state.flags[c.id]);

  const topics = useMemo(() => {
    return (course?.topics ?? [])
      .map((t) => {
        const cards = pool(state, { deckIds: [deck.id], topics: [t.id] });
        let attempts = 0,
          correct = 0;
        for (const c of cards) {
          attempts += state.stats[c.id]?.attempts ?? 0;
          correct += state.stats[c.id]?.correct ?? 0;
        }
        return { ...t, cards: cards.length, accuracy: attempts ? correct / attempts : null };
      })
      .filter((t) => t.cards > 0);
  }, [state, deck.id, course]);

  return (
    <div className="screen">
      <button className="link back" onClick={onBack}>
        ← {course?.name ?? "Back"}
      </button>
      <h1>{deck.title}</h1>
      {deck.examAt && <p className="muted">{new Date(deck.examAt).toLocaleString([], { weekday: "long", hour: "numeric", minute: "2-digit" })} · {countdown(deck.examAt)}</p>}
      {deck.description && <Md className="note" text={deck.description} />}
      <p className="muted small">
        {s.total} cards · {s.seen} seen{s.accuracy !== null ? ` · ${s.accuracy}% right` : ""}
      </p>

      <div className="actions wrap">
        <button className="primary" disabled={practiceCount === 0} onClick={() => onPractice(`${deck.title}: mixed`, { deckIds: [deck.id], count: practiceCount, strategy: "mixed" })}>
          Practice all {practiceCount}
        </button>
        <button className="secondary" onClick={() => onPractice(`${deck.title}: weakest`, { deckIds: [deck.id], count: 10, strategy: "weakest" })}>
          Weakest 10
        </button>
        <button className="secondary" onClick={() => onPractice(`${deck.title}: new`, { deckIds: [deck.id], count: 10, strategy: "new" })}>
          New 10
        </button>
      </div>

      {topics.length > 0 && (
        <section>
          <h2>Topics</h2>
          <ul className="topics">
            {topics.map((t) => (
              <li key={t.id}>
                <button className="row" onClick={() => onPractice(t.name, { deckIds: [deck.id], topics: [t.id], count: t.cards, strategy: "mixed" })}>
                  <span className="grow">
                    {t.name}
                    <span className="bar">
                      <span style={{ width: `${Math.round((t.accuracy ?? 0) * 100)}%` }} className={t.accuracy === null ? "" : t.accuracy < 0.6 ? "low" : t.accuracy < 0.8 ? "mid" : "high"} />
                    </span>
                  </span>
                  <span className="muted small">{t.accuracy === null ? `${t.cards} new` : `${Math.round(t.accuracy * 100)}%`}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {flagged.length > 0 && (
        <section>
          <h2>Flagged by you</h2>
          {flagged.map((c) => (
            <div key={c.id} className="flagged">
              <Md className="small" text={c.type === "mcq" ? c.prompt : c.front} />
              <span className="muted small">
                {state.flags[c.id].reason}
                {state.flags[c.id].note ? `: ${state.flags[c.id].note}` : ""}
              </span>
              <br />
              <button className="link small" onClick={() => unflagCard(c.id).catch(() => {})}>
                Unflag
              </button>
            </div>
          ))}
        </section>
      )}

      {state.unresolved.length > 0 && (
        <details className="unresolved">
          <summary>Needs checking ({state.unresolved.length})</summary>
          <p className="muted small">The agent couldn't verify these answers, so they aren't quizzed.</p>
          <ul>
            {state.unresolved.map((u) => (
              <li key={u.ref}>
                <strong>{u.ref}</strong>: {u.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// ---------- notifications & install ----------

const isStandalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function urlB64ToBytes(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications were not allowed. You can turn them on in Settings → Notifications → flash.");
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await api<{ publicKey: string }>("/push/key");
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(publicKey) }));
  await api("/push/subscribe", { json: { subscription: sub.toJSON() } });
}

function SetupBanners() {
  const [perm, setPerm] = useState(() => (pushSupported() ? Notification.permission : "unsupported"));
  const [error, setError] = useState<string | null>(null);

  if (isIOS() && !isStandalone())
    return (
      <p className="banner">
        For study reminders, add flash to your Home Screen: tap <strong>Share</strong> → <strong>Add to Home Screen</strong>, then open it from there.
      </p>
    );
  if (perm === "default")
    return (
      <div className="banner">
        <span>Get a notification when each study session starts.</span>
        <button
          className="primary"
          onClick={() =>
            enablePush()
              .then(() => setPerm("granted"))
              .catch((e) => {
                setError(e.message);
                setPerm(Notification.permission);
              })
          }
        >
          Turn on reminders
        </button>
        {error && <span className="small bad">{error}</span>}
      </div>
    );
  if (perm === "denied") return <p className="banner small">Reminders are blocked. Turn them on in Settings → Notifications → flash.</p>;
  return null;
}

// ---------- settings & setup ----------

function Settings({ onBack }: { onBack: () => void }) {
  const store = useStore();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="screen">
      <button className="link back" onClick={onBack}>
        ← Back
      </button>
      <h1>Settings</h1>
      <section className="settings">
        <p>
          Last sync: {store.lastSync ? new Date(store.lastSync).toLocaleString() : "never"}
          {store.pending.length ? ` · ${store.pending.length} answers waiting to upload` : ""}
        </p>
        <button className="secondary" onClick={() => sync()}>
          Sync now
        </button>
        {pushSupported() && (
          <>
            <button
              className="secondary"
              onClick={() =>
                enablePush()
                  .then(() => api<{ ok: boolean }>("/push/test", { json: {} }))
                  .then((r) => setMsg(r.ok ? "Test notification sent." : "The push service rejected it; try turning reminders off and on."))
                  .catch((e) => setMsg(e.message))
              }
            >
              Send a test notification
            </button>
          </>
        )}
        {msg && <p className="small">{msg}</p>}
        <button
          className="link bad"
          onClick={() => {
            setKey(null);
            resetLocal();
            location.reload();
          }}
        >
          Sign out of this device
        </button>
      </section>
    </div>
  );
}

function Setup({ failed, onDone }: { failed: boolean; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(failed ? "That access key was not accepted." : null);
  return (
    <div className="screen center">
      <h1>flash</h1>
      <p className="muted">Enter your access key to connect this device.</p>
      <form
        className="setup"
        onSubmit={async (e) => {
          e.preventDefault();
          setKey(value);
          try {
            await api("/state");
            onDone();
          } catch (err) {
            setKey(null);
            setError((err as Error).message);
          }
        }}
      >
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="xxxxx-xxxxx-xxxxx-xxxxx" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        <button className="primary" type="submit" disabled={value.trim().length < 10}>
          Connect
        </button>
      </form>
      {error && <p className="bad small">{error}</p>}
    </div>
  );
}
