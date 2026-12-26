// Tests für die Schritte einer geplanten Einheit (validateWorkoutSteps,
// defaultWorkoutSteps, plannedWorkoutSteps in js/data/planned-workouts.js)
// und ihre Umsetzung in die .fit-Workout-Datei (js/data/fit-workout-writer.js).
// Ausführen: node --test tests/js/
//
// Wie planned-workouts.test.js: Browser-Skripte in einem gemeinsamen
// vm-Kontext; gestubbt sind Server-Ablage, Timer, goals und athleteProfile
// (sonst js/data/athlete.js - daraus liest zones.js die Schwellenpace).

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const SCRIPTS = ["js/utils/dates.js", "js/utils/formatting.js", "js/analytics/periodization.js", "js/analytics/zones.js",
  "js/data/swim-drills.js", "js/analytics/swim-technique.js", "js/data/planned-workouts.js", "js/data/fit-workout-writer.js"];

const app = vm.createContext({
  DATA: [], window: {}, TextEncoder, setTimeout: () => 0, clearTimeout: () => {},
  apiCall: () => Promise.resolve({}), storeGet: () => null, storeSet: () => {}, storeSaved: () => Promise.resolve(),
  goals: [], athleteProfile: { runThresholdPace: null, swimCss: null },
});
SCRIPTS.forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
const plain = x => JSON.parse(JSON.stringify(x)); // Objekte aus dem vm-Kontext haben eigene Prototypen

const defaults = pw => plain(app.defaultWorkoutSteps(pw));
const validate = steps => plain(app.validateWorkoutSteps(steps));
const NONE = { kind: "none" };

/* ---------- Standard-Schritte aus Dauer + Intensität ---------- */

const flat = steps => steps.flatMap(s => (s.type === "repeat" ? Array.from({ length: s.count }, () => s.steps).flat() : [s]));
const minutes = steps => flat(steps).reduce((a, s) => a + (s.duration_min || 0), 0);
const near = (a, b) => Math.abs(a - b) < 1e-6;

test("Standard: Laufen leicht = Einlaufen / Grundlage Zone 2 / 4× Steigerung / Auslaufen, mit Hinweisen", () => {
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 50, intensity: "leicht" }), [
    { type: "warmup", duration_min: 10, target: NONE, note: "Einlaufen · ganz locker" },
    { type: "interval", duration_min: 31, target: { kind: "hr_zone", zone: 2 }, note: "Grundlage · locker, Reden geht" },
    { type: "repeat", count: 4, steps: [
      { type: "interval", duration_min: 1 / 3, target: NONE, note: "Steigerung · locker schnell, kein Sprint" },
      { type: "recovery", duration_min: 2 / 3, target: NONE, note: "Gehen oder traben" },
    ] },
    { type: "cooldown", duration_min: 5, target: NONE, note: "Auslaufen · ganz locker" },
  ]);
});

test("Standard: mittel und hart werden Intervall-Sätze wie beim Garmin Coach", () => {
  const tempo = defaults({ sport: "Laufen", duration_min: 60, intensity: "mittel" });
  assert.deepStrictEqual(tempo.map(s => s.type), ["warmup", "interval", "repeat", "cooldown"]);
  assert.deepStrictEqual(tempo[2].count, 2);
  assert.deepStrictEqual(tempo[2].steps.map(s => [s.type, s.duration_min, s.target.zone]), [["interval", 10, 3], ["recovery", 2, undefined]]);
  const vo2 = defaults({ sport: "Rad", duration_min: 45, intensity: "hart" });
  assert.deepStrictEqual(vo2.map(s => s.type), ["warmup", "repeat", "cooldown"]);
  assert.deepStrictEqual([vo2[1].count, vo2[1].steps[0].duration_min, vo2[1].steps[0].target], [5, 3, { kind: "hr_zone", zone: 5 }]);
  const thr = defaults({ sport: "Rad", duration_min: 90, intensity: "hart" });
  assert.deepStrictEqual([thr[2].count, thr[2].steps[0].duration_min, thr[2].steps[0].target.zone], [5, 8, 4]);
});

test("Standard: Laufen/Rad ergeben zusammen genau die geplante Dauer", () => {
  ["Laufen", "Rad"].forEach(sport => ["leicht", "mittel", "hart"].forEach(intensity => [20, 30, 45, 59, 60, 75, 90, 180].forEach(d => {
    const st = defaults({ sport, duration_min: d, intensity });
    assert.ok(near(minutes(st), d), `${sport} ${intensity} ${d} min -> ${minutes(st)}`);
    assert.ok(app.validateWorkoutSteps(st).steps, `${sport} ${intensity} ${d} gültig`);
  })));
});

