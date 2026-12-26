// Tests für die Lessons Learned / das Erkenntnis-Buch (js/data/lessons-learned.js):
// Vertrauen und Status aus Belegen, Einarbeiten der KI-Urteile (bestätigt,
// widerspricht, anpassen, neu), JSON-Zeile aus der Auswertung, Kontext für
// den Coach, Fakten ohne KI, Chat-Urteile und Auswahl für die Auto-Auswertung.
// Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({ window: {}, console, Math, JSON, Date, setTimeout, clearTimeout });
["js/utils/dates.js", "js/utils/formatting.js", "js/data/lessons-learned.js"]
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
const run = code => vm.runInContext(code, app);
const plain = x => JSON.parse(JSON.stringify(x));

const TODAY = "2026-12-04";
const dayShift = n => { const d = new Date(TODAY + "T12:00:00"); d.setDate(d.getDate() + n); return run(`localDateStr(new Date(${d.getTime()}))`); };

function reset() {
  app.__store = {};
  app.storeGet = k => (k in app.__store ? JSON.parse(JSON.stringify(app.__store[k])) : null);
  app.storeSet = (k, v) => { app.__store[k] = JSON.parse(JSON.stringify(v)); };
  app.ALL = [];
  run("loadLessons()");
}

const workout = (file, daysAgo, extra = {}) => {
  const d = new Date(dayShift(-daysAgo) + "T08:00:00");
  return { file, sport: "Laufen", date: d.toISOString(), _date: d, duration_min: 50, distance_km: 10, avg_hr: 145, ...extra };
};

test("Status: eine Bestätigung = Vermutung, drei = gesichert, danach Widerspruch = wackelt", () => {
  reset();
  const l = { id: "L1", aussage: "x", belege: [{ file: "a", date: dayShift(-1), urteil: "+" }] };
  app.__l = l;
  let s = plain(run(`learningState(__l, "${TODAY}")`));
  assert.strictEqual(s.status, "vermutung");
  assert.ok(s.confidence > 0.4 && s.confidence < 0.6);

  l.belege = [dayShift(-2), dayShift(-5), dayShift(-9)].map((date, i) => ({ file: "f" + i, date, urteil: "+" }));
  s = plain(run(`learningState(__l, "${TODAY}")`));
  assert.strictEqual(s.status, "gesichert");

  l.belege.unshift({ file: "neu", date: dayShift(-1), urteil: "-" });
  s = plain(run(`learningState(__l, "${TODAY}")`));
  assert.strictEqual(s.status, "wackelt");
});

test("Status: überwiegend widerlegt = verworfen, lange kein Beleg = veraltet, eigenes Urteil zählt", () => {
  reset();
  app.__l = { id: "L1", aussage: "x", belege: [
    { file: "a", date: dayShift(-1), urteil: "-" }, { file: "b", date: dayShift(-3), urteil: "-" }, { file: "c", date: dayShift(-40), urteil: "+" }] };
  assert.strictEqual(run(`learningState(__l, "${TODAY}").status`), "verworfen");

  app.__l = { id: "L2", aussage: "x", belege: [{ file: "a", date: dayShift(-200), urteil: "+" }] };
  assert.strictEqual(run(`learningState(__l, "${TODAY}").status`), "veraltet");

  app.__l = { id: "L3", aussage: "x", userVerdict: "bestaetigt", belege: [{ file: null, date: dayShift(0), urteil: "+", by: "du" }] };
  assert.strictEqual(run(`learningState(__l, "${TODAY}").status`), "gesichert");
  app.__l.userVerdict = "verworfen";
  assert.strictEqual(run(`learningState(__l, "${TODAY}").status`), "verworfen");
});

test("Ältere Belege zählen weniger (Halbwertszeit)", () => {
  reset();
  app.__a = { belege: [{ date: dayShift(-1), urteil: "+" }, { date: dayShift(-1), urteil: "+" }] };
  app.__b = { belege: [{ date: dayShift(-180), urteil: "+" }, { date: dayShift(-140), urteil: "+" }] };
  assert.ok(run(`learningState(__a, "${TODAY}").confidence`) > run(`learningState(__b, "${TODAY}").confidence`));
});

