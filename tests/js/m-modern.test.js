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

test("Deine Woche beginnt heute, Wochenziel und vollständiger Kalender bleiben erhalten", () => {
  const app = dashboard(false);
  Object.assign(app, {
    mState: {page:"heute", homeWeek:0}, mWeekdays:["Mo","Di","Mi","Do","Fr","Sa","So"],
    mMonday: d => app.mAddDays(d,-((d.getDay()+6)%7)),
    mAddDays: (d,n) => new Date(d.getFullYear(),d.getMonth(),d.getDate()+n),
    localDateStr: d => [d.getFullYear(),d.getMonth()+1,d.getDate()].join("-"),
    mdCompleted: () => [], mWeekData: mon => ({weekWorkouts:[],doneMin:mon.getDate(),targetMin:720}),
    kEntries: () => [], mSport: () => ({color:"gray"}), mEsc: s => s, mdIcon: () => "", kTileDrag: () => ""
  });
  const dates = html => Array.from(html.matchAll(/data-date="([^"]+)"/g),m=>m[1]);
  const sat = new Date(2026,11,26,0,1);
  const html = app.mdWeek(sat);
  assert.deepEqual(dates(html),["2026-12-26","2026-12-27"]);
  assert.match(html,/Heute/);
  assert.match(html,/So 27\./);
  assert.match(html,/progress value="21"/);
  assert.doesNotMatch(html,/Vorherige Woche/);
  assert.deepEqual(dates(app.mdWeek(new Date(2026,11,27))),["2026-12-27"]);
  assert.equal(dates(app.mdWeek(new Date(2026,11,28))).length,7);
  app.mState.homeWeek=1;
  assert.equal(dates(app.mdWeek(sat)).at(-1),"2027-1-3");
  app.mState={page:"kalender",homeWeek:0};
  assert.equal(dates(app.mdWeek(sat)).length,7);
  app.mState.homeWeek=-1;
  assert.equal(dates(app.mdWeek(sat))[0],"2026-12-14");
});