test("Standard: Ziele aus dem Profil - Pace (Schwellenpace + „nach Pace“), Watt (FTP), sonst Puls", () => {
  app.athleteProfile.runThresholdPace = "5:00";
  app.athleteProfile.runTarget = "pace";
  app.athleteProfile.ftpWatts = 250;
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 45, intensity: "hart" })[1].steps[0].target, { kind: "pace_zone", zone: 5 });
  assert.deepStrictEqual(defaults({ sport: "Rad", duration_min: 60, intensity: "mittel" })[2].steps[0].target, { kind: "power_zone", zone: 3 });
  app.athleteProfile.runThresholdPace = null;
  app.athleteProfile.ftpWatts = null;
  delete app.athleteProfile.runTarget;
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 45, intensity: "hart" })[1].steps[0].target, { kind: "hr_zone", zone: 5 });
});

test("Laufen nach Puls (Standard): auch mit Schwellenpace gibt es Puls-Zonen", () => {
  app.athleteProfile.runThresholdPace = "5:00";
  app.athleteProfile.runTarget = "hr";
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 45, intensity: "hart" })[1].steps[0].target, { kind: "hr_zone", zone: 5 });
  delete app.athleteProfile.runTarget; // nicht gesetzt = Puls
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 45, intensity: "hart" })[1].steps[0].target, { kind: "hr_zone", zone: 5 });
  app.athleteProfile.runThresholdPace = null;
});

test("Laufen nach Puls: eigene Pace-Ziele werden zur gleichen Puls-Zone, nach Pace bleiben sie", () => {
  const pw = { sport: "Laufen", duration_min: 50, intensity: "hart", steps: INTERVALS };
  const target = st => st[1].steps[0].target;
  assert.deepStrictEqual(target(plain(app.plannedWorkoutSteps(pw))), { kind: "hr_zone", zone: 4 });
  assert.deepStrictEqual(plain(app.plannedWorkoutSteps(pw))[1].steps[1].target, { kind: "none" });
  app.athleteProfile.runThresholdPace = "5:00";
  app.athleteProfile.runTarget = "pace";
  assert.deepStrictEqual(target(plain(app.plannedWorkoutSteps(pw))), { kind: "pace_zone", zone: 4 });
  app.athleteProfile.runThresholdPace = null;
  delete app.athleteProfile.runTarget;
  // Rad bleibt unberührt
  const bike = [{ type: "interval", duration_min: 10, target: { kind: "power_zone", zone: 3 } }];
  assert.deepStrictEqual(plain(app.plannedWorkoutSteps({ sport: "Rad", duration_min: 10, steps: bike }))[0].target, { kind: "power_zone", zone: 3 });
});

test("Standard: Schwimmen = Einschwimmen / Pause / Technik / Pause / Hauptsatz / Ausschwimmen, in Metern mit Stil", () => {
  const st = defaults({ sport: "Schwimmen", duration_min: 45, intensity: "mittel", date: "2026-11-19" });
  assert.deepStrictEqual(st.map(s => s.type), ["warmup", "rest", "repeat", "repeat", "repeat", "rest", "repeat", "cooldown"]);
  assert.deepStrictEqual([st[0].distance_km, st[0].stroke, st[1].duration_min * 60], [0.25, "free", 30]);
  // Technik: 3 verschiedene, konkrete Übungen mit Namen im Hinweis, jede Wiederholung endet mit Pause
  const tech = st.slice(2, 5);
  assert.strictEqual(new Set(tech.map(r => r.steps[0].note)).size, 3);
  tech.forEach(r => {
    assert.ok(r.count >= 2 && r.count <= 4);
    assert.strictEqual(r.steps[r.steps.length - 1].type, "rest");
    const name = r.steps[0].note.split(" · ")[0];
    assert.ok(vm.runInContext("SWIM_DRILLS", app).some(d => d.short === name), name);
  });
  const drill = tech.find(r => r.steps.length === 3);
  if (drill) assert.deepStrictEqual(drill.steps.map(s => [s.distance_km, s.stroke]), [[0.025, "drill"], [0.025, "free"], [undefined, undefined]]);
  // Hauptsatz mit Pause, ohne Tempo-Vorgabe
  const main = st[6];
  assert.ok(main.steps[0].note.startsWith("Hauptsatz · Zügig"));
  assert.deepStrictEqual([main.steps[0].distance_km, main.steps[0].stroke, main.steps[0].target, main.steps[1].type, main.steps[1].duration_min * 60], [0.1, "free", NONE, "rest", 20]);
  assert.deepStrictEqual([st[7].distance_km, st[7].stroke], [0.2, "any"]);
  app.athleteProfile.swimCss = "1:50";
  assert.deepStrictEqual(defaults({ sport: "Schwimmen", duration_min: 45, intensity: "hart" }).find(s => s.type === "repeat" && /^Hauptsatz/.test(s.steps[0].note)).steps[0].target, NONE);
  app.athleteProfile.swimCss = null;
});

