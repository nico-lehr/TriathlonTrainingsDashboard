// Tests für die Einordnung der Messwerte (js/analytics/metric-insights.js):
// Richtwert-Bereich, Vergleich mit früheren Einheiten bei ähnlichem Tempo,
// Pulszone/Plan, Rad-Intensität, Schwimmtempo zur CSS, Puls-Drift.
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({ window: {}, console, Math, JSON, Date });
["js/utils/dates.js", "js/utils/formatting.js", "js/analytics/zones.js", "js/analytics/metric-insights.js"]
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
const run = code => vm.runInContext(code, app);
app.sportGroup = s => s;
app.sameComparisonGroup = (a, b) => a.sport === b.sport;
app.isIndoorRide = () => false;
app.plannedWorkouts = [];
const plain = x => JSON.parse(JSON.stringify(x));
const at = d => new Date(`${d}T18:00:00`);

// Frühere Läufe: drei bei ~5:30 min/km mit hohem vertikalem Verhältnis, zwei schnelle.
const RUNS = [
  { file: "r1", sport: "Laufen", _date: at("2026-10-20"), pace_min_per_km: "5:28", avg_cadence: 162, avg_vertical_ratio_pct: 9.9, avg_stance_time_ms: 275, avg_hr: 150 },
  { file: "r2", sport: "Laufen", _date: at("2026-10-25"), pace_min_per_km: "5:35", avg_cadence: 163, avg_vertical_ratio_pct: 10.0, avg_stance_time_ms: 280, avg_hr: 152 },
  { file: "r3", sport: "Laufen", _date: at("2026-11-01"), pace_min_per_km: "5:31", avg_cadence: 161, avg_vertical_ratio_pct: 9.8, avg_stance_time_ms: 276, avg_hr: 151 },
  { file: "r4", sport: "Laufen", _date: at("2026-11-03"), pace_min_per_km: "4:40", avg_cadence: 178, avg_vertical_ratio_pct: 8.2, avg_stance_time_ms: 240, avg_hr: 168 },
  { file: "r5", sport: "Laufen", _date: at("2026-11-04"), pace_min_per_km: "4:45", avg_cadence: 176, avg_vertical_ratio_pct: 8.4, avg_stance_time_ms: 245, avg_hr: 166 },
];
// Später (darf nie als "sonst" zählen)
const LATER = { file: "r9", sport: "Laufen", _date: at("2026-11-20"), pace_min_per_km: "5:30", avg_cadence: 190, avg_vertical_ratio_pct: 6.0, avg_hr: 140 };
const TODAY = { file: "now", sport: "Laufen", sport_raw: "running", _date: at("2026-11-08"), pace_min_per_km: "5:30", avg_cadence: 170, avg_vertical_ratio_pct: 9.4, avg_stance_time_ms: 268, avg_hr: 147, duration_min: 34 };
const insights = (w, all, profile = {}) => { app.__w = app.__fix(w); app.__p = profile; return plain(run("workoutMetricInsights(__w, __all, __p)")); };
app.__fix = w => ({ ...w, _date: new Date(w._date) });
const get = (list, id) => list.find(x => x.id === id);

test("Vertikales Verhältnis: Bereich 'eher hoch', aber besser als sonst bei ähnlichem Tempo", () => {
  app.__all = [...RUNS, LATER, TODAY].map(app.__fix);
  const list = insights(TODAY);
  const vr = get(list, "run_vr");
  assert.strictEqual(vr.valueText, "9,4 %");
  assert.strictEqual(vr.verdict, "eher hoch");
  assert.strictEqual(vr.level, "warn");
  assert.strictEqual(vr.rangeText, "gut: unter 7,5 %");
  assert.strictEqual(vr.compare.dir, "better");
  assert.match(vr.compare.baseText, /sonst Ø 9,9 % \(3 Läufe mit ähnlichem Tempo\)/); // nur die 3 langsamen, nicht der spätere
  assert.strictEqual(vr.chart, "vr");
  const cad = get(list, "run_cadence");
  assert.deepStrictEqual([cad.verdict, cad.compare.dir, cad.rangeText], ["mittel", "better", "gut: ab 174 spm"]);
  const gct = get(list, "run_gct");
  assert.deepStrictEqual([gct.verdict, gct.compare.dir], ["mittel", "better"]);
  const hr = get(list, "hr_at_pace");
  assert.strictEqual(hr.compare.dir, "better"); // 147 statt Ø 151 bei ähnlichem Tempo
  assert.match(hr.valueText, /\(-4\)/);
});

