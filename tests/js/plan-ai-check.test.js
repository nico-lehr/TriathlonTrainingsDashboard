// Tests für die Regelprüfung von KI-Plänen (checkedPlanFromAi,
// js/ai/ollama.js), die Regeln als Prompt-Text (planRulesText,
// js/analytics/plan-rules.js) und den Zahlen-Schutz der Empfehlungen
// (parseOutlookResponse, js/ai/ollama.js). Die KI-Anfrage ist gemockt.
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const SCRIPTS = ["js/data/race-formats.js", "js/utils/dates.js", "js/utils/formatting.js", "js/analytics/training-load.js", "js/analytics/plan-rules.js", "js/analytics/periodization.js",
  "js/data/planned-workouts.js", "js/ai/ollama.js"];

const app = vm.createContext({
  DATA: [], window: {}, setTimeout: () => 0, clearTimeout: () => {},
  apiCall: () => Promise.resolve({}), storeGet: () => null, storeSet: () => {},
  goals: [], // sonst js/data/goals.js
});
SCRIPTS.forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
const run = code => vm.runInContext(code, app);
const plain = x => JSON.parse(JSON.stringify(x));

/* ---------- Testdaten (wie plan-rules.test.js: Montag, 12.10.2026) ---------- */

const TODAY = new Date(2026, 9, 12, 9, 0);
const day = n => run(`localDateStr(new Date(2026, 9, ${12 + n}))`);
const TRIATHLON = { id: "g1", name: "Ironman 70.3", sport: "Triathlon", date: "2027-06-13", isPrimary: true };

let nextId = 1;
const pw = (date, sport, duration_min, intensity) =>
  ({ id: "pw" + nextId++, date, sport, title: `${sport} ${intensity}`, duration_min, intensity, status: "geplant", goalId: "g1" });

// Saubere Woche (Mo frei, 1 harte Einheit) - wie cleanWeek() in plan-rules.test.js.
const cleanWeek = () => [
  pw(day(1), "Schwimmen", 45, "leicht"), pw(day(2), "Laufen", 50, "hart"), pw(day(3), "Rad", 60, "leicht"),
  pw(day(4), "Schwimmen", 40, "leicht"), pw(day(5), "Rad", 120, "leicht"), pw(day(6), "Laufen", 60, "leicht"),
];
// KI-Vorschlag mit zwei harten Tagen hintereinander (Mi + Do).
const hardInRowWeek = () => { const w = cleanWeek(); w[2] = pw(day(3), "Rad", 60, "hart"); return w; };

const validate = list => app.validatePlan(list, [], null, null, { today: TODAY, acwr: 1.0, goal: TRIATHLON });
const fix = (list, s) => app.applyPlanSuggestion(list, s, { goalId: "g1", source: "ai" });

// Gemockte KI: liefert der Reihe nach die Vorschläge aus `answers` und merkt
// sich, mit welchen Verstößen sie gefragt wurde.
function mockAsk(answers, base = []) {
  const calls = [];
  const ask = async violations => {
    calls.push(plain(violations));
    const proposal = answers[Math.min(calls.length, answers.length) - 1]();
    return { base, list: [...base, ...proposal] };
  };
  return { ask, calls };
}
const blocksOf = list => plain(validate(list)).filter(v => v.severity === "block");

/* ---------- checkedPlanFromAi ---------- */

test("sauberer Vorschlag: eine KI-Anfrage, unverändert übernommen", async () => {
  const { ask, calls } = mockAsk([cleanWeek]);
  const r = plain(await app.checkedPlanFromAi({ ask, validate, fix }));
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0], []);
  assert.strictEqual(r.attempts, 1);
  assert.deepStrictEqual(r.corrected, []);
  assert.strictEqual(r.list.length, 6);
  assert.deepStrictEqual(blocksOf(r.list), []);
});

test("block-Verstoß wird automatisch behoben, ohne zweite KI-Anfrage", async () => {
  const { ask, calls } = mockAsk([hardInRowWeek]);
  const r = plain(await app.checkedPlanFromAi({ ask, validate, fix }));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(r.attempts, 1);
  assert.strictEqual(r.corrected.length, 1);
  assert.match(r.corrected[0], /Verschiebe|locker/);
  assert.deepStrictEqual(blocksOf(r.list), [], "kein block im gespeicherten Plan");
  assert.ok(r.violations.every(v => v.severity === "warn"));
});

