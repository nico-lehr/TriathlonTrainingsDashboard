"""Modell-Vergleich (tools/benchmark/model_benchmark.py) mit nachgebautem Claude - ohne Schluessel, ohne Kosten."""
import json
import os
import re
import shutil
import tempfile
import unittest
from types import SimpleNamespace as NS

from tools.benchmark import model_benchmark as mb


class FakeError(Exception):
    pass


class FakeMessages:
    def __init__(self, log, fail_once=None):
        self.log, self.fail_once = log, set(fail_once or [])

    def create(self, betas=None, fallbacks=None, **params):
        self.log.append(params)
        prompt = params["messages"][0]["content"]
        fmt = params["output_config"].get("format") or {}
        if "bewertungen" in json.dumps(fmt.get("schema", {})):
            letters = re.findall(r"=== ANTWORT ([A-Z]) ===", prompt)
            out = {"bewertungen": [{"antwort": l, "fakten": 8, "vorgaben": 8, "nutzen": 8, "verstaendlich": 8,
                                    "gesamt": 8 if i % 2 else 7, "kommentar": "ok"} for i, l in enumerate(letters)],
                   "beste": letters[-1]}
            text = json.dumps(out)
        elif params["model"] in self.fail_once:
            self.fail_once.discard(params["model"])
            raise FakeError("überlastet")
        elif "JSON" in prompt or fmt:
            text = '{"workouts": [{"date": "2099-01-01", "sport": "Laufen"}]}' if params["max_tokens"] == 16000 else '{"antwort": "ok"}'
        else:
            text = "Kurzer Text mit 7 Sätzen."
        return NS(stop_reason="end_turn", content=[NS(type="text", text=text)], model=params["model"],
                  usage=NS(input_tokens=1000, output_tokens=500))


def fake(fail_once=None):
    log = []
    msgs = FakeMessages(log, fail_once)
    client = NS(messages=msgs, beta=NS(messages=msgs))
    return log, (lambda: (NS(AnthropicError=FakeError), client))


class BenchmarkTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)

    def run_bm(self, factory, *extra):
        return mb.main(["--yes", "--runs", "2", "--out", self.dir, "--only", "plan,morning,chat_simple", "--seed", "1", *extra],
                       client_factory=factory)

    def result(self):
        sub = os.listdir(self.dir)
        self.assertEqual(len(sub), 1)
        d = os.path.join(self.dir, sub[0])
        with open(os.path.join(d, "ergebnisse.json"), encoding="utf-8") as f:
            return d, json.load(f)

    def test_ganzer_lauf_mit_bewertung_und_bericht(self):
        log, factory = fake()
        self.assertEqual(self.run_bm(factory), 0)
        d, res = self.result()
        # plan: 3 Modelle x 2 Nachdenk-Stufen, sonst 3 Modelle; je 2 Durchlaeufe
        self.assertEqual(len(res["rows"]), (6 + 3 + 3) * 2)
        efforts = {(r["model"], r["effort"]) for r in res["rows"] if r["prompt"] == "plan"}
        self.assertEqual(len(efforts), 6)
        self.assertTrue(all(r["status"] == "ok" for r in res["rows"]))
        # Plan mit Datum ausserhalb des Zeitraums faellt auf
        self.assertTrue(any("außerhalb" in h for r in res["rows"] if r["prompt"] == "plan" for h in r["hinweise"]))
        # je Anfrage und Durchlauf zwei Bewertungen
        self.assertEqual(sorted(len(v) for v in res["judgements"].values()), [2] * 6)
        with open(os.path.join(d, "bericht.md"), encoding="utf-8") as f:
            report = f.read()
        self.assertIn("Empfehlung je Bereich", report)
        self.assertIn("Trainingsplan", report)
        self.assertGreater(res["meta"]["total_cost"], 0)

    def test_fortsetzen_wiederholt_nur_fehlgeschlagene(self):
        log, factory = fake(fail_once={"claude-haiku-5-5"})
        self.run_bm(factory, "--no-judge")
        d, res = self.result()
        failed = [r for r in res["rows"] if r["status"] != "ok"]
        self.assertEqual(len(failed), 1)
        log2, factory2 = fake()
        mb.main(["--yes", "--runs", "2", "--resume", d, "--only", "plan,morning,chat_simple", "--no-judge"], client_factory=factory2)
        self.assertEqual(len(log2), 1)  # nur die eine fehlgeschlagene Anfrage
        _, res2 = self.result()
        self.assertEqual(len(res2["rows"]), 24)
        self.assertTrue(all(r["status"] == "ok" for r in res2["rows"]))

    def test_technische_pruefung(self):
        p = {"id": "morning", "task": "morning", "prompt": "HRV 47 ms, Schlaf 6:12 h"}
        st, notes = mb.check(p, {"text": "Deine HRV lag bei 47 ms, Ruhepuls 58."}, None)
        self.assertEqual(st, "ok")
        self.assertEqual(notes, ["Zahlen nicht aus den Daten: 58"])
        st, notes = mb.check(p, {"text": "x" * 500}, None)
        self.assertIn("zu lang", notes[0])
        self.assertEqual(mb.check({"id": "c", "task": "chat", "json": True, "prompt": ""}, {"text": "kein json"}, None)[0],
                         "kein gültiges JSON")
        self.assertEqual(mb.check(p, {"text": "abc", "stop_reason": "max_tokens"}, None)[0], "abgeschnitten (zu lang)")

    def test_empfehlung_ist_guenstigste_fast_gleich_gute(self):
        top, rec = mb.pick([("Opus", 8.4, 0.10, 0), ("Sonnet", 8.1, 0.05, 0), ("Haiku", 7.5, 0.003, 0)])
        self.assertEqual((top[0], rec[0]), ("Opus", "Sonnet"))
        # scheitert oefter -> nicht empfohlen, auch wenn guenstig
        top, rec = mb.pick([("Opus", 8.0, 0.10, 0), ("Haiku", 7.9, 0.003, 0.33)])
        self.assertEqual(rec[0], "Opus")


if __name__ == "__main__":
    unittest.main()
