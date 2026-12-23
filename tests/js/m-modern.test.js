const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "../..");
const source = fs.readFileSync(path.join(root, "js/components/m-modern.js"), "utf8");
const css = fs.readFileSync(path.join(root, "css/m-modern.css"), "utf8");

function dashboard(injury, gender) {
  const app = vm.createContext({ planInjuryToday: () => injury, athleteProfile: { gender } });
  vm.runInContext(source, app);
  return app;
}

test("Ruhetag und leerer Plan haben ein Bild und behalten ihre jeweilige Aktion", () => {
  const rest = dashboard(true).mdFeature(null, null, []);
  assert.match(rest, /md-photo md-rest/);
  assert.match(rest, /data-m-act="md-recovery"/);
  const empty = dashboard(false).mdFeature(null, null, []);
  assert.match(empty, /md-photo md-rest/);
  assert.match(empty, /data-m-page="coach"/);
});

test("Für beide Profile sind alle Motive einschließlich Ersatzbild lokal vorhanden", () => {
  for (const gender of ["w", "m"]) {
    const { mdPhoto } = dashboard(false, gender);
    for (const [sport, file] of Object.entries({
      Rad: "ride", "Rad (Indoor)": "ride", Laufen: "run", Schwimmen: "swim",
      Kraft: "strength", Mobility: "mobility", Sonstiges: "rest"
    })) {
      const name = file + (gender === "w" && file !== "rest" ? "-w" : "");
      assert.equal(mdPhoto(sport), "md-photo md-" + name);
      assert.ok(css.includes(`.md-${name} { --photo: url("${name}.jpg")`));
      assert.ok(fs.statSync(path.join(root, "css", name + ".jpg")).size > 0);
    }
  }
});

test("Der Morgenbericht steht auf „Heute“ direkt unter dem Tagesbild und vor der Woche", () => {
  const app = dashboard(false);
  for (const name of ["mdIntro", "mdFeature", "mdRecovery", "mdWeek", "mdTrend", "mdRace", "mdList", "mdCompleted"]) {
    app[name] = () => name === "mdCompleted" ? [] : `[${name}]`;
  }
  const html = app.mModernHome({ now: new Date(2026, 11, 23, 7), notices: "[notices]", morning: "[morning]", checks: "[checks]", history: "[history]" });
  const order = ["[mdIntro]", "[notices]", "[mdFeature]", "[morning]", "[mdRecovery]", "[checks]", "[mdWeek]", "[mdList]", "[history]"].map(part => html.indexOf(part));
  assert.ok(order.every(i => i >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});