test("Schwimmen: Pausen nach jedem Block und in jeder Wiederholung", () => {
  [20, 30, 45, 60, 90].forEach(d => ["leicht", "mittel", "hart"].forEach(intensity => {
    const st = defaults({ sport: "Schwimmen", duration_min: d, intensity, date: "2026-11-20" });
    st.forEach((s, i) => {
      if (s.type === "repeat") assert.strictEqual(s.steps[s.steps.length - 1].type, "rest", `${d} ${intensity}: Wiederholung ${i} ohne Pause`);
      if (s.type === "rest") assert.ok(s.note && s.note.startsWith("Pause"));
    });
    assert.strictEqual(st[1].type, "rest", `${d} ${intensity}: Pause nach dem Einschwimmen`);
    assert.ok(flat(st).length <= 200 && JSON.stringify(st).match(/"type"/g).length <= 50, "passt auf die Uhr");
  }));
});

test("Schwimmen: der Coach-Text bestimmt Ein-/Ausschwimmen und Hauptsatz, nicht der Techniksatz", () => {
  const pw = { sport: "Schwimmen", duration_min: 45, intensity: "mittel", date: "2026-11-19", distance_m: 1900,
    description: "400 m einschwimmen locker, 6 × 50 m Technik, 8 × 100 m zügig mit 20 s Pause, 200 m ausschwimmen – zusammen 1.900 m" };
  assert.deepStrictEqual(plain(app.parseSwimMainSet(pw)), { count: 8, distance_km: 0.1, rest_min: 20 / 60 });
  const st = defaults(pw);
  const main = st.find(s => s.type === "repeat" && /^Hauptsatz/.test(s.steps[0].note));
  assert.deepStrictEqual([st[0].distance_km, main.count, main.steps[0].distance_km, main.steps[1].duration_min * 60, st[st.length - 1].distance_km], [0.4, 8, 0.1, 20, 0.2]);
  assert.strictEqual(plain(app.parseSwimMainSet({ description: "Technik: 4 × 50 m Abschlag, dann 6 × 200 m locker / 30 s" })).count, 6);
  assert.strictEqual(app.parseSwimMainSet({ description: "Technik 6 × 50 m, Beine 4 × 50 m mit Brett" }), null);
  assert.strictEqual(plain(app.parseSwimMainSet({ title: "Technik + 6×100 m" })).count, 6);
  // Uhr und App zeigen dieselben Meter
  const sum = steps => steps.reduce((a, s) => a + (s.type === "repeat" ? s.count * sum(s.steps) : (s.distance_km || 0) * 1000), 0);
  assert.strictEqual(app.plannedSwimMeters(pw), Math.round(sum(st) / 25) * 25);
});

test("Schwimmen: Gesamtmeter des Coaches stimmen den Hauptsatz ab", () => {
  const sum = steps => steps.reduce((a, s) => a + (s.type === "repeat" ? s.count * sum(s.steps) : (s.distance_km || 0) * 1000), 0);
  const st = defaults({ sport: "Schwimmen", duration_min: 50, intensity: "leicht", date: "2026-11-19", distance_m: 2000 });
  assert.ok(Math.abs(sum(st) - 2000) <= 200, `${sum(st)} m`);
});

test("Schwimmen: gespeicherte Übungen des Coaches werden in dieser Reihenfolge geschwommen", () => {
  const st = defaults({ sport: "Schwimmen", duration_min: 35, intensity: "leicht", date: "2026-11-19", drills: ["faust", "gibtsnicht", "seitlage", "abschlag"] });
  const names = st.filter(s => s.type === "repeat" && !/^Hauptsatz|^Pull/.test(s.steps[0].note)).map(s => s.steps[0].note.split(" · ")[0]);
  assert.deepStrictEqual(names, ["Faust", "Seitlage"]); // 35 min -> 2 Übungen
  const pw = app.buildPlannedWorkout({ date: "2026-11-19", sport: "Schwimmen", duration_min: 45, drills: ["faust", "faust", "x"] });
  assert.strictEqual(pw.drills.length, 3);
  assert.strictEqual(pw.drills[0], "faust");
  assert.strictEqual(new Set(pw.drills).size, 3);
  assert.strictEqual(app.buildPlannedWorkout({ date: "2026-11-19", sport: "Laufen", duration_min: 45 }).drills, null);
});

