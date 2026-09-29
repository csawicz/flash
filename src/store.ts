// App state: the server snapshot cached for offline use, plus a queue of answers not yet
// sent. Answers update local stats immediately; the next sync replaces them with the server's.
import { useSyncExternalStore } from "react";
import type { AppState, ReviewIn, SessionStatus } from "../shared/types";
import { api, AuthError } from "./api";

type Store = {
  state: AppState | null;
  pending: ReviewIn[];
  syncing: boolean;
  lastSync: string | null;
  error: string | null;
  authFailed: boolean;
};

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable; the in-memory copy still works
  }
}

let store: Store = {
  state: read<AppState | null>("flash.state", null),
  pending: read<ReviewIn[]>("flash.pending", []),
  syncing: false,
  lastSync: read<string | null>("flash.lastSync", null),
  error: null,
  authFailed: false,
};

const listeners = new Set<() => void>();

function set(patch: Partial<Store>) {
  store = { ...store, ...patch };
  if ("state" in patch) write("flash.state", store.state);
  if ("pending" in patch) write("flash.pending", store.pending);
  if ("lastSync" in patch) write("flash.lastSync", store.lastSync);
  listeners.forEach((l) => l());
}

export function useStore(): Store {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => store,
  );
}

let inflight: Promise<void> | null = null;

export function sync(): Promise<void> {
  inflight ??= (async () => {
    set({ syncing: true });
    try {
      const sending = store.pending;
      if (sending.length) {
        await api("/reviews", { json: { reviews: sending } });
        const sent = new Set(sending.map((r) => r.clientId));
        set({ pending: store.pending.filter((r) => !sent.has(r.clientId)) });
      }
      const state = await api<AppState>("/state");
      set({ state, lastSync: new Date().toISOString(), error: null, authFailed: false });
    } catch (e) {
      set({ error: navigator.onLine ? (e as Error).message : "Offline: answers are saved and will sync later.", authFailed: e instanceof AuthError });
    } finally {
      set({ syncing: false });
      inflight = null;
    }
  })();
  return inflight;
}

let syncTimer: ReturnType<typeof setTimeout> | undefined;
function syncSoon() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, 1500);
}

export function recordReview(r: ReviewIn) {
  const state = store.state;
  if (state) {
    const prev = state.stats[r.cardId];
    // Rough local due time until the server computes the real one.
    const due = new Date(Date.parse(r.at) + (r.correct ? 10 : 1) * 60_000).toISOString();
    const stats = {
      ...state.stats,
      [r.cardId]: { due, attempts: (prev?.attempts ?? 0) + 1, correct: (prev?.correct ?? 0) + (r.correct ? 1 : 0), lastAt: r.at, lastCorrect: r.correct },
    };
    set({ state: { ...state, stats }, pending: [...store.pending, r] });
  } else set({ pending: [...store.pending, r] });
  syncSoon();
}

export function setSessionStatus(key: string, status: Extract<SessionStatus, "started" | "done" | "skipped">, answered?: number, correct?: number) {
  const state = store.state;
  if (state)
    set({
      state: {
        ...state,
        sessions: state.sessions.map((s) => (s.key === key ? { ...s, status, answered: answered ?? s.answered, correctCount: correct ?? s.correctCount } : s)),
      },
    });
  api("/sessions/status", { json: { key, status, answered, correct } }).catch(() => {});
}

export async function flagCard(cardId: string, reason: string, note?: string) {
  const state = store.state;
  if (state) set({ state: { ...state, flags: { ...state.flags, [cardId]: { reason, note } } } });
  await api("/flags", { json: { cardId, reason, note } });
}

export async function unflagCard(cardId: string) {
  const state = store.state;
  if (state) {
    const flags = { ...state.flags };
    delete flags[cardId];
    set({ state: { ...state, flags } });
  }
  await api(`/flags/${cardId}`, { method: "DELETE" });
}

export function resetLocal() {
  set({ state: null, pending: [], lastSync: null, error: null, authFailed: false });
}
