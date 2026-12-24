// Trainingszonen aus dem Athletenprofil (maxHr/restingHr, Schwellenpace Lauf,
// CSS Schwimmen, FTP Rad) - rein deterministische Berechnung (AI_RULES:
// "Analytics feed AI, AI doesn't calculate"). Wird dem KI-Trainingsplan als
// fertige Referenzwerte mitgegeben, damit Empfehlungen konkrete HF-/Pace-/
// Watt-Bereiche nennen können, ohne dass die KI selbst etwas erfinden oder
// rechnen muss (siehe CHANGE_REQUESTS.md: "präzisere Trainingsvorschläge").
//
// 5-Zonen-Modell (gängige, einfache Coaching-Praxis - kein Ersatz für eine
// echte Leistungsdiagnostik, aber deutlich konkreter als nur "leicht/mittel/
// hart"): Z1 Recovery, Z2 Grundlage/aerob, Z3 Tempo, Z4 Schwelle, Z5 VO2max.

const ZONE_LABELS = ["Z1 Recovery", "Z2 Grundlage", "Z3 Tempo", "Z4 Schwelle", "Z5 VO2max"];

// Herzfrequenz-Zonen: EINE Quelle für die ganze App (Detailansicht,
// Diagramme, KI-Kontext) - dieselben Zonen wie auf der Garmin-Uhr, damit
// "Zone 2" in der App dasselbe heißt wie auf der Uhr (Workouts für die Uhr
// geben Pulsziele als Zonennummer mit).
//   1. Zonen, die die Uhr in der Trainingsdatei mitschreibt (w.hr_zones aus
//      parse_fit.py, FIT "time_in_zone") - für die Einheit selbst, sonst die
//      neueste Einheit derselben Sportart (Garmin kann je Sportart eigene
//      Zonen haben). Bei der Auswertung zählen nur gleichartige, bereits
//      absolvierte Einheiten. Für allgemeine Übersichten gilt die neueste Tabelle.
//   2. Ohne Garmin-Zonen: Garmins Standard, % der maximalen Herzfrequenz
//      (Zone 1 ab 50 %, Zone 2 ab 60 %, Zone 3 ab 70 %, Zone 4 ab 80 %,
//      Zone 5 ab 90 %).
// Ergebnis: { lows: [Untergrenze Zone 1 … Zone 5 in bpm], source, label, max }
const HR_ZONE_MAX_PCT = [0.50, 0.60, 0.70, 0.80, 0.90];

function hrZonesValid(z) {
  return !!z && Array.isArray(z.lows) && z.lows.length >= 5
    && z.lows.slice(0, 5).every((v, i, a) => Number.isFinite(v) && (i === 0 || v > a[i - 1]));
}

function hrZoneSportGroup(sport) {
  return typeof sportGroup === "function" ? sportGroup(sport) : sport;
}

function hrZoneTable(sport, opts = {}) {
  const w = opts.workout || null;
  const fromGarmin = z => ({
    lows: z.lows.slice(0, 5).map(Number), source: "garmin",
    label: "Garmin-Zonen", max: Number(z.max_hr) || null, calc: z.calc || null,
  });
  if (w && hrZonesValid(w.hr_zones)) return fromGarmin(w.hr_zones);
  const list = opts.workouts || (typeof ALL !== "undefined" && Array.isArray(ALL) ? ALL : []);
  const grp = hrZoneSportGroup(sport || (w && w.sport));
  let same = null, any = null;
  const time = x => (x._date ? x._date.getTime() : Date.parse(x.date) || 0);
  for (const x of list) {
    if (!x || !hrZonesValid(x.hr_zones)) continue;
    if (w && time(w) && time(x) > time(w)) continue;
    if (!any || time(x) > time(any)) any = x;
    if (grp && hrZoneSportGroup(x.sport) === grp && (!same || time(x) > time(same))) same = x;
  }
  const best = same || (w && grp ? null : any);
  if (best) return fromGarmin(best.hr_zones);
  const profile = opts.profile || (typeof athleteProfile !== "undefined" ? athleteProfile : null) || {};
  const max = Number(profile.maxHr);
  if (!max) return null;
  return {
    lows: HR_ZONE_MAX_PCT.map(p => Math.round(max * p)), source: "maxhr",
    label: "% der max. Herzfrequenz (Garmin-Standard)", max, calc: "percent_max_hr",
  };
}

