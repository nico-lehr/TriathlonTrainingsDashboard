// Workout-Rohdaten: Laden, Speichern, Ableiten (ALL/DATA), Filterzustand.
// Die Daten kommen vom Server (loadPersistedWorkouts, js/data/api-client.js).

const STORAGE_KEY = "triathlon_dashboard_data_v1";

// Wie weit "Aktualisieren" beim Ordner-Scan zurückschaut. War kurzzeitig auf
// 2 Jahre (730) reduziert, weil 10 Jahre bei Nicos 1000+ .fit-Dateien das
// localStorage-Limit gesprengt haben. Die Workouts liegen inzwischen in der
// Datenbank auf dem Server - deshalb wieder 10 Jahre.
const SCAN_WINDOW_DAYS = 3650;


// Leerer Startbestand, bis loadPersistedWorkouts() die Daten vom Server hat.
// EMBEDDED_DATA (data/workouts-data.js) gibt es nur noch für build-demo.py -
// der Server liefert data/ bewusst nicht aus.
const EMPTY_EMBEDDED_DATA = { generated_at: null, source_folder: null, count: 0, skipped: [], workouts: [] };
let RAW = (typeof EMBEDDED_DATA !== "undefined") ? EMBEDDED_DATA : EMPTY_EMBEDDED_DATA;

// Lädt alle Workouts des angemeldeten Benutzers vom Server
// (GET /api/v1/workouts/full, js/data/api-client.js) - dort landen der
// Browser-Import (data-import.js), der Garmin-Sync und der Einmal-Import aus
// workouts.json. app.js wartet darauf VOR dem ersten renderAll(). Früher kam
// der Stand aus data/workouts-data.js + IndexedDB, das galt aber nur für
// einen Browser und eine Person.
async function loadPersistedWorkouts() {
  const workouts = (await apiCall("workouts/full", "GET", null, { timeoutMs: 120000 })).data || [];
  // Dubletten zusammenfuehren, BEVOR die Multisport-/Wechsel-Erkennung
  // laeuft - die gruppiert nach Tag und wuerde sich von doppelten
  // Einheiten in die Irre fuehren lassen.
  workouts.forEach(fixNumericSport);
  const allWorkouts = dedupeWorkouts(workouts);
  postProcessWorkouts(allWorkouts);
  allWorkouts.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  RAW = { ...EMPTY_EMBEDDED_DATA, source_folder: "Server", workouts: allWorkouts, count: allWorkouts.length };
  recomputeDerived();
}

// Speichert neu eingelesene Workouts (Browser-Import, js/components/
// data-import.js) auf dem Server: POST /api/v1/workouts mit dem kompletten
// Parser-Ergebnis in fit_data. Doppelte (gleicher Tag + Startzeit + Sportart)
// erkennt der Server und ignoriert sie. Wirft beim ersten Fehler.
async function saveImportedWorkouts(workouts) {
  let duplicates = 0;
  for (const w of workouts) {
    const start = w.date ? new Date(w.date) : null;
    if (!start || isNaN(start)) continue;
    const res = await apiCall("workouts", "POST", {
      date: localDateStr(start),
      sport: w.sport,
      sub_sport: w.sub_sport || null,
      duration_min: w.duration_min || 0,
      distance_km: w.distance_km ?? null,
      avg_hr: w.avg_hr ?? null,
      max_hr: w.max_hr ?? null,
      calories: w.calories ?? null,
      source: "browser-import",
      fit_data: w,
    });
    if (res.meta && res.meta.duplicate) duplicates++;
  }
  return { duplicates };
}

// Ältere Garmin-Abrufe haben Sportarten, die das Leseprogramm noch nicht
// kannte, als nackte Zahl gespeichert (z.B. "86" = Garmins "Mobility"). Hier
// beim Laden reparieren - ohne die gespeicherten Daten anzufassen.
const NUMERIC_SPORT_FIX = { 86: ["Mobility", "mobility"], 85: ["Apnoe", "pool_apnea"], 87: ["Geocaching", "geocaching"] };
function fixNumericSport(w) {
  if (!w) return w;
  const num = /^\d+$/.test(String(w.sport ?? "")) ? Number(w.sport) : /^\d+$/.test(String(w.sport_raw ?? "")) ? Number(w.sport_raw) : null;
  if (num == null) return w;
  const [de, raw] = NUMERIC_SPORT_FIX[num] || ["Sonstiges", "generic"];
  w.sport = de;
  w.sport_raw = raw;
  if (/^\d+$/.test(String(w.sub_sport ?? ""))) w.sub_sport = null;
  return w;
}