test("Schwimmen: gewünschte Meter pro Einheit (von-bis) gelten für jede neue Einheit", () => {
  const sum = steps => steps.reduce((a, s) => a + (s.type === "repeat" ? s.count * sum(s.steps) : (s.distance_km || 0) * 1000), 0);
  assert.strictEqual(app.swimMeterRange(), null);
  Object.assign(app.athleteProfile, { swimMetersMin: 2000, swimMetersMax: 3000 });
  assert.deepStrictEqual(plain(app.swimMeterRange()), { min: 2000, max: 3000 });
  // zu kurz (30 min ~ 1.150 m): auf 2.000 m hochgesetzt, Dauer passend
  const short = app.buildPlannedWorkout({ date: "2026-11-19", sport: "Schwimmen", duration_min: 30, intensity: "leicht" });
  assert.strictEqual(short.distance_m, 2000);
  assert.ok(short.duration_min >= 50 && short.duration_min <= 55, String(short.duration_min));
  assert.ok(Math.abs(sum(plain(app.plannedWorkoutSteps(short))) - 2000) <= 200, String(sum(plain(app.plannedWorkoutSteps(short)))));
  // zu lang vom Coach: auf 3.000 m begrenzt
  const long = app.buildPlannedWorkout({ date: "2026-11-19", sport: "Schwimmen", duration_min: 120, distance_m: 4500, intensity: "leicht" });
  assert.strictEqual(long.distance_m, 3000);
  // passt schon: bleibt wie vom Coach geplant
  const fine = app.buildPlannedWorkout({ date: "2026-11-19", sport: "Schwimmen", duration_min: 60, distance_m: 2400, intensity: "mittel" });
  assert.deepStrictEqual([fine.distance_m, fine.duration_min], [2400, 60]);
  // andere Sportarten bleiben unberührt; vertauschte Werte werden geordnet
  assert.strictEqual(app.buildPlannedWorkout({ date: "2026-11-19", sport: "Laufen", duration_min: 30 }).duration_min, 30);
  Object.assign(app.athleteProfile, { swimMetersMin: 2500, swimMetersMax: 1500 });
  assert.deepStrictEqual(plain(app.swimMeterRange()), { min: 1500, max: 2500 });
  Object.assign(app.athleteProfile, { swimMetersMin: null, swimMetersMax: 1800 });
  assert.strictEqual(app.buildPlannedWorkout({ date: "2026-11-19", sport: "Schwimmen", duration_min: 60, intensity: "leicht" }).distance_m, 1800);
  Object.assign(app.athleteProfile, { swimMetersMin: null, swimMetersMax: null });
});

test("Standard: Schwimm-Distanzen sind Bahnlängen und die geschätzte Zeit passt ungefähr", () => {
  ["leicht", "mittel", "hart"].forEach(intensity => [30, 45, 60, 90].forEach(d => {
    const st = defaults({ sport: "Schwimmen", duration_min: d, intensity });
    const f = { warmup: 1.25, cooldown: 1.3 };
    const sec = flat(st).reduce((a, s) => a + (s.duration_min ? s.duration_min * 60 : s.distance_km * 1000 / 100 * 120 * (f[s.type] || (s.stroke === "drill" ? 1.4 : 1.05))), 0);
    assert.ok(Math.abs(sec / 60 - d) <= d * 0.15, `${intensity} ${d} min -> ${(sec / 60).toFixed(1)}`);
    assert.ok(flat(st).every(s => !s.distance_km || Math.round(s.distance_km * 1000) % 25 === 0), "Vielfache von 25 m");
  }));
});

test("Standard: ein Satz im Titel (\"6×800 m\", \"5 x 4 min\") wird der Hauptsatz", () => {
  const run = defaults({ sport: "Laufen", duration_min: 60, intensity: "hart", title: "6×800 m mit 2 min Trabpause" });
  const set = run.find(s => s.type === "repeat");
  assert.deepStrictEqual([set.count, set.steps[0].distance_km, set.steps[0].target.zone, set.steps[1].duration_min], [6, 0.8, 4, 2]);
  const bike = defaults({ sport: "Rad", duration_min: 60, intensity: "hart", description: "Intervalle 5 x 4 min" });
  assert.deepStrictEqual([bike.find(s => s.type === "repeat").count, bike.find(s => s.type === "repeat").steps[0].duration_min], [5, 4]);
  const swim = defaults({ sport: "Schwimmen", duration_min: 45, intensity: "mittel", title: "10x100m P 20 s" });
  const main = swim.find(s => s.type === "repeat" && /^Hauptsatz/.test(s.steps[0].note));
  assert.deepStrictEqual([main.count, main.steps[0].distance_km, main.steps[1].duration_min * 60], [10, 0.1, 20]);
  assert.deepStrictEqual(plain(app.parseMainSet({ title: "Locker 45 min" })), null);
});