// Zone eines Pulswerts: 0 = unter Zone 1, sonst 1-5.
function hrZoneOf(hr, lows) {
  if (!Number.isFinite(hr) || !lows) return null;
  let z = 0;
  for (let i = 0; i < 5; i++) if (hr >= lows[i]) z = i + 1;
  return z;
}

// Minuten je Zone [Zone 0 … Zone 5] einer Einheit, oder null.
// Vorrang: Zeiten der Uhr (wenn die Zonen dieselben sind), sonst die
// Pulskurve (ohne Pausen), sonst der Ø-Puls für die ganze Dauer.
function hrZoneMinutes(w, lows, { allowEstimate = true } = {}) {
  if (!w || !lows) return null;
  const z = w.hr_zones;
  if (hrZonesValid(z) && Array.isArray(z.time_s) && z.time_s.length >= 6
      && z.lows.slice(0, 5).every((v, i) => Number(v) === lows[i])) {
    const m = z.time_s.slice(0, 6).map(t => (Number(t) || 0) / 60);
    if (m.reduce((a, b) => a + b, 0) >= 1) return m;
  }
  const out = [0, 0, 0, 0, 0, 0];
  let total = 0;
  const s = w.stream;
  if (s && Array.isArray(s.t) && Array.isArray(s.hr)) {
    // Üblicher Punktabstand (Median): deutlich größere Sprünge sind Pausen.
    const steps = [];
    for (let i = 1; i < s.t.length; i++) if (s.t[i] > s.t[i - 1]) steps.push(s.t[i] - s.t[i - 1]);
    steps.sort((a, b) => a - b);
    const maxStep = steps.length ? Math.max(60, steps[Math.floor(steps.length / 2)] * 3) : 0;
    for (let i = 1; i < s.t.length; i++) {
      if (s.hr[i] == null || s.hr[i - 1] == null) continue;
      const raw = s.t[i] - s.t[i - 1];
      if (!(raw > 0) || raw > maxStep) continue;
      out[hrZoneOf((s.hr[i] + s.hr[i - 1]) / 2, lows)] += raw / 60;
      total += raw / 60;
    }
  }
  if (total >= 5) return out;
  if (allowEstimate && w.avg_hr && w.duration_min) {
    const b = [0, 0, 0, 0, 0, 0];
    b[hrZoneOf(Number(w.avg_hr), lows)] = Number(w.duration_min);
    return b;
  }
  return null;
}

// Zonen-Abschnitte für eine Puls-Achse von minHr bis maxHr (Diagramme):
// [{ zone: 0-5, from, to }] - nur, was im sichtbaren Bereich liegt.
function hrZoneSegments(minHr, maxHr, lows) {
  if (!lows || !(maxHr > minHr)) return [];
  const edges = [-Infinity, ...lows.slice(0, 5), Infinity];
  const out = [];
  for (let z = 0; z <= 5; z++) {
    const from = Math.max(minHr, edges[z]), to = Math.min(maxHr, edges[z + 1]);
    if (to > from) out.push({ zone: z, from, to });
  }
  return out;
}

// Zonen als Liste (KI-Kontext): Z1 … Z5 mit bpm-Bereichen.
function hrZoneList(t) {
  if (!t) return null;
  return t.lows.slice(0, 5).map((lo, i) => ({
    label: ZONE_LABELS[i], lowBpm: lo, highBpm: i < 4 ? t.lows[i + 1] - 1 : null,
  }));
}

function computeHrZones(sport) {
  return hrZoneList(hrZoneTable(sport));
}

const hrZoneText = zs => zs.map(z => `${z.label} ${z.highBpm != null ? `${z.lowBpm}-${z.highBpm}bpm` : `ab ${z.lowBpm}bpm`}`).join(" | ");

