"""Integration der persönlichen Technikbereiche im nächtlichen KI-Kontext."""
import unittest
from .analysis_context import builder


class MetricContextTest(unittest.TestCase):
    def test_treadmill_context_ignores_outdoor_and_future(self):
        runs = [dict(file=f"test{i}.fit", sport="Laufen", sport_raw="running",
                     sub_sport="" if i == 4 else "Laufband", has_gps=i == 4,
                     date=f"2026-12-{i+16}T12:15:00", duration_min=60,
                     duration_s=3600, distance_km=7.58, pace_min_per_km="7:55",
                     avg_cadence=155, avg_stance_time_ms=gct, avg_hr=148)
                for i, gct in enumerate([308, 312, 314, 317, 220, 311, 205])]
        prompt = builder(dict(workouts=runs, store={}, daily={}))("test5.fit")
        self.assertIn("Bodenkontaktzeit: 311 ms", prompt)
        self.assertIn("Median 313 ms · 4 vergleichbare", prompt)
        self.assertIn("Ohne Referenz keine Bewertung", prompt)
        self.assertNotIn("FTP", prompt)
