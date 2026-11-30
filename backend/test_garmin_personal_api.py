"""Offizielle Garmin-Schnittstelle (Personal API): Schluessel je Person,
Zugangs-Token, Abruf und die Einstellungen-Endpunkte. Garmin wird hier nie
angesprochen - urllib.request.urlopen ist durch eine Attrappe ersetzt, die
Schluessel-Dateien liegen in einem Temp-Ordner.

Aufruf im Projektordner:  python -m unittest backend.test_garmin_personal_api -v
"""
import argparse
import base64
import io
import json
import os
import shutil
import tempfile
import threading
import time
import unittest
import urllib.error
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from datetime import date, datetime, timedelta
from unittest import mock
import importlib.util
# Abruf und Anmeldung brauchen die Garmin-Bibliotheken (requirements.txt);
# ohne sie werden nur diese Tests uebersprungen statt rot zu sein.
HAVE_GARMIN_LIBS = all(importlib.util.find_spec(m) is not None for m in ("garminconnect", "fitdecode"))

import tools.garmin_sync as garmin_sync
import backend
from backend import auth, create_app
from backend import garmin_api_routes
from backend.config import config
from tools import garmin_personal_api as personal_api

config.SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"
config.SECRET_KEY = "nur-fuer-tests"

API_KEY = "test-personal-api-key-0123456789"


def jwt(exp):
    """Ein Token im JWT-Format (nur der exp-Teil zaehlt, Signatur egal)."""
    payload = base64.urlsafe_b64encode(json.dumps({"exp": exp}).encode()).decode().rstrip("=")
    return f"eyJhbGciOiJub25lIn0.{payload}.sig"


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeGarmin:
    """Ersetzt urlopen: merkt sich jede Anfrage, antwortet aus `routes`
    (Pfad ohne Query -> Bytes, Liste von Bytes nacheinander, oder HTTP-Code)."""

    def __init__(self, routes=None):
        self.routes = dict(routes or {})
        self.requests = []

    def __call__(self, req, timeout=None):
        self.requests.append(req)
        path = req.full_url.split("personal.connectapi.garmin.com", 1)[1].split("?")[0]
        answer = self.routes.get(path, b"")
        if isinstance(answer, list):
            answer = answer.pop(0) if len(answer) > 1 else answer[0]
        if isinstance(answer, int):
            raise urllib.error.HTTPError(req.full_url, answer, "Fehler", {}, None)
        return FakeResponse(answer)

    def paths(self):
        return [r.full_url.split("personal.connectapi.garmin.com", 1)[1] for r in self.requests]


class TempDirsMixin:
    def setUp(self):
        self.key_dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.key_dir)
        for target, name, value in ((personal_api, "KEY_DIR", self.key_dir), (garmin_sync, "TOKEN_DIR", self.key_dir),
                                    (garmin_sync, "LOG_PATH", os.path.join(self.key_dir, "garmin-sync.log"))):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def fake(self, routes=None):
        garmin = FakeGarmin(routes)
        patcher = mock.patch.object(personal_api, "_open", garmin)
        patcher.start()
        self.addCleanup(patcher.stop)
        return garmin


