#!/usr/bin/env python3
"""
Liest Garmin .fit-Dateien ein und extrahiert Trainingskennzahlen
in eine zentrale, strukturierte JSON-Datei (workouts.json).
"""
import argparse
import fitdecode
import glob
import json
import os
from datetime import datetime, timezone

# Alle Pfade projekt-relativ (BASE = Ordner dieser Datei), damit das Skript
# unabhaengig vom Arbeitsverzeichnis laeuft - dieselbe Konvention wie in
# build_dashboard.py. Ueberschreibbar per CLI-Argument, siehe main().
BASE = os.path.dirname(os.path.abspath(__file__))

# Standard-Quelle: der Ordner, in den tools/garmin_sync.py die .fit-Dateien
# herunterlaedt. Frueher standen hier Sandbox-Pfade, die lokal nicht existierten.
DEFAULT_SRC_DIR = os.path.join(BASE, "fit-files")
DEFAULT_OUT_PATH = os.path.join(BASE, "workouts.json")

SRC_DIR = DEFAULT_SRC_DIR
OUT_PATH = DEFAULT_OUT_PATH

SPORT_MAP = {
    "running": "Laufen",
    "cycling": "Rad",
    "swimming": "Schwimmen",
    "hiit": "Intervalltraining",
    "training": "Krafttraining",
    "generic": "Sonstiges",
    "flexibility_training": "Flexibilität",
    "transition": "Wechsel",
    "mobility": "Mobility",
}

# Neuere Garmin-Uhren schreiben Sportarten, die die eingebaute Liste von
# fitdecode noch nicht kennt - dann kommt nur die Zahl an (z.B. 86 statt
# "mobility", Garmins Aktivitaet "Mobility" ab 2025). Werte aus dem
# offiziellen FIT-Profil (FIT SDK 21.x).
SPORT_NUM_MAP = {85: "pool_apnea", 86: "mobility", 87: "geocaching"}


def sport_name(value):
    """Rohwert der Sportart als Text. Unbekannte Zahlen werden zu "generic"
    (-> "Sonstiges"), damit nie eine nackte Zahl als Sportart erscheint."""
    if value is None:
        return "generic"
    if isinstance(value, int):
        return SPORT_NUM_MAP.get(value, "generic")
    text = str(value)
    if text.isdigit():
        return SPORT_NUM_MAP.get(int(text), "generic")
    return text

# sport="training" ist mehrdeutig (Garmin nutzt es als Oberkategorie für Kraft-,
# Cardio- UND Beweglichkeitstraining) - erst der sub_sport unterscheidet sie.
# Empirisch verifiziert (fitdecode) über den kompletten 2026er-Datensatz:
# sub_sport 19=flexibility_training, 20=strength_training, 26=cardio_training.
TRAINING_SUBSPORT_MAP = {
    "flexibility_training": "Flexibilität",
    "strength_training": "Krafttraining",
    "cardio_training": "Cardiotraining",
    "yoga": "Yoga",
    "pilates": "Pilates",
}

SUBSPORT_MAP = {
    "generic": "",
    "open_water": "Freiwasser",
    "lap_swimming": "Bahnenschwimmen",
    "road": "Straße",
    "indoor_cycling": "Indoor",
    "spin": "Indoor",
    "virtual_activity": "Virtuell",  # virtuelle Plattformen (MyWhoosh, Zwift, Rouvy)
    "treadmill": "Laufband",
    "indoor_running": "Indoor",
    "hiit": "HIIT",
}


def get_sport_de(sport_raw, sub_sport_raw):
    """Ermittelt die deutsche Sportart-Bezeichnung. sport="training" wird anhand
    des sub_sport in Kraft-/Cardio-/Beweglichkeitstraining aufgeschlüsselt."""
    if sport_raw == "training" and sub_sport_raw in TRAINING_SUBSPORT_MAP:
        return TRAINING_SUBSPORT_MAP[sub_sport_raw]
    return SPORT_MAP.get(sport_raw, sport_raw.capitalize())


def get_session_fields(path):
    with fitdecode.FitReader(path) as fit:
        for frame in fit:
            if frame.frame_type == fitdecode.FIT_FRAME_DATA and frame.name == "session":
                return {f.name: f.value for f in frame.fields}
    return None


