// Tests für die Schwimm-Auswertung je Intervall und das Zugfrequenz-Training
// (js/analytics/swim-intervals.js) sowie deren Weg in die KI-Prompts.
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({
  Date, Math, Number, String, Object, Array, JSON, Set, console,
  DATA: [], goals: [], plannedWorkouts: [], athleteProfile: { swimEquipment: ["pullbuoy", "board"] },
  sportGroup: s => s,
  paceToSeconds: s => { if (!s) return null; const [m, x] = String(s).split(":"); return Number(m) * 60 + Number(x); },
  localDateStr: d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
});
["js/data/swim-drills.js", "js/analytics/swim-technique.js", "js/analytics/swim-intervals.js"].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
const run = code => JSON.parse(JSON.stringify(vm.runInContext(code, app)));
const runRaw = code => vm.runInContext(code, app);

// 4 Stufen à 4×25 m: 26, 30, 34, 38 Züge/min. Über 34 kaum schneller.
const STEPS = [
  { rate: 26, sec: 30, strokes: 13, hr: 128 },
  { rate: 30, sec: 28, strokes: 14, hr: 134 },
  { rate: 34, sec: 27, strokes: 16, hr: 141 },
  { rate: 38, sec: 26.8, strokes: 18, hr: 150 },
];
function rateSession({ withLaps = true, title = "Zugfrequenz Technik", date = "2026-12-03T18:00:00" } = {}) {
  const lengths = [], laps = [];
  STEPS.forEach((s, k) => {
    for (let i = 0; i < 4; i++) lengths.push({ duration_s: s.sec + (i === 3 ? 0.4 : 0), strokes: s.strokes, stroke_rate: s.rate, swolf: Math.round(s.sec + s.strokes), stroke_type: "Kraul" });
    laps.push({ n: laps.length + 1, dur_s: s.sec * 4, dist_m: 100, hr: s.hr, max_hr: s.hr + 5 });
    if (k < STEPS.length - 1) laps.push({ n: laps.length + 1, dur_s: 30, dist_m: 0 });
  });
  return { file: "rate", sport: "Schwimmen", title, date, _date: new Date(date), distance_km: 0.4, lengths, laps: withLaps ? laps : null, avg_swolf: 43, avg_stroke_rate: 32 };
}

test("Intervalle aus Runden: 4 Intervalle mit Pace, SWOLF, Zügen, Zuglänge, Puls, Pause", () => {
  app.__w = rateSession();
  const r = run("swimIntervals(__w)");
  assert.strictEqual(r.pool, 25);
  assert.strictEqual(r.by, "laps");
  assert.strictEqual(r.intervals.length, 4);
  const i1 = r.intervals[0];
  assert.strictEqual(i1.lengths, 4);
  assert.strictEqual(i1.rate, 26);
  assert.strictEqual(i1.spl, 13);
  assert.strictEqual(i1.swolf, 43);
  assert.strictEqual(i1.dps, Math.round(25 / 13 * 100) / 100);
  assert.strictEqual(i1.hr, 128);
  assert.strictEqual(i1.rest_s, 30);
  assert.strictEqual(r.intervals[3].rest_s, null);
});

test("Ohne Runden: Intervalle über Frequenzsprünge", () => {
  app.__w = rateSession({ withLaps: false });
  const r = run("swimIntervals(__w)");
  assert.strictEqual(r.by, "rate");
  assert.deepStrictEqual(r.intervals.map(i => i.rate), [26, 30, 34, 38]);
});

test("Zugfrequenz-Training: Erkennung, effizienteste Frequenz, Grenze, Zielbereich", () => {
  app.__w = rateSession();
  const a = run("swimRateAnalysis(__w, { usualRate: 27 })");
  assert.ok(a.isRateSession);
  assert.match(a.reason, /Zugfrequenz Technik/);
  assert.strictEqual(a.best.rate, 30);         // SWOLF 42 am niedrigsten
  assert.strictEqual(a.fastest.rate, 38);
  assert.strictEqual(a.flatAbove, 34);         // 34 -> 38 bringt nur 0,2 s/100 m je Zug/min
  assert.deepStrictEqual(a.range, [30, 34]);
  assert.ok(a.paceSlope < 0, "höhere Frequenz = schneller");
  assert.ok(a.splSlope > 0, "höhere Frequenz = mehr Züge pro Bahn");
  assert.ok(a.dpsSlope < 0, "höhere Frequenz = kürzerer Zug");
  assert.ok(a.hrSlope > 0);
});

