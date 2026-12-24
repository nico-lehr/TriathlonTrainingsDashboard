"""No API credentials or paid requests. Exercise authenticated requests and real queue storage."""
import os
import tempfile
import time
import unittest
from datetime import date, timedelta
from unittest.mock import patch

from backend import auth, claude_api, create_app, openrouter as router, router_jobs as jobs
from backend.config import config
from backend.models import AthleteStore

BASE = "/api/v1/ai/openrouter"
SECRET = "sk-or-v1-" + "x" * 36
REPLY = {"choices": [{"message": {"content": "Antwort"}, "finish_reason": "stop"}],
         "usage": {"prompt_tokens": 4000, "completion_tokens": 1200, "cost": 0.003}, "provider": "Anthropic"}


MODELS = {router.HAIKU: .1, router.SONNET: 2, router.OPUS: 4, router.GEMINI: .825,
          router.TERRA: 1, router.MISTRAL: .084}


def iso(days):
    return (date.today() + timedelta(days=days)).isoformat()


class RouterTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        config.SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"
        config.SECRET_KEY = "test-router-key"
        cls.app, cls.factory = create_app()
        cls.client = cls.app.test_client()
        for user in ("admin", "freund"):
            with cls.factory() as session:
                auth.create_login(session, user, "long-password-test")
            result = cls.client.post("/api/v1/auth/login", json=dict(username=user, password="long-password-test"))
            setattr(cls, user, {"Authorization": "Bearer " + result.get_json()["data"]["token"]})

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.calls = []
        self.ready = True
        self.enterContext(patch.object(claude_api, "KEY_DIR", directory.name))
        self.enterContext(patch.object(router, "request_api", self.api))
        self.enterContext(patch.dict(os.environ, {"ADMIN_USERS": "admin"}))

    def api(self, path, key="", payload=None, method=None):
        self.calls.append((path, payload, method))
        if path == "endpoints/zdr":
            rows = [{"model_id": m, "tag": m.split("/")[0]} for m in MODELS if m != router.MISTRAL]
            rows.append({"model_id": router.MISTRAL, "tag": "mistral/zdr",
                         "pricing": {"prompt": "0.000000105", "completion": "0.0000003"}})
            return {"data": rows}
        if path == "models":
            return {"data": [{"id": name + suffix, "pricing": {"prompt": p*mult/1e6, "completion": p*5*mult/1e6},
                              "supported_parameters": ["structured_outputs", "reasoning"]}
                             for name, p in MODELS.items()
                             for suffix, mult in (("", 1), (":batch", .5)) if not suffix or name != router.MISTRAL]}
        self.assertEqual(key, SECRET)
        if path == "key":
            return {"data": {"limit_remaining": 2}}
        if path == "chat/completions":
            return REPLY
        if path == "batches":
            return {"id": "batch-123"}
        if path == "batches/batch-123":
            if not self.ready:
                return {"status": "in_progress"}
            return {"status": "completed", "usage": REPLY["usage"], "results": [
                {"custom_id": "coach", "response": {"body": dict(REPLY)}}]}
        raise AssertionError(path)

    def put(self, **kwargs):
        r = self.client.put(BASE, headers=self.admin, json={"key": SECRET, **kwargs})
        self.assertEqual(r.status_code, 200, r.data)
        self.assertNotIn(SECRET, r.get_data(as_text=True))

    def visit(self):
        self.assertEqual(self.client.post(BASE+"/visit", headers=self.admin).status_code, 200)

    def ask(self, task="chat", prompt="Test", headers=None, **extra):
        return self.client.post(BASE+"/chat", headers=headers or self.admin, json=dict(task=task, prompt=prompt, **extra))

    def plan(self, days=4):
        with self.factory() as session:
            session.query(AthleteStore).filter_by(athlete_id=1).delete()
            for k, v in (("goals", [dict(isPrimary=True, id="g", date=iso(30))]),
                         ("athlete_profile", {"trainingDays": ["Mo"]}),
                         ("planned_workouts", [dict(goalId="g", date=iso(days-1))])):
                session.add(AthleteStore(athlete_id=1, key="triathlon_dashboard_"+k+"_v1", value=v))
            session.commit()
        self.visit()
        res = self.ask("planbatch", first=iso(days), json=True)
        self.assertEqual(res.status_code, 200, res.data)
        return res.get_json()["data"]["id"]

    def test_secret_permissions_and_direct_anthropic_preserved(self):
        self.assertEqual(self.client.put(BASE, headers=self.freund, json={}).status_code, 403)
        self.assertEqual(self.client.get(BASE).status_code, 401)
        self.put()
        self.assertEqual(os.stat(router._path("openrouter.json")).st_mode & 0o777, 0o600)
        self.assertEqual(self.ask(headers=self.freund).status_code, 403)
        self.assertEqual(self.client.get(BASE, headers=self.freund).status_code, 403)
        self.assertFalse(claude_api.settings()["configured"])
        self.assertFalse(self.client.get("/api/v1/ai/claude", headers=self.freund).json["data"]["router"]["available"])
        self.assertEqual(self.client.delete(BASE, headers=self.admin).status_code, 200)
        self.assertEqual(self.ask().status_code, 403)

    def test_activity_not_inferred_from_poll_or_status(self):
        self.put()
        self.client.get("/api/v1/ai/claude", headers=self.admin)
        self.assertEqual(self.ask("morning").status_code, 409)
        self.visit()
        self.assertEqual(self.ask("morning").status_code, 200)
        with jobs.ledger() as db:
            db.execute("UPDATE presence SET seen=?", (time.time()-jobs.ACTIVE-1,))
        self.assertEqual(self.ask("dailycheck").status_code, 409)

    def test_dedup_profiles_and_isolation(self):
        self.put(shared=True, providers=["anthropic"])
        self.ask()
        self.ask()
        self.assertEqual([x[0] for x in self.calls].count("chat/completions"), 1)
        self.assertEqual(self.calls[-1][1]["model"],router.HAIKU)
        self.assertEqual(self.calls[-1][1]["provider"]["only"],["anthropic"])
        self.assertTrue(self.calls[-1][1]["provider"]["zdr"])
        self.assertEqual(self.ask(headers=self.freund).status_code, 200)
        self.assertEqual(self.ask(headers=self.freund, compare=router.OPUS).status_code, 403)
        self.assertEqual(self.ask(prompt="Plan", message="Periodisierung").json["data"]["model"], router.OPUS)
        self.assertEqual(self.ask("replan",message="Verschiebe die Einheit").json["data"]["model"], router.HAIKU)
        self.assertAlmostEqual(jobs.stats()["spent"], 0.012)

    def test_balanced_models_and_zdr_prices(self):
        self.put()
        self.visit()
        defaults = self.client.get(BASE, headers=self.admin).json["data"]["defaults"]
        expected = {
            router.MISTRAL: ("chat", "morning", "dailycheck", "alternative", "lessons", "focus", "mobility"),
            router.GEMINI: ("analysis", "deep", "perfSummary", "week"),
            router.TERRA: ("planbatch", "replan", "complex", "recommendation", "return", "month"),
            router.OPUS: ("plan", "season", "strategy"),
        }
        self.assertEqual(defaults, {task: model for model, tasks in expected.items() for task in tasks})
        self.assertEqual(self.ask().json["data"]["model"], router.MISTRAL)
        self.assertEqual(self.calls[-1][1]["provider"]["max_price"], {"prompt": .105, "completion": .3})
        self.assertEqual(self.ask("analysis").json["data"]["model"], router.GEMINI)
        self.assertEqual(self.ask(message="Wie war mein Wiedereinstieg nach Verletzung?").json["data"]["model"],
                         router.TERRA)
        self.assertEqual(self.ask("week").json["data"]["status"], "pending")
        jobs.tick()
        self.assertEqual(self.calls[-1][1]["model"], router.GEMINI)
        self.plan()
        jobs.tick()
        self.assertEqual(self.calls[-1][1]["model"], router.TERRA)

    def test_manual_choice_and_restricted_endpoints(self):
        self.put(overrides={"chat": router.HAIKU})
        self.assertEqual(self.ask().json["data"]["model"], router.HAIKU)
        self.put(overrides={}, batch=False, providers=["anthropic"])
        self.assertEqual(self.ask("analysis").json["data"]["model"], router.SONNET)
        self.assertEqual(self.calls[-1][1]["provider"]["only"], ["anthropic"])
        self.assertEqual(self.ask("chat", compare=router.GEMINI).status_code, 409)
        self.assertEqual(self.ask("chat", message="Periodisierung").json["data"]["status"], "done")

    def test_missing_models_and_budget_use_allowed_alternative(self):
        self.put(per_call=.07)
        self.assertEqual(self.ask("plan").json["data"]["model"], router.GEMINI)
        models = router.catalog()
        del models[router.MISTRAL], models[router.TERRA]
        with patch.object(router, "catalog", return_value=models):
            self.put()
            self.assertEqual(self.ask().json["data"]["model"], router.HAIKU)
            self.assertEqual(self.ask("replan").json["data"]["model"], router.GEMINI)
            response = self.client.put(BASE, headers=self.admin, json={"fallback": False})
            self.assertEqual(response.status_code, 400)
            self.assertTrue(router.config()["fallback"])

    def test_budget_and_overrides(self):
        self.put(per_call=.02, fallback=False, overrides={"dailycheck": router.SONNET})
        self.visit()
        self.assertEqual(self.ask("dailycheck").status_code, 429)
        self.assertEqual(self.ask("plan").status_code, 429)
        self.assertEqual(self.ask().status_code, 200)
        self.put(monthly=.004)
        self.assertEqual(self.ask(prompt="zweite Frage").status_code, 429)
        self.assertEqual(self.client.put(BASE, headers=self.admin, json=dict(monthly=-1)).status_code,400)

    def test_only_cheap_retry_on_explicit_overload(self):
        self.put()
        with patch.object(router, "request_api", side_effect=[router.Problem("Überlastet",502,429), REPLY]) as call:
            result = self.ask("plan").json["data"]
            self.assertEqual(result["model"], router.TERRA)
            self.assertEqual(call.call_count, 2)
        with patch.object(router, "request_api", side_effect=router.Problem("Timeout",502)) as call:
            self.assertEqual(self.ask("plan", prompt="zweiter").status_code, 502)
            self.assertEqual(call.call_count, 1)
            self.assertGreater(jobs.stats()["pending"], 0)

    def test_stale_account_never_submits(self):
        self.put()
        self.plan()
        with jobs.ledger() as db:
            db.execute("UPDATE presence SET seen=0")
        jobs.tick()
        self.assertNotIn("batches", [x[0] for x in self.calls])

    def test_due_and_changed_plan(self):
        self.put()
        self.plan(6)
        jobs.tick()
        self.assertNotIn("batches", [x[0] for x in self.calls])
        self.plan(4)
        with self.factory() as session:
            session.query(AthleteStore).filter_by(athlete_id=1).delete()
            session.commit()
        jobs.tick()
        self.assertNotIn("batches", [x[0] for x in self.calls])

    def test_batch_is_durable_private_billed_once_and_deleted(self):
        self.put(shared=True)
        jid = self.plan()
        self.assertEqual(self.ask("planbatch",first=iso(4),json=True).json["data"]["id"],jid)
        self.assertEqual(self.client.get(BASE+"/job/"+jid, headers=self.freund).status_code,404)
        jobs.tick()
        self.assertEqual(self.calls[-1][0], "batches")
        self.assertEqual(list(self.calls[-1][1])[-1], "requests")
        self.assertGreater(jobs.stats()["pending"], 0)
        self.ready = False
        for ready in (False, True):
            with jobs.ledger() as db:
                db.execute("UPDATE jobs SET due=0")
            self.ready = ready
            jobs.tick()
        self.assertEqual(self.calls[-1][2], "DELETE")
        jobs.tick()
        for _ in range(2):
            self.assertEqual(self.client.get(BASE+"/job/"+jid,headers=self.admin).json["data"]["text"], "Antwort")
        self.assertEqual(jobs.stats()["spent"], .003)
        self.assertEqual(jobs.stats()["pending"], 0)
        self.assertGreater(jobs.stats()["saved"],0)

    def test_batch_disabled_reports_use_sync(self):
        self.put(batch=False)
        self.assertEqual(self.ask("week").json["data"]["text"], "Antwort")
        self.assertTrue(self.calls[-1][1]["provider"]["zdr"])
        self.visit()
        self.assertEqual(self.ask("planbatch",first=iso(3)).status_code,409)

    def test_missing_zdr_uses_terra_but_keeps_opus_for_batch(self):
        self.put()
        models = router.catalog()
        models[router.OPUS]["zdr"] = False
        with patch.object(router, "catalog", return_value=models):
            self.assertEqual(self.ask("plan").json["data"]["model"], router.TERRA)
            self.assertEqual(self.ask("season").json["data"]["model"], router.OPUS)
            self.assertEqual(self.ask("plan", compare=router.OPUS).status_code, 409)

    def test_old_tab_cannot_bypass_router_budget(self):
        self.put()
        r = self.client.post("/api/v1/ai/claude/chat", headers=self.admin, json={"prompt": "test"})
        self.assertEqual(r.status_code,409)
        self.assertEqual(self.ask("plan", automatic=True).status_code,409)
        self.assertEqual(self.ask("week",headers=self.freund).status_code,403)

    def test_background_result_poll_pauses_and_resumes(self):
        self.put()
        self.plan()
        jobs.tick()
        with jobs.ledger() as db:
            db.execute("UPDATE presence SET seen=0")
            db.execute("UPDATE jobs SET due=0")
        self.calls.clear()
        jobs.tick()
        self.assertFalse(self.calls)
        self.visit()
        jobs.tick()
        self.assertEqual(self.calls[-1][2], "DELETE")

    def test_revoked_grant_discards_queued_prompt(self):
        self.put()
        self.plan()
        self.put(enabled=False)
        jobs.tick()
        self.assertNotIn("batches", [x[0] for x in self.calls])
        with jobs.ledger() as db:
            self.assertIsNone(db.execute("SELECT payload FROM jobs").fetchone()[0])

    def test_strict_schema_and_invalid_key(self):
        bad = self.client.put(BASE, headers=self.admin, json={"key": "wrong"})
        self.assertEqual(bad.status_code,400)
        self.assertFalse(router.config().get("key"))
        self.put()
        schema = {"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],
                  "additionalProperties":False}
        self.ask("mobility", schema=schema)
        fmt = self.calls[-1][1]["response_format"]
        self.assertTrue(fmt["json_schema"]["strict"])
        self.assertEqual(fmt["json_schema"]["schema"], schema)

    def test_per_account_budget_and_truncated_answer(self):
        self.put(shared=True,per_user=.004)
        self.assertEqual(self.ask().status_code,200)
        self.assertEqual(self.ask(prompt="nochmal").status_code,429)
        self.assertEqual(self.ask(headers=self.freund).status_code,200)
        self.put(per_user=3)
        partial = {**REPLY, "choices":[{"finish_reason":"length","message":{"content":"unvollständig"}}]}
        with patch.object(router, "request_api", return_value=partial):
            self.assertEqual(self.ask(prompt="neu").status_code,502)
        self.assertAlmostEqual(jobs.stats()["spent"],.009)

    def test_clock_and_garmin_do_not_extend_presence(self):
        self.put()
        self.plan()
        with jobs.ledger() as db:
            seen = db.execute("SELECT seen FROM presence").fetchone()[0]
        self.client.post("/api/v1/usage",headers=self.admin,json={"events":[{"kind":"page","name":"heute"}]})
        jobs.tick()
        with jobs.ledger() as db:
            self.assertEqual(db.execute("SELECT seen FROM presence").fetchone()[0], seen)

    def seed_runs(self, count=1, auto=True):
        from .analysis_context import CACHE, LESSONS, PREFIX
        from .workout_store import workout_from_parsed
        from .models import Workout
        with self.factory() as session:
            session.query(AthleteStore).filter_by(athlete_id=1).delete()
            session.query(Workout).filter_by(athlete_id=1).delete()
            for k, v in [(LESSONS, {"auto":auto}), (CACHE, {"done.fit":{"analysis":"liegt vor"}}),
                         (PREFIX+"athlete_profile_v1", {"ftpWatts":265,"swimCss":"1:50","runThresholdPace":"5:15"}),
                         (PREFIX+"planned_workouts_v1", [{"date":iso(-1),"sport":"Laufen",
                           "steps":[{"type":"interval","duration_min":15,"target":{"kind":"hr_zone","zone":2}}]}])]:
                session.add(AthleteStore(athlete_id=1,key=k,value=v))
            for n, file in enumerate(["done.fit","old.fit","tiny.fit","summary.fit"]+[f"run{i}.fit" for i in range(count)]):
                day = date.today()-timedelta(days=6 if file=="old.fit" else 1)
                w = dict(file=file,date=f"{day.isoformat()}T{n:02d}:00:00",sport="Laufen",sport_raw="running",
                         is_summary=file=="summary.fit",duration_min=5 if file=="tiny.fit" else 30,
                         distance_km=4,avg_hr=132,hr_zones={"lows":[100,130,151,167,180]},
                         laps=[dict(intensity="warmup",dur_s=600,dist_m=1000,hr=110),
                               dict(intensity="interval",dur_s=900,dist_m=2000,hr=145,max_hr=154,power=225),
                               dict(intensity="cooldown",dur_s=300,dist_m=500,hr=120)])
                session.add(workout_from_parsed(1,w,day,"garmin"))
            session.commit()

    def test_analysis_immediate_idempotent_per_user(self):
        self.put(shared=True)
        path = "/api/v1/ai/analysis"
        def request(key, value):
            return self.client.post(path,headers=key,json={"file":"one.fit","prompt":value})
        self.assertEqual(self.client.get(path).status_code,401)
        self.assertEqual(request(self.admin,"einmal").json["data"]["text"],"Antwort")
        self.assertEqual(request(self.admin,"anderes Browserfenster").json["data"]["status"],"done")
        self.assertEqual(self.client.get(path,headers=self.freund).json["data"],[])
        self.assertEqual(request(self.freund,"zweite Person").status_code,200)
        self.assertEqual(len([1 for p,*_ in self.calls if p=="chat/completions"]),2)
        self.assertEqual(self.client.post(path,headers=self.admin,json={"file":"one.fit","prompt":"nochmal","refresh":True}).status_code,200)
        self.assertEqual(len([1 for p,*_ in self.calls if p=="chat/completions"]),3)

    def test_analysis_night_reuses_running_batch_on_open(self):
        from . import analysis_jobs as a
        self.put()
        self.visit()
        self.seed_runs()
        a.tick(scan=True)
        self.assertEqual([(r["file"],r["status"]) for r in a.recent(1)],[("run0.fit","pending")])
        jobs.tick()
        requests = [body for p,body,_ in self.calls if p=="batches"]
        self.assertEqual(len(requests),1)
        prompt=requests[0]["requests"][0]["body"]["messages"][0]["content"]
        self.assertIn("Laufleistung",prompt)
        self.assertNotIn("FTP",prompt)
        self.assertNotIn("CSS",prompt)
        check=self.client.post("/api/v1/ai/analysis",headers=self.admin,json={"file":"run0.fit","prompt":"click"})
        self.assertEqual(check.json["data"]["status"],"pending")
        with jobs.ledger() as db:
            db.execute("UPDATE jobs SET due=0 WHERE state='sent'")
        jobs.tick()
        a.tick(scan=True)
        self.assertEqual(a.recent(1)[0]["text"],"Antwort")
        self.assertEqual([p for p,_,_ in self.calls if p in ("batches","chat/completions")],["batches"])

    def test_analysis_night_checks_active_opt_in_and_limit(self):
        from . import analysis_jobs as a
        self.put()
        self.seed_runs(auto=False)
        self.visit()
        a.tick(scan=True)
        self.assertFalse(a.recent(1))
        self.seed_runs(5)
        with jobs.ledger() as db:
            db.execute("UPDATE presence SET seen=?",(time.time()-jobs.ACTIVE-1,))
        a.tick(scan=True)
        self.assertFalse(a.recent(1))
        self.visit()
        a.tick()
        self.assertFalse(a.recent(1))
        a.tick(scan=True)
        a.tick(scan=True)
        self.assertEqual(len(a.recent(1)),3)
        self.seed_runs(auto=False)
        jobs.tick()
        self.assertFalse(any(p in ("batches","chat/completions") for p,*_ in self.calls))

    def test_analysis_night_respects_batch_setting_and_cost(self):
        from . import analysis_jobs as a
        self.put(batch=False)
        self.seed_runs()
        self.visit()
        a.tick(scan=True)
        self.assertFalse(a.recent(1))
        self.put(batch=True)
        models=router.catalog()
        models[router.GEMINI]["batch"]=[10,20]
        with patch.object(router,"catalog",return_value=models):
            a.tick(scan=True)
        self.assertEqual(a.recent(1)[0]["status"],"done")
        self.assertTrue(next(body for p,body,_ in self.calls if p=="chat/completions")["provider"]["zdr"])

    def test_analysis_night_claude_without_router(self):
        from . import analysis_jobs as a
        self.seed_runs()
        with patch.object(claude_api,"status",return_value={"available":True}), \
             patch.object(claude_api,"submit_batch",return_value="demo") as submit, \
             patch.object(claude_api,"batch_result",return_value={"status":"done","text":"Fazit"}):
            self.assertEqual(self.client.post("/api/v1/ai/analysis/visit",headers=self.admin).status_code,200)
            a.tick(scan=True)
            a.tick()
            self.assertEqual(submit.call_count,1)
            self.assertIn("Laufleistung",submit.call_args.args[0])
            self.assertEqual(a.recent(1)[0]["text"],"Fazit")
