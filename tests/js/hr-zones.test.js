// Tests für die Pulszonen (js/analytics/zones.js): eine Quelle für die ganze
// App - Garmin-Zonen aus der Trainingsdatei, sonst Garmin-Standard (% Max-HF).
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({ window: {}, console, Math, JSON, Date, athleteProfile: {} });
["js/utils/dates.js", "js/utils/formatting.js", "js/analytics/zones.js"]
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
app.sportGroup = s => s;
const run = code => JSON.parse(JSON.stringify(vm.runInContext(code, app)));
const Z = (lows, extra = {}) => ({ lows, time_s: null, calc: "percent_max_hr", ...extra });

test("Ohne Garmin-Zonen: Garmin-Standard aus der Max-HF, ohne Max-HF nichts", () => {
  app.ALL = [];
  app.athleteProfile = { maxHr: 200 };
  assert.deepStrictEqual(run(`hrZoneTable("Laufen").lows`), [100, 120, 140, 160, 180]);
  assert.strictEqual(run(`hrZoneTable("Laufen").source`), "maxhr");
  app.athleteProfile = {};
  assert.strictEqual(run(`hrZoneTable("Laufen")`), null);
});

test("Garmin-Zonen: eigene Einheit zuerst, dann neueste gleiche Sportart, dann irgendeine", () => {
  app.athleteProfile = { maxHr: 200 };
  app.ALL = [
    { sport: "Laufen", date: "2026-11-01", hr_zones: Z([95, 114, 133, 152, 171]) },
    { sport: "Laufen", date: "2026-11-10", hr_zones: Z([96, 115, 134, 153, 172]) },
    { sport: "Rad", date: "2026-11-12", hr_zones: Z([90, 110, 130, 150, 170]) },
  ];
  assert.deepStrictEqual(run(`hrZoneTable("Laufen").lows`), [96, 115, 134, 153, 172]);
  assert.deepStrictEqual(run(`hrZoneTable("Rad").lows`), [90, 110, 130, 150, 170]);
  assert.deepStrictEqual(run(`hrZoneTable("Schwimmen").lows`), [90, 110, 130, 150, 170]); // neueste überhaupt
  assert.deepStrictEqual(run(`hrZoneTable("Laufen", { workout: ALL[0] }).lows`), [95, 114, 133, 152, 171]);
  assert.strictEqual(run(`hrZoneTable("Laufen").source`), "garmin");
});

test("Zone eines Pulswerts und Abschnitte für Diagramme", () => {
  const L = "[100, 120, 140, 160, 180]";
  assert.deepStrictEqual(run(`[90, 100, 119, 120, 134, 179, 180, 200].map(h => hrZoneOf(h, ${L}))`), [0, 1, 1, 2, 2, 4, 5, 5]);
  assert.deepStrictEqual(run(`hrZoneSegments(110, 150, ${L})`), [{ zone: 1, from: 110, to: 120 }, { zone: 2, from: 120, to: 140 }, { zone: 3, from: 140, to: 150 }]);
});

test("Minuten je Zone: Uhr-Zeiten, sonst Pulskurve ohne Pausen, sonst Ø-Puls", () => {
  const L = [100, 120, 140, 160, 180];
  app.__L = L;
  app.__w = { hr_zones: Z(L, { time_s: [0, 60, 600, 300, 0, 0] }), avg_hr: 130, duration_min: 16 };
  assert.deepStrictEqual(run(`hrZoneMinutes(__w, __L)`), [0, 1, 10, 5, 0, 0]);
  // andere Zonen als die der Uhr -> Uhr-Zeiten passen nicht, Ø-Puls zählt
  assert.deepStrictEqual(run(`hrZoneMinutes(__w, [95, 114, 133, 152, 171])`), [0, 0, 16, 0, 0, 0]);
  app.__w = { stream: { t: [0, 300, 600, 900, 9000], hr: [130, 130, 150, 150, 150] }, duration_min: 15 };
  assert.deepStrictEqual(run(`hrZoneMinutes(__w, __L).map(Math.round)`), [0, 0, 5, 10, 0, 0]);
});

test("KI-Kontext: Zonen wie auf der Uhr, je Sportart wenn verschieden", () => {
  app.athleteProfile = { maxHr: 200 };
  app.ALL = [];
  assert.deepStrictEqual(run(`formatZonesForContext()`), ["Herzfrequenz-Zonen (% der max. Herzfrequenz (Garmin-Standard), wie auf der Uhr): Z1 Recovery 100-119bpm | Z2 Grundlage 120-139bpm | Z3 Tempo 140-159bpm | Z4 Schwelle 160-179bpm | Z5 VO2max ab 180bpm"]);
  app.ALL = [{ sport: "Rad", date: "2026-11-12", hr_zones: Z([90, 110, 130, 150, 170]) }];
  const lines = run(`formatZonesForContext()`);
  assert.strictEqual(lines.length, 1); // Laufen fällt ebenfalls auf die Garmin-Zonen zurück
  assert.match(lines[0], /^Herzfrequenz-Zonen \(Garmin-Zonen, wie auf der Uhr\): Z1 Recovery 90-109bpm/);
  app.ALL.push({ sport: "Laufen", date: "2026-11-10", hr_zones: Z([95, 114, 133, 152, 171]) });
  assert.deepStrictEqual(run(`formatZonesForContext()`).map(l => l.slice(0, 32)), ["Herzfrequenz-Zonen Laufen (Garmi", "Herzfrequenz-Zonen Rad (Garmin-Z"]);
});
