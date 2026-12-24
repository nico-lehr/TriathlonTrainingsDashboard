"""Private, durable queue for one dashboard server. Never infer activity from syncs or polling."""
from contextlib import contextmanager
from datetime import date, datetime, time as wall_time, timedelta
import hashlib
import json
import logging
import os
import re
import sqlite3
import threading
import time
import uuid

from . import auth, claude_api, openrouter as router, usage
from .models import AthleteLogin, AthleteStore
from .routes import get_session

DAY = 86400
ACTIVE = 2 * DAY
wake = threading.Event()
log = logging.getLogger(__name__)


@contextmanager
def ledger():
    path = router._path("router_jobs.sqlite")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not path.exists():
        path.touch(mode=0o600, exist_ok=True)
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        db.execute("""CREATE TABLE IF NOT EXISTS presence (
            owner INTEGER PRIMARY KEY, seen REAL, version INTEGER)""")
        db.execute("""CREATE TABLE IF NOT EXISTS analyses (
            owner INTEGER, file TEXT, stamp REAL, night TEXT, state TEXT, provider TEXT,
            ticket TEXT, answer TEXT, PRIMARY KEY(owner, file))""")
        db.execute("""CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, owner INTEGER, stamp REAL, month TEXT, revision TEXT,
            sig TEXT, kind TEXT, model TEXT, state TEXT, due REAL, remote TEXT,
            payload TEXT, snapshot TEXT, answer TEXT, cost INTEGER DEFAULT 0,
            reserved INTEGER DEFAULT 0, saved INTEGER DEFAULT 0, provider TEXT, estimated INTEGER DEFAULT 0, model_delta INTEGER DEFAULT 0)""")
        db.execute("CREATE INDEX IF NOT EXISTS by_request ON jobs(owner,sig,stamp)")
        db.execute("CREATE INDEX IF NOT EXISTS by_state ON jobs(state,due)")
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    finally:
        db.close()


def visit(owner):
    with get_session() as session:
        version = auth.login_version(session, owner)
    with ledger() as db:
        db.execute("INSERT OR REPLACE INTO presence VALUES(?,?,?)", (owner, time.time(), version))


def active_admin(owner):
    with ledger() as db:
        row = db.execute("SELECT * FROM presence WHERE owner=?", (owner,)).fetchone()
    if not row or not 0 <= time.time() - row["seen"] < ACTIVE:
        raise router.Problem("Bitte das Dashboard erneut öffnen.", 409)
    with get_session() as session:
        admin = auth.is_admin(session, owner)
        if (row["version"] != auth.login_version(session, owner)
                or not session.query(AthleteLogin).filter_by(athlete_id=owner).first()):
            raise router.Problem("Sitzung abgelaufen.", 403)
    return admin


def access(owner, cfg):
    admin = active_admin(owner)
    if not router.allowed(cfg, admin):
        raise router.Problem("OpenRouter ist nicht freigegeben.", 403)
    return admin


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()


def plan_state(owner, first):
    keys = ["triathlon_dashboard_" + k + "_v1" for k in
            ("goals", "athlete_profile", "planned_workouts", "plan_wishes", "recovery")]
    with get_session() as session:
        data = {x.key: x.value for x in session.query(AthleteStore).filter(
            AthleteStore.athlete_id == owner, AthleteStore.key.in_(keys))}
    if (not isinstance(data.get(keys[0]), list) or not isinstance(data.get(keys[1]), dict)
            or not isinstance(data.get(keys[2]), list)):
        raise router.Problem("Trainingsprofil oder Plan fehlt.", 409)
    goal = next((g for g in data[keys[0]] if isinstance(g, dict) and g.get("isPrimary")), {})
    workouts = [w for w in data[keys[2]] if isinstance(w, dict) and isinstance(w.get("date"), str)]
    last = max((w["date"] for w in workouts if w.get("goalId") == goal.get("id")), default="")
    if (not goal.get("id") or not data.get(keys[1], {}).get("trainingDays")
            or str(goal.get("date") or "") < first or not last
            or last != (date.fromisoformat(first) - timedelta(days=1)).isoformat()):
        raise router.Problem("Plan oder Ziel hat sich geändert.", 409)
    # A midnight reset and completed past sessions must not invalidate next
    # week. Keep upcoming sessions, persistent restrictions and the primary goal.
    profile = data[keys[1]]
    since = (date.fromisoformat(first) - timedelta(days=6)).isoformat()
    plan = [{k: w.get(k) for k in ("id", "goalId", "date", "sport", "duration_min", "intensity")}
            for w in workouts if w["date"] >= since]
    important = {k: v for k, v in goal.items() if not k.startswith("_") and
                 k not in ("recommendation", "recommendationAt", "lastPlannedAt")}
    recovery = data.get(keys[4]) if isinstance(data.get(keys[4]), dict) else {}
    return [first, digest([important, profile, plan, data.get(keys[3]), recovery.get("injury") == "yes"])]