test("nicht behebbar: zweite KI-Anfrage bekommt die Verstoß-Texte", async () => {
  const noFix = () => null; // Korrektur greift nicht -> KI muss nachbessern
  const { ask, calls } = mockAsk([hardInRowWeek, cleanWeek]);
  const r = plain(await app.checkedPlanFromAi({ ask, validate, fix: noFix }));
  assert.strictEqual(calls.length, 2);
  assert.ok(calls[1].length >= 1 && calls[1].every(v => v.severity === "block"));
  assert.match(calls[1][0].text, /harte Tage hintereinander/);
  assert.strictEqual(r.attempts, 2);
  assert.deepStrictEqual(blocksOf(r.list), []);
});

test("nach 2 Versuchen noch block: nichts speichern, Verstöße zurückgeben", async () => {
  const { ask, calls } = mockAsk([hardInRowWeek, hardInRowWeek]);
  const r = plain(await app.checkedPlanFromAi({ ask, validate, fix: () => null }));
  assert.strictEqual(calls.length, 2, "höchstens 2 KI-Anfragen");
  assert.strictEqual(r.list, null);
  assert.ok(r.violations.length && r.violations.every(v => v.severity === "block"));
});

test("Verstöße, die es vorher schon gab, blockieren den neuen Vorschlag nicht", async () => {
  const base = [pw(day(2), "Laufen", 50, "hart"), pw(day(3), "Rad", 60, "hart")]; // schon vorher hart/hart
  const nextWeek = () => [pw(day(8), "Schwimmen", 45, "leicht"), pw(day(9), "Laufen", 40, "leicht")];
  const { ask } = mockAsk([nextWeek], base);
  const r = plain(await app.checkedPlanFromAi({ ask, validate, fix }));
  assert.strictEqual(r.attempts, 1);
  assert.deepStrictEqual(r.corrected, []);
  assert.strictEqual(r.list.length, 4);
});

test("Fehler der KI-Anfrage (z.B. kein gültiges JSON) werden nicht verschluckt", async () => {
  const ask = async () => { throw new Error("Antwort war kein gültiges JSON."); };
  await assert.rejects(app.checkedPlanFromAi({ ask, validate, fix }), /kein gültiges JSON/);
});

/* ---------- planRulesText ---------- */

test("planRulesText: Zahlen kommen aus den Konstanten des Regelwerks", () => {
  const text = app.planRulesText(TRIATHLON);
  const c = run(`({ hardMin: PLAN_HARD_MIN_DURATION, maxHard: PLAN_MAX_HARD_PER_WEEK, easy: PLAN_EASY_SHARE_TARGET,
    free: PLAN_MIN_FREE_DAYS, inc: PLAN_MAX_WEEKLY_INCREASE, deloadEvery: PLAN_DELOAD_EVERY_WEEKS, deload: PLAN_DELOAD_REDUCTION,
    acwr: PLAN_ACWR_LIMIT, hrv: PLAN_HRV_DROP_PCT, rhr: PLAN_RHR_RISE_BPM })`);
  [`${c.hardMin} Minuten`, `Höchstens ${c.maxHard} harte`, `${Math.round(c.easy * 100)} %`, `Mindestens ${c.free} freier Tag`,
    `${Math.round(c.inc * 100)} %`, `Nach ${c.deloadEvery - 1} Aufbauwochen`, `${Math.round(c.deload * 100)} % weniger`,
    `über ${String(c.acwr).replace(".", ",")}`, `${c.hrv} % unter`, `${c.rhr} Schläge`, "Schwimmen, Rad, Laufen"]
    .forEach(part => assert.ok(text.includes(part), `fehlt: ${part}\n${text}`));
  assert.ok(!app.planRulesText(null).includes("Sportart des Ziels"), "ohne Ziel keine Ziel-Sportarten-Regel");
  // Periodisierung: Zahlen aus periodization.js, nur mit Zieldatum
  const p = run(`({ t1: PERIOD_TAPER_FACTORS[1], t0: PERIOD_TAPER_FACTORS[0], rec: PERIOD_RECOVERY_FACTOR, days: PERIOD_RECOVERY_DAYS })`);
  [`${Math.round(p.t1 * 100)} %, ${Math.round(p.t0 * 100)} % und ${Math.round(p.rec * 100)} %`, `In den ${p.days} Tagen nach dem Wettkampf nur "leicht"`]
    .forEach(part => assert.ok(text.includes(part), `fehlt: ${part}\n${text}`));
  assert.ok(!app.planRulesText({ ...TRIATHLON, date: null }).includes("Taper"), "ohne Zieldatum keine Taper-Regel");
});