test("Standard: kurze Einheit, Kraft/Mobility und Einheit ohne Dauer = ein einziger Schritt", () => {
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 15, intensity: "leicht" }), [{ type: "interval", duration_min: 15, target: { kind: "hr_zone", zone: 2 }, note: "Locker und gleichmäßig" }]);
  assert.deepStrictEqual(defaults({ sport: "Kraft", duration_min: 45, intensity: "hart" }), [{ type: "interval", duration_min: 45, target: NONE }]);
  assert.deepStrictEqual(defaults({ sport: "Rad", duration_min: null, intensity: "leicht" }), [{ type: "interval", target: { kind: "hr_zone", zone: 2 } }]);
});

test("Hinweis und Schwimmstil bleiben beim Prüfen erhalten, unbekannter Stil fällt weg", () => {
  const out = validate([{ type: "interval", distance_km: 0.1, stroke: "breast", note: "  Brust locker  " }, { type: "rest", duration_min: 0.25, stroke: "kraulen" }]);
  assert.deepStrictEqual(out.steps, [{ type: "interval", distance_km: 0.1, target: NONE, stroke: "breast", note: "Brust locker" }, { type: "rest", duration_min: 0.25, target: NONE }]);
});

/* ---------- Prüfen eigener Schritte ---------- */

const INTERVALS = [
  { type: "warmup", duration_min: 15, extra: "weg" },
  { type: "repeat", count: 6, steps: [
    { type: "interval", distance_km: 0.4, target: { kind: "pace_zone", zone: 4 } },
    { type: "recovery", duration_min: 1.5, target: { kind: "none" } },
  ] },
  { type: "cooldown" },
];

test("gültige Schritte werden bereinigt übernommen (Ziel fehlt = ohne Ziel, fremde Felder fallen weg)", () => {
  const out = validate(INTERVALS);
  assert.deepStrictEqual(out.errors, []);
  assert.deepStrictEqual(out.steps, [
    { type: "warmup", duration_min: 15, target: NONE },
    { type: "repeat", count: 6, steps: [
      { type: "interval", distance_km: 0.4, target: { kind: "pace_zone", zone: 4 } },
      { type: "recovery", duration_min: 1.5, target: NONE },
    ] },
    { type: "cooldown", target: NONE },
  ]);
});

test("ungültige Schritte: steps = null und eine verständliche Meldung je Fehler", () => {
  const bad = (steps, text) => {
    const out = validate(steps);
    assert.strictEqual(out.steps, null);
    assert.ok(out.errors.some(e => e.includes(text)), `${JSON.stringify(out.errors)} enthält nicht "${text}"`);
  };
  bad(null, "Keine Schritte");
  bad([], "Keine Schritte");
  bad([{ type: "sprint", duration_min: 5 }], "unbekannte Art");
  bad([{ type: "interval", duration_min: 5, distance_km: 1 }], "nicht beides");
  bad([{ type: "interval", duration_min: -5 }], "Dauer ungültig");
  bad([{ type: "interval", distance_km: "1" }], "Distanz ungültig");
  bad([{ type: "interval", duration_min: 5, target: { kind: "hr_zone", zone: 6 } }], "Zone 1–5");
  bad([{ type: "interval", duration_min: 5, target: { kind: "laktat", zone: 2 } }], "unbekanntes Ziel");
  bad([{ type: "repeat", count: 0, steps: [{ type: "interval", duration_min: 1 }] }], "Wiederholungen 1–50");
  bad([{ type: "repeat", count: 3, steps: [] }], "ohne Schritte");
  bad([{ type: "repeat", count: 2, steps: [{ type: "repeat", count: 2, steps: [{ type: "rest" }] }] }], "keine Wiederholung in einer Wiederholung");
  bad(Array.from({ length: 51 }, () => ({ type: "interval", duration_min: 1 })), "Höchstens 50");
  bad([{ type: "warmup", duration_min: 5 }, { type: "repeat", count: 2, steps: [{ type: "interval", duration_min: "x" }] }], "Schritt 2.1");
});

test("plannedWorkoutSteps: eigene gültige Schritte, sonst die Standard-Schritte", () => {
  const base = { sport: "Laufen", duration_min: 50, intensity: "leicht" };
  const asHr = plain(validate(INTERVALS).steps);
  asHr[1].steps[0].target = { kind: "hr_zone", zone: 4 }; // Laufen läuft standardmäßig nach Puls
  assert.deepStrictEqual(plain(app.plannedWorkoutSteps({ ...base, steps: INTERVALS })), asHr);
  assert.deepStrictEqual(plain(app.plannedWorkoutSteps({ ...base, steps: null })), defaults(base));
  assert.deepStrictEqual(plain(app.plannedWorkoutSteps({ ...base, steps: [{ type: "kaputt" }] })), defaults(base));
});