# Beim Schwimmen im Becken zeichnet Garmin pro geschwommener Bahn eine
# "length"-Nachricht auf (Zugzahl + Zugfrequenz), woraus sich SWOLF berechnen
# lässt. Bei Freiwasser gibt es das nicht (kontinuierliches GPS-Tracking statt
# Bahnen) - das nutzen wir zur Becken/Freiwasser-Erkennung, siehe main().
# fitdecode kennt das offizielle FIT-Profil und liefert dafür bereits die
# korrekten, benannten Felder (anders als der von Hand geschriebene JS-Parser,
# der die length-Feldnummern noch nicht an einer echten Datei verifizieren
# konnte - siehe DATA_MODEL.md). Diese Python-Referenz ist deshalb die
# verlässlichere Quelle, sobald eine echte Becken-Datei vorliegt.
SWIM_STROKE_MAP = {"freestyle": "Kraul", "backstroke": "Rücken", "breaststroke": "Brust",
                    "butterfly": "Schmetterling", "drill": "Drill", "mixed": "Mixed", "im": "Lagen"}


def get_swim_lengths(path):
    lengths = []
    with fitdecode.FitReader(path) as fit:
        for frame in fit:
            if frame.frame_type == fitdecode.FIT_FRAME_DATA and frame.name == "length":
                vals = {f.name: f.value for f in frame.fields}
                if vals.get("length_type") not in (None, "active"):
                    continue  # Pausen/Wende-Rest nicht mitzählen
                lengths.append(vals)
    return lengths


def get_hr_points(path):
    """(Zeitpunkt, Puls) aus allen 'record'-Nachrichten - für den Puls je Bahn."""
    pts = []
    with fitdecode.FitReader(path) as fit:
        for frame in fit:
            if frame.frame_type == fitdecode.FIT_FRAME_DATA and frame.name == "record":
                vals = {f.name: f.value for f in frame.fields}
                ts, hr = vals.get("timestamp"), vals.get("heart_rate")
                if isinstance(ts, datetime) and hr:
                    if ts.tzinfo is None:
                        ts = ts.replace(tzinfo=timezone.utc)
                    pts.append((ts.timestamp(), hr))
    return pts


def swim_length_hr(pts, t0, t1):
    """Ø Puls zwischen t0 und t1 (Sekunden seit 1970); ohne Messpunkt im
    Fenster der nächste Punkt höchstens 5 s daneben. Muss zu swimLengthHr()
    in js/data/fit-parser.js passen."""
    inside = [hr for t, hr in pts if t0 <= t <= t1]
    if inside:
        return int(sum(inside) / len(inside) + 0.5)
    near = [(abs(t - (t0 + t1) / 2), hr) for t, hr in pts if t0 - 5 <= t <= t1 + 5]
    return min(near)[1] if near else None


def enrich_swim_lengths(lengths_out, raw_lengths, start_dt, hr_pts):
    """Startzeit (Sekunden ab Start) und Ø Puls je Bahn ergänzen."""
    for out, raw in zip(lengths_out or [], raw_lengths or []):
        st = raw.get("start_time")
        if isinstance(st, datetime) and st.tzinfo is None:
            st = st.replace(tzinfo=timezone.utc)
        if not isinstance(st, datetime) or not isinstance(start_dt, datetime):
            out["start_s"] = None
            out["hr"] = None
            continue
        out["start_s"] = round((st - start_dt).total_seconds(), 1)
        dur = out.get("duration_s") or 0
        out["hr"] = swim_length_hr(hr_pts, st.timestamp(), st.timestamp() + dur) if hr_pts else None


def has_gps_track(path):
    """Prüft, ob die Datei echte GPS-Positionsdaten enthält (record-Nachrichten
    mit position_lat/position_long). Freiwasserschwimmen trackt zwingend per
    GPS (kein Becken-Wandanschlag) - fehlt GPS komplett, kann es sich nicht um
    echtes Freiwasserschwimmen handeln, selbst wenn Dateiname/Aktivitätsprofil
    das behaupten (siehe Becken/Freiwasser-Erkennung in main())."""
    with fitdecode.FitReader(path) as fit:
        for frame in fit:
            if frame.frame_type == fitdecode.FIT_FRAME_DATA and frame.name == "record":
                vals = {f.name: f.value for f in frame.fields}
                if vals.get("position_lat") is not None and vals.get("position_long") is not None:
                    return True
    return False