/* ---------- Empfehlungen: Zahlen nur aus dem Prompt ---------- */

const PROMPT = "Form (TSB) +5,2: frisch / gut erholt\nBelastungsverhältnis (ACWR) 1,15: optimaler Bereich\nWettkampf in 34 Wochen (240 Tage)\nHRV (Garmin, 11.10.): -8 %";

test("parseOutlookResponse: Sätze mit erfundenen Zahlen fliegen aus der Begründung", () => {
  const raw = JSON.stringify({
    heute: { empfehlung: "Locker 45 min laufen.", begruendung: "Dein ACWR liegt bei 1.15 und die HRV ist 8 % unter dem Mittel. Du hast 42 % mehr Umfang als sonst." },
    diese_woche: { empfehlung: "Plan so umsetzen.", begruendung: "Der Wettkampf ist noch 34 Wochen entfernt, die Form ist mit +5,2 gut." },
    naechste_woche: { empfehlung: "Etwas mehr Umfang.", begruendung: "Seit dem 11.10. bist du gut erholt." },
  });
  const r = plain(app.parseOutlookResponse("Hier: " + raw, PROMPT));
  assert.strictEqual(r.heute.begruendung, "Dein ACWR liegt bei 1.15 und die HRV ist 8 % unter dem Mittel.");
  assert.strictEqual(r.heute.empfehlung, "Locker 45 min laufen.");
  assert.strictEqual(r.diese_woche.begruendung, "Der Wettkampf ist noch 34 Wochen entfernt, die Form ist mit +5,2 gut.");
  assert.strictEqual(r.naechste_woche.begruendung, "Seit dem 11.10. bist du gut erholt.");
});

test("parseOutlookResponse: kaputte oder leere Antworten werden gemeldet", () => {
  assert.throws(() => app.parseOutlookResponse("kein json", PROMPT), /kein gültiges JSON/);
  assert.throws(() => app.parseOutlookResponse("{}", PROMPT), /Keine Empfehlungen/);
  const partial = plain(app.parseOutlookResponse(JSON.stringify({ heute: { empfehlung: "Ruhetag." } }), PROMPT));
  assert.deepStrictEqual(partial.diese_woche, { empfehlung: "", begruendung: "" });
});

/* ---------- "Sag dem Coach Bescheid" (replanFromCoachNote) ---------- */

