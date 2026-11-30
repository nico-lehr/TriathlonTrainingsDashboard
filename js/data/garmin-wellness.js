// Gesundheitsdaten aus Garmin Connect (Schlaf, HRV, Ruhepuls, Body Battery,
// Gewicht, VO2max, Trainingszustand).
//
// Die Daten schreibt tools/garmin_sync.py je Benutzer in die Datenbank;
// loadWellness() holt sie fuer den angemeldeten Benutzer
// (GET /api/v1/wellness/daily, gleiche Form wie frueher data/wellness-data.js).
// Noch nie synchronisiert: leerer Bestand, die Erholungs-Karte blendet sich aus.

const EMPTY_WELLNESS = { generated_at: null, sync: null, daily: {} };

let WELLNESS = EMPTY_WELLNESS;

async function loadWellness() {
  WELLNESS = (await apiCall("wellness/daily")).data || EMPTY_WELLNESS;
}

function wellnessDaily() { return WELLNESS.daily || {}; }

function hasWellnessData() {
  return Object.keys(wellnessDaily()).length > 0;
}

// Datum -> "YYYY-MM-DD" (lokale Zeit, nicht UTC: ein Training um 23 Uhr
// gehoert zum heutigen Tag, nicht zum morgigen).
function wellnessDateKey(d) {
  const dt = (d instanceof Date) ? d : new Date(d);
  if (isNaN(dt)) return null;
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

function wellnessForDate(d) {
  const key = wellnessDateKey(d);
  return key ? (wellnessDaily()[key] || null) : null;
}

// Letzter Tag, an dem `field` tatsaechlich einen Wert hat. Garmin traegt
// Werte teils verspaetet nach und nicht jeder Tag hat jeden Wert (Uhr nicht
// getragen) - deshalb wird rueckwaerts gesucht statt stur "gestern" zu nehmen.
function latestWellness(field, maxDaysBack = 14) {
  const daily = wellnessDaily();
  const keys = Object.keys(daily).sort().reverse();
  const cutoff = new Date(Date.now() - maxDaysBack * 86400000);
  for (const key of keys) {
    if (new Date(key) < cutoff) break;
    const v = daily[key] ? daily[key][field] : null;
    if (v != null) return { date: key, value: v };
  }
  return null;
}

// Heutige Live-Werte der Uhr (tools/garmin_sync.py): aktuelle
// Trainingsbereitschaft und aktueller Body-Battery-Stand - beide rechnet
// Garmin über den Tag neu. -> { ready, battery, readyMorning, at: "HH:MM" | null }
// oder null, wenn es für heute noch keinen der beiden Werte gibt.
function wellnessLiveToday(today) {
  const key = today || wellnessDateKey(new Date());
  const d = wellnessDaily()[key] || {};
  const ready = d.readiness_now ?? d.readiness_score ?? null;
  const battery = d.body_battery_now ?? null;
  if (ready == null && battery == null) return null;
  const times = [ready != null ? d.readiness_at : null, battery != null ? d.body_battery_at : null]
    .filter(t => typeof t === "string" && t.startsWith(key)).sort();
  return { ready, battery, readyMorning: d.readiness_score ?? null, at: times.length ? times[times.length - 1].slice(11, 16) : null };
}

// Verlauf eines Feldes: [{date: Date, value}] aufsteigend. Tage ohne Wert
// werden ausgelassen (nie als 0 gezaehlt) - dieselbe Regel wie bei
// averageComparisonStat() in js/analytics/workout-comparison.js.
function wellnessSeries(field, days = 30) {
  const daily = wellnessDaily();
  const cutoff = new Date(Date.now() - days * 86400000);
  return Object.keys(daily).sort()
    .map(key => ({ date: new Date(key), value: daily[key][field] }))
    .filter(p => p.value != null && !isNaN(p.date) && p.date >= cutoff);
}

// Mittelwert eines Feldes ueber n Tage - die Basislinie, gegen die ein
// Einzelwert erst interpretierbar wird. Ein HRV-Wert von 62 ms sagt fuer sich
// genommen nichts; erst "12% unter dem eigenen 30-Tage-Mittel" ist eine Aussage.
function wellnessBaseline(field, days = 30) {
  const vals = wellnessSeries(field, days).map(p => p.value);
  if (vals.length < 3) return null; // zu duenne Basis waere irrefuehrend
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

// Abweichung des letzten Wertes von der eigenen Basislinie, in Prozent.
function wellnessDeviation(field, days = 30) {
  const latest = latestWellness(field);
  const base = wellnessBaseline(field, days);
  if (!latest || base == null || !base) return null;
  return { ...latest, baseline: base, deltaPct: ((latest.value - base) / base) * 100 };
}

// Alle Garmin-Messwerte, die in die Planprüfung (planWellnessSigns,
// js/analytics/plan-rules.js) einfließen.
function planWellnessInput() {
  return {
    hrv_ms: wellnessDeviation("hrv_ms"),
    resting_hr: wellnessDeviation("resting_hr"),
    resp_sleep: wellnessDeviation("resp_sleep"),
    skin_temp_dev_c: latestWellness("skin_temp_dev_c", 2),
    readiness_score: latestWellness("readiness_score", 2),
  };
}

// Zeitpunkt/Ergebnis des letzten Syncs - fuer die Statusanzeige im Update-Menue.
function lastGarminSync() { return WELLNESS.sync || null; }

// Uebernimmt die Garmin-Waagedaten in das vorhandene Gewichts-Log
// (js/data/weight-log.js). Bewusst NUR fuer Tage, an denen dort noch kein
// Eintrag steht: ein von Hand eingetragener Wert soll nie ueberschrieben
// werden. logWeight() haelt die Regel "max. ein Eintrag pro Tag" bereits ein
// und fuehrt athleteProfile.weightKg automatisch nach.
function syncGarminWeightIntoLog() {
  if (typeof logWeight !== "function" || typeof weightLog === "undefined") return 0;
  const daily = wellnessDaily();
  const known = new Set(weightLog.map(e => e.date));
  let added = 0;
  Object.keys(daily).sort().forEach(key => {
    const kg = daily[key].weight_kg;
    if (kg != null && !known.has(key)) { logWeight(kg, key); added++; }
  });
  return added;
}
