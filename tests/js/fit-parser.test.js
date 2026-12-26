// Parser-Test (js/data/fit-parser.js) an einer selbst gebauten .fit-Datei:
// Runden, gefühlte Anstrengung/Gefühl von der Uhr, Temperatur - und derselbe
// Stand wie parse_fit.py (wenn Python + fitdecode da sind).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { sampleRunFit } = require("./fit-builder");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({ console, Math, Date, JSON, DataView, ArrayBuffer, Uint8Array, BigInt, String, Number, Object, Array, Set, Map, Error });
vm.runInContext(fs.readFileSync(path.join(ROOT, "js/data/fit-parser.js"), "utf8"), app, { filename: "fit-parser.js" });

function parseJs(bytes) {
  app.__buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return JSON.parse(JSON.stringify(vm.runInContext("buildWorkoutFromParsed('lauf.fit', parseFitArrayBuffer(__buf))", app)));
}

test("Uhr-Werte: gefühlte Anstrengung, Gefühl, Temperatur", () => {
  const w = parseJs(sampleRunFit());
  assert.strictEqual(w.sport, "Laufen");
  assert.strictEqual(w.rpe, 7);
  assert.strictEqual(w.feel, 75);
  assert.strictEqual(w.avg_temp_c, 21);
  assert.strictEqual(w.max_temp_c, 24);
  assert.strictEqual(w.parser_version, 6);
  assert.equal(w.avg_balance_pct,50.2);
  assert.equal(w.sub_sport,"Laufband");
  assert.equal(w.stream.walk[0],1);
  assert.equal(w.stream.walk.at(-1),0);
});

test("Runden: Dauer, Puls, Tempo, Art und Auslöser", () => {
  const w = parseJs(sampleRunFit());
  assert.strictEqual(w.laps.length, 2);
  const [a, b] = w.laps;
  assert.deepStrictEqual([a.n, a.start_s, a.dur_s, a.hr, a.intensity, a.trigger], [1, 0, 600, 140, "warmup", "manual"]);
  assert.deepStrictEqual([b.n, b.start_s, b.dist_m, b.speed, b.hr, b.max_hr, b.intensity, b.trigger, b.cad, b.temp], [2, 600, 2100, 3.5, 165, 173, "interval", "time", 172, 21]);
});

test("Pulszonen der Uhr: Grenzen und Zeit je Zone (FIT time_in_zone)", () => {
  const z = parseJs(sampleRunFit()).hr_zones;
  assert.deepStrictEqual(z, { lows: [100, 120, 140, 160, 180], time_s: [0, 0, 0, 600, 600, 0], calc: "percent_max_hr", max_hr: 200, rest_hr: 48, lthr: null });
});

test("Python-Parser liest dieselben Werte (wenn fitdecode installiert ist)", t => {
  let ok = true;
  try { execFileSync("python3", ["-c", "import fitdecode"], { stdio: "ignore" }); } catch (e) { ok = false; }
  if (!ok) { t.skip("python3/fitdecode fehlt"); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fit-"));
  fs.writeFileSync(path.join(dir, "lauf.fit"), sampleRunFit());
  execFileSync("python3", [path.join(ROOT, "parse_fit.py"), dir, "-o", path.join(dir, "out.json")], { stdio: "ignore" });
  const py = JSON.parse(fs.readFileSync(path.join(dir, "out.json"), "utf8")).workouts[0];
  const js = parseJs(sampleRunFit());
  for (const k of ["rpe", "feel", "avg_temp_c", "max_temp_c", "parser_version", "duration_min", "distance_km", "avg_hr","avg_balance_pct","sub_sport"]) {
    assert.deepStrictEqual(py[k], js[k], k);
  }
  assert.deepStrictEqual(py.stream.walk,js.stream.walk);
  assert.deepStrictEqual(py.stream.balance,js.stream.balance);
  assert.deepStrictEqual(py.laps, js.laps);
  assert.deepStrictEqual(py.hr_zones, js.hr_zones);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Pulsanker vor Verdichtung, höchstens drei Sekunden zurück und nie aus der Zukunft", () => {
  const laps = [{start_s:0,dur_s:100}];
  app.addLapPulse(laps,[{t:98,hr:170},{t:126,hr:160},{t:131,hr:155},{t:157,hr:145},{t:220,hr:125}]);
  assert.deepStrictEqual([...laps[0].pulse],[170,null,145,125]);
});