test("Coach-Nachricht: offene Einheiten der nächsten 7 Tage werden ersetzt, Erledigtes bleibt, Rückgängig stellt alles her", async () => {
  const today = run("todayStr()");
  const plus = n => run(`(() => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() + ${n}); return localDateStr(d); })()`);
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = () => ""; buildPlanRulesPrompt = () => ""; buildPlanRetryPrompt = () => "";
    buildCoachNotePrompt = (note, old) => { globalThis.__note = note; globalThis.__old = old.map(p => p.title); return ""; };
    planRuleViolations = () => [];`);
  run(`replacePlannedWorkouts(${JSON.stringify([
    { id: "a", date: today, sport: "Rad", title: "Rad heute", duration_min: 90, status: "geplant", goalId: "g1" },
    { id: "b", date: today, sport: "Laufen", title: "Lauf erledigt", duration_min: 30, status: "erledigt", goalId: "g1" },
    { id: "c", date: plus(10), sport: "Rad", title: "Später", duration_min: 60, status: "geplant", goalId: "g1" },
  ])})`);
  run(`callAiText = async () => JSON.stringify({ antwort: "Schwimmen ist drin.", workouts: [
    { date: "${today}", sport: "Schwimmen", title: "Schwimmen", duration_min: 45, intensity: "leicht", description: "locker" },
    { date: "${plus(1)}", sport: "Rad", title: "Rad verschoben", duration_min: 90, intensity: "leicht", description: "Z2" }] })`);
  await run(`replanFromCoachNote("Heute 45 min schwimmen").then(r => { globalThis.__res = r; })`);
  assert.strictEqual(run("__note"), "Heute 45 min schwimmen");
  assert.deepStrictEqual(plain(run("__old")), ["Rad heute"]);
  assert.strictEqual(run("__res.reply"), "Schwimmen ist drin.");
  const titles = plain(run("plannedWorkouts.map(p => p.title)")).sort();
  assert.deepStrictEqual(titles, ["Lauf erledigt", "Rad verschoben", "Schwimmen", "Später"]);
  run("__res.undo()");
  assert.deepStrictEqual(plain(run("plannedWorkouts.map(p => p.id)")), ["a", "b", "c"]);
});

test("Coach-Nachricht im sparsamen Format: nur geänderte Tage kommen zurück, die übrigen bleiben", async () => {
  const today = run("todayStr()");
  const plus = n => run(`(() => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() + ${n}); return localDateStr(d); })()`);
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = () => ""; buildPlanRulesPrompt = () => ""; buildPlanRetryPrompt = () => "";
    buildCoachNotePrompt = () => ""; planRuleViolations = () => [];`);
  run(`replacePlannedWorkouts(${JSON.stringify([
    { id: "a", date: today, sport: "Rad", title: "Rad heute", duration_min: 90, status: "geplant", goalId: "g1" },
    { id: "d", date: plus(2), sport: "Laufen", title: "Lauf bleibt", duration_min: 50, status: "geplant", goalId: "g1" },
    { id: "e", date: plus(3), sport: "Rad", title: "Rad fällt weg", duration_min: 60, status: "geplant", goalId: "g1" },
  ])})`);
  // Heute geändert (Schwimmen statt Rad), übermorgen+1 wird frei, der Rest bleibt
  run(`callAiText = async () => JSON.stringify({ antwort: "Erledigt.", geaenderte_tage: ["${today}", "${plus(3)}"], workouts: [
    { date: "${today}", sport: "Schwimmen", title: "Schwimmen", duration_min: 45, intensity: "leicht", description: "locker" }] })`);
  await run(`replanFromCoachNote("Heute schwimmen, Do frei").then(r => { globalThis.__res = r; })`);
  const titles = plain(run("plannedWorkouts.map(p => p.title)")).sort();
  assert.deepStrictEqual(titles, ["Lauf bleibt", "Schwimmen"]);
  run("__res.undo()");
  assert.deepStrictEqual(plain(run("plannedWorkouts.map(p => p.id)")).sort(), ["a", "d", "e"]);
});

