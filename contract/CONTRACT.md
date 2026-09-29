# flash/v1 data contract

How study agents (Codex, Claude Code, anything with a shell) hand flashcards, quizzes, and study schedules to the **flash** app, and how they read progress back.

- Schema (source of truth): [`flash-v1.schema.json`](flash-v1.schema.json)
- Validator: `node /Users/chriss/Documents/school/flash/contract/validate.mjs <bundle.json>`
- Worked example: [`examples/acct-a200-exam-1.sample.json`](examples/acct-a200-exam-1.sample.json)

## Who owns what

| Agent writes (content + plans) | App writes (progress) |
|---|---|
| courses, topics, decks, cards | answers, ratings, response times |
| plans and their sessions (when to study, what to study) | spaced-repetition state per card |
| archive requests | session status (notified / done / skipped) |
| `unresolved` items | card flags ("this answer looks wrong") |

Agents never write progress, and the app never edits content. The app reports problems with cards through **flags**, which agents read and fix.

## Flow

1. Write a **bundle**: one JSON file, any subset of the objects below.
2. Validate it: `node .../contract/validate.mjs bundle.json`. Exit 0 means valid; warnings are allowed. Fix every ERROR.
3. Deliver it (the app is live at https://flash.cypwnrepo.workers.dev):
   - **Codex:** save it to `school/study/flash/<name>.json` in the Codex workspace. A watcher validates and imports new files there.
   - **Direct:** `node /Users/chriss/Documents/school/flash/scripts/push.mjs <bundle.json> [--dry-run]` validates locally, then imports. It reads credentials from `flash/.env.local`, and the raw API is `POST /api/v1/import` with `Authorization: Bearer $FLASH_TOKEN`. Imports are all-or-nothing; `?dryRun=1` validates without applying.
   - **Reading results:** `node /Users/chriss/Documents/school/flash/scripts/progress.mjs [--deck <deckId>] [--since <iso>]`.

## Hierarchy

```
course (a class: "acct-a200")
  └─ topics (concepts, shared across the course's decks: "accrual")
  └─ deck (a thing to study for: "acct-a200/exam-1", kind exam|quiz|unit|ongoing)
       └─ cards (basic front/back, or mcq)
plan (a named schedule, e.g. "exam day")
  └─ sessions (when + which cards; each can send a notification)
```

## Rules

**IDs**
- Agents assign IDs, and they are permanent. Re-sending an ID **updates** that object; review history stays attached. Never reuse an ID for different content.
- Formats: course `acct-a200`, deck `<courseId>/<slug>`, card `<deckId>/<slug>` (recommended), topic `accrual`, choice `a`–`f`.
- Bundles are partial. Leaving something out **does not delete it**. To remove something, list its ID under `archive`. Archiving is a soft delete, and history is kept.
- An upserted object replaces the stored one wholesale, so send every field each time.
- If you change an MCQ's correct choice or a basic card's `back`, the app resets that card's spaced-repetition state, because the student memorized the old answer.

**Plans**
- `replace: true` (the default) means the sessions you send become the plan's complete future. Pending sessions you omit are removed. Sessions already started or finished are kept.
- Rescheduling ("I'm skipping Database, getting groceries at 11") means re-sending the plan with new times.

**Times**
- Always ISO 8601 **with an offset**: `2026-09-29T20:00:00-04:00`. The student is in `America/Indiana/Indianapolis`.
- Recurring sessions: `repeat: {freq: "daily"|"weekly", byDay?, until?}`. The time of day of `at`, read in the bundle `timezone`, is the recurrence time.

**MCQ cards** (the main exam-prep format)
- 2–6 choices, **exactly one** `correct: true`.
- **Every choice has an explanation.** For wrong choices, name the misconception that makes the choice tempting (for example, "$800 is what's still *unearned*"), not just "incorrect." For the right choice, show the reasoning or arithmetic.
- The app shuffles choices by default. If any choice refers to others ("all of the above", "a and b"), set `"shuffle": false`.
- The prompt must stand on its own: no "the figure above", no "question 12".
- Computational questions should use numbers a four-function calculator can handle.

**Basic cards**: `front`/`back`. Keep them atomic, one fact or distinction per card.

**Honesty about sources** (this matters; see HANDOFF.md)
- `provenance`: `official` = instructor question with the instructor's key · `derived` = from course material, answer worked out by the agent · `generated` = new practice written by the agent.
- Include a `source` (label + URL + page when known). Canvas URLs are fine.
- **Never turn an unverified answer into a card.** If the key is uncertain (unreadable figure, ambiguous options, contradicting sources), put it in `unresolved` with a reason. The app shows these as "needs checking" and never quizzes them. `unresolved` items are keyed by `ref`. Once one is settled, list its `ref` under `archive.unresolved` and, if it's now verified, send it as a card.

**Text**: a Markdown subset (bold, italic, lists, tables, inline code). No HTML and no images in v1. Describe a figure in words, or mark the item `unresolved`.

**Limits**: 500 cards per bundle. Split larger sets into several bundles.

**Extensions**: keys starting with `x-` are allowed on the bundle, courses, decks, cards, plans, and sessions (for example, `"x-canvasQuestion": 57`). The app stores them without using them. Every other unknown key is an error, which catches typos.

## Sessions: what gets asked

`select` picks a pool: `cardIds` plus all cards in `deckIds`, filtered by `topics` if given. `count` (default 10) is how many to ask. `strategy` orders the pool:

| strategy | picks |
|---|---|
| `mixed` (default) | blend of weakest, due, and unseen |
| `weakest` | most-missed and slowest first |
| `due` | spaced-repetition due cards |
| `new` | unseen cards first |
| `listed` | exactly `cardIds`, in order |

The notification uses `notify.title`/`notify.body`, falling back to the session title. `notify.enabled: false` makes a session silent.

The app also paces spaced repetition toward a deck's `examAt`, so every card comes up before the exam. Agents do not have to schedule every card by hand.

## Reading progress (app to agent), draft

`GET /api/v1/progress?deckId=acct-a200/exam-1&since=<datetime>` returns:

```json
{
  "contract": "flash/v1",
  "asOf": "2026-09-29T13:30:00-04:00",
  "decks": [{ "id": "acct-a200/exam-1", "cards": 60, "seen": 34, "accuracy": 0.71,
              "topics": [{ "id": "accrual", "attempts": 18, "accuracy": 0.56 }] }],
  "cards": [{ "id": "…", "attempts": 3, "correct": 1, "lastAt": "…", "lastCorrect": false,
              "wrongChoices": { "c": 2 }, "due": "…", "flag": { "reason": "wrong-answer", "note": "…" } }],
  "sessions": [{ "planId": "acct-exam-1-day", "id": "midday-accruals", "status": "done", "answered": 15, "correct": 9 }],
  "unresolved": 3
}
```

Use it to build the next plan: re-drill weak topics, write new cards that target the most-picked wrong choices, and fix or archive flagged cards.

## Versioning and negotiation

- Every bundle declares `"contract": "flash/v1"`. Breaking changes will mean `flash/v2`. Additive changes update this file and the schema in place.
- **If the contract blocks you** (a field you need, a rule you can't meet), don't work around it silently. Write the request to `school/study/flash/CONTRACT-FEEDBACK.md`, and use `x-` fields in the meantime.

## Checklist before handing off a bundle

- [ ] Validator exits 0.
- [ ] Every MCQ has exactly one correct choice, and every choice explains *why*.
- [ ] Nothing with an uncertain key is a card; it's in `unresolved` instead.
- [ ] Every card has `provenance` and a `source`.
- [ ] Topics cover the instructor's topic list, weighted toward the student's weak spots.
- [ ] Session times are in the future, carry offsets, and fit the student's actual day.