def summarize_swim_lengths(lengths):
    """SWOLF (Zeit in Sekunden + Zugzahl je Bahn) + Ø-Zugfrequenz + häufigster
    Schwimmstil, aus den aktiven (nicht-idle) Bahnen."""
    if not lengths:
        return None, None, None, None, None, None
    swolf_vals, stroke_rates, stroke_counts = [], [], {}
    lengths_out = []
    for i, l in enumerate(lengths):
        t = l.get("total_timer_time") or l.get("total_elapsed_time")
        strokes = l.get("total_strokes")
        # Technik-/Beinbahnen ohne Züge: kein SWOLF und keine Zugfrequenz (wie
        # Garmin), sonst verfälschen sie die Durchschnitte.
        swolf = round(t + strokes) if (t is not None and strokes) else None
        if swolf is not None:
            swolf_vals.append(swolf)
        rate = l.get("avg_swimming_cadence")
        if rate:
            stroke_rates.append(rate)
        stroke = l.get("swim_stroke")
        if stroke is not None:
            stroke_counts[str(stroke)] = stroke_counts.get(str(stroke), 0) + 1
        lengths_out.append({
            "length_no": i + 1,
            "duration_s": round(t, 1) if t is not None else None,
            "strokes": strokes,
            "stroke_rate": rate,
            "swolf": swolf,
            "speed_mps": l.get("avg_speed"),
            "stroke_type": SWIM_STROKE_MAP.get(str(stroke), str(stroke) if stroke is not None else None),
        })
    avg_swolf = round(sum(swolf_vals) / len(swolf_vals), 1) if swolf_vals else None
    best_swolf = min(swolf_vals) if swolf_vals else None
    avg_stroke_rate = round(sum(stroke_rates) / len(stroke_rates), 1) if stroke_rates else None
    dominant_key = max(stroke_counts, key=stroke_counts.get) if stroke_counts else None
    dominant_stroke = SWIM_STROKE_MAP.get(dominant_key, dominant_key)
    return avg_swolf, best_swolf, len(lengths), avg_stroke_rate, dominant_stroke, lengths_out


STREAM_TARGET_POINTS = 200  # Downsampling-Ziel je Workout (für Detail-Charts)

# Stand dieses Parsers. Steigt, wenn neue Felder dazukommen - tools/garmin_sync.py
# liest dann Einheiten mit älterem Stand aus dem Archiv neu ein (reparse_outdated).
# 2: gefühlte Anstrengung/Gefühl von der Uhr, Temperatur, Runden (laps).
# 3: keine neuen Felder - nur damit Einheiten erneut drankommen, die 3.0.0
#    mangels Archivdatei als erledigt vermerkt hatte (jetzt: Nachladen von Garmin).
# 4: Pulszonen der Uhr und Zeit je Zone (hr_zones, FIT 'time_in_zone').
# 5: Schwimmen: Startzeit + Puls je Bahn (lengths[].start_s/hr), Züge und
#    Bahnen je Runde (laps[].strokes/lengths), Tempo je Runde aus Strecke/Zeit.
PARSER_VERSION = 5

MAX_LAPS = 100  # mehr Runden ergeben keine sinnvolle Auswertung (und blähen die Daten auf)