// Fehler aus der Praxis (2.5.52): "heute 45 min schwimmen" an einem Ruhetag.
// Danach war die Woche ohne freien Tag; die Ruhetag-Regel strich den Tag mit
// den wenigsten Minuten - genau das neue Schwimmen. Der Coach meldete
// "erledigt", im Kalender stand nichts.
test("Coach-Nachricht: gewünschtes Training am Ruhetag bleibt, auch wenn die Woche dadurch voll ist", async () => {
  const today = run("todayStr()");
  const monday = run("localDateStr(weekStart(new Date()))");
  const week = [0, 1, 2, 3, 4, 5, 6].map(i => run(`planShiftDay("${monday}", ${i})`));
  // Jeder Tag der Woche außer heute hat Training (vorher erledigt, danach geplant)
  const plan = week.filter(d => d !== today).map((d, i) => ({ id: "w" + i, date: d, sport: "Laufen", title: "Lauf " + d,
    duration_min: 60, intensity: "leicht", status: d < today ? "erledigt" : "geplant", goalId: "g1" }));
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = () => ""; buildPlanRulesPrompt = () => ""; buildPlanRetryPrompt = () => ""; buildCoachNotePrompt = () => "";
    planRuleViolations = (list, o) => validatePlan(list, [], null, null, { acwr: 1.0, ...o });`);
  run(`replacePlannedWorkouts(${JSON.stringify(plan)})`);
  run(`callAiText = async () => JSON.stringify({ antwort: "Ich habe dir heute 45 min Schwimmen eingetragen.", geaenderte_tage: ["${today}"], workouts: [
    { date: "${today}", sport: "Schwimmen", title: "Schwimmen locker", duration_min: 45, intensity: "leicht", description: "locker" }] })`);
  await run(`replanFromCoachNote("Heute 45 min schwimmen").then(r => { globalThis.__res = r; })`);
  const swim = plain(run(`plannedWorkouts.filter(p => p.date === "${today}")`));
  assert.strictEqual(swim.length, 1, "das gewünschte Schwimmen steht im Plan");
  assert.strictEqual(swim[0].sport, "Schwimmen");
  assert.strictEqual(swim[0].requested, true);
  // Ist die Woche danach voll, sagt der Coach das ehrlich dazu
  const res = plain(run("({ reply: __res.reply, hints: __res.hints })"));
  const full = week.every(d => plain(run(`plannedWorkouts.filter(p => p.date === "${d}" && p.status !== "uebersprungen")`)).length);
  if (full) assert.ok(res.hints.some(h => /jeden Tag Training/.test(h)), JSON.stringify(res.hints));
  else assert.ok(res.hints.some(h => /Zusätzlich angepasst/.test(h)), JSON.stringify(res.hints));
  // Auch der tägliche Plan-Check (dieselbe Regel ohne protectIds) streicht es nicht
  const blocks = plain(run("planRuleViolations(plannedWorkouts)")).filter(v => v.severity === "block" && v.rule === "rest_day");
  blocks.forEach(b => assert.ok(!b.suggestion.workoutIds.includes(swim[0].id)));
});

// Fehler aus der Praxis (3.0.3): "heute ZUSÄTZLICH Schwimmen" an einem Tag, an
// dem schon Schwimmen geplant war. Die KI schickte beide Einheiten, das
// Dashboard warf die zweite als "doppelt" weg - "erstellt", aber nichts im
// Kalender. Außerdem schnitt das Feld die Nachricht nach 500 Zeichen ab.
test("Coach-Nachricht: zusätzliche Einheit derselben Sportart am selben Tag bleibt, lange Beschreibung vollständig", async () => {
  const today = run("todayStr()");
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = () => ""; buildPlanRulesPrompt = () => ""; buildPlanRetryPrompt = () => "";
    buildCoachNotePrompt = note => { globalThis.__note = note; return ""; }; planRuleViolations = () => [];`);
  run(`replacePlannedWorkouts(${JSON.stringify([
    { id: "s", date: today, sport: "Schwimmen", title: "Lockeres Schwimmen", duration_min: 45, intensity: "leicht", status: "geplant", goalId: "g1" },
  ])})`);
  const longDesc = "Test 8×50 m: " + Array.from({ length: 8 }, (_, i) => `${i + 1}) ${27 + 3 * i} Züge/min`).join("\n") + "\n" + "x".repeat(700);
  run(`callAiText = async () => JSON.stringify({ antwort: "Ist drin.", geaenderte_tage: ["${today}"], workouts: [
    { date: "${today}", sport: "Schwimmen", title: "Lockeres Schwimmen", duration_min: 45, intensity: "leicht", description: "locker" },
    { date: "${today}", sport: "Schwimmen", title: "Zugfrequenz-Test 8×50 m", duration_min: 35, intensity: "mittel", distance_m: 900, description: ${JSON.stringify(longDesc)} }] })`);
  const note = "Heute ZUSÄTZLICH: " + "y".repeat(1200);
  await run(`replanFromCoachNote(${JSON.stringify(note)}).then(r => { globalThis.__res = r; })`);
  assert.strictEqual(run("__note").length, note.length, "lange Nachricht kommt vollständig beim Coach an");
  const swims = plain(run(`plannedWorkouts.filter(p => p.date === "${today}")`));
  assert.deepStrictEqual(swims.map(p => p.title).sort(), ["Lockeres Schwimmen", "Zugfrequenz-Test 8×50 m"]);
  assert.strictEqual(swims.find(p => p.title.startsWith("Zug")).description, longDesc.replace(/\\n/g, "\n"));
  assert.deepStrictEqual(plain(run("__res.hints")), []);
});

