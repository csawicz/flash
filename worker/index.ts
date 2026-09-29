import { Hono } from "hono";
import type { ReviewIn } from "../shared/types";
import { importBundle } from "./import";
import { getProgress, getState } from "./read";
import { recordReviews } from "./reviews";
import { pushToAll, sendDuePushes } from "./push";

const app = new Hono<{ Bindings: Env }>().basePath("/api/v1");

app.get("/health", (c) => c.json({ ok: true, contract: "flash/v1" }));

// Single user: one bearer token for the app and for agents.
app.use("*", async (c, next) => {
  if (!c.env.FLASH_TOKEN) return c.json({ error: "server has no FLASH_TOKEN secret" }, 503);
  const header = c.req.header("authorization") ?? "";
  const given = new TextEncoder().encode(header.replace(/^Bearer\s+/i, ""));
  const want = new TextEncoder().encode(c.env.FLASH_TOKEN);
  if (given.byteLength !== want.byteLength || !crypto.subtle.timingSafeEqual(given, want)) return c.json({ error: "unauthorized" }, 401);
  await next();
});

// ---- agents ----

app.post("/import", async (c) => {
  let bundle: unknown;
  try {
    bundle = await c.req.json();
  } catch {
    return c.json({ ok: false, errors: [{ path: "/", message: "body is not JSON" }], warnings: [] }, 400);
  }
  const result = await importBundle(c.env, bundle, c.req.query("dryRun") === "1");
  return c.json(result, result.ok ? 200 : 422);
});

app.get("/progress", async (c) => c.json(await getProgress(c.env, c.req.query("deckId") ?? null, c.req.query("since") ?? null)));

// ---- app ----

app.get("/state", async (c) => c.json(await getState(c.env)));

app.post("/reviews", async (c) => {
  const { reviews } = await c.req.json<{ reviews: ReviewIn[] }>();
  return c.json(await recordReviews(c.env, reviews ?? []));
});

app.post("/sessions/status", async (c) => {
  const { key, status, answered, correct } = await c.req.json<{ key: string; status: "started" | "done" | "skipped"; answered?: number; correct?: number }>();
  if (!["started", "done", "skipped"].includes(status)) return c.json({ error: "bad status" }, 400);
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE sessions SET status = ?2,
       started_at = CASE WHEN ?2 = 'started' THEN ?3 ELSE started_at END,
       completed_at = CASE WHEN ?2 = 'done' THEN ?3 ELSE completed_at END,
       answered = COALESCE(?4, answered), correct = COALESCE(?5, correct), updated_at = ?3
     WHERE plan_id || '/' || id = ?1`,
  )
    .bind(key, status, now, answered ?? null, correct ?? null)
    .run();
  return c.json({ ok: true });
});

app.post("/flags", async (c) => {
  const { cardId, reason, note } = await c.req.json<{ cardId: string; reason: string; note?: string }>();
  await c.env.DB.prepare(
    `INSERT INTO flags (card_id, reason, note, at, resolved) VALUES (?1, ?2, ?3, ?4, 0)
     ON CONFLICT (card_id) DO UPDATE SET reason = excluded.reason, note = excluded.note, at = excluded.at, resolved = 0`,
  )
    .bind(cardId, reason, note ?? null, new Date().toISOString())
    .run();
  return c.json({ ok: true });
});

app.delete("/flags/:cardId{.+}", async (c) => {
  await c.env.DB.prepare(`UPDATE flags SET resolved = 1 WHERE card_id = ?1`).bind(c.req.param("cardId")).run();
  return c.json({ ok: true });
});

app.get("/push/key", (c) => c.json({ publicKey: c.env.VAPID_PUBLIC_KEY }));

app.post("/push/subscribe", async (c) => {
  const { subscription } = await c.req.json<{ subscription: { endpoint: string } }>();
  await c.env.DB.prepare(`INSERT INTO push_subs (endpoint, sub, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (endpoint) DO UPDATE SET sub = excluded.sub`)
    .bind(subscription.endpoint, JSON.stringify(subscription), new Date().toISOString())
    .run();
  return c.json({ ok: true });
});

app.post("/push/test", async (c) => {
  const outcomes = await pushToAll(c.env, { title: "flash", body: "Notifications work. Study reminders will look like this.", url: "/", tag: "test" });
  return c.json({ ok: outcomes.some((o) => o.status < 300), outcomes });
});

app.notFound((c) => c.json({ error: "not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message }, 500);
});

export default {
  fetch: app.fetch,
  scheduled: async (_event, env, ctx) => {
    ctx.waitUntil(sendDuePushes(env));
  },
} satisfies ExportedHandler<Env>;