// Pace-Zonen als Faktor der Schwellenpace (Sek./Distanzeinheit) - langsamer
// als Schwelle = größerer Faktor (mehr Sekunden je km/100m). Dieselben
// Faktoren für Laufen (Schwellenpace) und Schwimmen (CSS) genutzt, da beides
// eine "kritische"/Schwellenpace als Referenzpunkt ist.
const PACE_ZONE_THRESHOLD_FACTORS = [[1.30, 1.45], [1.15, 1.30], [1.05, 1.15], [0.98, 1.05], [0.90, 0.98]];

function computePaceZonesFromThreshold(thresholdPaceStr) {
  const sec = paceToSeconds(thresholdPaceStr);
  if (!sec) return null;
  return PACE_ZONE_THRESHOLD_FACTORS.map(([loFactor, hiFactor], i) => ({
    label: ZONE_LABELS[i],
    fastPace: secondsToPace(sec * loFactor),
    slowPace: secondsToPace(sec * hiFactor),
  }));
}

function computeRunPaceZones() { return computePaceZonesFromThreshold(athleteProfile.runThresholdPace); }
function computeSwimPaceZones() { return computePaceZonesFromThreshold(athleteProfile.swimCss); }

// Rad-Leistungszonen als %FTP (angelehnt an das gängige Coggan-7-Zonen-Modell,
// hier auf 5 Zonen komprimiert, damit es zum selben Label-Set passt).
const POWER_ZONE_FTP_BOUNDS = [[0, 0.55], [0.56, 0.75], [0.76, 0.90], [0.91, 1.05], [1.06, 1.30]];

// ftpWatts optional (z.B. die geschätzte FTP im Analyse-Tab), sonst die FTP aus dem Profil.
function computeBikePowerZones(ftpWatts) {
  const ftp = ftpWatts || athleteProfile.ftpWatts;
  if (!ftp) return null;
  return POWER_ZONE_FTP_BOUNDS.map(([lo, hi], i) => ({
    label: ZONE_LABELS[i],
    lowW: Math.round(ftp * lo),
    highW: Math.round(ftp * hi),
  }));
}

// Kompakter Text-Block für den KI-Kontext (context-builder.js) - nur die
// Zonen, für die überhaupt ein Schwellenwert im Profil hinterlegt ist, damit
// der Kontext nicht mit Leerwerten aufgebläht wird.
function formatZonesForContext() {
  const lines = [];
  // Pulszonen wie auf der Uhr (Pulsziele für die Uhr sind Zonennummern).
  const runT = hrZoneTable("Laufen"), bikeT = hrZoneTable("Rad");
  if (runT && bikeT && runT.lows.join() !== bikeT.lows.join()) {
    lines.push(`Herzfrequenz-Zonen Laufen (${runT.label}, wie auf der Uhr): ${hrZoneText(hrZoneList(runT))}`);
    lines.push(`Herzfrequenz-Zonen Rad (${bikeT.label}, wie auf der Uhr): ${hrZoneText(hrZoneList(bikeT))}`);
  } else if (runT || bikeT) {
    const t = runT || bikeT;
    lines.push(`Herzfrequenz-Zonen (${t.label}, wie auf der Uhr): ${hrZoneText(hrZoneList(t))}`);
  }
  const run = computeRunPaceZones();
  if (run) lines.push(`Lauf-Pace-Zonen (aus Schwellenpace): ${run.map(z => `${z.label} ${z.fastPace}-${z.slowPace}/km`).join(" | ")}`);
  const swim = computeSwimPaceZones();
  if (swim) lines.push(`Schwimm-Pace-Zonen (aus CSS): ${swim.map(z => `${z.label} ${z.fastPace}-${z.slowPace}/100m`).join(" | ")}`);
  const bike = computeBikePowerZones();
  if (bike) lines.push(`Rad-Leistungszonen (aus FTP): ${bike.map(z => `${z.label} ${z.lowW}-${z.highW}W`).join(" | ")}`);
  return lines;
}