// Fehler aus der Praxis (3.0.4): Der Test mit festen Zugzahlen stand im
// Kalender, auf der Uhr aber die Standard-Vorlage (Technikblock + 8 × 50 m
// ohne Zugzahlen). Ein genauer Ablauf des Coaches muss 1:1 auf die Uhr.
test("Coach-Nachricht: genauer Ablauf (steps) kommt 1:1 auf die Uhr, ohne Technikblock", async () => {
  const today = run("todayStr()");
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = () => ""; buildPlanRulesPrompt = () => ""; buildPlanRetryPrompt = () => "";
    buildCoachNotePrompt = () => ""; planRuleViolations = () => [];`);
  run(`replacePlannedWorkouts([])`);
  const spm = [30, 33, 36, 39, 42, 45, 48, 51];
  const steps = [
    { type: "warmup", distance_km: 0.2, stroke: "free", note: "Einschwimmen · locker" },
    { type: "rest", duration_min: 0.5, note: "Pause · Tempo Trainer einstellen" },
    ...spm.flatMap((z, i) => [
      { type: "interval", distance_km: 0.05, stroke: "free", note: `50 m #${i + 1} · ${z} Züge/min` },
      { type: "rest", duration_min: 0.5, note: "Pause · Züge zählen, neu einstellen" }]),
    { type: "cooldown", distance_km: 0.1, stroke: "any", note: "Ausschwimmen · locker" },
  ];
  run(`callAiText = async () => JSON.stringify({ antwort: "Ist drin.", workouts: [
    { date: "${today}", sport: "Schwimmen", title: "Zugfrequenz-Test", duration_min: 30, intensity: "mittel", distance_m: 700, description: "Test", drills: ["torpedo"], steps: ${JSON.stringify(steps)} }] })`);
  await run(`replanFromCoachNote("Genauer Ablauf: 8 × 50 m mit 30 bis 51 Zügen pro Minute").then(r => { globalThis.__res = r; })`);
  const onWatch = plain(run(`plannedWorkoutSteps(plannedWorkouts.find(p => p.title === "Zugfrequenz-Test"))`));
  const intervals = onWatch.filter(x => x.type === "interval");
  assert.deepStrictEqual(intervals.map(x => x.note), spm.map((z, i) => `50 m #${i + 1} · ${z} Züge/min`));
  assert.ok(!onWatch.some(x => x.type === "repeat" || /Torpedo/.test(x.note || "")), "kein automatischer Technikblock");
  assert.strictEqual(run(`plannedSwimMeters(plannedWorkouts.find(p => p.title === "Zugfrequenz-Test"))`), 700);
  assert.deepStrictEqual(plain(run("__res.hints")), []);
});