/* ======================================================================
   Hell/Dunkel-Schalter: übersteuert die automatische Betriebssystem-
   Einstellung, sobald der Nutzer aktiv umschaltet; Wahl wird gemerkt.
   ====================================================================== */

let ALL = [], DATA = [];

let justAddedFiles = new Set(); // Dateinamen, die beim letzten "Aktualisieren" neu hinzugekommen sind (für die Hervorhebung in der Tabelle)

let calMonth = new Date(); calMonth.setDate(1); calMonth.setHours(0, 0, 0, 0); // aktuell angezeigter Monat im Kalender-Tab

let calSportFilter = "all"; // Sportart-Filter im Kalender-Tab ("all" oder z.B. "Rad")

const MONTH_NAMES_DE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

// _rideEnv wird hier EINMAL pro Laden materialisiert (gleiche Konvention wie
// _date) - das macht Indoor/Outdoor ohne Schema-Migration und ohne Re-Import
// verfügbar: Altdaten werden aus den bereits gespeicherten Feldern abgeleitet
// (sub_sport/is_indoor), fehlt alles, bleibt der Wert null.
function recomputeDerived() {
  // Dubletten hier zentral entfernen und in RAW zurueckschreiben, damit auch
  // ein anschliessendes Speichern (IndexedDB) einen sauberen Stand sichert -
  // sonst wuerden sich Doppelungen ueber die Zeit aufsummieren.
  const clean = dedupeWorkouts(RAW.workouts);
  if (clean.length !== RAW.workouts.length) {
    clean.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    RAW = { ...RAW, workouts: clean, count: clean.length };
  }
  ALL = RAW.workouts.map(w => swimMovingPace({ ...w, _date: w.date ? new Date(w.date) : null, _rideEnv: rideEnvironment(w) }));
  DATA = ALL.filter(w => !w.is_summary);
}
// Beckenschwimmen: Garmin rechnet die Pace nur mit der Zeit IN BEWEGUNG
// (Summe der aktiven Bahnen) - in den Pausen am Beckenrand laeuft die Uhr
// weiter. Aeltere Eintraege (vor 2.4.27 eingelesen) haben die Pace aus der
// Gesamtzeit (z. B. 2:58 statt 1:53 /100 m); hier wird sie aus den
// gespeicherten Bahnen neu berechnet. Gleiche Regel wie parse_fit.py.
function swimMovingPace(w) {
  if (w.sport_raw !== "swimming" || !Array.isArray(w.lengths) || !w.lengths.length || !w.distance_km) return w;
  const movingS = w.lengths.reduce((a, l) => a + (Number(l && l.duration_s) || 0), 0);
  if (!(movingS > 0)) return w;
  const sec = movingS / (w.distance_km * 10); // Sekunden je 100 m
  w.pace_min_per_100m = `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
  w.moving_time_min = Math.round(movingS / 60 * 10) / 10;
  return w;
}

// Erstaufruf steht bewusst WEITER UNTEN, nach den const-Definitionen
// (SPORT_COLOR, RIDE_ENV_*), die rideEnvironment() braucht - sonst liefe er in
// die temporal dead zone der Konstanten.


const SPORT_COLOR = { "Schwimmen": "var(--c-schwimmen)", "Rad": "var(--c-rad)", "Laufen": "var(--c-laufen)" };

// Akzeptiert auch die zusammengesetzten Labels aus comparisonGroupLabel()
// ("Rad (Indoor)", "Schwimmen (Becken)") - die behalten die Farbe ihrer
// Sportart, unterschieden wird dort über Strichart/Text, nicht über die Farbe.
function sportColor(sport) { return SPORT_COLOR[sport] || SPORT_COLOR[String(sport).replace(/\s*\(.*\)$/, "")] || "var(--c-sonstiges)"; }

function sportGroup(sport) { return SPORT_COLOR[sport] ? sport : "Sonstiges"; }


/* ======================================================================
   INDOOR/OUTDOOR BEIM RAD ("Umgebung")

   Indoor-/virtuelles Radtraining (Rollentrainer + Plattform wie MyWhoosh,
   Zwift, Rouvy) bleibt bewusst eine UNTERkategorie von sport="Rad":
   w.sport === "Rad" trifft solche Einheiten weiter, alle Rad-Summen und
   -Farben bleiben unverändert. Eine eigene Sportart wäre die schlechtere
   Lösung - dann würde Indoor aus den Rad-Gesamtwerten herausfallen.

   Der Grund für die Trennung ist ein anderer: Distanz und km/h werden
   indoor von der Plattform SIMULIERT (Kurs, Windschatten, Avatar-Gewicht)
   und sind mit echten Straßenwerten nicht vergleichbar. Jede
   Referenzgruppe muss deshalb innerhalb einer Umgebung bleiben, und die
   Auswertung stützt sich indoor auf Leistung (Watt/NP/W-pro-kg/%FTP),
   Herzfrequenz, Dauer und Trainingsbelastung statt auf Kilometer.
   ====================================================================== */

// Signale nach Verlässlichkeit geordnet (siehe rideEnvironment). Bewusst
// deutsche UND englische Rohwerte, weil backend/garmin_sync.py den
// activitySubType von Garmin Connect als englisches Token durchreicht.
const RIDE_ENV_INDOOR_LABELS = new Set(["Indoor", "Virtuell", "Rolle", "indoor_cycling", "virtual_activity", "virtual_ride", "spin"]);
const RIDE_ENV_OUTDOOR_LABELS = new Set(["Straße", "road", "gravel_cycling", "mountain", "cyclocross", "commuting"]);

const RIDE_ENV_LABEL_DE = { indoor: "Indoor", outdoor: "Outdoor" };

// "indoor" | "outdoor" | null (=ehrlich unbekannt, wird NIE geraten).
// Nur Radeinheiten haben diese Dimension.
function rideEnvironment(w) {
  if (!w || sportGroup(w.sport) !== "Rad") return null;
  if (w.sub_sport && RIDE_ENV_INDOOR_LABELS.has(w.sub_sport)) return "indoor";
  if (w.is_indoor === true) return "indoor";                      // Developer-Feld "SESSION INDOOR" (HealthFit)
  if (w.sub_sport && RIDE_ENV_OUTDOOR_LABELS.has(w.sub_sport)) return "outdoor";
  if (w.is_indoor === false) return "outdoor";
  if (w.has_gps === true) return "outdoor";                       // GPS-Track -> zwingend draußen
  if (w.has_gps === false) return "indoor";                       // Rad ohne GPS -> Rolle
  return null;                                                    // Altbestand ohne diese Felder
}

// Schlüssel/Label ALLER Referenzgruppen - eine Definition statt der früher
// an mehreren Stellen duplizierten sportGroup()-Bedingung.
function comparisonGroupLabel(w) {
  const grp = sportGroup(w.sport);
  if (grp === "Rad") {
    const env = w._rideEnv !== undefined ? w._rideEnv : rideEnvironment(w);
    return env ? `Rad (${RIDE_ENV_LABEL_DE[env]})` : "Rad";
  }
  if (grp === "Schwimmen" && w.sub_sport) return `Schwimmen (${w.sub_sport})`;
  return grp;
}

// Darf `cand` in die Referenzgruppe von `ref`?
//
// Bewusste Asymmetrie: beim Rad STRIKT, beim Schwimmen weiter tolerant. Bei
// Becken/Freiwasser ist die Pace nur verzerrt, bei Indoor-Kilometern ist sie
// erfunden - dort gilt "lieber keine Vergleichsgruppe als eine falsche".
// Ist die eigene Umgebung unbekannt (Altdaten), wird nicht gefiltert, damit
// bestehende Auswertungen nicht ersatzlos wegfallen.
function runEnvironment(w) {
  const sub = [w.sub_sport, w.title, w.name, w.file].filter(Boolean).join(" ");
  if (/laufband|treadmill/i.test(sub)) return "Laufband";
  if (/indoor|virtuell|virtual/i.test(sub)) return "Indoor";
  if (/trail/i.test(sub)) return "Trail";
  return w.has_gps === true ? "Outdoor" : "unbekannt";
}

function sameComparisonGroup(ref, cand) {
  const grp = sportGroup(ref.sport);
  if (sportGroup(cand.sport) !== grp) return false;
  if (grp === "Laufen") return runEnvironment(ref) === runEnvironment(cand);
  if (grp === "Rad") {
    const a = ref._rideEnv !== undefined ? ref._rideEnv : rideEnvironment(ref);
    if (a == null) return true;
    const b = cand._rideEnv !== undefined ? cand._rideEnv : rideEnvironment(cand);
    return a === b;
  }
  if (grp === "Schwimmen" && ref.sub_sport) return !cand.sub_sport || cand.sub_sport === ref.sub_sport;
  return true;
}

function isIndoorRide(w) { return (w._rideEnv !== undefined ? w._rideEnv : rideEnvironment(w)) === "indoor"; }

// Findet eine GEPLANTE Einheit (js/data/planned-workouts.js) draußen statt?
// Entscheidet, wo der Kalender das Wetter zeigt. Geplante Einheiten haben nur
// Sportart und Titel (keine sub_sport/GPS-Signale wie oben), deshalb eine
// einfache, feste Regel nur über den Titel:
//  - Rad und Laufen: draußen, außer der Titel nennt ein Indoor-Stichwort
//    (dieselben wie bei echten Radeinheiten + Laufband/Ergometer/Halle/Plattformen).
//    Ein Stichwort zählt nur am Wortanfang ("Rollentraining" ja, "Kontrolle" nein).
//  - Schwimmen: nur mit "Freiwasser"/"Open Water" am Wortanfang ("Freiwasser-
//    schwimmen" ja) oder dem ganzen Wort "See"/"Meer" ("Seepferdchen" nein), sonst Becken.
//  - Kraft, Mobility und alles andere: drinnen.
const PLANNED_INDOOR_WORDS = ["Laufband", "Treadmill", "Ergometer", "Radergometer", "Smart-?Trainer", "Halle", "Zwift", "MyWhoosh", "Rouvy"]; // Regex-Teile
const PLANNED_INDOOR_RE = new RegExp(`\\b(${[...RIDE_ENV_INDOOR_LABELS, ...PLANNED_INDOOR_WORDS].join("|")})`, "i");
const PLANNED_OPEN_WATER_RE = /\b(freiwasser|open ?water)|\b(see|meer)\b/i;

function isOutdoorPlannedWorkout(p) {
  const title = (p && p.title) || "";
  if (p && (p.sport === "Rad" || p.sport === "Laufen")) return !PLANNED_INDOOR_RE.test(title);
  if (p && p.sport === "Schwimmen") return PLANNED_OPEN_WATER_RE.test(title);
  return false;
}


/* ======================================================================
   DUBLETTEN ZUSAMMENFUEHREN

   Der Dublettenschutz haengt ueblicherweise am Dateinamen (w.file). Das
   reicht nicht, sobald dasselbe Training aus zwei Quellen kommt - die
   Dateinamen unterscheiden sich dann:
     MyWhoosh-Export : "MyNewActivity-6.1.0_2026-09-09_205100.fit"
     Garmin-Sync     : "2026-09-09-06-07-16.fit"

   An echten Daten beobachtete Faelle:
     1. Dieselbe Einheit mehrfach aus derselben Quelle exportiert
        (MyWhoosh legt bei jedem Export eine neue Datei an).
     2. Dieselbe Fahrt von ZWEI Geraeten aufgezeichnet (Uhr + Rollen-App).
        Dann weichen die Startzeiten um bis zu ein paar Minuten ab, das
        ENDE stimmt aber ueberein - deshalb wird beides geprueft.

   Bewusst KEIN Zusammenfuehren allein ueber die Startzeit: zwei echte,
   kurz aufeinanderfolgende Einheiten wuerden sonst faelschlich zu einer.
   ====================================================================== */

const DUPLICATE_TOLERANCE_S = 180; // Start und Ende duerfen je bis zu 3 Min. abweichen

function workoutStartEndMs(w) {
  const start = w.date ? new Date(w.date).getTime() : NaN;
  if (isNaN(start)) return null;
  const durS = w.duration_s != null ? w.duration_s : (w.duration_min != null ? w.duration_min * 60 : null);
  return { start, end: durS != null ? start + durS * 1000 : start };
}

// Wie "reichhaltig" ist ein Datensatz? Bei Dubletten gewinnt der vollstaendigere -
// in der Praxis die Original-.fit aus dem Garmin-Sync, weil sie Sekundenkurven,
// Leistung und Bahnen enthaelt, waehrend aeltere Importe oft nur Eckdaten haben.
function workoutRichness(w) {
  let score = 0;
  if (w.stream && w.stream.t) score += 1000 + w.stream.t.length;
  if (w.lengths && w.lengths.length) score += 500;
  Object.keys(w).forEach(k => { if (w[k] != null && !k.startsWith("_")) score++; });
  return score;
}

// Fasst Einheiten zusammen, die dasselbe Training beschreiben. Der reichhaltigste
// Datensatz gewinnt; fehlende Einzelwerte werden aus den schwaecheren Dubletten
// ergaenzt, damit nichts verloren geht (z.B. eine Notiz/Bewertung am alten Eintrag).
function dedupeWorkouts(workouts) {
  const withTime = [], withoutTime = [];
  workouts.forEach(w => (workoutStartEndMs(w) ? withTime : withoutTime).push(w));
  withTime.sort((a, b) => workoutStartEndMs(a).start - workoutStartEndMs(b).start);

  const groups = [];
  withTime.forEach(w => {
    const t = workoutStartEndMs(w);
    const hit = groups.find(g =>
      g.sport === w.sport_raw &&
      Math.abs(g.start - t.start) <= DUPLICATE_TOLERANCE_S * 1000 &&
      Math.abs(g.end - t.end) <= DUPLICATE_TOLERANCE_S * 1000);
    if (hit) hit.items.push(w);
    else groups.push({ sport: w.sport_raw, start: t.start, end: t.end, items: [w] });
  });

  const merged = groups.map(g => {
    if (g.items.length === 1) return g.items[0];
    const sorted = [...g.items].sort((a, b) => workoutRichness(b) - workoutRichness(a));
    const best = { ...sorted[0] };
    sorted.slice(1).forEach(other => {
      Object.keys(other).forEach(k => {
        if (best[k] == null && other[k] != null) best[k] = other[k];
      });
    });
    // Nachvollziehbar machen, dass hier zusammengefasst wurde.
    best._mergedFrom = sorted.slice(1).map(o => o.file);
    return best;
  });

  return merged.concat(withoutTime);
}

// Kennzeichnung in Tabelle/Kalender/Detailansicht. BEWUSST nur für Indoor:
// Outdoor ist der Normalfall, ein Label an jeder Straßenausfahrt wäre Rauschen.
function rideEnvBadgeHtml(w) {
  if (!isIndoorRide(w)) return "";
  const txt = w.sub_sport === "Virtuell" ? "Virtuell" : "Indoor";
  return `<span class="env-badge" title="Indoor-/virtuelle Radeinheit (Rolle bzw. Plattform) — Distanz und Geschwindigkeit sind simuliert und werden nur mit anderen Indoor-Einheiten verglichen">${txt}</span>`;
}

recomputeDerived(); // erst hier: alle von rideEnvironment() genutzten Konstanten sind jetzt initialisiert


// customFrom/customTo (Date | null) überschreiben rangeDays, wenn gesetzt -
// so kann der Zeitraum entweder über die festen Chips (7/30/90/1 Jahr/Alle)
// ODER frei per Von/Bis-Datum gewählt werden (siehe initFilterBar).
const filterState = { rangeDays: 30, sports: new Set(["Schwimmen", "Rad", "Laufen", "Sonstiges"]), customFrom: null, customTo: null };


function getFilteredData() {
  let cutoff = null, upper = null;
  if (filterState.customFrom || filterState.customTo) {
    cutoff = filterState.customFrom || null;
    upper = filterState.customTo || null;
  } else if (filterState.rangeDays != null) {
    cutoff = new Date(Date.now() - filterState.rangeDays * 86400000);
  }
  return DATA.filter(w => {
    if (!w._date) return false;
    if (cutoff && w._date < cutoff) return false;
    if (upper && w._date > upper) return false;
    return filterState.sports.has(sportGroup(w.sport));
  });
}

// Montag der Woche, in der `d` liegt (00:00 Uhr) - gemeinsame Basis für den
// Wochenumfang-Chart und den Kalender, damit beide dieselben Wochengrenzen nutzen.