test("JSON-Zeile wird vom Text getrennt, kaputtes JSON lässt den Text heil", () => {
  reset();
  const raw = 'Gute Einheit.\n\nTipp: ruhig anlaufen.\nLESSONS_JSON: {"erkenntnisse":["Puls 5 höher als sonst"],"naechstes_mal":["langsamer starten"],"test_idee":"null","learnings":[{"urteil":"neu","aussage":"a"}]}';
  const r = plain(run(`parseLessonsFromAnalysis(${JSON.stringify(raw)})`));
  assert.strictEqual(r.text, "Gute Einheit.\n\nTipp: ruhig anlaufen.");
  assert.deepStrictEqual(r.data.erkenntnisse, ["Puls 5 höher als sonst"]);
  assert.strictEqual(r.data.test_idee, null);
  assert.strictEqual(r.data.learnings.length, 1);

  const broken = plain(run(`parseLessonsFromAnalysis("Text\\nLESSONS_JSON: {kaputt")`));
  assert.strictEqual(broken.text, "Text");
  assert.strictEqual(broken.data, null);
  const none = plain(run(`parseLessonsFromAnalysis("Nur Text")`));
  assert.strictEqual(none.text, "Nur Text");
  assert.strictEqual(none.data, null);
});

test("Auswertung: neue Erkenntnis anlegen, später bestätigen, widersprechen und anpassen", () => {
  reset();
  const w1 = workout("w1.fit", 10), w2 = workout("w2.fit", 5), w3 = workout("w3.fit", 2), w4 = workout("w4.fit", 1);
  app.ALL = [w1, w2, w3, w4];
  app.__w = w1;
  const json = o => `"Text\\nLESSONS_JSON: " + ${JSON.stringify(JSON.stringify(o))}`;
  const text = run(`recordLessonsFromAnalysis(__w, ${json({ erkenntnisse: ["e1"], naechstes_mal: [], test_idee: "Hitze-Test", learnings: [
    { urteil: "neu", thema: "Hitze", aussage: "Bei Wärme über 22 Grad steigt der Puls beim Laufen um etwa 8 Schläge", pruefen: "lockerer Lauf bei Hitze mit Puls-Obergrenze", beleg: "25 °C, Puls +9" }] })})`);
  assert.strictEqual(text, "Text");
  let book = plain(run("lessonsStore.learnings"));
  assert.strictEqual(book.length, 1);
  assert.strictEqual(book[0].id, "L1");
  assert.strictEqual(book[0].sport, "Laufen");
  assert.strictEqual(run(`getLessonSession("w1.fit").ai.test_idee`), "Hitze-Test");

  // Gleiche Aussage noch einmal "neu" -> wird als Bestätigung gezählt, nicht doppelt angelegt
  app.__w = w2;
  run(`recordLessonsFromAnalysis(__w, ${json({ learnings: [{ urteil: "neu", aussage: "Bei Wärme über 22 Grad steigt der Puls beim Laufen um etwa 8 Schläge", beleg: "24 °C, +7" }] })})`);
  book = plain(run("lessonsStore.learnings"));
  assert.strictEqual(book.length, 1);
  assert.strictEqual(book[0].belege.length, 2);

  app.__w = w3;
  run(`recordLessonsFromAnalysis(__w, ${json({ learnings: [{ id: "L1", urteil: "widerspricht", beleg: "26 °C, Puls nur +1" }] })})`);
  assert.strictEqual(run(`learningState(lessonsStore.learnings[0]).status`), "wackelt");

  app.__w = w4;
  run(`recordLessonsFromAnalysis(__w, ${json({ learnings: [{ id: "L1", urteil: "anpassen", neue_fassung: "Puls steigt bei Hitze nur bei langen Läufen über 60 min", beleg: "30 min bei 27 °C ohne Anstieg" }] })})`);
  book = plain(run("lessonsStore.learnings"));
  assert.match(book[0].aussage, /über 60 min/);
  assert.ok(book[0].verlauf.some(v => /angepasst/.test(v.text)));
  assert.ok(book[0].belege.filter(b => b.file !== "w4.fit").every(b => b.alt));

  // Neu auswerten derselben Einheit ersetzt deren alte Urteile
  app.__w = w3;
  run(`recordLessonsFromAnalysis(__w, ${json({ learnings: [{ id: "L1", urteil: "bestaetigt", beleg: "doch +8" }] })})`);
  const b3 = plain(run("lessonsStore.learnings[0].belege")).filter(b => b.file === "w3.fit");
  assert.strictEqual(b3.length, 1);
  assert.strictEqual(b3[0].urteil, "+");
  assert.ok(app.__store.triathlon_dashboard_lessons_v1, "gespeichert");
});