test("Ohne genug ähnliche Läufe: Vergleich mit allen, als 'Tempo unterschiedlich' markiert; ohne frühere gar keiner", () => {
  app.__all = [...RUNS, TODAY].map(app.__fix);
  const fast = { ...TODAY, pace_min_per_km: "6:30" };
  const vr = get(insights(fast), "run_vr");
  assert.match(vr.compare.baseText, /letzte 5 Läufe, Tempo unterschiedlich/);
  assert.strictEqual(get(insights(fast), "hr_at_pace"), undefined);
  app.__all = [TODAY].map(app.__fix);
  assert.strictEqual(get(insights(TODAY), "run_vr").compare, null);
});

test("Pulszone ohne Garmin-Zonen: Garmin-Standard (% der Max-HF) und Abgleich mit dem Plan", () => {
  app.__all = [TODAY].map(app.__fix);
  app.plannedWorkouts = [{ date: "2026-11-08", sport: "Laufen", intensity: "leicht" }];
  const prof = { maxHr: 190, restingHr: 50 }; // Zone 2 ab 114, Zone 3 ab 133, Zone 4 ab 152
  const z = get(insights({ ...TODAY, avg_hr: 125 }, null, prof), "hr_zone");
  assert.deepStrictEqual([z.verdict, z.valueText, z.plan.text, z.plan.level], ["Zone 2 · locker (Grundlage)", "Ø 125 bpm · Zone 2", "passt zum Plan (locker)", "good"]);
  const z2 = get(insights(TODAY, null, prof), "hr_zone"); // 147 bpm
  assert.deepStrictEqual([z2.verdict, z2.plan.text, z2.plan.level], ["Zone 3 · mittel", "härter als geplant (locker geplant)", "warn"]);
  assert.strictEqual(get(insights(TODAY, null, {}), "hr_zone"), undefined); // ohne Max-Puls und Garmin-Zonen keine Zone
  app.plannedWorkouts = [];
});

test("Pulszone mit Garmin-Zonen: dieselbe Zone wie auf der Uhr, Zeit je Zone von der Uhr", () => {
  // Indoor-Rad aus dem Fehlerbericht: Ø 134 bpm, Garmin Z2 = 120-139
  const ride = { file: "ride", sport: "Rad", _date: at("2026-11-08"), avg_hr: 134, duration_min: 59,
    hr_zones: { lows: [100, 120, 140, 160, 180], time_s: [0, 46, 2894, 609, 0, 0], calc: "percent_max_hr", max_hr: 200 } };
  app.__all = [app.__fix(ride)];
  const z = get(insights(ride, null, { maxHr: 190, restingHr: 50 }), "hr_zone");
  assert.strictEqual(z.valueText, "Ø 134 bpm · Zone 2");
  assert.strictEqual(z.verdict, "Zone 2 · locker (Grundlage)");
  assert.strictEqual(z.rangeText, "Zone 2 (Grundlage): 120–139 bpm · Zeit: Z2 82 %, Z3 17 %, Z1 1 %");
  assert.match(z.explain, /von Garmin übernommen/);
  // Eine Einheit ohne eigene Zonen bekommt die der neuesten gleichen Sportart
  const ride2 = { file: "ride2", sport: "Rad", _date: at("2026-11-09"), avg_hr: 145, duration_min: 40 };
  app.__all = [app.__fix(ride), app.__fix(ride2)];
  assert.strictEqual(get(insights(ride2, null, {}), "hr_zone").valueText, "Ø 145 bpm · Zone 3");
});

