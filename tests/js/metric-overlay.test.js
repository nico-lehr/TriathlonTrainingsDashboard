// Tests für "Messwerte vergleichen" (js/analytics/metric-overlay.js).
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({ window: {}, console, isIndoorRide: w => !!w.indoor });
["js/utils/dates.js", "js/utils/formatting.js", "js/analytics/metric-overlay.js"]
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
const plain = v => JSON.parse(JSON.stringify(v));

const N = 100;
const seq = fn => Array.from({ length: N }, (_, i) => fn(i));
const workout = (stream, extra = {}) => ({ sport_raw: "running", stream: { t: seq(i => i * 10), ...stream }, ...extra });
const keys = w => plain(app.overlaySeries(w).map(s => s.key));

test("nur Messwerte mit echtem Verlauf", () => {
  const hr = seq(i => 130 + i % 20), speed = seq(i => 3 + (i % 10) / 10);
  assert.deepEqual(keys(workout({ hr, speed, power: seq(() => null), cad: seq(i => (i < 5 ? 170 + i : null)) })), ["hr", "pace"]);
  assert.deepEqual(keys(workout({ hr, speed: seq(() => 3.2) })), ["hr"], "konstantes Tempo ist nur ein Durchschnitt");
  assert.deepEqual(keys({ sport_raw: "running" }), []);
});

test("Becken ohne interpoliertes Tempo, Rolle ohne simulierte Höhe", () => {
  const hr = seq(i => 130 + i % 20), speed = seq(i => 1 + (i % 10) / 50), alt = seq(i => 100 + i);
  assert.deepEqual(keys(workout({ hr, speed }, { sport_raw: "swimming", lengths: [{ length_no: 1 }] })), ["hr"]);
  assert.deepEqual(keys(workout({ hr, speed }, { sport_raw: "swimming" })), ["hr", "pace"]);
  assert.deepEqual(keys(workout({ hr, speed, alt }, { sport_raw: "cycling", indoor: true })), ["hr", "pace"]);
});

test("Werte in der Einheit der Sportart", () => {
  const fmt = (sport, key, v) => app.overlayMetricText(key, sport).fmt(v);
  assert.equal(fmt("running", "pace", 1000 / 300), "5:00 /km");
  assert.equal(fmt("swimming", "pace", 100 / 115), "1:55 /100m");
  assert.equal(fmt("cycling", "pace", 10.1), "36,4 km/h");
  assert.equal(app.overlayMetricText("cad", "cycling").label, "Trittfrequenz");
});

test("Skala: Ausreißer drücken den Rest nicht flach, kleine Unterschiede bleiben klein", () => {
  const s = app.metricScale(seq(i => (i === 50 ? 0.1 : 3 + (i % 10) / 10)), 0.4);
  assert.ok(s.lo > 2.8 && s.hi < 4.1, JSON.stringify(s));
  const flat = app.metricScale(seq(i => 400 + i % 3), 20);
  assert.ok(flat.hi - flat.lo >= 20);
});

test("Auswahl: Gemerktes, sonst Standard, höchstens vier", () => {
  const series = ["hr", "pace", "alt", "power", "cad"].map(key => ({ key }));
  assert.deepEqual(plain(app.overlaySelection(series, ["cad", "hr"])), ["cad", "hr"]);
  assert.deepEqual(plain(app.overlaySelection(series, ["gct", "hr"])), ["hr", "pace", "alt"]);
  assert.deepEqual(plain(app.overlaySelection(series.filter(s => s.key !== "alt"), null)), ["hr", "pace"]);
  assert.equal(app.overlaySelection(series, series.map(s => s.key)).length, 4);
});

test("Durchschnitt nur im Ausschnitt, echte Lücken unterbrechen die Linie", () => {
  assert.equal(app.overlayAverage([100, 150, null, 170, 100], 1, 3), 160);
  assert.equal(app.overlayAverage([null, null], 0, 1), null);
  const t = [0, 10, 20, 30, 200, 210], gap = app.overlayMaxGap(t);
  assert.deepEqual(plain(app.overlaySegments(t, [1, null, 1, 1, 1, 1], 0, 5, gap)), [[0, 2, 3], [4, 5]]);
  assert.equal(app.overlayNearestIndex(t, 34), 3);
  assert.equal(app.overlayNearestIndex(t, 999), 5);
});