test("Kontext für Coach und Plan: Erkenntnisse, offene Fragen, letzte Trainings", () => {
  reset();
  run(`lessonsStore.learnings = [
    { id: "L1", sport: "Laufen", aussage: "Negativer Split gelingt bei ruhigem Start", pruefen: null, belege: [
      { file: "a", date: "${dayShift(-1)}", urteil: "+" }, { file: "b", date: "${dayShift(-4)}", urteil: "+" }, { file: "c", date: "${dayShift(-8)}", urteil: "+" }] },
    { id: "L2", sport: "Schwimmen", aussage: "Zugfrequenz 32 ist am effizientesten", pruefen: "3x200 m bei 30/32/34", belege: [{ file: "d", date: "${dayShift(-2)}", urteil: "+" }] },
    { id: "L3", sport: "Rad", aussage: "Alt und falsch", belege: [{ file: "e", date: "${dayShift(-1)}", urteil: "-" }, { file: "f", date: "${dayShift(-2)}", urteil: "-" }] }];
    lessonsStore.sessions = { "x.fit": { file: "x.fit", date: "${dayShift(-1)}", sport: "Laufen", title: "Tempo", facts: ["f1"], ai: { erkenntnisse: ["Puls stabil"], naechstes_mal: ["gleich"], test_idee: "5-km-Test" } } };`);
  const chat = run(`lessonsContextLines({ todayKey: "${TODAY}" })`).join("\n");
  assert.match(chat, /L1 \(Laufen, gesichert/);
  assert.match(chat, /L2 \(Schwimmen, Vermutung/);
  assert.match(chat, /Verworfene frühere Annahmen.*L3/);
  assert.match(chat, /prüfen: 3x200 m/);
  assert.match(chat, /5-km-Test/);
  assert.match(chat, /Tempo“: Puls stabil/);

  const plan = run(`lessonsContextLines({ forPlan: true, todayKey: "${TODAY}" })`).join("\n");
  assert.match(plan, /Test: …/);
  assert.doesNotMatch(plan, /Verworfene/);
  assert.doesNotMatch(plan, /letzten Trainings/);

  const swim = run(`lessonsContextLines({ sport: "Schwimmen", todayKey: "${TODAY}" })`).join("\n");
  assert.doesNotMatch(swim, /L1/);
  assert.match(swim, /L2/);
});

test("Fakten ohne KI: Plan, Vergleich, Empfinden, Notiz; nur neue speichern", () => {
  reset();
  const prev = [3, 5, 7].map(n => workout(`p${n}.fit`, 10 + n, { pace_sec: 330, avg_hr: 150 }));
  const w = workout("neu.fit", 1, { pace_sec: 310, avg_hr: 148, rpe: 6 });
  app.ALL = [...prev, w];
  app.plannedWorkouts = [{ id: "p1", date: run(`localDateStr(new Date(${w._date.getTime()}))`), sport: "Laufen", duration_min: 50, intensity: "locker" }];
  app.planOutcomes = (plans, ws) => new Map([[plans[0], { state: "done", actual: ws.find(x => x.file === "neu.fit") }]]);
  app.planOutcomeText = () => "gemacht (50 von 50 min)";
  app.findComparableWorkouts = (x, all) => all.filter(o => o.file !== x.file);
  app.paceOrSpeedSeconds = o => o.pace_sec;
  app.averageComparisonStat = (list, key) => { const v = list.map(o => o[key]).filter(n => n != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  app.getWorkoutNote = f => (f === "neu.fit" ? { rating: 4, note: "fühlte sich leicht an" } : null);
  app.__w = w;
  const facts = plain(run("buildLessonFacts(__w)"));
  assert.ok(facts.some(f => /Plan: geplant war Laufen 50 min locker – gemacht/.test(f)), facts.join("\n"));
  assert.ok(facts.some(f => /3 ähnlichen.*6 % schneller, Puls -2.*niedrigerem Puls/.test(f)), facts.join("\n"));
  assert.ok(facts.some(f => /RPE 6\/10.*Bewertung 4\/5/.test(f)));
  assert.ok(facts.some(f => /Eigene Notiz: „fühlte sich leicht an“/.test(f)));

  const n1 = run(`refreshLessonFacts(ALL, "${TODAY}")`);
  assert.strictEqual(n1, 4);
  assert.strictEqual(run(`refreshLessonFacts(ALL, "${TODAY}")`), 0, "ohne Änderung nichts neu speichern");
});

test("Chat-Urteile: bestätigen per ID, Neues landet bei der genannten Sportart", () => {
  reset();
  run(`lessonsStore.learnings = [{ id: "L1", sport: "Laufen", aussage: "a", belege: [{ file: "a", date: "${dayShift(-3)}", urteil: "+" }] }]; lessonsStore.nextId = 2;`);
  const log = plain(run(`applyChatLearnings([{ id: "L1", urteil: "widerspricht", beleg: "Athlet: stimmt bei mir nicht" }, { urteil: "neu", sport: "Rad", aussage: "Morgens auf dem Rad schwere Beine", beleg: "Athlet sagt das" }])`));
  assert.deepStrictEqual(log.map(x => x.urteil), ["widerspricht", "neu"]);
  const book = plain(run("lessonsStore.learnings"));
  assert.strictEqual(book[0].belege[0].by, "chat");
  assert.strictEqual(book[1].sport, "Rad");
});

test("Auto-Auswertung: nur neue Trainings ohne Auswertung, neueste zuerst, max. 3 am Tag", async () => {
  reset();
  const a = workout("a.fit", 0), b = workout("b.fit", 2), old = workout("old.fit", 9), done = workout("done.fit", 1), tiny = workout("t.fit", 0, { duration_min: 4 });
  app.ALL = [b, a, old, done, tiny];
  app.workoutAnalysisCache = { "done.fit": { analysis: "x" } };
  assert.deepStrictEqual(run(`lessonsAutoCandidates(ALL, "${TODAY}").map(w => w.file)`), ["a.fit", "b.fit"]);

  // runLessonsAuto() fragt das heutige Datum selbst ab (todayStr) - auf den
  // Testtag festnageln, sonst fallen die Trainings ein paar Tage später aus
  // dem 3-Tage-Fenster und der Test schlägt je nach Datum fehl.
  const realToday = app.todayStr;
  app.todayStr = () => TODAY;
  const calls = [];
  app.generateWorkoutAnalysis = async f => { calls.push(f); app.workoutAnalysisCache[f] = { analysis: "ok" }; };
  app.userIsActive = () => true;
  app.ALL.push(workout("c.fit", 1), workout("d.fit", 1));
  await run("runLessonsAuto()");
  assert.strictEqual(calls.length, 3);
  app.ALL.push(workout("e.fit", 0));
  await run("runLessonsAuto()");
  assert.strictEqual(calls.length, 3, "Tagesgrenze");

  run("lessonsStore.autoRuns = { day: null, count: 0 }");
  app.userIsActive = () => false;
  await run("runLessonsAuto()");
  assert.strictEqual(calls.length, 3, "niemand da -> keine Tokens");
  app.todayStr = realToday;
});

test("Prompt-Zusatz nennt die Erkenntnisse mit ID und das JSON-Format", () => {
  reset();
  run(`lessonsStore.learnings = [{ id: "L7", sport: "Laufen", aussage: "Kadenz 178 passt", belege: [{ file: "a", date: "${dayShift(-3)}", urteil: "+" }] },
    { id: "L8", sport: "Rad", aussage: "nur Rad", belege: [{ file: "b", date: "${dayShift(-3)}", urteil: "+" }] }]`);
  app.__w = workout("x.fit", 0);
  const p = run("lessonsPromptAddon(__w)");
  assert.match(p, /L7 \[Vermutung, 1 Belege\]: Kadenz 178 passt/);
  assert.doesNotMatch(p, /L8/);
  assert.match(p, /LESSONS_JSON:/);
});