class SchluesselUndTokenTest(TempDirsMixin, unittest.TestCase):
    def test_schluessel_gegen_token_tauschen(self):
        garmin = self.fake({personal_api.TOKEN_PATH: jwt(time.time() + 86400).encode()})
        token, exp = personal_api.exchange_key(API_KEY)
        req = garmin.requests[0]
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.get_header("Authorization"), f"ApiKey {API_KEY}")
        self.assertGreater(exp, time.time())
        self.assertEqual(token.count("."), 2)

    def test_token_wird_zwischengespeichert_und_rechtzeitig_erneuert(self):
        personal_api.save_key(1, API_KEY)
        garmin = self.fake({personal_api.TOKEN_PATH: [jwt(time.time() + 86400).encode()]})
        first = personal_api.obtain_token(1)
        self.assertEqual(personal_api.obtain_token(1), first)
        self.assertEqual(len(garmin.requests), 1)  # zweites Mal aus dem Zwischenspeicher
        # Laeuft in weniger als 1 Stunde ab -> neu holen
        personal_api.cache_token(1, API_KEY, jwt(time.time() + 600), time.time() + 600)
        personal_api.obtain_token(1)
        self.assertEqual(len(garmin.requests), 2)
        # Neuer Schluessel -> alter Token gilt nicht mehr
        personal_api.save_key(1, API_KEY + "-neu")
        personal_api.obtain_token(1)
        self.assertEqual(len(garmin.requests), 3)

    def test_abgelehnter_schluessel_und_rate_limit(self):
        self.fake({personal_api.TOKEN_PATH: 401})
        with self.assertRaises(personal_api.GarminApiAuthenticationError) as ctx:
            personal_api.exchange_key(API_KEY)
        self.assertNotIn(API_KEY, ctx.exception.user_message)
        self.fake({personal_api.TOKEN_PATH: 429})
        with self.assertRaises(personal_api.GarminApiTooManyRequestsError):
            personal_api.exchange_key(API_KEY)

    def test_leerer_post_ohne_formular_kopf(self):
        garmin = self.fake({personal_api.TOKEN_PATH: jwt(time.time() + 86400).encode()})
        personal_api.exchange_key(API_KEY)
        req = garmin.requests[0]
        self.assertIsNone(req.data)
        self.assertEqual(req.get_header("Content-length"), "0")
        self.assertIsNone(req.get_header("Content-type"))

    def test_403_ist_kein_abgelehnter_schluessel_und_404_heisst_keine_daten(self):
        self.fake({personal_api.TOKEN_PATH: 403})
        with self.assertRaises(personal_api.GarminApiError) as ctx:
            personal_api.exchange_key(API_KEY)
        self.assertNotIsInstance(ctx.exception, personal_api.GarminApiAuthenticationError)
        personal_api.save_key(1, API_KEY)
        personal_api.cache_token(1, API_KEY, jwt(time.time() + 86400), time.time() + 86400)
        self.fake({"/hrv-service/hrv/2026-10-01": 404})
        self.assertIsNone(personal_api.PersonalApiClient(1).get_hrv_data("2026-10-01"))

    def test_kaputter_token_zwischenspeicher_wird_ersetzt(self):
        personal_api.save_key(1, API_KEY)
        with open(personal_api.bearer_path(1), "w", encoding="utf-8") as f:
            json.dump({"fingerprint": personal_api._fingerprint(API_KEY), "access_token": "x", "expires_at": "kaputt"}, f)
        garmin = self.fake({personal_api.TOKEN_PATH: jwt(time.time() + 86400).encode()})
        self.assertNotEqual(personal_api.obtain_token(1), "x")
        self.assertEqual(len(garmin.requests), 1)

    def test_weiterleitung_wird_nicht_gefolgt(self):
        # Schluessel/Token duerfen nie per Weiterleitung an eine andere Adresse
        # gehen. 302 bei POST und 307 bei GET folgt der normale urllib-Opener -
        # mit Header. Hier darf das Ziel nie angesprochen werden.
        seen = []

        class Target(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def answer(self):
                seen.append(self.headers.get("Authorization"))
                self.send_response(200); self.end_headers(); self.wfile.write(jwt(time.time() + 86400).encode())
            do_GET = do_POST = answer

        target = HTTPServer(("127.0.0.1", 0), Target)

        class Redirect(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def redirect(self, code):
                self.send_response(code)
                self.send_header("Location", f"http://127.0.0.1:{target.server_port}/anderswo")
                self.end_headers()
            def do_POST(self): self.redirect(302)
            def do_GET(self): self.redirect(307)

        origin = HTTPServer(("127.0.0.1", 0), Redirect)
        for srv in (target, origin):
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            self.addCleanup(srv.server_close)
            self.addCleanup(srv.shutdown)
        personal_api.save_key(1, API_KEY)
        personal_api.cache_token(1, API_KEY, jwt(time.time() + 86400), time.time() + 86400)
        with mock.patch.object(personal_api, "BASE_URL", f"http://127.0.0.1:{origin.server_port}"):
            with self.assertRaises(personal_api.GarminApiError):
                personal_api.exchange_key(API_KEY)          # POST -> 302
            with self.assertRaises(personal_api.GarminApiError):
                personal_api.PersonalApiClient(1).get_activities_by_date("2026-10-01", "2026-10-02")  # GET -> 307
        self.assertEqual(seen, [])

    def test_dateien_nur_fuer_den_eigenen_benutzer_und_ohne_schluessel_im_status(self):
        personal_api.save_key(3, API_KEY, "2027-01-01")
        if os.name == "posix":
            self.assertEqual(os.stat(personal_api.key_path(3)).st_mode & 0o077, 0)
        st = personal_api.key_status(3, today=date(2026, 12, 22))
        self.assertEqual(st, {"configured": True, "expires": "2027-01-01", "days_left": 10})
        self.assertNotIn(API_KEY, json.dumps(st))
        self.assertFalse(personal_api.key_status(4)["configured"])
        personal_api.cache_token(3, API_KEY, "t", 0)
        personal_api.delete_key(3)
        self.assertFalse(os.path.exists(personal_api.key_path(3)))
        self.assertFalse(os.path.exists(personal_api.bearer_path(3)))

    def test_schluessel_format(self):
        self.assertEqual(personal_api.clean_key(f"  {API_KEY}\n"), API_KEY)
        for bad in ("", "kurz", "mit leerzeichen drin 12345", None, 42):
            with self.assertRaises(ValueError):
                personal_api.clean_key(bad)


class ClientTest(TempDirsMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        personal_api.save_key(1, API_KEY)
        personal_api.cache_token(1, API_KEY, jwt(time.time() + 86400), time.time() + 86400)

    def test_aktivitaeten_seitenweise(self):
        page1 = [{"activityId": i} for i in range(personal_api.PAGE_SIZE)]
        garmin = self.fake({"/activitylist-service/activities/search/activities":
                            [json.dumps(page1).encode(), json.dumps([{"activityId": 99}]).encode()]})
        acts = personal_api.PersonalApiClient(1).get_activities_by_date("2026-01-01", "2026-10-01")
        self.assertEqual(len(acts), personal_api.PAGE_SIZE + 1)
        self.assertEqual(len(garmin.requests), 2)
        self.assertIn("start=20", garmin.paths()[1])
        self.assertTrue(garmin.requests[0].get_header("Authorization").startswith("Bearer "))

    def test_schritte_in_28_tage_stuecken(self):
        garmin = self.fake()
        personal_api.PersonalApiClient(1).get_daily_steps("2026-01-01", "2026-03-01")  # 60 Tage
        self.assertEqual(len(garmin.requests), 3)
        self.assertTrue(garmin.paths()[0].endswith("/2026-01-01/2026-01-28"))

    def test_abgelaufener_token_wird_einmal_erneuert(self):
        garmin = self.fake({"/hrv-service/hrv/2026-10-01": [401, b'{"hrvSummary": {"lastNightAvg": 61}}'],
                            personal_api.TOKEN_PATH: jwt(time.time() + 86400).encode()})
        data = personal_api.PersonalApiClient(1).get_hrv_data("2026-10-01")
        self.assertEqual(data["hrvSummary"]["lastNightAvg"], 61)
        self.assertEqual([p.split("?")[0] for p in garmin.paths()],
                         ["/hrv-service/hrv/2026-10-01", personal_api.TOKEN_PATH, "/hrv-service/hrv/2026-10-01"])

    def test_404_bei_der_aktivitaetsliste_ist_ein_fehler(self):
        # Geaenderter Pfad bei Garmin darf nie still "0 Aktivitaeten" ergeben.
        self.fake({"/activitylist-service/activities/search/activities": 404})
        with self.assertRaises(personal_api.GarminApiError):
            personal_api.PersonalApiClient(1).get_activities_by_date("2026-10-01", "2026-10-02")

    def test_tageszusammenfassungen_fuer_den_zeitraum(self):
        garmin = self.fake({"/usersummary-service/v2/dailysummaries":
                            json.dumps({"data": [{"calendarDate": "2026-10-01"}]}).encode()})
        out = personal_api.PersonalApiClient(1).get_daily_summaries("2026-09-01", "2026-10-01")  # 31 Tage
        self.assertEqual(len(garmin.requests), 2)  # 28 + 3 Tage statt 31 Einzelanfragen
        self.assertEqual(len(out["data"]), 2)
        self.fake({"/usersummary-service/v2/dailysummaries": b'{"data": []}'})
        self.assertIsNone(personal_api.PersonalApiClient(1).get_daily_summaries("2026-09-01", "2026-09-02"))  # alten Stand behalten

    def test_aktivitaets_nummer_wird_geprueft(self):
        garmin = self.fake()
        for bad in ("0", "-1", "12a", "١٢", "../x"):
            with self.assertRaises(personal_api.GarminApiError):
                personal_api.PersonalApiClient(1).download_original(bad)
        self.assertEqual(garmin.requests, [])

    def test_ohne_schluessel_klare_meldung(self):
        personal_api.delete_key(1)
        with self.assertRaises(personal_api.GarminApiAuthenticationError) as ctx:
            personal_api.PersonalApiClient(1).get_hrv_data("2026-10-01")
        self.assertIn("Einstellungen", garmin_sync.describe_error(ctx.exception, 1))


class SyncMitApiTest(TempDirsMixin, unittest.TestCase):
    def test_daten_nur_noch_ueber_den_schluessel(self):
        os.makedirs(garmin_sync.token_path(2))  # nur alte Anmeldung ("An Garmin senden")
        personal_api.save_key(5, API_KEY)
        self.assertEqual(garmin_sync.athletes_with_token(), [5])  # Morgen-Abruf nur mit Schluessel
        self.assertIsInstance(garmin_sync.client_for(5), personal_api.PersonalApiClient)
        with mock.patch.object(garmin_sync, "connect") as connect:
            with self.assertRaises(garmin_sync.NoGarminKeyError) as ctx:
                garmin_sync.client_for(2)  # alte Anmeldung reicht zum Lesen nicht mehr
            connect.assert_not_called()
            self.assertIn("Garmin-Verbindung", garmin_sync.describe_error(ctx.exception, 2))
            # --login richtet nur noch den alten Zugang ein, gelesen wird ueber die API.
            self.assertIsInstance(garmin_sync.client_for(5, fresh_login=True), personal_api.PersonalApiClient)
            connect.assert_called_once_with(5, fresh_login=True)

    def test_aufbereitung_versteht_die_antworten_der_api(self):
        cache = {"days": {"2026-10-01": {
            "sleep": {"sleepTimeSeconds": 27000, "deepSleepSeconds": 5400},  # Werte direkt oben
            "hrv": {"hrvSummary": {"lastNightAvg": 58, "status": "BALANCED"}},
            "rhr": {"restingHeartRate": 47},
            "max_metrics": None, "training_status": None, "summary": None,
        }}, "ranges": {"body_composition": {"dailyWeightSummaries": [
            {"summaryDate": "2026-10-01", "latestWeight": {"weight": 72400.0, "bodyFat": 15.5}}]}}}
        day = garmin_sync.normalize(cache)["2026-10-01"]
        self.assertEqual((day["sleep_min"], day["sleep_deep_min"], day["hrv_ms"], day["resting_hr"]), (450, 90, 58, 47))
        self.assertEqual((day["weight_kg"], day["body_fat_pct"]), (72.4, 15.5))
        self.assertIsNone(day["vo2max"])  # liefert die Personal API nicht - nie geraten

    def test_besondere_tage_und_zyklus(self):
        raw = {"lifestyle": {"dailyLogsReport": [
                   {"name": "Alcohol", "logStatus": "YES", "amount": 2},
                   {"name": "Caffeine", "logStatus": "NO"},
                   {"name": "Travel", "logStatus": "YES"},
                   {"name": "Bergwandern", "logStatus": "YES"}]},
               "cycle": {"daySummary": {"currentPhaseType": "FOLLICULAR", "dayInCycle": 9}}}
        day = garmin_sync.normalize({"days": {"2026-10-01": raw}})["2026-10-01"]
        self.assertEqual(day["special"], ["Alkohol", "Reise", "Bergwandern"])
        self.assertEqual((day["cycle_phase"], day["cycle_day"]), ("FOLLICULAR", 9))
        day = garmin_sync.normalize({"days": {"2026-10-02": {"lifestyle": {"x": []}, "cycle": None, "hrv": {"hrvSummary": {"lastNightAvg": 50}}}}})["2026-10-02"]
        self.assertIsNone(day["special"])
        self.assertIsNone(day["cycle_phase"])

    def test_nicht_freigegebener_dienst_wird_im_lauf_ausgelassen(self):
        client = mock.Mock(spec=["get_sleep_data", "get_hrv_data", "get_rhr_day", "get_max_metrics", "get_training_status",
                                 "get_user_summary", "get_training_readiness", "get_lifestyle_log", "get_menstrual_day",
                                 "get_body_battery", "get_body_composition", "get_daily_steps", "get_daily_summaries"])
        for name in ("get_sleep_data", "get_hrv_data", "get_rhr_day", "get_max_metrics", "get_training_status",
                     "get_user_summary", "get_training_readiness", "get_menstrual_day",
                     "get_body_battery", "get_body_composition", "get_daily_steps", "get_daily_summaries"):
            getattr(client, name).return_value = None
        client.get_lifestyle_log.side_effect = personal_api.GarminApiError("gesperrt")
        today = date.today()
        path = os.path.join(self.key_dir, "cache.json")
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            cache = garmin_sync.sync_wellness(client, today - timedelta(days=9), today, path)
        self.assertEqual(client.get_lifestyle_log.call_count, garmin_sync.SECTION_DEAD_AFTER)
        self.assertEqual(client.get_menstrual_day.call_count, 10)
        # Die ersten Tage merken sich den Fehlschlag (naechster Lauf versucht es erneut),
        # die uebrigen gelten fuer diesen Lauf als "keine Daten".
        self.assertEqual(cache["days"][(today - timedelta(days=9)).isoformat()]["_failed"], {"lifestyle": 1})
        self.assertIsNone(cache["days"][today.isoformat()]["lifestyle"])

    def test_belastung_akut_chronisch_und_fokus(self):
        ts = {"mostRecentTrainingStatus": {"latestTrainingStatusData": {"123": {
                  "trainingStatusFeedbackPhrase": "PRODUCTIVE_1",
                  "acuteTrainingLoadDTO": {"dailyTrainingLoadAcute": 620, "dailyTrainingLoadChronic": 540, "acwrPercent": 115}}}},
              "mostRecentTrainingLoadBalance": {"metricsTrainingLoadBalanceDTOMap": {"123": {
                  "monthlyLoadAerobicLow": 900, "monthlyLoadAerobicHigh": 700, "monthlyLoadAnaerobic": 80,
                  "monthlyLoadAerobicLowTargetMin": 600, "monthlyLoadAerobicLowTargetMax": 1100,
                  "trainingBalanceFeedbackPhrase": "ANAEROBIC_SHORTAGE"}}}}
        day = garmin_sync.normalize({"days": {"2026-10-01": {"training_status": ts}}})["2026-10-01"]
        self.assertEqual((day["load_acute"], day["load_chronic"], day["acwr"]), (620, 540, 1.15))
        self.assertEqual((day["load_aerobic_low"], day["load_aerobic_high"], day["load_anaerobic"]), (900, 700, 80))
        self.assertEqual(day["load_aerobic_low_target"], [600, 1100])
        self.assertIsNone(day["load_anaerobic_target"])
        self.assertEqual(day["load_balance"], "ANAEROBIC_SHORTAGE")

    def test_temperatur_atmung_spo2_stress_und_bereitschaft(self):
        cache = {"days": {"2026-10-04": {
            "sleep": {"dailySleepDTO": {"sleepTimeSeconds": 25200, "averageRespirationValue": 14.5, "averageSpO2Value": 95,
                                        "lowestSpO2Value": 88, "avgSleepStress": 18, "awakeSleepSeconds": 1200},
                      "avgSkinTempDeviationC": 0.8},
            "hrv": {"hrvSummary": {"lastNightAvg": 50, "weeklyAvg": 55}},
            "summary": {"averageStressLevel": 31, "avgWakingRespirationValue": 15.2, "moderateIntensityMinutes": 20,
                        "vigorousIntensityMinutes": 15, "bodyBatteryChargedValue": 61},
            "readiness": [{"score": 72, "level": "HIGH"}],
        }, "2026-10-05": {
            "sleep": {"dailySleepDTO": {"sleepTimeSeconds": 25200, "averageRespirationValue": 99, "averageSpO2Value": 12}},
        }}}
        out = garmin_sync.normalize(cache)
        day = out["2026-10-04"]
        self.assertEqual((day["skin_temp_dev_c"], day["resp_sleep"], day["resp_waking"]), (0.8, 14.5, 15.2))
        self.assertEqual((day["spo2_avg"], day["spo2_low"], day["stress_avg"], day["sleep_stress"]), (95, 88, 31, 18))
        self.assertEqual((day["readiness_score"], day["readiness_level"], day["hrv_weekly_avg"]), (72, "HIGH", 55))
        self.assertEqual((day["intensity_min_moderate"], day["intensity_min_vigorous"], day["body_battery_charged"], day["sleep_awake_min"]), (20, 15, 61, 20))
        # Messfehler (Atmung 99/min, SpO2 12 %) werden zur Luecke statt weitergegeben
        self.assertIsNone(out["2026-10-05"]["resp_sleep"])
        self.assertIsNone(out["2026-10-05"]["spo2_avg"])

    def test_bereitschaft_morgens_und_aktuell(self):
        # Garmin: Liste, neuester Eintrag zuerst; mehrere Neuberechnungen am Tag
        cache = {"days": {"2026-11-30": {"readiness": [
            {"score": 41, "level": "LOW", "inputContext": "AFTER_POST_EXERCISE_RESET", "timestampLocal": "2026-11-30T14:32:10.0"},
            {"score": 63, "level": "MODERATE", "inputContext": "UPDATE_REALTIME_VARIABLES", "timestampLocal": "2026-11-30T09:10:00.0"},
            {"score": 70, "level": "HIGH", "inputContext": "AFTER_WAKEUP_RESET", "timestampLocal": "2026-11-30T06:45:00.0"},
        ]}}}
        day = garmin_sync.normalize(cache)["2026-11-30"]
        self.assertEqual((day["readiness_score"], day["readiness_level"]), (70, "HIGH"))
        self.assertEqual((day["readiness_now"], day["readiness_now_level"], day["readiness_at"]), (41, "LOW", "2026-11-30T14:32"))

    def test_body_battery_aktueller_stand_mit_uhrzeit(self):
        t0 = int(datetime(2026, 11, 30, 8, 0).timestamp() * 1000)
        cache = {"days": {"2026-11-30": {"summary": {"bodyBatteryMostRecentValue": 50}}}, "ranges": {"body_battery": [
            {"date": "2026-11-30", "bodyBatteryValuesArray": [[t0 + 3600000, "DRAINING", 62, 2], [t0, "ACTIVE", 80, 2]]}]}}
        day = garmin_sync.normalize(cache)["2026-11-30"]
        self.assertEqual((day["body_battery_now"], day["body_battery_at"]), (62, "2026-11-30T09:00"))
        self.assertEqual((day["body_battery_high"], day["body_battery_low"]), (80, 62))
        # Ohne Verlauf: Wert aus der Tageszusammenfassung, ohne Uhrzeit
        day = garmin_sync.normalize({"days": {"2026-11-30": {"summary": {"bodyBatteryMostRecentValue": 50}}}})["2026-11-30"]
        self.assertEqual((day["body_battery_now"], day.get("body_battery_at")), (50, None))

    def test_body_battery_aus_verschachtelter_tageszusammenfassung(self):
        cache = {"days": {}, "ranges": {"daily_summaries": {"data": [
            {"calendarDate": "2026-10-02", "bodyBattery": {"bodyBatteryHighestValue": 91, "bodyBatteryLowestValue": 22}}]}}}
        day = garmin_sync.normalize(cache)["2026-10-02"]
        self.assertEqual((day["body_battery_high"], day["body_battery_low"]), (91, 22))

    def test_body_battery_alter_weg_flache_antwort(self):
        cache = {"days": {"2026-10-03": {"summary": {"bodyBatteryHighestValue": 80, "bodyBatteryLowestValue": 20,
                                                       "totalSteps": 1000}}}}
        day = garmin_sync.normalize(cache)["2026-10-03"]
        self.assertEqual((day["body_battery_high"], day["body_battery_low"], day["steps"]), (80, 20, 1000))

    def test_kalorien_aus_der_tageszusammenfassung(self):
        cache = {"days": {"2026-10-03": {"summary": {"totalKilocalories": 2950.0, "activeKilocalories": 1120,
                                                       "bmrKilocalories": 1830, "consumedKilocalories": None}},
                          "2026-10-04": {"summary": {"totalKilocalories": 99999, "bmrKilocalories": 12}}},
                 "ranges": {"daily_summaries": {"data": [
                     {"calendarDate": "2026-10-02", "calories": {"totalKilocalories": 2400, "bmrKilocalories": 1800,
                                                                  "activeKilocalories": 600, "consumedKilocalories": 2300}},
                     {"calendarDate": "2026-10-03", "totalKilocalories": 1000}]}}}
        out = garmin_sync.normalize(cache)
        self.assertEqual((out["2026-10-03"]["kcal_total"], out["2026-10-03"]["kcal_active"], out["2026-10-03"]["kcal_bmr"]), (2950, 1120, 1830))
        self.assertNotIn("kcal_consumed", out["2026-10-03"])
        # verschachtelt (offizielle API) und mit Ernaehrungs-App
        self.assertEqual((out["2026-10-02"]["kcal_total"], out["2026-10-02"]["kcal_consumed"]), (2400, 2300))
        # Messfehler werden zur Luecke
        self.assertNotIn("kcal_total", out.get("2026-10-04", {}))
        self.assertNotIn("kcal_bmr", out.get("2026-10-04", {}))

    def test_zeitraum_antworten_werden_zusammengefuehrt(self):
        old = {"data": [{"calendarDate": "2026-10-01", "totalKilocalories": 2500},
                        {"calendarDate": "2026-10-02", "totalKilocalories": 2600}]}
        new = {"data": [{"calendarDate": "2026-10-02", "totalKilocalories": 2700},
                        {"calendarDate": "2026-10-03", "totalKilocalories": 2800}]}
        merged = garmin_sync.merge_range(old, new)
        self.assertEqual([(i["calendarDate"], i["totalKilocalories"]) for i in merged["data"]],
                         [("2026-10-01", 2500), ("2026-10-02", 2700), ("2026-10-03", 2800)])
        # Listen ohne "data" und unbekannte Formen
        self.assertEqual(len(garmin_sync.merge_range([{"date": "2026-10-01"}], [{"date": "2026-10-02"}])), 2)
        self.assertEqual(garmin_sync.merge_range(None, new), new)
        self.assertEqual(garmin_sync.merge_range({"dateWeightList": []}, {"dateWeightList": [1]}), {"dateWeightList": [1]})

    def test_schneller_abruf_loescht_aeltere_tage_nicht(self):
        client = mock.Mock(spec=["get_daily_summaries"])
        path = os.path.join(self.key_dir, "cache.json")
        garmin_sync.save_cache({"days": {}, "ranges": {"daily_summaries": {"data": [
            {"calendarDate": "2026-09-01", "totalKilocalories": 2500}]}}}, path)
        client.get_daily_summaries.return_value = {"data": [{"calendarDate": "2026-10-01", "totalKilocalories": 2600}]}
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            cache = garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), path)
        out = garmin_sync.normalize(cache)
        self.assertEqual((out["2026-09-01"]["kcal_total"], out["2026-10-01"]["kcal_total"]), (2500, 2600))

    def test_gesundheitsdaten_luecken_werden_spaeter_nachgeholt(self):
        # Gescheiterte Abfragen werden nicht als "keine Daten" gespeichert,
        # fehlende Funktionen (z. B. VO2max in der Personal API) schon.
        client = mock.Mock(spec=["get_sleep_data", "get_hrv_data", "get_rhr_day", "get_user_summary"])
        client.get_sleep_data.return_value = {"sleepTimeSeconds": 3600}
        client.get_hrv_data.side_effect = personal_api.GarminApiError("Fehler 500")
        client.get_rhr_day.return_value = {"restingHeartRate": 50}
        client.get_user_summary.return_value = None
        path = os.path.join(self.key_dir, "cache.json")
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            day = garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), path)["days"]["2026-10-01"]
            self.assertNotIn("hrv", day)
            self.assertIsNone(day["max_metrics"])
            self.assertEqual(day["rhr"], {"restingHeartRate": 50})
            # Naechste Laeufe: nur der fehlende Abschnitt wird erneut versucht ...
            client.get_sleep_data.reset_mock()
            garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), path)
            client.get_sleep_data.assert_not_called()
            self.assertEqual(client.get_hrv_data.call_count, 2)
            # ... und nach MAX_SECTION_FAILS Fehlschlaegen gilt er als "keine Daten".
            day = garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), path)["days"]["2026-10-01"]
            self.assertIsNone(day["hrv"])
            self.assertNotIn("_failed", day)
            garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), path)
            self.assertEqual(client.get_hrv_data.call_count, garmin_sync.MAX_SECTION_FAILS)

    def test_dauerhafter_fehler_ueberschreibt_vorhandene_werte_nicht(self):
        # Die letzten Tage werden immer neu geholt - ein Fehler dort darf
        # schon gespeicherte Werte nicht durch "keine Daten" ersetzen.
        today = date.today().isoformat()
        path = os.path.join(self.key_dir, "cache.json")
        garmin_sync.save_cache({"days": {today: {k: {"alt": 1} for k in garmin_sync.DAY_SECTIONS}}}, path)
        client = mock.Mock(spec=["get_hrv_data"])
        client.get_hrv_data.side_effect = personal_api.GarminApiError("Fehler 500")
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            for _ in range(garmin_sync.MAX_SECTION_FAILS + 1):
                day = garmin_sync.sync_wellness(client, date.today(), date.today(), path)["days"][today]
        self.assertEqual(day["hrv"], {"alt": 1})

    def test_garmin_nicht_erreichbar_bricht_ab(self):
        client = mock.Mock(spec=["get_sleep_data"])
        client.get_sleep_data.side_effect = personal_api.GarminApiUnreachableError("weg")
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0), self.assertRaises(personal_api.GarminApiUnreachableError):
            garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 5), os.path.join(self.key_dir, "c.json"))
        self.assertEqual(client.get_sleep_data.call_count, 1)

    def test_rate_limit_bei_gesundheitsdaten_bricht_ab_und_sichert(self):
        client = mock.Mock(spec=["get_sleep_data"])
        client.get_sleep_data.side_effect = [{"sleepTimeSeconds": 3600}, personal_api.GarminApiTooManyRequestsError("blockt")]
        path = os.path.join(self.key_dir, "cache.json")
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            with self.assertRaises(personal_api.GarminApiTooManyRequestsError):
                garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 5), path)
        self.assertEqual(client.get_sleep_data.call_count, 2)  # nicht weiter angefragt
        with open(path, encoding="utf-8") as f:
            days = json.load(f)["days"]
        self.assertEqual(days["2026-10-01"]["sleep"], {"sleepTimeSeconds": 3600})
        self.assertNotIn("sleep", days.get("2026-10-02", {}))  # wird beim naechsten Lauf geholt

    def test_unerwartete_antwortformen_stoppen_die_aufbereitung_nicht(self):
        cache = {"days": {"2026-10-04": {"sleep": [1, 2], "hrv": {"hrvSummary": [1]}, "rhr": [48],
                                           "summary": "kaputt", "max_metrics": [{"generic": {}}]},
                          "2026-10-05": {"rhr": {"restingHeartRate": 49}}},
                 "ranges": {"body_battery": {"oops": 1}, "daily_steps": {"x": 1}, "body_composition": [1],
                            "daily_summaries": {"data": "kaputt"}}}
        out = garmin_sync.normalize(cache)
        self.assertEqual(out["2026-10-05"]["resting_hr"], 49)  # gute Werte kommen trotzdem an
        self.assertNotIn("2026-10-04", out)

    def test_fehlerzaehler_wird_nach_erfolg_geloescht(self):
        client = mock.Mock(spec=["get_hrv_data"])
        client.get_hrv_data.side_effect = [personal_api.GarminApiError("Fehler 500"), {"hrvSummary": {"lastNightAvg": 55}}]
        path = os.path.join(self.key_dir, "cache.json")
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), path)
            day = garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), path)["days"]["2026-10-01"]
        self.assertEqual(day["hrv"], {"hrvSummary": {"lastNightAvg": 55}})
        self.assertNotIn("_failed", day)

    def test_tageszusammenfassungen_landen_im_zwischenspeicher(self):
        client = mock.Mock(spec=["get_daily_summaries"])
        client.get_daily_summaries.return_value = {"data": [{"calendarDate": "2026-10-01"}]}
        with mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            cache = garmin_sync.sync_wellness(client, date(2026, 10, 1), date(2026, 10, 1), os.path.join(self.key_dir, "c.json"))
        client.get_daily_summaries.assert_called_once_with("2026-10-01", "2026-10-01")
        self.assertEqual(cache["ranges"]["daily_summaries"], {"data": [{"calendarDate": "2026-10-01"}]})

    def test_abbruch_speichert_das_geladene_trotzdem(self):
        session = mock.MagicMock()
        args = mock.Mock(login=False, activities_only=False, wellness_only=True)
        cache = {"days": {"2026-10-01": {"rhr": {"restingHeartRate": 47}}}}
        with mock.patch.object(garmin_sync, "client_for"), \
                mock.patch.object(garmin_sync, "sync_wellness", side_effect=personal_api.GarminApiTooManyRequestsError("blockt")), \
                mock.patch.object(garmin_sync, "load_cache", return_value=cache), \
                mock.patch.object(garmin_sync, "store_wellness") as store:
            with self.assertRaises(personal_api.GarminApiTooManyRequestsError):
                garmin_sync.sync_user(1, lambda: session, date(2026, 10, 1), date(2026, 10, 1), args)
        self.assertEqual(store.call_args[0][2]["2026-10-01"]["resting_hr"], 47)

    def test_garmin_nicht_erreichbar_bricht_auch_downloads_ab(self):
        client = mock.Mock(spec=["get_activities_by_date", "download_original"])
        client.get_activities_by_date.return_value = [{"activityId": i} for i in (1, 2, 3)]
        client.download_original.side_effect = personal_api.GarminApiUnreachableError("weg")
        session = mock.MagicMock()
        session.query.return_value.filter_by.return_value = []
        with mock.patch.object(garmin_sync, "athlete_dir", return_value=self.key_dir), \
                mock.patch.object(garmin_sync, "store_workouts"), mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            with self.assertRaises(personal_api.GarminApiUnreachableError):
                garmin_sync.sync_activities(client, date(2026, 9, 1), date(2026, 10, 1), 1, session)
        self.assertEqual(client.download_original.call_count, 1)
        self.assertTrue(garmin_sync.stops_run(Exception("Connection error: timed out")))  # garminconnect-Form

    def test_rate_limit_auch_als_text_von_garminconnect(self):
        self.assertTrue(garmin_sync.is_rate_limited(Exception("API Error 429 - Too Many Requests")))
        self.assertFalse(garmin_sync.is_rate_limited(Exception("API Error 4290")))
        self.assertFalse(garmin_sync.is_rate_limited(ValueError("kaputt")))

    def test_aktivitaeten_ueber_die_api(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("123_ACTIVITY.fit", b"FIT")
        client = mock.Mock(spec=["get_activities_by_date", "download_original"])
        client.get_activities_by_date.return_value = [{"activityId": 123, "startTimeLocal": "2026-10-01 07:00:00"}]
        client.download_original.return_value = buf.getvalue()
        session = mock.MagicMock()
        session.query.return_value.filter_by.return_value = []
        with mock.patch.object(garmin_sync, "athlete_dir", return_value=self.key_dir), \
                mock.patch.object(garmin_sync, "store_workouts") as store, mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            garmin_sync.sync_activities(client, date(2026, 9, 1), date(2026, 10, 1), 1, session)
        client.download_original.assert_called_once_with(123)
        self.assertEqual(list(store.call_args[0][3]), ["2026-10-01-07-00-00.fit"])

    def test_rate_limit_bricht_ab_und_speichert_das_geladene(self):
        client = mock.Mock(spec=["get_activities_by_date", "download_original"])
        client.get_activities_by_date.return_value = [{"activityId": 1}, {"activityId": 2}]
        client.download_original.side_effect = personal_api.GarminApiTooManyRequestsError("blockt")
        session = mock.MagicMock()
        session.query.return_value.filter_by.return_value = []
        with mock.patch.object(garmin_sync, "athlete_dir", return_value=self.key_dir), \
                mock.patch.object(garmin_sync, "store_workouts") as store, mock.patch.object(garmin_sync, "REQUEST_PAUSE_S", 0):
            with self.assertRaises(personal_api.GarminApiTooManyRequestsError):
                garmin_sync.sync_activities(client, date(2026, 9, 1), date(2026, 10, 1), 1, session)
        self.assertEqual(client.download_original.call_count, 1)
        store.assert_called_once()


class EinstellungenTest(TempDirsMixin, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app, session_factory = create_app()
        session = session_factory()
        cls.ids = {n: auth.create_login(session, n, "langes-passwort-1") for n in ("garmin-anna", "garmin-ben")}
        session.close()
        client = cls.app.test_client()
        cls.h = {}
        for n in cls.ids:
            token = client.post("/api/v1/auth/login", json={"username": n, "password": "langes-passwort-1"}).get_json()["data"]["token"]
            cls.h[n] = {"Authorization": f"Bearer {token}"}

    def setUp(self):
        super().setUp()
        self.client = self.app.test_client()
        garmin_api_routes._sync_state.clear()
        # Das Speichern startet den ersten Abruf - in Tests nie wirklich laufen lassen.
        patcher = mock.patch("threading.Thread")
        self.started_threads = patcher.start()
        self.addCleanup(patcher.stop)

    def put(self, who, body):
        return self.client.put("/api/v1/garmin/personal-api", headers=self.h[who], json=body)

    def test_speichern_nur_nach_pruefung_und_nur_fuer_die_eigene_person(self):
        self.fake({personal_api.TOKEN_PATH: jwt(time.time() + 86400).encode()})
        expires = (date.today() + timedelta(days=200)).isoformat()
        r = self.put("garmin-anna", {"key": API_KEY, "expires": expires})
        self.assertEqual(r.status_code, 200)
        self.assertNotIn(API_KEY, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["data"]["days_left"], 200)
        self.assertEqual(personal_api.load_key(self.ids["garmin-anna"]), API_KEY)
        # Ben sieht davon nichts und kann ihn nicht entfernen
        ben = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-ben"]).get_json()["data"]
        self.assertFalse(ben["configured"])
        self.client.delete("/api/v1/garmin/personal-api", headers=self.h["garmin-ben"])
        self.assertTrue(personal_api.has_key(self.ids["garmin-anna"]))
        anna = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"])
        self.assertNotIn(API_KEY, anna.get_data(as_text=True))
        self.client.delete("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"])
        self.assertFalse(personal_api.has_key(self.ids["garmin-anna"]))

    @unittest.skipUnless(HAVE_GARMIN_LIBS, "garminconnect/fitdecode nicht installiert (requirements.txt)")
    def test_nach_dem_speichern_startet_gleich_der_erste_abruf(self):
        self.fake({personal_api.TOKEN_PATH: jwt(time.time() + 86400).encode()})
        r = self.put("garmin-anna", {"key": API_KEY})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.get_json()["data"]["sync"]["running"])
        self.assertEqual(self.started_threads.call_args.kwargs["args"], (self.ids["garmin-anna"],))
        self.started_threads.return_value.start.assert_called_once()
        # Nochmal speichern, waehrend er laeuft: kein zweiter Abruf, Schluessel trotzdem gespeichert
        self.assertEqual(self.put("garmin-anna", {"key": API_KEY}).status_code, 200)
        self.started_threads.return_value.start.assert_called_once()
        personal_api.delete_key(self.ids["garmin-anna"])

    def test_abgelehnter_schluessel_wird_nicht_gespeichert(self):
        self.fake({personal_api.TOKEN_PATH: 401})
        r = self.put("garmin-anna", {"key": API_KEY})
        self.assertEqual(r.status_code, 400)
        self.started_threads.assert_not_called()  # kein Abruf ohne gueltigen Schluessel
        self.assertIn("abgelehnt", r.get_json()["error"])
        self.assertFalse(personal_api.has_key(self.ids["garmin-anna"]))

    def test_falsche_eingaben_werden_vor_garmin_abgewiesen(self):
        garmin = self.fake({personal_api.TOKEN_PATH: jwt(time.time() + 86400).encode()})  # Garmin wuerde zustimmen
        for body in ({"key": "kurz"}, {"key": API_KEY, "expires": "2020-01-01"}, {"key": API_KEY, "expires": "morgen"},
                     {"key": API_KEY, "expires": 20271231}, {"key": API_KEY, "expires": "2027-W01-1"}):
            with self.subTest(body=body):
                self.assertEqual(self.put("garmin-anna", body).status_code, 400)
        self.assertEqual(garmin.requests, [])
        self.assertFalse(personal_api.has_key(self.ids["garmin-anna"]))

    @unittest.skipUnless(HAVE_GARMIN_LIBS, "garminconnect/fitdecode nicht installiert (requirements.txt)")
    def test_abruf_im_hintergrund(self):
        self.assertEqual(self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"]).status_code, 409)
        personal_api.save_key(self.ids["garmin-anna"], API_KEY)
        with mock.patch.object(garmin_sync, "sync_user", return_value="Aktivitaeten 2 neu") as sync_user, \
                mock.patch("threading.Thread") as thread, mock.patch.object(backend, "Session", wraps=backend.Session) as session:
            r = self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"])
            self.assertEqual(r.status_code, 202)
            self.assertTrue(r.get_json()["data"]["sync"]["running"])
            # Laeuft schon -> kein zweiter Abruf
            self.assertEqual(self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"]).status_code, 409)
            thread.call_args.kwargs["target"](*thread.call_args.kwargs["args"])  # Thread-Inhalt ausfuehren
        self.assertEqual(sync_user.call_args[0][0], self.ids["garmin-anna"])
        session.remove.assert_called_once()  # Datenbank-Sitzung des Threads aufgeraeumt
        st = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"]).get_json()["data"]["sync"]
        self.assertEqual((st["running"], st["ok"], st["message"]), (False, True, "Aktivitaeten 2 neu"))
        # Ben ist davon nicht betroffen
        self.assertFalse(self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-ben"]).get_json()["data"]["sync"]["running"])

    @unittest.skipUnless(HAVE_GARMIN_LIBS, "garminconnect/fitdecode nicht installiert (requirements.txt)")
    def test_automatischer_abruf_schnell_und_hoechstens_alle_30_minuten(self):
        anna, post = self.ids["garmin-anna"], lambda body: self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"], json=body)
        # Ohne Schluessel: kein Fehler, nur "uebersprungen" (kommt bei jedem Oeffnen)
        r = post({"auto": True})
        self.assertEqual((r.status_code, r.get_json()["data"]["skipped"]), (200, "not_connected"))
        personal_api.save_key(anna, API_KEY)
        with mock.patch.object(garmin_sync, "sync_user", return_value="Aktivitaeten 1 neu") as sync_user, \
                mock.patch("threading.Thread") as thread, mock.patch.object(backend, "Session", wraps=backend.Session):
            r = post({"auto": True})
            self.assertEqual(r.status_code, 202)
            self.assertEqual(thread.call_args.kwargs["kwargs"], {"days": garmin_sync.QUICK_DAYS})
            self.assertEqual(post({"auto": True}).get_json()["data"]["skipped"], "running")
            kw = thread.call_args.kwargs
            kw["target"](*kw["args"], **kw["kwargs"])
            start, end = sync_user.call_args[0][2:4]
            self.assertEqual((end - start).days, garmin_sync.QUICK_DAYS)  # nur die letzten Tage
            # Gerade erst geholt -> der naechste automatische Abruf wartet
            self.assertEqual(post({"auto": True}).get_json()["data"]["skipped"], "recent")
            self.assertEqual(thread.call_count, 1)
            # Von Hand geht es trotzdem jederzeit - schnell (Wischen) oder komplett (Knopf)
            self.assertEqual(post({"quick": True}).status_code, 202)
            self.assertEqual(thread.call_args.kwargs["kwargs"], {"days": garmin_sync.QUICK_DAYS})
            garmin_api_routes._sync_state.clear()
            self.assertEqual(post({}).status_code, 202)
            self.assertEqual(thread.call_args.kwargs["kwargs"], {"days": None})
            garmin_api_routes._sync_state.clear()
            # Nach 31 Minuten darf der automatische wieder
            later = datetime.now() + timedelta(minutes=31)
            self.assertIsNone(garmin_api_routes._auto_skip_reason(anna, now=later))
        # Abgelaufener Schluessel: nicht automatisch bei Garmin anklopfen
        personal_api.save_key(anna, API_KEY, (date.today() - timedelta(days=1)).isoformat())
        self.assertEqual(garmin_api_routes._auto_skip_reason(anna), "key_expired")
        personal_api.delete_key(anna)

    def test_naechtlicher_abruf_zaehlt_fuer_status_und_pause(self):
        anna = self.ids["garmin-anna"]
        personal_api.save_key(anna, API_KEY)
        # Der naechtliche Lauf (eigener Prozess) hinterlaesst nur die Datei
        garmin_sync.save_last_sync(anna, True, "Aktivitaeten 3 neu")
        st = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"]).get_json()["data"]["sync"]
        self.assertEqual((st["running"], st["ok"], st["message"]), (False, True, "Aktivitaeten 3 neu"))
        self.assertEqual(garmin_api_routes._auto_skip_reason(anna), "recent")
        # Fehlschlag wird ebenso gemerkt
        garmin_sync.save_last_sync(anna, False, "Garmin nicht erreichbar")
        st = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"]).get_json()["data"]["sync"]
        self.assertEqual((st["ok"], st["message"]), (False, "Garmin nicht erreichbar"))
        personal_api.delete_key(anna)

    def test_sync_user_merkt_ergebnis(self):
        anna = self.ids["garmin-anna"]
        args = argparse.Namespace(login=False, activities_only=True, wellness_only=False)
        with mock.patch.object(garmin_sync, "client_for", return_value=object()), \
                mock.patch.object(garmin_sync, "sync_activities", return_value={"neu": 1, "vorhanden": 0, "fehler": 0}):
            garmin_sync.sync_user(anna, backend.Session, date.today() - timedelta(days=3), date.today(), args)
        last = garmin_sync.load_last_sync(anna)
        self.assertEqual((last["ok"], last["quick"]), (True, True))
        with mock.patch.object(garmin_sync, "client_for", side_effect=RuntimeError("kaputt")):
            with self.assertRaises(RuntimeError):
                garmin_sync.sync_user(anna, backend.Session, date.today() - timedelta(days=300), date.today(), args)
        last = garmin_sync.load_last_sync(anna)
        self.assertEqual((last["ok"], last["quick"]), (False, False))

    def test_fehlende_bibliothek_klare_meldung(self):
        personal_api.save_key(self.ids["garmin-anna"], API_KEY)
        real = __import__("importlib").util.find_spec
        with mock.patch("importlib.util.find_spec", side_effect=lambda name, *a: None if name == "fitdecode" else real(name, *a)), \
                mock.patch("threading.Thread") as thread:
            r = self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"])
        self.assertEqual(r.status_code, 503)
        self.assertIn("requirements.txt", r.get_json()["error"])
        thread.assert_not_called()

    def test_profilwerte_nur_mit_eigenem_schluessel(self):
        self.assertEqual(self.client.get("/api/v1/garmin/profile", headers=self.h["garmin-anna"]).status_code, 409)
        personal_api.save_key(self.ids["garmin-anna"], API_KEY)
        seen = []
        with mock.patch("tools.garmin_profile.fetch", side_effect=lambda c: seen.append(c.athlete_id) or {"weightKg": 72.4}), \
                mock.patch("tools.garmin_profile.fetch_metrics", return_value={"swimCss": "1:40", "hillScore": 55}):
            r = self.client.get("/api/v1/garmin/profile", headers=self.h["garmin-anna"])
            self.assertEqual(r.get_json()["data"]["values"], {"weightKg": 72.4, "swimCss": "1:40"})
            self.assertEqual(r.get_json()["data"]["metrics"]["hillScore"], 55)
            self.assertEqual(seen, [self.ids["garmin-anna"]])  # mit Annas Schluessel, nie dem einer anderen Person
            self.assertEqual(self.client.get("/api/v1/garmin/profile", headers=self.h["garmin-ben"]).status_code, 409)
        with mock.patch("tools.garmin_profile.fetch", side_effect=personal_api.GarminApiUnreachableError("Garmin ist nicht erreichbar.")):
            r = self.client.get("/api/v1/garmin/profile", headers=self.h["garmin-anna"])
            self.assertEqual((r.status_code, r.get_json()["error"]), (502, "Garmin ist nicht erreichbar."))

    def test_ohne_schluessel_kein_abruf_auch_mit_alter_anmeldung(self):
        os.makedirs(garmin_sync.token_path(self.ids["garmin-anna"]))  # nur alte Anmeldung
        with mock.patch("threading.Thread") as thread:
            r = self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"])
        self.assertEqual(r.status_code, 409)
        thread.assert_not_called()

    @unittest.skipUnless(HAVE_GARMIN_LIBS, "garminconnect/fitdecode nicht installiert (requirements.txt)")
    def test_abbruch_per_systemexit_haengt_nicht_auf_laeuft(self):
        personal_api.save_key(self.ids["garmin-anna"], API_KEY)
        with mock.patch.object(garmin_sync, "sync_user", side_effect=SystemExit("Die Bibliothek fehlt.")), \
                mock.patch("threading.Thread") as thread:
            self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"])
            thread.call_args.kwargs["target"](*thread.call_args.kwargs["args"])
        st = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"]).get_json()["data"]["sync"]
        self.assertEqual((st["running"], st["ok"]), (False, False))
        self.assertIn("Bibliothek", st["message"])
        with mock.patch("threading.Thread"):
            self.assertEqual(self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"]).status_code, 202)

    @unittest.skipUnless(HAVE_GARMIN_LIBS, "garminconnect/fitdecode nicht installiert (requirements.txt)")
    def test_auch_ein_harter_abbruch_laesst_den_abruf_nicht_auf_laeuft(self):
        personal_api.save_key(self.ids["garmin-anna"], API_KEY)
        with mock.patch.object(garmin_sync, "sync_user", side_effect=KeyboardInterrupt), \
                mock.patch("threading.Thread") as thread:
            self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"])
            with self.assertRaises(KeyboardInterrupt):
                thread.call_args.kwargs["target"](*thread.call_args.kwargs["args"])
        st = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"]).get_json()["data"]["sync"]
        self.assertEqual((st["running"], st["ok"]), (False, False))

    @unittest.skipUnless(HAVE_GARMIN_LIBS, "garminconnect/fitdecode nicht installiert (requirements.txt)")
    def test_fehler_beim_abruf_als_klare_meldung(self):
        personal_api.save_key(self.ids["garmin-anna"], API_KEY)
        with mock.patch.object(garmin_sync, "sync_user", side_effect=personal_api.GarminApiAuthenticationError(personal_api.KEY_REJECTED)), \
                mock.patch("threading.Thread") as thread:
            self.client.post("/api/v1/garmin/sync", headers=self.h["garmin-anna"])
            thread.call_args.kwargs["target"](*thread.call_args.kwargs["args"])
        st = self.client.get("/api/v1/garmin/personal-api", headers=self.h["garmin-anna"]).get_json()["data"]["sync"]
        self.assertFalse(st["ok"])
        self.assertIn("neuen eintragen", st["message"])


if __name__ == "__main__":
    unittest.main()


class VerbindungsfehlerTest(unittest.TestCase):
    """'Nicht erreichbar' nennt den konkreten Grund (Uhrzeit, DNS, Zeitueberschreitung ...)."""

    def check(self, exc, *words):
        msg = personal_api.describe_connection_error(exc)
        for w in words:
            self.assertIn(w, msg)
        self.assertNotIn(API_KEY, msg)

    def test_gruende(self):
        import socket
        import ssl
        import urllib.error
        self.check(urllib.error.URLError(ssl.SSLCertVerificationError("certificate verify failed: certificate is not yet valid")), "Uhrzeit", "Zertifikat")
        self.check(urllib.error.URLError(socket.gaierror(-3, "Temporary failure in name resolution")), "DNS", "personal.connectapi.garmin.com")
        self.check(urllib.error.URLError(TimeoutError("timed out")), "Zeitüberschreitung")
        self.check(urllib.error.URLError(ConnectionResetError(104, "Connection reset by peer")), "abgebrochen")
        self.check(OSError("irgendwas"), "nicht erreichbar", "OSError")

    def test_beim_speichern_kommt_der_grund_an(self):
        import urllib.error
        with mock.patch.object(personal_api, "_open", side_effect=urllib.error.URLError(TimeoutError("timed out"))):
            with self.assertRaises(personal_api.GarminApiUnreachableError) as ctx:
                personal_api.exchange_key(API_KEY)
        self.assertIn("Zeitüberschreitung", ctx.exception.user_message)