test("Rad: % FTP, Gleichmäßigkeit und Trittfrequenz", () => {
  app.plannedWorkouts = [];
  const ride = { file: "b", sport: "Rad", _date: at("2026-11-08"), avg_power_w: 180, normalized_power_w: 198, avg_cadence: 76, avg_hr: 140, speed_kmh: 30 };
  app.__all = [app.__fix(ride)];
  const list = insights(ride, null, { ftpWatts: 250, weightKg: 75 });
  const iF = get(list, "ride_if");
  assert.match(iF.valueText, /^79 % FTP · 2,40 W\/kg$/);
  assert.strictEqual(iF.verdict, "zügig (Tempo)");
  assert.deepStrictEqual([get(list, "ride_vi").verdict, get(list, "ride_vi").valueText], ["wechselnd", "1,10 (NP ÷ Ø Leistung)"]);
  assert.deepStrictEqual([get(list, "ride_cadence").verdict, get(list, "ride_cadence").rangeText], ["eher niedrig", "gut: 80–95 U/min"]);
});

test("Schwimmen: Tempo zur CSS", () => {
  const swim = { file: "s", sport: "Schwimmen", _date: at("2026-11-08"), pace_min_per_100m: "2:08" };
  app.__all = [app.__fix(swim)];
  const p = get(insights(swim, null, { swimCss: "1:55" }), "swim_pace");
  assert.strictEqual(p.valueText, "2:08 min/100 m (+13 s zur CSS)");
  assert.strictEqual(p.verdict, "zügig / Ausdauer");
  // Zugfrequenz: kein allgemeiner Richtwert (Zählweise der Uhr) - ohne frühere Einheiten also gar nichts
  assert.strictEqual(get(insights({ ...swim, avg_stroke_rate: 28 }, null, {}), "swim_stroke"), undefined);
});

test("Puls-Drift nur bei gleichmäßigen Einheiten ab 40 min", () => {
  const n = 120, t = [], hr = [], speed = [];
  for (let i = 0; i < n; i++) { t.push(i * 30); speed.push(3.0); hr.push(i < n / 2 ? 140 : 152); }
  const run1 = { file: "d", sport: "Laufen", _date: at("2026-11-08"), duration_min: 60, stream: { t, hr, speed } };
  app.__all = [app.__fix(run1)];
  const d = get(insights(run1), "decoupling");
  assert.ok(d && d.value > 5 && d.value < 10, JSON.stringify(d && d.value));
  assert.strictEqual(d.verdict, "leichte Drift");
  // Intervalle (Tempo springt): keine Aussage
  const iv = { ...run1, stream: { t, hr, speed: speed.map((v, i) => (i % 10 < 5 ? 2 : 4.5)) } };
  assert.strictEqual(get(insights(iv), "decoupling"), undefined);
  assert.strictEqual(get(insights({ ...run1, duration_min: 30 }), "decoupling"), undefined);
});

test("KI-Zeilen enthalten Bereich und Vergleich", () => {
  app.__all = [...RUNS, TODAY].map(app.__fix);
  app.__w = app.__fix(TODAY);
  const lines = run("workoutMetricInsightLines(__w, __all, {})");
  assert.ok(lines.some(l => /Vertikales Verhältnis: 9,4 %; Bereich: eher hoch \(gut: unter 7,5 %\); besser als sonst – sonst Ø 9,9 %/.test(l)), lines.join("\n"));
});

