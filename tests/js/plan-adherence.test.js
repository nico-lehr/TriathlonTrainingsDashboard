// Tests für den Abgleich Plan <-> echte Einheiten (js/analytics/plan-adherence.js):
// gemacht, kürzer, andere Sportart, übersprungen, verpasst, offen.
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({ window: {}, console, Math, JSON, Date });
["js/utils/dates.js", "js/utils/formatting.js", "js/analytics/plan-adherence.js"]
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));

const TODAY = "2026-11-30";
const w = (date, sport, min, extra = {}) => ({ sport, duration_min: min, _date: new Date(`${date}T17:00:00`), ...extra });
const p = (id, date, sport, min, status = "geplant") => ({ id, date, sport, duration_min: min, status });
const states = (plans, ws) => { const m = app.planOutcomes(plans, ws, TODAY); return plans.map(x => m.get(x.id).state); };

test("Gleiche Sportart: gemacht, auch ohne „Erledigt“ zu tippen; deutlich kürzer = kürzer", () => {
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 60)], [w("2026-11-28", "Laufen", 55)]), ["done"]);
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 60)], [w("2026-11-28", "Laufen", 30)]), ["shorter"]);
  const plan = p("a", "2026-11-28", "Laufen", 60);
  const o = app.planOutcomes([plan], [w("2026-11-28", "Laufen", 30)], TODAY).get("a");
  assert.strictEqual(app.planOutcomeText(plan, o), "gemacht, aber kürzer (30 statt 60 min)");
  assert.strictEqual(app.planOutcomeDone(o), true);
});

test("Andere Sportart am selben Tag zählt als „anders trainiert“", () => {
  const plan = p("a", "2026-11-28", "Laufen", 60);
  const o = app.planOutcomes([plan], [w("2026-11-28", "Rad", 45)], TODAY).get("a");
  assert.strictEqual(o.state, "other");
  assert.strictEqual(app.planOutcomeText(plan, o), "anders trainiert: Rad 45 min statt Laufen");
  assert.strictEqual(app.planOutcomeDone(o), true);
});

test("Nichts gemacht: verpasst (vorbei) bzw. offen (heute); von Hand gesetzte Status gelten", () => {
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 60), p("b", TODAY, "Rad", 60)], []), ["missed", "open"]);
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 60, "erledigt")], []), ["done"]);
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 60, "uebersprungen")], [w("2026-11-28", "Laufen", 60)]), ["skipped"]);
});

test("Jede echte Einheit zählt nur einmal; gleiche Sportart hat Vorrang", () => {
  // Zwei Planeinheiten, nur ein Lauf
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 40), p("b", "2026-11-28", "Laufen", 30)], [w("2026-11-28", "Laufen", 40)]), ["done", "missed"]);
  // Rad + Laufen geplant, Rad und Laufen gemacht (in anderer Reihenfolge)
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 40), p("b", "2026-11-28", "Rad", 60)], [w("2026-11-28", "Rad", 60), w("2026-11-28", "Laufen", 40)]), ["done", "done"]);
  // Zusammenfassungen zählen nicht
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 40)], [w("2026-11-28", "Laufen", 40, { is_summary: true })]), ["missed"]);
});

test("Mobility: Yoga zählt als Mobility, ein Lauf ersetzt keine Mobility", () => {
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Mobility", 20)], [w("2026-11-28", "Yoga", 25)]), ["done"]);
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Mobility", 20)], [w("2026-11-28", "Laufen", 30)]), ["missed"]);
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Laufen", 40)], [w("2026-11-28", "Mobility", 30)]), ["missed"]);
  // Kraft wird als Kraft erkannt (nicht als „Sonstiges“)
  assert.deepStrictEqual(states([p("a", "2026-11-28", "Kraft", 40)], [w("2026-11-28", "Kraft", 35)]), ["done"]);
});

test("planOutcome gleicht die anderen Einheiten desselben Tages mit ab", () => {
  app.plannedWorkouts = [p("a", "2026-11-28", "Laufen", 40), p("b", "2026-11-28", "Laufen", 30)];
  const ws = [w("2026-11-28", "Laufen", 40)];
  assert.strictEqual(app.planOutcome(app.plannedWorkouts[0], ws, TODAY).state, "done");
  assert.strictEqual(app.planOutcome(app.plannedWorkouts[1], ws, TODAY).state, "missed");
});