test("Coach-Nachricht: fehlerhafter Ablauf -> Einheit bleibt, Standardablauf, Hinweis in der Antwort", async () => {
  const today = run("todayStr()");
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = () => ""; buildPlanRulesPrompt = () => ""; buildPlanRetryPrompt = () => "";
    buildCoachNotePrompt = () => ""; planRuleViolations = () => [];`);
  run(`replacePlannedWorkouts([])`);
  run(`callAiText = async () => JSON.stringify({ antwort: "Ist drin.", workouts: [
    { date: "${today}", sport: "Schwimmen", title: "Test", duration_min: 30, intensity: "mittel", description: "x",
      steps: [{ type: "sprint", distance_km: 0.05 }] }] })`);
  await run(`replanFromCoachNote("Genauer Ablauf bitte").then(r => { globalThis.__res = r; })`);
  const p = plain(run(`plannedWorkouts.find(p => p.title === "Test")`));
  assert.ok(p && !p.steps, "Einheit da, ohne kaputten Ablauf");
  assert.ok(plain(run("__res.hints")).some(h => /Ablauf für die Uhr bei „Test“ war fehlerhaft/.test(h)));
});

test("Coach-Nachricht: verworfene Vorschläge stehen in der Antwort (nie still \"erstellt\")", async () => {
  const today = run("todayStr()");
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = () => ""; buildPlanRulesPrompt = () => ""; buildPlanRetryPrompt = () => "";
    buildCoachNotePrompt = () => ""; planRuleViolations = () => [];`);
  run(`replacePlannedWorkouts([])`);
  run(`callAiText = async () => JSON.stringify({ antwort: "Erstellt.", workouts: [
    { date: "${today}", sport: "Schwimmen", title: "Schwimmen", duration_min: 35, intensity: "mittel", description: "x" },
    { date: "${today}", sport: "Schwimmen", title: "Schwimmen", duration_min: 35, intensity: "mittel", description: "x" },
    { date: "2000-01-01", sport: "Rad", title: "Rad", duration_min: 60, intensity: "leicht", description: "x" }] })`);
  await run(`replanFromCoachNote("Heute schwimmen").then(r => { globalThis.__res = r; })`);
  const hints = plain(run("__res.hints"));
  assert.ok(hints.some(h => /Nicht übernommen: Schwimmen .*doppelt/.test(h)), JSON.stringify(hints));
  assert.ok(hints.some(h => /Nicht übernommen: Rad .*außerhalb/.test(h)), JSON.stringify(hints));
});

test("Coach-Nachricht: leerer Text und fehlendes Ziel geben eine klare Meldung, der Plan bleibt", async () => {
  await assert.rejects(run(`replanFromCoachNote("  ")`), /Schreib kurz/);
  run(`getPrimaryGoal = () => null`);
  await assert.rejects(run(`replanFromCoachNote("x")`), /Hauptziel/);
});

test("Kalender-Plus: ausgewähltes Datum startet genau sieben Kalendertage, bestehende andere Tage bleiben", async () => {
  run(`getPrimaryGoal = () => ({ id: "g1", name: "Ziel" });
    buildPlanPrompt = (goal, dates) => { globalThis.__dates = dates; return ""; };
    buildPlanRulesPrompt = () => "";
    buildPlanRetryPrompt = () => "";
    buildPlanAheadPrompt = () => "";
    buildCoachNotePrompt = (note, old, dates, start) => { globalThis.__start = start; return ""; };
    planRuleViolations = () => [];`);
  const start = run("planShiftDay(todayStr(), 20)");
  const other = run(`planShiftDay("${start}", 1)`);
  const keep = [pw(run("todayStr()"), "Rad", 60, "leicht"), pw(other, "Schwimmen", 40, "leicht")];
  run(`replacePlannedWorkouts(${JSON.stringify(keep)});
    callAiText = async () => JSON.stringify({ antwort: "Lauf geplant", workouts: [
      { date: "${start}", sport: "Laufen", title: "Lauf", duration_min: 30, intensity: "leicht", description: "locker" }] });`);
  const response = await run(`replanFromCoachNote("Bitte einen Lauf", "${start}")`);
  assert.strictEqual(run("__start"), start);
  assert.deepStrictEqual(plain(run("__dates")), Array.from({ length: 7 }, (_, i) => run(`planShiftDay("${start}", ${i})`)));
  assert.deepStrictEqual(plain(run("plannedWorkouts.map(p => p.date)")), [...keep.map(p => p.date), start]);
  response.undo();
  assert.deepStrictEqual(plain(run("plannedWorkouts")), keep);
});

test("Kalender-Plus: kein KI-Aufruf für vergangene oder ungültige Tage", async () => {
  run(`getPrimaryGoal = () => ({ id: "g1" }); callAiText = async () => { throw Error("KI aufgerufen"); };`);
  for (const date of ["2000-01-01", "2099-02-31", "falsch"]) {
    await assert.rejects(run(`replanFromCoachNote("Training", "${date}")`), /gültiges Datum/);
  }
});