def month_key():
    return date.today().strftime("%Y-%m")


def totals(db, owner=None):
    row = db.execute("""SELECT coalesce(sum(cost),0),coalesce(sum(reserved),0),coalesce(sum(saved),0),
        coalesce(sum(estimated),0) FROM jobs WHERE month=? AND (? IS NULL OR owner=?)""",
                     (month_key(), owner, owner)).fetchone()
    return dict(spent=row[0]/1e6, pending=row[1]/1e6, saved=row[2]/1e6, estimated=row[3])


def stats():
    with ledger() as db:
        summary = totals(db)
        summary["delta"] = db.execute("SELECT coalesce(sum(model_delta),0) FROM jobs WHERE month=?",
                                      (month_key(),)).fetchone()[0] / 1e6
        summary["providers"] = [dict(x) for x in db.execute("""SELECT provider, sum(cost)/1000000.0 AS cost
            FROM jobs WHERE month=? AND provider IS NOT NULL GROUP BY provider""", (month_key(),))]
    return summary


def reserve(db, cfg, owner, amount):
    for limit, who in (("monthly", None), ("per_user", owner)):
        value = totals(db, who)
        if value["spent"] + value["pending"] + amount/1e6 > cfg[limit]:
            raise router.Problem("OpenRouter-Monatsbudget reicht für diese Anfrage nicht.", 429)
    if amount > cfg["per_call"] * 1e6:
        raise router.Problem("Kostenlimit pro Anfrage erreicht.", 429)


def job_result(row):
    return dict(id=row["id"], status=row["state"] if row["state"] in ("done", "failed") else "pending",
                text=row["answer"], model=row["model"], cost=row["cost"]/1e6,
                estimated=bool(row["estimated"]))


def get(owner, jid):
    with ledger() as db:
        row = db.execute("SELECT * FROM jobs WHERE owner=? AND id=?", (owner, jid)).fetchone()
    if not row:
        raise router.Problem("Auftrag nicht gefunden.", 404)
    if row["state"] == "done" and not row["answer"]:
        raise router.Problem("Ergebnis abgelaufen.", 410)
    if row["snapshot"] and row["state"] == "done":
        first, stamp = json.loads(row["snapshot"])
        if plan_state(owner, first)[1] != stamp:
            raise router.Problem("Datenstand hat sich geändert.", 409)
    return job_result(row)