test("buildPlannedWorkout übernimmt gültige Schritte und verwirft ungültige", () => {
  const entry = { date: "2026-10-14", sport: "Laufen", duration_min: 50, intensity: "hart" };
  assert.deepStrictEqual(plain(app.buildPlannedWorkout({ ...entry, steps: INTERVALS })).steps, validate(INTERVALS).steps);
  assert.strictEqual(app.buildPlannedWorkout({ ...entry, steps: [{ type: "kaputt" }] }).steps, null);
  assert.strictEqual(app.buildPlannedWorkout(entry).steps, null);
});

/* ---------- .fit-Datei ---------- */

test(".fit: Wiederholung steht hinter ihren Schritten und zeigt auf den ersten davon", () => {
  app.athleteProfile.runThresholdPace = null;
  const recs = plain(app.fitWorkoutStepRecords({ sport: "Laufen", title: "6x400", steps: INTERVALS }));
  assert.deepStrictEqual(recs.map(r => [r.name, r.durationType, r.durationValue, r.targetType, r.targetValue, r.intensity]), [
    ["Aufwärmen", 0, 900000, 2, 0, 2],     // 15 min in ms, ohne Ziel, warmup
    ["Belastung", 1, 40000, 1, 4, 0],      // 400 m in cm; Laufen nach Puls -> Pace-Zone 4 wird HF-Zone 4
    ["Erholung", 0, 90000, 2, 0, 4],
    ["Wiederholung", 6, 1, 2, 6, 0xFF],    // ab Schritt 1, 6 Durchgänge
    ["Abwärmen", 5, 0, 2, 0, 3],           // ohne Dauer = offen
  ]);
});

test("Laufen nach Puls oder Pace je Trainingsart: locker Puls, Intervalle Pace", () => {
  app.athleteProfile.runThresholdPace = "5:00";
  app.athleteProfile.runTargetEasy = "hr";
  app.athleteProfile.runTargetMid = "hr";
  app.athleteProfile.runTargetHard = "pace";
  // Standard-Schritte: harter Hauptsatz nach Pace, mittlerer nach Puls
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 45, intensity: "hart" })[1].steps[0].target, { kind: "pace_zone", zone: 5 });
  assert.deepStrictEqual(defaults({ sport: "Laufen", duration_min: 45, intensity: "mittel" })[1].steps[0].target, { kind: "hr_zone", zone: 3 });
  // eigene Schritte: Einlaufen Zone 2 (Pace) -> Puls, Intervalle Zone 5 (Puls) -> Pace
  const pw = { sport: "Laufen", duration_min: 50, intensity: "hart", steps: [
    { type: "warmup", duration_min: 15, target: { kind: "pace_zone", zone: 2 } },
    { type: "repeat", count: 5, steps: [
      { type: "interval", duration_min: 3, target: { kind: "hr_zone", zone: 5 } },
      { type: "recovery", duration_min: 2, target: { kind: "none" } },
    ] },
    { type: "cooldown", duration_min: 10, target: { kind: "hr_zone", zone: 1 } },
  ] };
  const st = plain(app.plannedWorkoutSteps(pw));
  assert.deepStrictEqual(st[0].target, { kind: "hr_zone", zone: 2 });
  assert.deepStrictEqual(st[1].steps[0].target, { kind: "pace_zone", zone: 5 });
  assert.deepStrictEqual(st[1].steps[1].target, { kind: "none" });
  assert.deepStrictEqual(st[2].target, { kind: "hr_zone", zone: 1 });
  assert.strictEqual(app.runByPace(), true);
  assert.strictEqual(app.runByPace("leicht"), false);
  // ohne Schwellenpace gibt es keine Pace - alles nach Puls
  app.athleteProfile.runThresholdPace = null;
  assert.deepStrictEqual(plain(app.plannedWorkoutSteps(pw))[1].steps[0].target, { kind: "hr_zone", zone: 5 });
  assert.strictEqual(app.runByPace(), false);
  delete app.athleteProfile.runTargetEasy;
  delete app.athleteProfile.runTargetMid;
  delete app.athleteProfile.runTargetHard;
});

test("Laufen nach: nicht je Trainingsart gewählt = alter gemeinsamer Schalter", () => {
  app.athleteProfile.runThresholdPace = "5:00";
  app.athleteProfile.runTarget = "pace";
  assert.deepStrictEqual(["leicht", "mittel", "hart"].map(i => app.runTargetSetting(i)), ["pace", "pace", "pace"]);
  app.athleteProfile.runTargetEasy = "hr";
  assert.deepStrictEqual(["leicht", "mittel", "hart"].map(i => app.runTargetSetting(i)), ["hr", "pace", "pace"]);
  delete app.athleteProfile.runTargetEasy;
  delete app.athleteProfile.runTarget;
  assert.deepStrictEqual(["leicht", "mittel", "hart"].map(i => app.runTargetSetting(i)), ["hr", "hr", "hr"]);
  app.athleteProfile.runThresholdPace = null;
});

