import { buildPushPayload, type PushSubscription } from "@block65/webcrypto-web-push";
import type { PushMessage, Session } from "../shared/types";
import { nextOccurrence } from "./time";

// A session notification this late is stale; the app still lists the session.
const MAX_LATE_MS = 60 * 60 * 1000;

export async function pushToAll(env: Env, message: PushMessage) {
  const { results } = await env.DB.prepare(`SELECT endpoint, sub FROM push_subs`).all<{ endpoint: string; sub: string }>();
  const vapid = { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const outcomes: { endpoint: string; status: number }[] = [];
  for (const row of results) {
    const sub: PushSubscription = JSON.parse(row.sub);
    const payload = await buildPushPayload({ data: JSON.stringify(message), options: { ttl: 3600, urgency: "high", topic: message.tag.slice(0, 32).replace(/[^A-Za-z0-9_-]/g, "-") } }, sub, vapid);
    const res = await fetch(sub.endpoint, payload);
    outcomes.push({ endpoint: new URL(row.endpoint).host, status: res.status });
    // The subscription is gone (app deleted, permission revoked).
    if (res.status === 404 || res.status === 410) await env.DB.prepare(`DELETE FROM push_subs WHERE endpoint = ?1`).bind(row.endpoint).run();
    else if (!res.ok) console.error("push failed", res.status, await res.text());
  }
  return outcomes;
}

/** Cron: notify every session that has come due in the last hour, once. */
export async function sendDuePushes(env: Env, now = new Date()) {
  const { results } = await env.DB.prepare(
    `SELECT s.plan_id, s.id, s.data, s.tz FROM sessions s JOIN plans p ON p.id = s.plan_id AND p.archived = 0
     WHERE s.next_at IS NOT NULL AND s.next_at <= ?1 AND s.next_at > ?2
       AND (s.status = 'pending' OR s.data ->> '$.repeat' IS NOT NULL)`,
  )
    .bind(now.toISOString(), new Date(now.getTime() - MAX_LATE_MS).toISOString())
    .all<{ plan_id: string; id: string; data: string; tz: string }>();

  for (const row of results) {
    const s: Session = JSON.parse(row.data);
    if (s.notify?.enabled !== false) {
      await pushToAll(env, {
        title: s.notify?.title ?? s.title,
        body: s.notify?.body ?? (s.durationMin ? `About ${s.durationMin} minutes. Tap to start.` : "Tap to start."),
        url: `/?s=${encodeURIComponent(`${row.plan_id}/${row.id}`)}`,
        tag: `${row.plan_id}/${row.id}`,
      });
    }
    // One-offs are done notifying. Repeating sessions start a fresh occurrence: pending
    // again with a clean score, and armed for the next time.
    const next = s.repeat ? nextOccurrence(s.at, s.repeat, row.tz, now) : null;
    await env.DB.prepare(
      `UPDATE sessions SET notified_at = ?3, next_at = ?4,
         status = CASE WHEN ?5 THEN 'pending' ELSE 'notified' END,
         answered = CASE WHEN ?5 THEN 0 ELSE answered END,
         correct = CASE WHEN ?5 THEN 0 ELSE correct END
       WHERE plan_id = ?1 AND id = ?2`,
    )
      .bind(row.plan_id, row.id, now.toISOString(), next?.toISOString() ?? null, s.repeat ? 1 : 0)
      .run();
  }
}
