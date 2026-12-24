"""Per-account workout analyses. Foreground requests and the night worker share one claim."""
import logging
import threading
import time
from datetime import date, datetime, timedelta

from . import analysis_context as context, claude_api, openrouter as router, router_jobs as jobs, usage
from .dashboard_routes import workout_for_dashboard
from .models import AthleteStore, Workout
from .routes import get_session

log = logging.getLogger(__name__)
MAX_PER_NIGHT = 3
MAX_AGE_DAYS = 3


def provider(admin, cfg):
    if router.allowed(cfg, admin):
        return "router"
    if claude_api.status(admin)["available"]:
        return "claude"
    raise router.Problem("Keine Freigabe für den KI-Coach.", 403)


def missing(owner, today):
    """Only the account's own recent, completed activities. Never refresh presence here."""
    with get_session() as session:
        store = {row.key: row.value for row in session.query(AthleteStore).filter(
            AthleteStore.athlete_id == owner, AthleteStore.key.in_([context.LESSONS, context.CACHE]))}
        if not (store.get(context.LESSONS) or {}).get("auto", True):
            return []
        cache = store.get(context.CACHE) or {}
        rows = session.query(Workout).filter(Workout.athlete_id == owner,
            Workout.date.between(today - timedelta(days=MAX_AGE_DAYS), today),
            Workout.duration_min >= 10).order_by(Workout.date.desc(), Workout.id.desc())
        files = []
        for row in rows:
            w = workout_for_dashboard(row)
            file = w.get("file")
            if (file and not w.get("is_summary") and not (cache.get(file) or {}).get("analysis")
                    and str(w.get("date", ""))[:10] <= today.isoformat()):
                files.append(file)
        return files


def still_needed(owner, ticket):
    with jobs.ledger() as db:
        row = db.execute("SELECT file FROM analyses WHERE owner=? AND ticket=? AND state='pending'",
                         (owner, ticket)).fetchone()
    return bool(row and row["file"] in missing(owner, date.today()))


def result(row):
    return dict(file=row["file"], status=row["state"], text=row["answer"], stamp=round(row["stamp"] * 1000))


def recent(owner):
    with jobs.ledger() as db:
        return [result(row) for row in db.execute(
            "SELECT * FROM analyses WHERE owner=? AND stamp>=? ORDER BY stamp DESC LIMIT 50",
            (owner, time.time() - 7 * jobs.DAY))]


def claim(owner, file, source, refresh, night):
    now = time.time()
    with jobs.ledger() as db:  # BEGIN IMMEDIATE also serializes two browsers and a concurrent night run.
        old = db.execute("SELECT * FROM analyses WHERE owner=? AND file=?", (owner, file)).fetchone()
        if old:
            age = now - old["stamp"]
            if old["state"] == "pending" and age < (jobs.ACTIVE if old["ticket"] else 600):
                return result(old)
            if old["state"] == "done" and age < 7 * jobs.DAY and not refresh:
                return result(old)
            if old["state"] == "failed" and age < 300 and not refresh:
                raise router.Problem("Die Auswertung ist fehlgeschlagen. Bitte später erneut versuchen.", 409)
        if night:
            if old and (old["night"] == night or now - old["stamp"] < 600):
                return {"status": "skipped"}
            count = db.execute("SELECT count(*) FROM analyses WHERE owner=? AND night=?",
                               (owner, night)).fetchone()[0]
            if count >= MAX_PER_NIGHT:
                return {"status": "skipped"}
        db.execute("""INSERT OR REPLACE INTO analyses(owner,file,stamp,night,state,provider)
                      VALUES(?,?,?,?,'pending',?)""",
                   (owner, file, now, night or (old["night"] if old else None), source))
    return None


def finish(owner, file, reply):
    state = reply["status"]
    with jobs.ledger() as db:
        db.execute("""UPDATE analyses SET state=?, ticket=?, answer=?
                     WHERE owner=? AND file=? AND state='pending'""",
                   (state, reply.get("id") if state == "pending" else None,
                    reply.get("text") if state == "done" else None, owner, file))
        return result(db.execute("SELECT * FROM analyses WHERE owner=? AND file=?", (owner, file)).fetchone())