test(".fit: HF-/Leistungszone als Zonennummer, Pace-Zone als Tempobereich aus der Schwellenpace", () => {
  app.athleteProfile.runThresholdPace = "5:00"; // Z4 = 0,98-1,05 x 300 s/km = 4:54-5:15 /km
  app.athleteProfile.runTarget = "pace";
  app.athleteProfile.runTargetMid = "hr"; // Zone 3 nach Puls, Zone 4 nach Pace
  const recs = plain(app.fitWorkoutStepRecords({ sport: "Laufen", steps: [
    { type: "interval", duration_min: 10, target: { kind: "hr_zone", zone: 3 } },
    { type: "interval", duration_min: 10, target: { kind: "power_zone", zone: 2 } },
    { type: "interval", duration_min: 10, target: { kind: "pace_zone", zone: 4 } },
  ] }));
  assert.deepStrictEqual(recs.map(r => [r.targetType, r.targetValue]), [[1, 3], [4, 2], [0, 0]]);
  assert.strictEqual(recs[2].low, Math.round(1000 / 315 * 1000));  // langsamer Rand 5:15 /km in mm/s
  assert.strictEqual(recs[2].high, Math.round(1000 / 294 * 1000)); // schneller Rand 4:54 /km
  app.athleteProfile.runThresholdPace = null;
  delete app.athleteProfile.runTarget;
  delete app.athleteProfile.runTargetMid;
});

test(".fit: eine Einheit ohne eigene Schritte heißt wie bisher nach ihrem Titel, Datei-CRC stimmt", () => {
  const pw = { sport: "Rad", title: "Locker rollen", duration_min: 15, intensity: "leicht" };
  assert.deepStrictEqual(plain(app.fitWorkoutStepRecords(pw)).map(r => r.name), ["Locker rollen"]);
  const bytes = app.buildFitWorkoutFile({ ...pw, duration_min: 60 });
  const dataSize = bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24);
  assert.strictEqual(bytes.length, 14 + dataSize + 2);
  assert.strictEqual(String.fromCharCode(...bytes.slice(8, 12)), ".FIT");
  const crc = app.fitCrc16(bytes.slice(0, bytes.length - 2));
  assert.strictEqual(bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8), crc);
});

/* ---------- An Garmin senden ---------- */

test("resolvedWorkoutSteps: Pace-Zone bekommt den Tempobereich, alles andere bleibt", () => {
  app.athleteProfile.runThresholdPace = "5:00";
  app.athleteProfile.runTarget = "pace";
  const out = plain(app.resolvedWorkoutSteps({ sport: "Laufen", steps: INTERVALS }));
  const pace = out[1].steps[0].target;
  assert.deepStrictEqual([pace.kind, pace.zone], ["pace_zone", 4]);
  assert.ok(Math.abs(pace.low_mps - 1000 / 315) < 1e-9 && Math.abs(pace.high_mps - 1000 / 294) < 1e-9);
  assert.deepStrictEqual(out[0], validate(INTERVALS).steps[0]);
  // Rad kennt keine Pace -> ohne Tempobereich (der Server sendet dann "kein Ziel")
  assert.strictEqual(plain(app.resolvedWorkoutSteps({ sport: "Rad", steps: INTERVALS }))[1].steps[0].target.low_mps, undefined);
  app.athleteProfile.runThresholdPace = null;
  delete app.athleteProfile.runTarget;
});

test("sendPlannedWorkoutToGarmin: schickt die Schritte an den Endpunkt und vermerkt das Senden", async () => {
  const calls = [];
  app.apiCall = (endpoint, method, body) => {
    calls.push({ endpoint, method, body: plain(body) });
    return Promise.resolve({ data: { garmin_workout_id: 4711, scheduled_date: "2026-10-14" } });
  };
  const pw = { id: "a b", date: "2026-10-14", sport: "Laufen", duration_min: 50, intensity: "leicht" };
  app.replacePlannedWorkouts([pw]);
  assert.deepStrictEqual(plain(await app.sendPlannedWorkoutToGarmin("a b")), { garmin_workout_id: 4711, scheduled_date: "2026-10-14" });
  assert.deepStrictEqual(calls, [{ endpoint: "planned-workouts/a%20b/send-to-garmin", method: "POST", body: { steps: defaults(pw) } }]);
  const saved = plain(vm.runInContext("plannedWorkouts", app))[0];
  assert.strictEqual(saved.garminWorkoutId, 4711);
  assert.ok(!Number.isNaN(Date.parse(saved.garminSentAt)));
  assert.strictEqual(app.canSendToGarmin({ sport: "Kraft" }), false);
  assert.strictEqual(app.canSendToGarmin({ sport: "Schwimmen" }), true);
});