def uhr_rpe(value):
    """Gefühlte Anstrengung, wie sie nach dem Training auf der Uhr eingegeben
    wird (FIT session.workout_rpe: Borg CR10 mal 10). -> 1,0-10,0 oder None."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return round(v / 10, 1) if 1 <= v <= 100 else None


def uhr_feel(value):
    """Gefühl nach dem Training (FIT session.workout_feel, 0 = sehr schwach
    ... 100 = sehr stark). 0 ist ein echter Wert."""
    try:
        v = int(value)
    except (TypeError, ValueError):
        return None
    return v if 0 <= v <= 100 else None


def hr_zones_from_values(v):
    """Eine FIT-'time_in_zone'-Nachricht (als dict) -> Pulszonen wie auf der
    Uhr, oder None. hr_zone_high_boundary sind die Obergrenzen der Zonen
    0, 1, 2 ... (Zone 0 = unter Zone 1); time_in_hr_zone die Sekunden je
    Zone 0, 1, 2 ... Ergebnis:
      lows   - Untergrenzen von Zone 1 bis 5 in bpm (Zone 1 ab lows[0])
      time_s - Sekunden je Zone [Zone 0, Zone 1, ... Zone 5] oder None
      calc   - wie die Uhr die Zonen bildet (percent_max_hr, percent_hrr,
               percent_lthr, custom)
    Muss zu hrZoneTable() in js/analytics/zones.js passen."""
    def nums(x):
        if x is None:
            return []
        if not isinstance(x, (list, tuple)):
            x = [x]
        return [n for n in x if isinstance(n, (int, float))]
    highs = nums(v.get("hr_zone_high_boundary"))
    times = nums(v.get("time_in_hr_zone"))
    if len(highs) < 5 or any(b <= a for a, b in zip(highs, highs[1:])) or not (30 <= highs[0] and highs[-1] <= 250):
        return None
    lows = [int(round(h)) + 1 for h in highs[:5]]
    if len(times) == len(highs) + 1 or len(times) == len(highs):
        time_s = [round(float(t), 1) for t in times[:6]]
        time_s += [0.0] * (6 - len(time_s))
    else:
        time_s = None
    calc = v.get("hr_calc_type")
    return {
        "lows": lows,
        "time_s": time_s,
        "calc": str(calc) if calc is not None else None,
        "max_hr": v.get("max_heart_rate"),
        "rest_hr": v.get("resting_heart_rate"),
        "lthr": v.get("threshold_heart_rate"),
    }


def get_hr_zones(path):
    """Pulszonen und Zeit je Zone für die ganze Einheit (FIT 'time_in_zone',
    bezogen auf die Session). Ältere Uhren schreiben die Nachricht nicht -> None."""
    best = None
    with fitdecode.FitReader(path) as fit:
        for frame in fit:
            if frame.frame_type != fitdecode.FIT_FRAME_DATA or frame.name != "time_in_zone":
                continue
            v = {f.name: f.value for f in frame.fields}
            z = hr_zones_from_values(v)
            if not z:
                continue
            if v.get("reference_mesg") == "session":
                return z
            if best is None:
                # Grenzen einer Runde gelten auch für die Einheit - die Zeiten nicht.
                best = dict(z, time_s=None)
    return best


def get_laps(path, start_time, sport_raw):
    """Runden (FIT 'lap'): manuelle Runden, Auto-Runden je km oder die
    Schritte eines Workouts von der Uhr. Kompakt - genug, um Intervalle
    einzeln auszuwerten. Muss zu buildLaps() in js/data/fit-parser.js passen."""
    laps = []
    with fitdecode.FitReader(path) as fit:
        for frame in fit:
            if frame.frame_type != fitdecode.FIT_FRAME_DATA or frame.name != "lap":
                continue
            v = {f.name: f.value for f in frame.fields}
            dur = v.get("total_timer_time") or v.get("total_elapsed_time")
            if not dur or dur < 1:
                continue
            st = v.get("start_time")
            if isinstance(st, datetime) and st.tzinfo is None:
                st = st.replace(tzinfo=timezone.utc)
            speed = v.get("enhanced_avg_speed") or v.get("avg_speed")
            if not speed and v.get("total_distance") and dur:
                speed = v["total_distance"] / dur  # Schwimmrunden haben oft kein Tempo
            cad = v.get("avg_running_cadence") if v.get("avg_running_cadence") is not None else v.get("avg_cadence")
            if cad is not None:
                cad = combine_cadence(cad, v.get("avg_fractional_cadence"), sport_raw)
            intensity = v.get("intensity")
            trigger = v.get("lap_trigger")
            laps.append({
                "n": len(laps) + 1,
                "start_s": round((st - start_time).total_seconds(), 1) if isinstance(st, datetime) and isinstance(start_time, datetime) else None,
                "dur_s": round(dur, 1),
                "dist_m": round(v["total_distance"], 1) if v.get("total_distance") is not None else None,
                "hr": v.get("avg_heart_rate"),
                "max_hr": v.get("max_heart_rate"),
                "speed": round(speed, 3) if speed else None,
                "power": v.get("avg_power"),
                "np": v.get("normalized_power"),
                "cad": cad,
                "ascent": v.get("total_ascent"),
                "temp": v.get("avg_temperature"),
                "intensity": intensity if isinstance(intensity, str) else None,
                "trigger": trigger if isinstance(trigger, str) else None,
                "step": v.get("wkt_step_index") if isinstance(v.get("wkt_step_index"), int) else None,
            })
            if sport_raw == "swimming":
                strokes = v.get("total_strokes") if v.get("total_strokes") is not None else v.get("total_cycles")
                laps[-1]["strokes"] = strokes if isinstance(strokes, (int, float)) else None
                laps[-1]["lengths"] = v.get("num_active_lengths") if isinstance(v.get("num_active_lengths"), int) else None
            if len(laps) >= MAX_LAPS:
                break
    return laps or None


def combine_cadence(cadence, fractional, sport_raw):
    """Kombiniert das rohe FIT-'cadence'-Feld (pro Bein, wie beim Rad) mit dem
    Nachkommaanteil; bei Laufen verdoppelt Garmin es zur 'Schrittfrequenz'
    (beide Füße). Muss exakt zur JS-Portierung (combineCadence) passen."""
    if cadence is None:
        return None
    v = cadence + (fractional or 0)
    if sport_raw == "running":
        v *= 2
    return round(v, 1)


def get_record_stream(path, start_time, sport_raw):
    """Liest alle 'record'-Nachrichten (Sekundenwerte) und downsampled sie auf
    max. STREAM_TARGET_POINTS Punkte, damit die Detail-Charts schnell bleiben.
    Deckt neben Puls/Pace/Distanz auch Höhe, Leistung, Kadenz, Steigung und
    Lauf-Dynamik (vertikale Oszillation, Bodenkontaktzeit, vertikales
    Verhältnis, Schrittlänge) ab, soweit das Gerät/Zubehör sie aufzeichnet."""
    records = []
    with fitdecode.FitReader(path) as fit:
        for frame in fit:
            if frame.frame_type == fitdecode.FIT_FRAME_DATA and frame.name == "record":
                vals = {f.name: f.value for f in frame.fields}
                ts = vals.get("timestamp")
                if not isinstance(ts, datetime) or not start_time:
                    continue
                t_s = (ts - start_time).total_seconds()
                records.append({
                    "t": round(t_s, 1),
                    "hr": vals.get("heart_rate"),
                    "speed": vals.get("enhanced_speed") or vals.get("speed"),
                    "dist": vals.get("distance"),
                    "alt": vals.get("enhanced_altitude") if vals.get("enhanced_altitude") is not None else vals.get("altitude"),
                    "power": vals.get("power"),
                    "cad": combine_cadence(vals.get("cadence"), vals.get("fractional_cadence"), sport_raw),
                    "grade": vals.get("grade"),
                    "vo": vals.get("vertical_oscillation"),
                    "gct": vals.get("stance_time"),
                    "vr": vals.get("vertical_ratio"),
                    "sl": vals.get("step_length"),
                })

    if not records:
        return None

    # Bucket-Downsampling (nicht simples "jeden n-ten Punkt nehmen"): so gehen
    # vereinzelte HF-Messpunkte (z.B. bei Sensor-Aussetzern) nicht einfach
    # unter, weil sie zwischen zwei genommenen Punkten liegen.
    n = len(records)
    bucket_size = max(1, -(-n // STREAM_TARGET_POINTS))  # ceil division

    def avg_key(bucket, key, decimals):
        vals = [r[key] for r in bucket if r[key] is not None]
        if not vals:
            return None
        return round(sum(vals) / len(vals), decimals)

    out = {"t": [], "hr": [], "speed": [], "dist": [], "alt": [], "power": [],
           "cad": [], "grade": [], "vo": [], "gct": [], "vr": [], "sl": []}
    for i in range(0, n, bucket_size):
        bucket = records[i:i + bucket_size]
        dist_vals = [r["dist"] for r in bucket if r["dist"] is not None]
        out["t"].append(bucket[0]["t"])
        out["hr"].append(round(avg_key(bucket, "hr", 6)) if avg_key(bucket, "hr", 6) is not None else None)
        out["speed"].append(avg_key(bucket, "speed", 3))
        out["dist"].append(round(dist_vals[-1], 1) if dist_vals else None)
        out["alt"].append(avg_key(bucket, "alt", 1))
        out["power"].append(round(avg_key(bucket, "power", 6)) if avg_key(bucket, "power", 6) is not None else None)
        out["cad"].append(avg_key(bucket, "cad", 0))
        out["grade"].append(avg_key(bucket, "grade", 1))
        out["vo"].append(avg_key(bucket, "vo", 1))
        out["gct"].append(round(avg_key(bucket, "gct", 6)) if avg_key(bucket, "gct", 6) is not None else None)
        out["vr"].append(avg_key(bucket, "vr", 1))
        out["sl"].append(round(avg_key(bucket, "sl", 6)) if avg_key(bucket, "sl", 6) is not None else None)

    return out


def fmt_pace_per_km(avg_speed_ms):
    """m/s -> min:sec pro km, als String"""
    if not avg_speed_ms or avg_speed_ms <= 0:
        return None
    sec_per_km = 1000.0 / avg_speed_ms
    m = int(sec_per_km // 60)
    s = int(round(sec_per_km % 60))
    if s == 60:
        m += 1
        s = 0
    return f"{m}:{s:02d}"


def fmt_pace_per_100m(avg_speed_ms, truncate=False):
    """truncate: Sekunden abschneiden statt runden - so zeigt Garmin die
    Schwimm-Pace an (1:53,6 -> 1:53)."""
    if not avg_speed_ms or avg_speed_ms <= 0:
        return None
    sec_per_100m = 100.0 / avg_speed_ms
    m = int(sec_per_100m // 60)
    s = int(sec_per_100m % 60) if truncate else int(round(sec_per_100m % 60))
    if s == 60:
        m += 1
        s = 0
    return f"{m}:{s:02d}"


def main():
    global SRC_DIR, OUT_PATH
    ap = argparse.ArgumentParser(description="Liest .fit-Dateien ein und schreibt workouts.json")
    ap.add_argument("src", nargs="?", default=DEFAULT_SRC_DIR,
                    help=f"Ordner mit .fit-Dateien (Standard: {DEFAULT_SRC_DIR})")
    ap.add_argument("-o", "--out", default=DEFAULT_OUT_PATH,
                    help=f"Ziel-JSON (Standard: {DEFAULT_OUT_PATH})")
    args = ap.parse_args()
    SRC_DIR, OUT_PATH = args.src, args.out

    if not os.path.isdir(SRC_DIR):
        raise SystemExit(f"Quellordner nicht gefunden: {SRC_DIR}")

    files = sorted(glob.glob(os.path.join(SRC_DIR, "*.fit")))
    if not files:
        print(f"Hinweis: keine .fit-Dateien in {SRC_DIR}")
    workouts = []
    skipped = []

    for path in files:
        fname = os.path.basename(path)
        try:
            fields = get_session_fields(path)
        except Exception as e:
            skipped.append({"file": fname, "reason": str(e)})
            continue

        if not fields:
            skipped.append({"file": fname, "reason": "keine session-Nachricht gefunden"})
            continue

        sport_raw = sport_name(fields.get("sport"))
        sub_sport_raw = str(fields.get("sub_sport", "generic"))
        if sub_sport_raw.isdigit():  # unbekannte Unterart -> keine nackte Zahl anzeigen
            sub_sport_raw = "generic"
        sport_de = get_sport_de(sport_raw, sub_sport_raw)
        sub_sport_de = SUBSPORT_MAP.get(sub_sport_raw, sub_sport_raw)

        # Schwimm-Bahnen (nur bei nativen Becken-Aufzeichnungen vorhanden,
        # siehe get_swim_lengths) -> SWOLF/Zugfrequenz + robustere
        # Becken/Freiwasser-Erkennung als das (bei HealthFit unzuverlässige)
        # sub_sport-Feld UND als der Dateiname (spiegelt nur das auf der Uhr
        # gewählte Aktivitätsprofil, nicht wo tatsächlich geschwommen wurde -
        # bei falsch gewähltem Profil "Freiwasserschwimmen" im Becken landen
        # sonst fälschlich als Freiwasser markierte Becken-Einheiten).
        #
        # Reihenfolge nach Verlässlichkeit:
        #   1. Bahnen-Nachrichten vorhanden -> zwingend Becken (SWOLF möglich)
        #   2. Kein Bahnen, aber echter GPS-Track -> zwingend Freiwasser
        #      (Freiwasser trackt immer per GPS, ein Becken nie)
        #   3. Weder Bahnen noch GPS -> Becken (am wahrscheinlichsten: Becken
        #      ohne Bahnenerkennung, z.B. falsches Aktivitätsprofil gewählt).
        #      Dateiname bewusst NICHT mehr als Signal genutzt.
        #
        # GPS wird jetzt für JEDE Einheit ermittelt (nicht mehr nur lazy beim
        # Schwimmen): beim Rad ist es das enum-unabhängige Indoor-Signal - eine
        # Rolle hat nie GPS, eine Straßenausfahrt immer (siehe
        # rideEnvironment() in js/data/workouts.js).
        try:
            has_gps = has_gps_track(path)
        except Exception:
            has_gps = None

        avg_swolf = best_swolf = num_active_lengths = avg_stroke_rate = dominant_stroke = swim_lengths_out = None
        if sport_raw == "swimming":
            try:
                raw_lengths = get_swim_lengths(path)
            except Exception:
                raw_lengths = []
            avg_swolf, best_swolf, num_active_lengths, avg_stroke_rate, dominant_stroke, swim_lengths_out = summarize_swim_lengths(raw_lengths)
            sub_sport_de = "Becken" if num_active_lengths else ("Freiwasser" if has_gps else "Becken")

        # Developer-Felder (z.B. von HealthFit geschrieben, siehe DATA_MODEL.md)
        # - bekannte Felder werden befördert, alles andere landet ungefiltert
        # in dev_raw fürs Zukunfts-proofing.
        is_indoor = bool(fields["SESSION INDOOR"]) if fields.get("SESSION INDOOR") is not None else None
        rpe_estimated = fields.get("WORKOUT RPE ESTIMATED")
        avg_mets = fields.get("AVG METs")
        promoted_dev_keys = {"SESSION INDOOR", "WORKOUT RPE ESTIMATED", "AVG METs", "SESSION UUID"}
        dev_raw = {k: (v if isinstance(v, (int, float, str, bool)) else str(v))
                   for k, v in fields.items() if " " in k and k.isupper() and k not in promoted_dev_keys}

        start_time = fields.get("start_time")
        if isinstance(start_time, datetime):
            if start_time.tzinfo is None:
                start_time = start_time.replace(tzinfo=timezone.utc)
            iso_date = start_time.isoformat()
        else:
            iso_date = None

        duration_s = fields.get("total_timer_time") or fields.get("total_elapsed_time")
        distance_m = fields.get("total_distance")
        avg_speed = fields.get("enhanced_avg_speed") or fields.get("avg_speed")
        max_speed = fields.get("enhanced_max_speed") or fields.get("max_speed")
        # Garmin schreibt die Session-Geschwindigkeit NICHT in jede Datei (an 64
        # echten Radeinheiten geprueft: bei 61 fehlt sie, obwohl Distanz und Zeit
        # da sind). Distanz/Zeit IST die Durchschnittsgeschwindigkeit - kein
        # Schaetzwert, sondern dieselbe Groesse anders berechnet. Muss exakt zur
        # JS-Portierung passen (buildWorkoutFromParsed in js/data/fit-parser.js).
        if not avg_speed and distance_m and duration_s:
            avg_speed = distance_m / duration_s

        # Beckenschwimmen: Garmin rechnet Pace und Geschwindigkeit nur mit der
        # Zeit IN BEWEGUNG (Summe der aktiven Bahnen) - die Uhr laeuft in den
        # Pausen am Beckenrand weiter. Mit der Gesamtzeit kaeme z. B. 2:58
        # statt 1:53 /100 m heraus. Muss zu swimMovingPace() (js/data/workouts.js) passen.
        moving_s = None
        if sport_raw == "swimming" and swim_lengths_out:
            moving_s = sum(l["duration_s"] for l in swim_lengths_out if l.get("duration_s")) or None
            if moving_s and distance_m:
                avg_speed = distance_m / moving_s

        pace_str = None
        speed_kmh = None
        if avg_speed:
            if sport_raw == "running":
                pace_str = fmt_pace_per_km(avg_speed)
            elif sport_raw == "swimming":
                pace_str = fmt_pace_per_100m(avg_speed, truncate=bool(moving_s))
            elif sport_raw == "cycling":
                speed_kmh = round(avg_speed * 3.6, 1)

        # Kadenz: dasselbe Rohfeld wie beim Rad (pro Bein bei Laufen), siehe
        # combine_cadence() für den Stream. Auf Session-Ebene liefert FIT
        # keinen separaten Nachkommaanteil, daher nur *2 bei Laufen.
        raw_avg_cadence = fields.get("avg_running_cadence") or fields.get("avg_cadence")
        raw_max_cadence = fields.get("max_running_cadence") or fields.get("max_cadence")
        avg_cadence = raw_avg_cadence * 2 if (raw_avg_cadence is not None and sport_raw == "running") else raw_avg_cadence
        max_cadence = raw_max_cadence * 2 if (raw_max_cadence is not None and sport_raw == "running") else raw_max_cadence
        # "Total Strides" (Laufen): total_cycles ist die Zahl voller
        # Schrittzyklen; Garmin Connect zeigt diesen Rohwert bereits als
        # "Gesamtschritte" (kein *2 nötig, das ist Konvention bei Garmin selbst).
        total_steps = fields.get("total_strides")
        if total_steps is None and sport_raw == "running":
            total_steps = fields.get("total_cycles")

        workout = {
            "file": fname,
            "date": iso_date,
            "sport": sport_de,
            "sport_raw": sport_raw,
            "sub_sport": sub_sport_de,
            "duration_min": round(duration_s / 60, 1) if duration_s else None,
            "moving_time_min": round(moving_s / 60, 1) if moving_s else None,
            "duration_s": round(duration_s, 1) if duration_s else None,
            "distance_km": round(distance_m / 1000, 2) if distance_m else None,
            "avg_hr": fields.get("avg_heart_rate"),
            "max_hr": fields.get("max_heart_rate"),
            "min_hr": fields.get("min_heart_rate"),
            "pace_min_per_km": pace_str if sport_raw == "running" else None,
            "pace_min_per_100m": pace_str if sport_raw == "swimming" else None,
            "speed_kmh": speed_kmh,
            "max_speed_kmh": round(max_speed * 3.6, 1) if max_speed and sport_raw == "cycling" else None,
            "elevation_gain_m": fields.get("total_ascent"),
            "elevation_loss_m": fields.get("total_descent"),
            "calories": fields.get("total_calories"),
            "avg_power_w": fields.get("avg_power"),
            "max_power_w": fields.get("max_power"),
            "normalized_power_w": fields.get("normalized_power"),
            "training_load": round(fields.get("training_load_peak"), 1) if fields.get("training_load_peak") else None,
            "avg_cadence": avg_cadence,
            "max_cadence": max_cadence,
            "total_steps": total_steps if sport_raw == "running" else None,
            "avg_grade_pct": fields.get("avg_grade"),
            "avg_vertical_oscillation_mm": fields.get("avg_vertical_oscillation"),
            "avg_stance_time_ms": fields.get("avg_stance_time"),
            "avg_stance_time_pct": fields.get("avg_stance_time_percent"),
            "avg_vertical_ratio_pct": fields.get("avg_vertical_ratio"),
            "avg_step_length_mm": fields.get("avg_step_length"),
            "avg_swolf": avg_swolf,
            "best_swolf": best_swolf,
            "num_active_lengths": num_active_lengths,
            "avg_stroke_rate": avg_stroke_rate,
            "dominant_stroke": dominant_stroke,
            "lengths": swim_lengths_out,
            "is_indoor": is_indoor,
            "has_gps": has_gps,
            "rpe_estimated": rpe_estimated,
            "avg_mets": avg_mets,
            # Garmin "Trainingseffekt" (0-5) und Atemfrequenz - stehen in
            # jeder neueren Garmin-Aufzeichnung, auch ohne Strecke (Mobility).
            "aerobic_te": fields.get("total_training_effect"),
            "anaerobic_te": fields.get("total_anaerobic_training_effect"),
            "avg_respiration_rate": fields.get("enhanced_avg_respiration_rate") or fields.get("avg_respiration_rate"),
            "dev_raw": dev_raw or None,
            # Von der Uhr nach dem Training abgefragt (Forerunner & Co.)
            "rpe": uhr_rpe(fields.get("workout_rpe")),
            "feel": uhr_feel(fields.get("workout_feel")),
            "avg_temp_c": fields.get("avg_temperature"),
            "max_temp_c": fields.get("max_temperature"),
            "parser_version": PARSER_VERSION,
        }

        try:
            start_dt = fields.get("start_time")
            if isinstance(start_dt, datetime) and start_dt.tzinfo is None:
                start_dt = start_dt.replace(tzinfo=timezone.utc)
            workout["stream"] = get_record_stream(path, start_dt, sport_raw)
        except Exception:
            workout["stream"] = None
        try:
            workout["laps"] = get_laps(path, start_dt, sport_raw)
        except Exception:
            workout["laps"] = None
        if sport_raw == "swimming" and swim_lengths_out:
            try:
                enrich_swim_lengths(swim_lengths_out, raw_lengths, start_dt, get_hr_points(path))
            except Exception:
                pass
        try:
            workout["hr_zones"] = get_hr_zones(path)
        except Exception:
            workout["hr_zones"] = None

        workouts.append(workout)

    workouts.sort(key=lambda w: w["date"] or "")

    # --- Multisport-Erkennung -------------------------------------------------
    # Garmin/HealthFit exportiert bei Triathlon/Multisport-Aktivitäten zusätzlich
    # zu den einzelnen Disziplinen eine "generic"-Session, die den GESAMTEN
    # Zeitraum (Schwimmen+Wechsel+Rad+Wechsel+Laufen) umfasst. Diese würde bei
    # Wochenumfang/Load doppelt zählen, wenn wir sie einfach mitsummieren.
    # -> Wir erkennen sie daran, dass ihr Zeitfenster alle anderen Sessions des
    #    gleichen Tages vollständig einschließt, und markieren sie als
    #    is_summary=True (wird in Diagrammen/Summen ausgeschlossen, taucht aber
    #    in der Tabelle als "Triathlon (Gesamt)" auf).
    # Kurze "generic"-Sessions (<15 min) am selben Tag wie andere Disziplinen
    # sind vermutlich Wechselzeiten (T1/T2) und werden entsprechend benannt.
    def parse_iso(s):
        return datetime.fromisoformat(s) if s else None

    for w in workouts:
        w["_start"] = parse_iso(w["date"])
        w["_end"] = (w["_start"] + __import__("datetime").timedelta(seconds=w["duration_s"])) if (w["_start"] and w["duration_s"]) else None
        w["is_summary"] = False

    by_day = {}
    for w in workouts:
        if not w["_start"]:
            continue
        by_day.setdefault(w["_start"].date(), []).append(w)

    for day, group in by_day.items():
        if len(group) < 2:
            continue
        for w in group:
            if w["sport_raw"] != "generic" or not w["_start"] or not w["_end"]:
                continue
            others = [o for o in group if o is not w]
            if not others:
                continue
            tolerance = __import__("datetime").timedelta(seconds=180)
            encloses_all = all(
                o["_start"] and o["_end"]
                and w["_start"] <= o["_start"] + tolerance
                and w["_end"] + tolerance >= o["_end"]
                for o in others
            )
            if encloses_all and w["duration_min"] and w["duration_min"] > 15:
                w["is_summary"] = True
                w["sport"] = "Triathlon (Gesamt)"
            elif w["duration_min"] and w["duration_min"] <= 15 and any(o["sport_raw"] in ("swimming", "cycling", "running") for o in others):
                w["sport"] = "Wechsel (T1/T2)"

    for w in workouts:
        del w["_start"]
        del w["_end"]

    data = {
        "generated_at": None,  # wird beim Speichern gesetzt (Python-Zeit, nicht Workflow)
        "source_folder": SRC_DIR,
        "count": len(workouts),
        "skipped": skipped,
        "workouts": workouts,
    }

    from datetime import datetime as dt
    data["generated_at"] = dt.now(timezone.utc).isoformat()

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    print(f"{len(workouts)} Workouts verarbeitet, {len(skipped)} übersprungen.")
    print(f"Gespeichert unter {OUT_PATH}")


if __name__ == "__main__":
    main()
