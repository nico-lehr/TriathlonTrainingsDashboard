"""Sportart-Erkennung in parse_fit.py: neuere Garmin-Sportarten, die fitdecode
noch nicht kennt, kommen als Zahl an (z.B. 86 = Mobility)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
try:
    import parse_fit  # noqa: E402  (braucht fitdecode, requirements.txt)
except ImportError as e:
    raise unittest.SkipTest(f"parse_fit nicht ladbar: {e}")


class SportNameTest(unittest.TestCase):
    def test_mobility_als_zahl(self):
        self.assertEqual(parse_fit.sport_name(86), "mobility")
        self.assertEqual(parse_fit.sport_name("86"), "mobility")
        self.assertEqual(parse_fit.get_sport_de(parse_fit.sport_name(86), "generic"), "Mobility")

    def test_unbekannte_zahl_wird_sonstiges(self):
        self.assertEqual(parse_fit.get_sport_de(parse_fit.sport_name(199), "generic"), "Sonstiges")

    def test_bekannte_namen_bleiben(self):
        self.assertEqual(parse_fit.sport_name("cycling"), "cycling")
        self.assertEqual(parse_fit.sport_name(None), "generic")


class HrZonesTest(unittest.TestCase):
    """FIT 'time_in_zone': Pulszonen der Uhr (Beispiel aus Garmin Connect:
    Z1 100-119, Z2 120-139, Z3 140-159, Z4 160-179, Z5 ab 180)."""

    def test_grenzen_und_zeiten(self):
        z = parse_fit.hr_zones_from_values({
            "reference_mesg": "session",
            "hr_zone_high_boundary": (99, 119, 139, 159, 179),
            "time_in_hr_zone": (0.0, 46.0, 2894.0, 609.0, 0.0, 0.0),
            "hr_calc_type": "percent_max_hr", "max_heart_rate": 200, "resting_heart_rate": 48,
        })
        self.assertEqual(z["lows"], [100, 120, 140, 160, 180])
        self.assertEqual(z["time_s"], [0.0, 46.0, 2894.0, 609.0, 0.0, 0.0])
        self.assertEqual(z["calc"], "percent_max_hr")
        self.assertEqual(z["max_hr"], 200)

    def test_ungueltig(self):
        self.assertIsNone(parse_fit.hr_zones_from_values({}))
        self.assertIsNone(parse_fit.hr_zones_from_values({"hr_zone_high_boundary": (99, 119, 119, 159, 179)}))
        self.assertIsNone(parse_fit.hr_zones_from_values({"hr_zone_high_boundary": (99, None, 139)}))

    def test_ohne_zeiten(self):
        z = parse_fit.hr_zones_from_values({"hr_zone_high_boundary": [99, 119, 139, 159, 179, 200]})
        self.assertEqual(z["lows"], [100, 120, 140, 160, 180])
        self.assertIsNone(z["time_s"])


if __name__ == "__main__":
    unittest.main()