test("Farbbalken: jeder Abschnitt nennt seinen Wertebereich (für Zeigen/Antippen)", () => {
  app.__all = [TODAY].map(app.__fix);
  const texts = id => get(insights(TODAY, null, { maxHr: 190, restingHr: 50 }), id).scale.bands.map(b => b.text);
  assert.deepStrictEqual(texts("run_vr"), ["sehr gut: unter 6,1 %", "gut: 6,1–7,5 %", "mittel: 7,5–8,7 %", "eher hoch: 8,7–10,2 %", "hoch: ab 10,2 %"]);
  assert.deepStrictEqual(texts("run_cadence")[0], "niedrig: unter 153 spm");
  // Pulszonen: Bereiche in bpm (Garmin-Standard aus Max-HF 190)
  assert.deepStrictEqual(texts("hr_zone")[1], "Zone 2 · locker (Grundlage): 114–132 bpm");
  // Rad: % FTP mit Watt
  const ride = { file: "b", sport: "Rad", _date: at("2026-11-08"), avg_power_w: 180, normalized_power_w: 198 };
  app.__all = [app.__fix(ride)];
  const rl = insights(ride, null, { ftpWatts: 250 });
  assert.strictEqual(get(rl, "ride_if").scale.bands[0].text, "locker / Grundlage: unter 75 % FTP (188 W)");
  assert.strictEqual(get(rl, "ride_vi").scale.bands[1].text, "gleichmäßig: 1,05–1,10");
  // Schwimmen: Grenzen als Tempo, schneller = kleiner
  const swim = { file: "s", sport: "Schwimmen", _date: at("2026-11-08"), pace_min_per_100m: "2:08" };
  app.__all = [app.__fix(swim)];
  const sb = get(insights(swim, null, { swimCss: "1:55" }), "swim_pace").scale.bands.map(b => b.text);
  assert.deepStrictEqual([sb[0], sb[3]], ["schneller als CSS: schneller als 1:53 min/100 m", "locker: langsamer als 2:10 min/100 m"]);
});

test("Trainingsbelastung: TRIMP & Co. mit Skala, Erklärung und Vergleich", () => {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/analytics/workout-profile.js"), "utf8"), app, { filename: "workout-profile.js" });
  app.athleteProfile = { maxHr: 190, restingHr: 50 };
  // 30 min bei Ø 135 bpm = 61 % Reserve (wie im Screenshot)
  const w = { file: "now", sport: "Laufen", _date: at("2026-11-08"), duration_min: 30, avg_hr: 135 };
  const earlier = [1, 2, 3, 4].map(i => ({ file: "e" + i, sport: "Laufen", _date: at(`2026-11-0${i}`), duration_min: 60, avg_hr: 140 }));
  app.__all = [...earlier, w].map(app.__fix);
  app.__w = app.__fix(w);
  const list = plain(run("workoutLoadInsights(__w, __all)"));
  assert.deepStrictEqual(list.map(x => x.id), ["load_trimp", "load_trimp_min", "load_stress", "load_hrr"]);
  const [trimp, rate, stress, hrr] = list;
  assert.strictEqual(trimp.verdict, "leicht");
  assert.strictEqual(trimp.compare.dir, "less"); // 30 statt 60 min
  assert.match(trimp.compare.baseText, /^sonst Ø \d+ \(letzte 4 Läufe\)$/);
  assert.strictEqual(rate.verdict, "locker (Grundlage)");
  assert.strictEqual(rate.scale.bands[1].text, "locker (Grundlage): 1,22–1,72");
  assert.strictEqual(stress.verdict, "leicht");
  assert.strictEqual(hrr.verdict, "locker");
  assert.strictEqual(hrr.scale.bands[1].text, "locker: 60–70 % (134–148 bpm)");
  list.forEach(x => { assert.ok(x.explain.length > 40); assert.ok(x.tip); });
  // ohne Max-/Ruhepuls: nichts (keine erfundenen Werte)
  app.athleteProfile = {};
  assert.deepStrictEqual(plain(run("workoutLoadInsights(__w, __all)")), []);
});
