#!/usr/bin/env python3
"""Stream Codex progress on flash bundles as one line per event.

Watches the Codex thread(s) for messages/turn ends, and school/study/flash/ for
bundle or CONTRACT-FEEDBACK.md changes. Changed bundles are validated and, if
valid, imported into the live app.
Offsets persist in a state file so re-arming does not repeat old events.

usage: watch-codex.py [--state PATH] [--since-now]
"""
import glob, json, os, subprocess, sys, time

CODEX_SESSIONS = os.path.expanduser("~/.codex/sessions")
SCHOOL = "/Users/chriss/Documents/Codex/2026-08-31/i-go-to-iu-bloomington-can/school"
OUT_DIR = os.path.join(SCHOOL, "study/flash")
FLASH = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUSH = os.path.join(FLASH, "scripts/push.mjs")

args = sys.argv[1:]
state_path = args[args.index("--state") + 1] if "--state" in args else os.path.join(FLASH, ".watch-codex.json")
try:
    state = json.load(open(state_path))
except Exception:
    state = {"offsets": {}, "files": {}}


def emit(msg):
    print(" ".join(msg.split())[:400], flush=True)


def save():
    tmp = state_path + ".tmp"
    try:
        with open(tmp, "w") as f:
            json.dump(state, f)
        os.replace(tmp, state_path)
    except OSError as e:  # e.g. disk full: keep watching, just don't persist
        emit(f"WATCHER could not save state: {e}")


def is_school_thread(path):
    """Main (non-subagent) Codex threads rooted in the school workspace."""
    try:
        with open(path) as f:
            meta = json.loads(f.readline()).get("payload", {})
    except Exception:
        return False
    return meta.get("cwd") == SCHOOL and not meta.get("parent_thread_id")


def text_of(payload):
    return "".join(c.get("text", "") for c in payload.get("content", []) if isinstance(c, dict))


def scan_thread(path):
    off = state["offsets"][path]
    size = os.path.getsize(path)
    if size <= off:
        return
    with open(path) as f:
        f.seek(off)
        chunk = f.read()
    # only consume complete lines
    end = chunk.rfind("\n") + 1
    state["offsets"][path] = off + len(chunk[:end].encode())
    tag = os.path.basename(path)[-12:-6]
    for line in chunk[:end].splitlines():
        try:
            d = json.loads(line)
        except Exception:
            continue
        p = d.get("payload", {})
        if d.get("type") == "response_item" and p.get("type") == "message":
            t = text_of(p)
            if p.get("role") == "assistant" and t.strip():
                emit(f"CODEX[{tag}] says: {t}")
            elif p.get("role") == "user" and "## My request:" in t:
                emit(f"USER->CODEX[{tag}]: {t.split('## My request:', 1)[1]}")
        elif d.get("type") == "event_msg" and p.get("type") == "task_complete":
            emit(f"CODEX[{tag}] turn complete (idle until the user replies)")
        elif d.get("type") == "event_msg" and p.get("type") in ("error", "turn_aborted"):
            emit(f"CODEX[{tag}] {p.get('type')}: {p.get('message', '')}")


def scan_outputs():
    for path in sorted(glob.glob(os.path.join(OUT_DIR, "*"))):
        try:
            mtime = os.path.getmtime(path)
        except FileNotFoundError:
            continue
        if time.time() - mtime < 2:  # still being written
            continue
        if state["files"].get(path) == mtime:
            continue
        state["files"][path] = mtime
        name = os.path.relpath(path, SCHOOL)
        if path.endswith(".json"):
            # push.mjs validates first and only imports a valid bundle; re-imports are idempotent upserts.
            r = subprocess.run(["node", PUSH, path], capture_output=True, text=True)
            lines = (r.stdout + r.stderr).strip().splitlines()
            errs = [l for l in lines if "ERROR" in l][:3]
            emit(f"BUNDLE {name}: {' / '.join(l for l in lines if l.startswith(('VALID', 'INVALID', 'IMPORTED', 'FAILED')))} {' | '.join(errs)}")
        elif path.endswith(".md"):
            emit(f"FEEDBACK {name} changed: {open(path).read()[:300]}")


if "--since-now" in args:
    state = {"offsets": {}, "files": {p: os.path.getmtime(p) for p in glob.glob(os.path.join(OUT_DIR, "*"))}}

# Threads that exist on the very first run start at their end; threads that
# appear later are new work and are read from the top.
first_run = not state["offsets"]
known = set()
while True:
    for path in glob.glob(os.path.join(CODEX_SESSIONS, "*/*/*/rollout-*.jsonl")):
        if path not in known:
            known.add(path)
            if path not in state["offsets"]:
                if time.time() - os.path.getmtime(path) > 6 * 3600 or not is_school_thread(path):
                    continue
                if first_run:
                    state["offsets"][path] = os.path.getsize(path)
                else:
                    emit(f"CODEX new school thread: {os.path.basename(path)}")
                    state["offsets"][path] = 0
        if path in state["offsets"]:
            scan_thread(path)
    first_run = False
    scan_outputs()
    save()
    time.sleep(2)