test("Ohne Stichwort: Erkennung über die Spanne der Frequenzen; gleichmäßige Einheit zählt nicht", () => {
  app.__w = rateSession({ title: "Schwimmen" });
  assert.ok(run("swimRateAnalysis(__w, { usualRate: null })").isRateSession);
  const even = rateSession({ title: "Schwimmen" });
  even.lengths.forEach(l => { l.stroke_rate = 30; });
  app.__w = even;
  assert.strictEqual(run("swimRateAnalysis(__w, { usualRate: null })").isRateSession, false);
});

test("Kontextzeilen: Intervalle mit SWOLF, Stufen, Ergebnis und Vergleich", () => {
  app.__w = rateSession();
  app.__cmp = [{ avg_swolf: 46, avg_stroke_rate: 28 }, { avg_swolf: 45, avg_stroke_rate: 27 }];
  const text = runRaw("swimIntervalContextLines(__w, __cmp)").join("\n");
  assert.match(text, /I1 4×25 m 2:00\/100m 26 Züge\/min 13 Züge\/25 m SWOLF 43/);
  assert.match(text, /HF 128\/133/);
  assert.match(text, /danach 30 s Pause/);
  assert.match(text, /SWOLF je Intervall: bester 42 \(I2\)/);
  assert.match(text, /Ø SWOLF früher 45,5 \(diese Einheit 43, besser/);
  assert.match(text, /ZUGFREQUENZ-TECHNIKTRAINING erkannt/);
  assert.match(text, /effizienteste Frequenz \(niedrigster SWOLF 42\): 30\/min/);
  assert.match(text, /ab 34\/min schon fast so schnell wie maximal/);
  assert.match(text, /Direkte Vergleiche zwischen Intervallen/);
  assert.match(text, /Zielbereich daraus: 30–34 Züge\/min/);
  assert.match(text, /Frequenz stieg im Lauf der Einheit an/);
});

test("Letztes Zugfrequenz-Training als Zeile für Coach und Plan", () => {
  app.__lw = rateSession();
  const l = runRaw(`latestSwimRateSessionLine([__lw], new Date("2026-12-04T12:00:00"))`);
  assert.match(l, /Letztes Zugfrequenz-Training \(3\.12\.2026\): getestet 26–38 Züge\/min; effizienteste Frequenz 30\/min/);
  assert.match(l, /Zielbereich 30–34/);
  assert.strictEqual(runRaw(`latestSwimRateSessionLine([__lw], new Date("2027-03-01T12:00:00"))`), "");
});

test("Prompt: Zugfrequenz-Regel und längeres Limit nur bei Zugfrequenz-Training", () => {
  const ctx = vm.createContext({ console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/ai/prompts.js"), "utf8"), ctx, { filename: "prompts.js" });
  ctx.buildWorkoutAnalysisContext = () => "Intervalle aus den Bahnen der Uhr ...\nZUGFREQUENZ-TECHNIKTRAINING erkannt";
  const p = vm.runInContext("buildWorkoutAnalysisPrompt({}, [])", ctx);
  assert.match(p, /genau drei kurzen Absätzen/);
  assert.match(p, /Keine Aufzählung aller Intervalle/);
  assert.match(p, /max\. ca\. 120 Wörter/);
  ctx.buildWorkoutAnalysisContext = () => "Intervalle aus den Bahnen der Uhr ...";
  const p2 = vm.runInContext("buildWorkoutAnalysisPrompt({}, [])", ctx);
  assert.doesNotMatch(p2, /ZUGFREQUENZ-TECHNIKTRAINING - darum/);
  assert.match(p2, /Keine Auflistung aller Intervalle/);
  ctx.buildWorkoutAnalysisContext = () => "Diese Einheit: Laufen";
  assert.match(vm.runInContext("buildWorkoutAnalysisPrompt({}, [])", ctx), /max\. ca\. 220 Wörter/);
});

test("Workout-Auswertung: Kontext enthält Intervalle und Zugfrequenz-Auswertung statt nur der Runden", () => {
  const ctx = vm.createContext({ window: {}, console });
  ["js/utils/dates.js", "js/utils/formatting.js", "js/data/swim-drills.js", "js/analytics/swim-technique.js", "js/analytics/swim-intervals.js", "js/ai/context-extras.js", "js/ai/context-builder.js"]
    .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  Object.assign(ctx, {
    DATA: [], plannedWorkouts: [], athleteProfile: {}, goals: [],
    sportGroup: s => s, isIndoorRide: () => false, effectiveElevationGainM: () => null,
    comparisonGroupLabel: () => "Schwimmen (Becken)", averageComparisonStat: () => null, paceOrSpeedSeconds: () => null,
    cadenceComparisonLine: () => "", computeTrainingLoadStats: () => null, computeNegSplitPercent: () => null,
  });
  ctx.__w = rateSession();
  const text = vm.runInContext("buildWorkoutAnalysisContext(__w, [])", ctx);
  assert.match(text, /Intervalle aus den Bahnen der Uhr \(25-m-Becken, nach den Runden der Uhr/);
  assert.match(text, /ZUGFREQUENZ-TECHNIKTRAINING erkannt/);
  assert.match(text, /Vergleichsgruppe: keine ähnlichen früheren Einheiten/);
  assert.doesNotMatch(text, /Runden\/Intervalle \(/);
});

test("Mehr Tiefe: Soll-Frequenzen aus dem Plan, Gleichmäßigkeit, Meter pro Herzschlag", () => {
  assert.deepStrictEqual(run(`swimTargetRates("4×100 m mit 26, 30, 34 und 38 Zügen/min")`), [26, 30, 34, 38]);
  assert.deepStrictEqual(run(`swimTargetRates("Tempo Trainer auf 32 spm, dann 36 Z/min")`), [32, 36]);
  assert.deepStrictEqual(run(`swimTargetRates("400 m locker, 4x50 m")`), []);
  app.plannedWorkouts = [{ date: "2026-12-03", sport: "Schwimmen", title: "Technik", description: "4×100 m Zugfrequenz 26, 30, 34, 36 Züge/min" }];
  app.__w = rateSession({ title: "Schwimmen" });
  const a = run("swimRateAnalysis(__w, { usualRate: null })");
  assert.deepStrictEqual(a.targets, [26, 30, 34, 36]);
  assert.deepStrictEqual(a.targetCheck.map(c => c.diff), [0, 0, 0, 2]);
  assert.ok(a.steps[0].mPerBeat > 0);
  const text = runRaw("swimIntervalContextLines(__w, [], swimRateAnalysis(__w, { usualRate: null }))").join("\n");
  assert.match(text, /Soll-Ist Zugfrequenz .*I4 Soll 36 Ist 38.*I4 zu hoch/);
  assert.match(text, /m\/Herzschlag/);
  app.plannedWorkouts = [];
});

test("Echte Uhr-Datei (nachgebaut): Einschwimmen raus, Technikbahnen ohne SWOLF, direkter Vergleich", () => {
  const { sampleSwimFit } = require("./fit-builder");
  const ctx = vm.createContext({ console, Math, Date, JSON, DataView, ArrayBuffer, Uint8Array, BigInt, String, Number, Object, Array, Set, Map, Error, DATA: [], plannedWorkouts: [], sportGroup: s => s });
  ["js/data/fit-parser.js", "js/analytics/swim-intervals.js"].forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  const b = sampleSwimFit();
  ctx.__buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  vm.runInContext("__w = buildWorkoutFromParsed('s.fit', parseFitArrayBuffer(__buf)); __w._date = new Date(__w.date)", ctx);
  const a = JSON.parse(JSON.stringify(vm.runInContext("swimRateAnalysis(__w, { usualRate: 18 })", ctx)));
  assert.strictEqual(a.by, "laps");
  assert.deepStrictEqual(a.intervals.map(i => i.kind), ["Kraul", "Beine/Übung", "Kraul", "Kraul", "Kraul", "Kraul"]);
  assert.strictEqual(a.intervals[0].role, "Einschwimmen");
  assert.strictEqual(a.intervals[1].swolf, null);
  assert.strictEqual(a.intervals[2].restMaxHr, 146);           // Puls-Spitze erst in der Pause
  assert.ok(a.isRateSession);
  assert.deepStrictEqual(a.steps.map(s => s.rate), [16, 19, 22, 25]);
  assert.strictEqual(a.best.rate, 19);
  assert.strictEqual(a.sweetSpot.rate, 22);
  assert.deepStrictEqual(a.range, [19, 22]);
  const text = vm.runInContext("swimIntervalContextLines(__w, [], swimRateAnalysis(__w, { usualRate: 18 }))", ctx).join("\n");
  assert.match(text, /I5 \(22\/min\) und I6 \(25\/min\) fast gleich schnell .*Ø Puls 152 gegen 166.*→ I5 \(22\/min\) war bei gleichem Tempo sparsamer/);
  assert.match(text, /I1 4×25 m \(Einschwimmen\)/);
});