def start(owner, admin, file, prompt, *, refresh=False, night=None):
    if not isinstance(file, str) or not 0 < len(file) <= 512 or not isinstance(prompt, str) or not prompt.strip():
        raise router.Problem("Training oder Anfrage fehlt.")
    if len(prompt) > claude_api.PROMPT_MAX_CHARS:
        raise router.Problem("Die Anfrage ist zu lang.")
    cfg = router.config()
    if night:
        admin = jobs.active_admin(owner)
        if file not in missing(owner, date.today()):
            return {"status": "skipped"}
    source = provider(admin, cfg)
    if night and source == "router" and not cfg["batch"]:
        return {"status": "skipped"}
    existing = claim(owner, file, source, refresh, night)
    if existing:
        return existing
    try:
        if source == "router":
            reply = jobs.start(owner, cfg, {"task": "analysis", "prompt": prompt, "automatic": bool(night)},
                               admin, nightly_file=file if night else None)
        else:
            jobs.quota(owner, admin)
            tokens = {}
            try:
                if night:
                    reply = {"status": "pending", "id": claude_api.submit_batch(prompt, "analysis", owner)}
                else:
                    text = claude_api.chat(prompt, task="analysis", usage_out=tokens)
                    usage.record_ai_call(owner, "analysis", tokens)
                    reply = {"status": "done", "text": text}
            except claude_api.ClaudeError as exc:
                usage.record_ai_call(owner, "analysis", tokens, ok=False, error_code=exc.code)
                if not tokens:
                    usage.give_back_claude_call(owner)
                raise
        return finish(owner, file, reply)
    except Exception:
        finish(owner, file, {"status": "failed"})
        raise


def collect(owner, row):
    if row["provider"] == "router":
        reply = jobs.get(owner, row["ticket"])
    else:
        tokens = {}
        reply = claude_api.batch_result(row["ticket"], owner, usage_out=tokens)
        if tokens:
            usage.record_ai_call(owner, "analysis", tokens, ok=reply["status"] == "done", error_code="claude_batch")
    if reply["status"] != "pending":
        finish(owner, row["file"], reply)


def run_night(owner, admin, today):
    night = today.isoformat()
    with jobs.ledger() as db:
        used = db.execute("SELECT count(*) FROM analyses WHERE owner=? AND night=?", (owner, night)).fetchone()[0]
        if used >= MAX_PER_NIGHT:
            return
        seen = {row[0] for row in db.execute("""SELECT file FROM analyses WHERE owner=?
            AND (state IN ('pending','done') OR night=? OR stamp>?)""", (owner, night, time.time() - 600))}
    files = [f for f in missing(owner, today) if f not in seen]
    if not files:
        return
    prepare = context.builder(context.inputs(owner, today))
    for file in files[:MAX_PER_NIGHT - used]:
        prompt = prepare(file)
        if prompt:
            start(owner, admin, file, prompt, night=night)


def tick(scan=False):
    if not router._path("router_jobs.sqlite").exists():
        return
    now = time.time()
    with jobs.ledger() as db:
        db.execute("DELETE FROM analyses WHERE stamp<?", (now - 7 * jobs.DAY,))
        db.execute("""UPDATE analyses SET state='failed' WHERE state='pending' AND
                      ((ticket IS NULL AND stamp<?) OR stamp<?)""", (now - 600, now - jobs.ACTIVE))
        owners = [r[0] for r in db.execute("""SELECT owner FROM presence WHERE seen>? AND seen<=?
            AND (? OR owner IN (SELECT owner FROM analyses WHERE state='pending' AND ticket IS NOT NULL))""",
            (now - jobs.ACTIVE, now, scan))]
    for owner in owners:
        try:
            admin = jobs.active_admin(owner)
            cfg = router.config()
            source = provider(admin, cfg)
            with jobs.ledger() as db:
                pending = db.execute("""SELECT * FROM analyses WHERE owner=? AND state='pending'
                                      AND ticket IS NOT NULL""", (owner,)).fetchall()
            for row in pending:
                if row["provider"] == source:
                    collect(owner, row)
            if scan and (source != "router" or cfg["batch"]):
                run_night(owner, admin, date.today())
        except (router.Problem, claude_api.ClaudeError) as exc:
            log.info("Trainingsauswertung pausiert (Status %s)", exc.status)
        except Exception as exc:
            log.warning("Trainingsauswertung pausiert (%s)", type(exc).__name__)


def launch():
    def loop():
        last_scan = None
        while True:
            try:
                # Local server time. Pick up late Garmin syncs, even with no browser open.
                now = datetime.now()
                slot = (now.date(), now.hour, now.minute // 30)
                scan = 2 <= now.hour < 6 and slot != last_scan
                tick(scan)
                if scan:
                    last_scan = slot
            except Exception as exc:
                log.warning("Trainingsauswertung pausiert (%s)", type(exc).__name__)
            time.sleep(60)

    threading.Thread(target=loop, name="workout-analyses", daemon=True).start()