test("sendPlannedWorkoutToGarmin: nach Zeitüberschreitung eigener Hinweis, nichts als gesendet vermerkt", async () => {
  app.apiCall = () => Promise.reject(Object.assign(new Error("Server nicht erreichbar"), { timeout: true }));
  app.replacePlannedWorkouts([{ id: "t1", date: "2026-10-14", sport: "Rad", duration_min: 60, intensity: "leicht" }]);
  await assert.rejects(app.sendPlannedWorkoutToGarmin("t1"), /nicht rechtzeitig.*doppelt wird es nicht/);
  assert.strictEqual(plain(vm.runInContext("plannedWorkouts", app))[0].garminSentAt, undefined);
  app.apiCall = () => Promise.reject(new Error("Server nicht erreichbar - läuft das Dashboard auf dem PC?"));
  await assert.rejects(app.sendPlannedWorkoutToGarmin("t1"), /Server nicht erreichbar/);
});

test("apiCall markiert eine Zeitüberschreitung (timeout), andere Netzfehler nicht", async () => {
  const fail = { name: "TypeError" };
  const ctx = vm.createContext({
    window: { addEventListener: () => {} }, document: { addEventListener: () => {} }, localStorage: { getItem: () => null },
    AbortSignal: { timeout: () => undefined }, fetch: () => Promise.reject(fail),
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/data/api-client.js"), "utf8"), ctx);
  await assert.rejects(ctx.apiCall("x"), e => e.timeout === false);
  fail.name = "TimeoutError";
  await assert.rejects(ctx.apiCall("x"), e => e.timeout === true && /Server nicht erreichbar/.test(e.message));
});

test("Lauf-Geh-Plan: Dashboard, Garmin und FIT haben denselben Ablauf, keine erfundenen Wechsel",()=>{
  const pw = {sport:"Laufen", title:"Laufband locker",duration_min:30,intensity:"leicht",
    description:"Plan-Check (KI): 5 min gehen, 20 min locker im Wechsel laufen und gehen, 5 min ausgehen. Puls höchstens 145 bpm. Bei Schmerzen abbrechen."};
  const steps = plain(app.plannedWorkoutSteps(pw));
  assert.deepEqual(steps.map(s=>s.duration_min),[5,20,5]);
  assert.deepEqual(steps.map(s=>s.type),["warmup","interval","cooldown"]);
  assert.match(steps[1].note,/laufen und gehen/);
  assert.deepEqual(plain(app.resolvedWorkoutSteps(pw)),steps);
  const recs=plain(app.fitWorkoutStepRecords(pw));
  assert.deepEqual(recs.map(r=>r.durationValue),[300000,1200000,300000]);
  assert.match(recs[1].name,/laufen und gehen/);
  assert.equal(app.stepSeconds(steps),1800);
  assert.ok(app.checkCoachLandSteps({...pw,duration_min:25}).error);
  assert.ok(app.checkCoachLandSteps({...pw,description:"10 min ruhig, dann 20 min zügig"}).error);
  assert.ok(app.checkCoachLandSteps({...pw,steps:defaults({...pw,description:""})}).error);
  assert.equal(app.applyPlanSuggestion([{...pw,id:"a"}],{action:"reduce_duration",workoutId:"a",duration_min:20}),null);
});

test("Wochenplan prüft Zeit inklusive Wiederholungen und übernimmt konkrete Schritte",()=>{
  vm.runInContext(fs.readFileSync(path.join(ROOT,"js/ai/ollama.js"),"utf8"),app);
  const date="2026-10-12";
  const steps=[{type:"warmup",duration_min:5,note:"Gehen"},{type:"repeat",count:5,steps:[
    {type:"interval",duration_min:3,note:"Laufen"},{type:"recovery",duration_min:1,note:"Gehen"}]},
    {type:"cooldown",duration_min:5,note:"Ausgehen"}];
  const parse = duration_min => app.parsePlanResponse(JSON.stringify({workouts:[
    {date,sport:"Laufen",duration_min,steps,title:"Laufband",intensity:"leicht",description:"Locker bleiben."}]}),[date]);
  const pw=app.buildPlannedWorkout({...parse(30)[0],source:"ai"});
  assert.equal(app.stepSeconds(app.plannedWorkoutSteps(pw)),1800);
  assert.equal(pw.steps[1].steps[1].note,"Gehen");
  assert.throws(()=>parse(25),/Keine gültigen Trainingsvorschläge/);
  assert.ok(app.checkCoachLandSteps({sport:"Laufen",duration_min:30,steps:[{type:"interval",duration_min:30,target:{kind:"power_zone",zone:2}}]}).error);
});