def start(owner, cfg, data, admin, *, nightly_file=None):
    task = data.get("task")
    prompt = data.get("prompt")
    schema = data.get("schema")
    if (not isinstance(task, str) or task not in router.TASKS or not isinstance(prompt, str)
            or not prompt.strip() or len(prompt) > 120000 or len(json.dumps(schema)) > 50000
            or (schema is not None and not isinstance(schema, dict))):
        raise router.Problem("Ungültige Anfrage.")
    if not router.allowed(cfg, admin):
        raise router.Problem("Keine Freigabe für OpenRouter.", 403)
    kind = router.classify(task, str(data.get("message", ""))[:4000])
    compare = data.get("compare")
    if compare and (not admin or task == "planbatch" or not isinstance(compare, str)):
        raise router.Problem("Vergleich nur für den Betreiber.", 403)
    if task in ("planbatch", "dailycheck", "morning") or data.get("automatic"):
        access(owner, cfg)
    models = router.catalog()
    if compare:
        choices, batch = [compare], False
    else:
        choices, batch = router.routes(cfg, models, kind, task)
    if not choices:
        raise router.Problem("Kein passendes Modell verfügbar. Anbieter und ZDR prüfen.", 409)
    if nightly_file and task == "analysis" and cfg["batch"]:
        # No assumption of a time-of-day discount. Keep the chosen model,
        # only switching transport if neither input nor output costs more.
        meta = models[choices[0]]
        direct = router.direct_rates(meta, cfg["providers"])
        offer = meta.get("batch")
        if offer and all(a <= b for a, b in zip(offer, direct)) and sum(offer) < sum(direct):
            batch, choices = True, choices[:1]
    snapshot = None
    now = time.time()
    due = now
    if task == "planbatch":
        if not batch:
            raise router.Problem("Kein Batch-Preis für dieses Modell.", 409)
        first = str(data.get("first", ""))
        try:
            days = (date.fromisoformat(first) - date.today()).days
        except ValueError:
            raise router.Problem("Ungültiges Planfenster.") from None
        if not 2 <= days <= 6:
            raise router.Problem("Keine Vorplanung nötig.", 409)
        snapshot = json.dumps(plan_state(owner, first))
        if days == 6:
            due = datetime.combine(date.today()+timedelta(days=1), wall_time(2)).timestamp()
    sig = digest([cfg["revision"], task, kind, compare or router.select(cfg, kind), bool(compare),
                  batch, snapshot or prompt, schema, bool(data.get("json"))])
    ttl = 7 * DAY if snapshot else DAY if task not in ("chat", "plan", "replan", "alternative", "mobility") else 90

    def prepare(model):
        return router.prepare(cfg, models, model, task, prompt, schema, batch, data.get("json"))

    model = choices[0]
    body, price, rates = prepare(model)

    def cheaper_options():
        for candidate in choices[1:]:
            try:
                payload, amount, prices = prepare(candidate)
            except router.Problem:
                continue
            if amount <= price:
                yield candidate, payload, amount, prices

    jid = uuid.uuid4().hex
    with ledger() as db:
        existing = db.execute("""SELECT * FROM jobs WHERE owner=? AND sig=? AND stamp>?
            AND (state!='failed' OR stamp>?) ORDER BY stamp DESC LIMIT 1""", (owner, sig, now-ttl, now-300)).fetchone()
        if existing:
            if existing["state"] == "failed":
                raise router.Problem("Diese Anfrage ist fehlgeschlagen. Bitte später erneut versuchen.", 409)
            if not batch and existing["state"] != "done":
                raise router.Problem("Diese Anfrage läuft bereits.", 409)
            return job_result(existing)
        if batch:
            waiting = db.execute("SELECT count(*) FROM jobs WHERE owner=? AND state IN ('queued','sending','sent')",
                                 (owner,)).fetchone()[0]
            if waiting >= 6:
                raise router.Problem("Es laufen bereits mehrere Aufträge. Bitte kurz warten.", 429)
        try:
            reserve(db, cfg, owner, price)
        except router.Problem:
            for alternative in cheaper_options():
                try:
                    reserve(db, cfg, owner, alternative[2])
                except router.Problem:
                    continue
                model, body, price, rates = alternative
                break
            else:
                raise
        db.execute("""INSERT INTO jobs(id,owner,stamp,month,revision,sig,kind,model,state,due,payload,snapshot,reserved)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                   (jid, owner, now, month_key(), cfg["revision"], sig, task, model,
                    "queued" if batch else "sending", due,
                    json.dumps([body, rates, price]) if batch else None, snapshot, 0 if batch else price))
        if nightly_file and batch:
            db.execute("UPDATE analyses SET ticket=? WHERE owner=? AND file=? AND state='pending'",
                       (jid, owner, nightly_file))
    if batch:
        wake.set()
        return dict(id=jid, status="pending", model=model)
    try:
        quota(owner, admin)
        try:
            reply = router.request_api("chat/completions", cfg["key"], body)
        except router.Problem as exc:
            # One cheaper retry only after an explicit rejection. Never repeat an ambiguous timeout.
            if model != choices[0] or exc.remote not in (404, 429, 503):
                raise
            alternative = next(cheaper_options(), None)
            if not alternative:
                raise
            model, body, _, rates = alternative
            reply = router.request_api("chat/completions", cfg["key"], body)
        settle(jid, owner, task, model, reply, rates, False)
    except Exception as exc:
        fail(jid, uncertain=isinstance(exc, router.Problem) and exc.status == 502 and not exc.remote)
        raise
    result = get(owner, jid)
    if result["status"] != "done":
        raise router.Problem("Die Antwort war unvollständig. Der Plan bleibt unverändert.", 502)
    return result


def quota(owner, admin):
    if not usage.take_claude_call(owner, 0 if admin else claude_api.settings()["daily_limit"]):
        raise router.Problem("Tagesgrenze für den KI-Coach erreicht.", 429)


def fail(jid, uncertain=False):
    with ledger() as db:
        db.execute("""UPDATE jobs SET state='failed',payload=NULL,reserved=CASE WHEN ? THEN reserved ELSE 0 END
            WHERE id=? AND state!='done'""", (uncertain, jid))


def settle(jid, owner, task, model, reply, rates, batch):
    info = reply.get("usage") or {}
    inp, out = int(info.get("prompt_tokens") or 0), int(info.get("completion_tokens") or 0)
    cost = info.get("cost")
    amount = round(float(cost)*1e6) if cost is not None else round(inp*rates[0]+out*rates[1])
    choice = (reply.get("choices") or [{}])[0]
    answer = (choice.get("message") or {}).get("content")
    good = isinstance(answer, str) and bool(answer.strip()) and choice.get("finish_reason") == "stop"
    with ledger() as db:
        row = db.execute("SELECT state,reserved FROM jobs WHERE id=?", (jid,)).fetchone()
        if row["state"] not in ("sending", "sent"):
            return
        if cost is None and not inp and not out:
            amount = row["reserved"]
        listed = router._read("router_models.json").get("models", {})
        base = listed.get(model, {}).get("price", rates)
        opus = listed.get(router.OPUS, {}).get("price", base)
        delta = round(inp*(opus[0]-base[0]) + out*(opus[1]-base[1]))
        saved = max(0, round(inp*(base[0]-rates[0]) + out*(base[1]-rates[1]))) if batch else 0
        db.execute("""UPDATE jobs SET state=?,model=?,answer=?,provider=?,cost=?,saved=?,estimated=?,
            reserved=0,payload=NULL,model_delta=? WHERE id=?""", ("done" if good else "failed", model, answer if good else None,
            str(reply.get("provider") or model.split("/")[0])[:80], amount, saved, cost is None, delta, jid))
    usage.record_ai_call(owner, task, {"model": "OR:"+model, "in": inp, "out": out, "cost_micro": amount},
                         ok=good, error_code="router_incomplete")


def process(row, cfg):
    owner, jid, state = row["owner"], row["id"], row["state"]
    if state in ("done", "failed"):
        # Deletion is housekeeping only. Never fetch a new plan for an inactive account.
        try:
            router.request_api("batches/" + row["remote"], cfg["key"], method="DELETE")
        except router.Problem as exc:
            if exc.remote not in (404, 410):
                raise
        with ledger() as db:
            db.execute("UPDATE jobs SET remote=NULL WHERE id=?", (jid,))
        return
    admin = access(owner, cfg)
    if state == "queued":
        if row["revision"] != cfg["revision"] or not cfg["batch"] or time.time()-row["stamp"] >= ACTIVE:
            fail(jid)
            return
        if row["snapshot"]:
            first, stamp = json.loads(row["snapshot"])
            left = (date.fromisoformat(first) - date.today()).days
            if not 2 <= left <= 5 or plan_state(owner, first)[1] != stamp:
                fail(jid)
                return
        if row["kind"] == "analysis":
            from .analysis_jobs import still_needed
            if not still_needed(owner, jid):
                fail(jid)
                return
        body, rates, amount = json.loads(row["payload"])
        with ledger() as db:
            reserve(db, cfg, owner, amount)
            changed = db.execute("""UPDATE jobs SET state='sending',reserved=?,month=?,payload=?
                WHERE id=? AND state='queued'""", (amount, month_key(), json.dumps(rates), jid)).rowcount
        if not changed:
            return
        quota(owner, admin)
        # Recheck the grant immediately before handing data to the remote service.
        current = router.config()
        if current.get("revision") != cfg["revision"]:
            fail(jid)
            return
        access(owner, current)
        result = router.request_api("batches", cfg["key"], body)
        remote = result.get("id")
        if not isinstance(remote, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,180}", remote):
            raise router.Problem("Ungültige Auftragsnummer.", 502)
        with ledger() as db:
            db.execute("UPDATE jobs SET state='sent',remote=?,due=? WHERE id=?", (remote, time.time()+90, jid))
        return
    reply = router.request_api("batches/" + row["remote"], cfg["key"])
    if reply.get("status") in ("failed", "expired", "cancelled", "canceled"):
        if reply.get("usage"):
            settle(jid, owner, row["kind"], row["model"], reply, json.loads(row["payload"]), True)
        else:
            fail(jid)
    elif reply.get("status") == "completed" and reply.get("results") is not None:
        item = next((r for r in reply["results"] if r.get("custom_id") == "coach"), {})
        result = (item.get("response") or {}).get("body") or {}
        result["usage"] = reply.get("usage") or result.get("usage")
        result["provider"] = reply.get("provider")
        settle(jid, owner, row["kind"], row["model"], result, json.loads(row["payload"]), True)
    else:
        return
    process({**dict(row), "state": "done"}, cfg)


def tick():
    if not router._path("router_jobs.sqlite").exists():
        return
    now = time.time()
    with ledger() as db:
        db.execute("""UPDATE jobs SET state='failed',payload=NULL WHERE
           (state='sending' AND stamp<? AND due<?) OR (state='queued' AND stamp<?)""",
                   (now-600, now-600, now-ACTIVE))
        db.execute("UPDATE jobs SET answer=NULL WHERE stamp<? AND answer IS NOT NULL", (now-7*DAY,))
        db.execute("DELETE FROM jobs WHERE stamp<?", (now-93*DAY,))
        db.execute("DELETE FROM presence WHERE seen<?", (now-ACTIVE,))
        db.execute("""UPDATE jobs SET state='failed',payload=NULL
            WHERE state='queued' AND owner NOT IN (SELECT owner FROM presence)""")
        rows = db.execute("""SELECT * FROM jobs WHERE due<=? AND
            ((state IN ('queued','sent') AND owner IN (SELECT owner FROM presence))
            OR (remote IS NOT NULL AND state IN ('done','failed'))) ORDER BY due LIMIT 50""", (now,)).fetchall()
    for row in rows:
        cfg = router.config()
        if not cfg.get("key"):
            return
        with ledger() as db:
            if not db.execute("UPDATE jobs SET due=? WHERE id=? AND due<=? AND state=?",
                              (time.time()+180, row["id"], now, row["state"])).rowcount:
                continue
        try:
            process(row, cfg)
        except router.Problem as exc:
            if row["state"] == "queued":
                fail(row["id"], uncertain=exc.status == 502 and not exc.remote)
            elif row["state"] == "sent" and exc.remote in (404, 410):
                fail(row["id"], uncertain=True)
        except Exception as exc:
            log.warning("OpenRouter-Auftrag konnte nicht verarbeitet werden (%s)", type(exc).__name__)


def launch():
    def loop():
        while True:
            try:
                tick()
            except Exception as exc:
                log.warning("KI-Warteschlange pausiert (%s)", type(exc).__name__)
            wake.wait(60)
            wake.clear()
    threading.Thread(target=loop, name="router-jobs", daemon=True).start()
