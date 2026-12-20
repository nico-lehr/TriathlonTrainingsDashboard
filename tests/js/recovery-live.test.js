// Tests für den Erholungs-Ring (js/components/m-app.js mRecovery) mit den
// Live-Werten der Uhr (js/data/garmin-wellness.js wellnessLiveToday):
// aktuelle Trainingsbereitschaft + aktueller Body-Battery-Stand.
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const doc = { visibilityState: "visible", activeElement: null, addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] };
const app = vm.createContext({
  window: {}, document: doc, setTimeout: () => 0, clearTimeout: () => {}, console, Math, JSON, Date, Promise,
  apiCall: async () => ({ data: null }), escapeHtml: s => String(s),
});
["js/utils/dates.js", "js/utils/formatting.js", "js/data/garmin-wellness.js", "js/analytics/plan-rules.js", "js/components/m-app.js"].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
const run = code => JSON.parse(JSON.stringify(vm.runInContext(code, app) ?? null));
const today = run("wellnessDateKey(new Date())");
const setDaily = daily => { app.WELLNESS = { daily }; vm.runInContext("WELLNESS = globalThis.WELLNESS", app); };
app.recoveryCheck = {};

test("Live-Werte: aktuelle Bereitschaft und Body Battery mit Uhrzeit, nur von heute", () => {
  setDaily({ [today]: { readiness_score: 70, readiness_now: 41, readiness_at: `${today}T14:32`, body_battery_now: 30, body_battery_at: `${today}T15:05`, hrv_ms: 60 } });
  assert.deepStrictEqual(run("wellnessLiveToday()"), { ready: 41, battery: 30, readyMorning: 70, at: "15:05" });
  const rec = run("mRecovery()");
  assert.strictEqual(rec.score, Math.round(0.65 * 41 + 0.35 * 30)); // 37
  assert.strictEqual(run("mRecoverySub(mRecovery())"), "Bereit 41\nAkku 30 · 15:05");
  // Nur gestern Werte: kein Live-Wert, Ring rechnet wie früher
  setDaily({ "2000-01-01": { readiness_now: 41 } });
  assert.strictEqual(run("wellnessLiveToday()"), null);
});

test("Nach dem Training: Hinweis aufs Erholen statt aufs Training", () => {
  const rec = { score: 55, signs: [], live: { ready: 41 } };
  assert.match(run(`mVerdict(${JSON.stringify(rec)}, true, true).text`), /erledigt – jetzt erholen/);
  assert.match(run(`mVerdict(${JSON.stringify(rec)}, true, false).text`), /Mittel erholt/);
});

test("Verletzung geht auch bei voller Batterie vor, am Folgetag gilt die Meldung nicht mehr", () => {
  setDaily({ [today]: { readiness_now: 100, body_battery_now: 100 } });
  app.recoveryCheck = { date: today, injury: "yes" };
  assert.strictEqual(run("mVerdict(mRecovery(), true).cls"), "bad");
  assert.match(run("mVerdict(null, false).text"), /Ruhetag/);
  app.recoveryCheck.date = "2000-01-01";
  assert.strictEqual(run("mVerdict(mRecovery(), true).cls"), "good");
  app.recoveryCheck = {};
});
