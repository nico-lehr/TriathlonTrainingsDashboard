// Tests für die Belastungsabschnitte (js/analytics/work-segments.js): Intervalle
// aus Runden bzw. Tempokurve, Schwimmen ohne Pausen, und vor allem: normale
// Einheiten bleiben unangetastet. Ausführen: node --test tests/js/

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const app = vm.createContext({ window: {}, console, Math, JSON, Date });
["js/utils/dates.js", "js/utils/formatting.js", "js/analytics/zones.js", "js/analytics/work-segments.js", "js/analytics/metric-insights.js"]
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), app, { filename: f }));
app.sportGroup = s => s;
app.sameComparisonGroup = (a, b) => a.sport === b.sport;
app.isIndoorRide = w => w.sub_sport === "Virtuell";
app.plannedWorkouts = [];
app.athleteProfile = { runThresholdPace: "4:30", ftpWatts: 250, swimCss: "1:50", maxHr: 190, restingHr: 50 };
const call = (fn, ...a) => { app.__a = a; return vm.runInContext(`${fn}(...__a)`, app); };
const plain = x => JSON.parse(JSON.stringify(x));

// Baut eine Einheit aus Teilen [Dauer s, Tempo m/s, Puls am Ende, Art, Watt]
// mit Runden und verdichteter Zeitreihe (wie der Parser: rund 200 Punkte).
function build(sport, parts, { laps = true, labels = true, alt = null, ...extra } = {}) {
  const raw = { Laufen: "running", Rad: "cycling", Schwimmen: "swimming" }[sport];
  const sec = [];
  let hr = 110, d = 0, t = 0;
  const lapList = [];
  parts.forEach(([dur, v, hrEnd, kind, watt], i) => {
    const start = t, d0 = d, hrs = [];
    for (let s = 0; s < dur; s++, t++) {
      hr += (hrEnd - hr) / 35;
      d += v;
      hrs.push(hr);
      sec.push({ t, v: v * (1 + 0.02 * Math.sin(t / 9)), hr, d, p: watt == null ? null : watt, alt: alt ? alt(d) : null });
    }
    lapList.push({ n: i + 1, start_s: start, dur_s: dur, dist_m: Math.round(d - d0), hr: Math.round(hrs.reduce((a, b) => a + b, 0) / dur),
      max_hr: Math.round(Math.max(...hrs)), speed: v || null, power: watt ?? null, np: watt ?? null, cad: v > 3.5 ? 184 : 166, intensity: labels ? kind : "active", trigger: "manual", step: null });
  });
  const b = Math.ceil(sec.length / 200), st = { t: [], hr: [], speed: [], dist: [], alt: [], power: [] };
  for (let i = 0; i < sec.length; i += b) {
    const x = sec.slice(i, i + b), avg = k => (x[0][k] == null ? null : x.reduce((a, q) => a + q[k], 0) / x.length);
    st.t.push(x[0].t); st.hr.push(Math.round(avg("hr"))); st.speed.push(avg("v")); st.dist.push(x[x.length - 1].d); st.alt.push(avg("alt")); st.power.push(avg("p"));
  }
  const mean = k => sec.reduce((a, q) => a + (q[k] || 0), 0) / sec.length;
  return { file: extra.file || "x", sport, sport_raw: raw, _date: new Date("2026-12-21T17:00:00"), duration_s: t, duration_min: t / 60,
    distance_km: d / 1000, avg_hr: Math.round(mean("hr")), max_hr: 180, training_load: 90, calories: 500,
    pace_min_per_km: sport === "Laufen" ? call("secondsToPace", 1000 / (d / t)) : null,
    pace_min_per_100m: sport === "Schwimmen" ? call("secondsToPace", 100 / (d / t)) : null,
    speed_kmh: sport === "Rad" ? d / t * 3.6 : null, avg_power_w: parts[0][4] != null ? Math.round(mean("p")) : null,
    laps: laps ? lapList : null, stream: st, ...extra };
}
const rep = (n, ...p) => Array.from({ length: n }, () => p).flat();
// Nicos Beispiel: einlaufen, 6 × 400 m in 4:00/km mit 2 min locker, auslaufen
const VO2 = [[720, 2.7, 138, "warmup"], ...rep(6, [96, 400 / 96, 178, "interval"], [120, 2.4, 140, "recovery"]), [480, 2.6, 138, "cooldown"]];

test("6 × 400 m aus den Runden: Tempo, Puls, Dauer und Strecke nur aus den Intervallen", () => {
  const w = build("Laufen", VO2), v = call("workView", w);
  assert.strictEqual(v._work.label, "6 × 400 m");
  assert.strictEqual(v._work.source, "laps");
  assert.strictEqual(v.pace_min_per_km, "4:00");
  assert.strictEqual(v.distance_km, 2.4);
  assert.strictEqual(v.duration_s, 576);
  assert.ok(v.avg_hr > w.avg_hr + 8, `${v.avg_hr} gegen ${w.avg_hr}`);
  assert.strictEqual(v.avg_cadence, 184);
  assert.strictEqual(v.training_load, 90); // Gesamtgröße bleibt
  assert.strictEqual(w.distance_km > 6, true); // Original unverändert
  assert.match(call("workSummaryText", w), /^6 × 400 m, zusammen 9:36 min, 2,4 km, Ø 4:00 min\/km, Ø HF \d+, Pulsspitze je Abschnitt Ø 17\d, gleichmäßig durchgezogen$/);
});

test("Kurze Steigerungen behalten den aktiven Dauerlauf, ohne Einlaufen und Trabpausen", () => {
  const v = call("workView", build("Laufen", [[600, 2.6, 135, "warmup"], [1500, 2.8, 145, "active"], ...rep(5, [20, 5, 155, "interval"], [60, 2.3, 140, "recovery"])]));
  assert.strictEqual(v.duration_s, 1600);
  assert.strictEqual(v.distance_km, 4.7);
  assert.strictEqual(v._work.segments.length, 6);
});

test("Ohne Runden: dieselben Intervalle aus Tempo- und Pulskurve", () => {
  const k = call("workSegments", build("Laufen", VO2, { laps: false }));
  assert.strictEqual(k.source, "stream");
  assert.strictEqual(k.segments.length, 6);
  const pace = 1000 / (k.dist_m / k.dur_s);
  assert.ok(pace > 235 && pace < 262, `Tempo ${pace}`);
});

test("Von Hand gedrückte Runden ohne Art", () => {
  const k = call("workSegments", build("Laufen", VO2, { labels: false }));
  assert.deepStrictEqual([k.source, k.label], ["laps", "6 × 400 m"]);
});

test("Schwellentraining: 3 × 10 min und 30 min am Stück", () => {
  const k = call("workSegments", build("Laufen", [[600, 2.7, 138, "warmup"], ...rep(3, [600, 3.65, 170, "interval"], [120, 2.4, 145, "recovery"]), [600, 2.6, 138, "cooldown"]]));
  assert.strictEqual(k.label, "3 × 10 min");
  const parts = [[600, 2.7, 138, "warmup"], [1800, 3.6, 168, "interval"], [600, 2.6, 138, "cooldown"]];
  assert.strictEqual(call("workSegments", build("Laufen", parts)).label, "30 min am Stück");
  assert.strictEqual(call("workSegments", build("Laufen", parts, { laps: false })).segments.length, 1);
});

test("Lockerer Teil, der auch 'Intervall' heißt, und Auto-Runden im Intervall", () => {
  const w = build("Laufen", [[600, 2.7, 138, "warmup"], [1200, 2.75, 142, "interval"], ...rep(5, [240, 4.1, 176, "interval"], [120, 2.4, 140, "recovery"]), [300, 2.6, 138, "cooldown"]]);
  assert.strictEqual(call("workSegments", w).segments.length, 5);
  const km = build("Laufen", [[600, 2.7, 138, "warmup"], [250, 4, 170, "interval"], [250, 4, 175, "interval"], [120, 2.4, 140, "recovery"], [250, 4, 172, "interval"], [250, 4, 176, "interval"], [300, 2.6, 138, "cooldown"]]);
  km.laps.forEach((l, i) => { l.step = [0, 1, 1, 2, 1, 1, 3][i]; });
  assert.strictEqual(call("workSegments", km).label, "2 × 2 km");
});

test("Markierte Randphasen entfallen auch bei lockerem Hauptteil und kurzen Übungen", () => {
  for (const [seconds, kind] of [[2400, "interval"], [60, "active"]]) {
    const w = build("Laufen", [[600, 2.4, 130, "warmup"], [seconds, 2.8, 145, kind], [600, 2.4, 135, "cooldown"]]);
    const v = call("workView", w);
    assert.strictEqual(v.duration_s, seconds);
    assert.strictEqual(v.avg_hr, w.laps[1].hr);
    assert.strictEqual(v.pace_min_per_km, "5:57");
    assert.strictEqual(w.duration_s, seconds + 1200);
    assert.strictEqual(v.training_load, w.training_load);
  }
  const swim = build("Schwimmen", [[200, 1, 140, "warmup"], [100, 1, 140, "active"],
    [30, 0, 115, "recovery"], [100, 1, 140, "active"], [200, 1, 140, "cooldown"]]);
  const v = call("workView", swim);
  assert.strictEqual(v.duration_s, 200);
  assert.strictEqual(v.distance_km, 0.2);
  assert.strictEqual(v.pace_min_per_100m, "1:40");
  assert.strictEqual(v.stream.hr[0], null);
  assert.strictEqual(v.stream.hr.at(-1), null);
});

test("Fehlende Hauptteil-Daten werden nicht aus der ganzen Einheit übernommen", () => {
  const w = build("Rad", [[300, 6, 125, "warmup", 100], [3600, 8, 155, "active", 160], [300, 6, 120, "cooldown", 100]]);
  w.stream = null;
  Object.assign(w.laps[1], { hr: null, dist_m: null, power: null, speed: null, np: null });
  const v = call("workView", w);
  for (const key of ["avg_hr", "avg_power_w", "distance_km", "speed_kmh"]) assert.strictEqual(v[key], null, key);
});

test("Normale Einheiten bleiben unverändert", () => {
  const none = (name, w) => { assert.strictEqual(call("workSegments", w), null, name); assert.strictEqual(call("workView", w), w, name); };
  none("Dauerlauf mit km-Runden", (() => { const w = build("Laufen", rep(8, [360, 2.8, 145, "active"])); w.laps.forEach(l => { l.trigger = "distance"; }); return w; })());
  none("Steigerungslauf", build("Laufen", [[900, 2.7, 140], [900, 3.0, 150], [900, 3.4, 162], [600, 3.8, 172]], { laps: false }));
  none("unruhiger Steigerungslauf", build("Laufen", [[1200, 2.8, 145], ...rep(6, [100, 3.32, 156], [100, 3.08, 154]), [900, 3.7, 172]], { laps: false }));
  none("Ampelstopps", build("Laufen", rep(6, [400, 3.6, 165], [40, 0, 140]), { laps: false }));
  // bergab schnell, bergauf langsam bei gleicher Anstrengung
  let hill = 0; const parts = rep(6, [240, 2.9, 168], [180, 4.0, 150]);
  none("hügeliger Lauf", build("Laufen", parts, { laps: false, alt: d => { const p = d % (240 * 2.9 + 180 * 4); return p < 696 ? p * 0.06 : 41.8 - (p - 696) * 0.058; } }));
  none("nur Krafttraining", { file: "k", sport: "Krafttraining", duration_s: 2400, laps: [] });
  none("ohne Runden und Zeitreihe", { file: "l", sport: "Laufen", duration_s: 2400, distance_km: 6 });
});

test("Rad: Intervalle nach Watt, draußen nur bei gleich langen Abschnitten", () => {
  const parts = [[900, 8, 125, "warmup", 140], ...rep(4, [480, 9, 165, "interval", 260], [240, 7, 130, "recovery", 120]), [600, 8, 125, "cooldown", 130]];
  const v = call("workView", build("Rad", parts, { sub_sport: "Virtuell" }));
  assert.deepStrictEqual([v._work.label, v.avg_power_w, v.normalized_power_w], ["4 × 8 min", 260, 260]);
  assert.strictEqual(call("workSegments", build("Rad", parts, { laps: false, sub_sport: "Virtuell" })).segments.length, 4);
  const hills = [[900, 8, 125, "", 140], [200, 5, 160, "", 270], [500, 11, 130, "", 100], [700, 5, 165, "", 260], [300, 11, 130, "", 90], [420, 5, 165, "", 265], [600, 8, 125, "", 120]];
  assert.strictEqual(call("workSegments", build("Rad", hills, { laps: false, sub_sport: "Straße" })), null);
});

test("Schwimmen: Pausen am Beckenrand zählen nicht mit", () => {
  // locker 5 × 200 m mit 40 s Pause (Runde ohne Strecke)
  const w = build("Schwimmen", rep(5, [260, 200 / 260, 140, "active"], [40, 0, 105, "rest"]), { pace_min_per_100m: "2:10" });
  w.laps.forEach(l => { l.speed = null; });
  const v = call("workView", w);
  assert.deepStrictEqual([v._work.mode, v.duration_s, v.pace_min_per_100m], ["swim", 1300, "2:10"]);
  assert.ok(v.avg_hr > w.avg_hr);
  // CSS-Intervalle mit Ein- und Ausschwimmen -> nur die Intervalle, auch bei den Bahnen
  const css = build("Schwimmen", [[400, 0.7, 125, "warmup"], [30, 0, 105, "rest"], ...rep(6, [108, 100 / 108, 160, "interval"], [20, 0, 130, "rest"]), [290, 0.69, 125, "cooldown"]]);
  css.lengths = [...Array(css.laps[0].dist_m / 25 | 0).fill({ duration_s: 36, swolf: 56 }), ...Array(24).fill({ duration_s: 27, swolf: 45 }), ...Array(8).fill({ duration_s: 36, swolf: 57 })];
  const c = call("workView", css);
  assert.deepStrictEqual([c._work.label, c.pace_min_per_100m, c.avg_swolf], ["6 × 100 m", "1:48", 45]);
});

test("Vergleiche nur unter Gleichen: Intervalle gegen Intervalle, Dauerläufe ohne Intervall-Tage", () => {
  const day = (w, d) => ({ ...w, _date: new Date(`2026-11-${d}T17:00:00`) });
  const easy = [1, 2, 3].map(i => day(build("Laufen", [[2400, 2.8, 145]], { laps: false, file: "e" + i, avg_hr: 145 }), "0" + i));
  const iv = [4, 5, 6].map(i => day(build("Laufen", VO2, { file: "i" + i }), "0" + i));
  const now = build("Laufen", VO2, { file: "now" });
  const get = (w, all, opts) => plain(call("workoutMetricInsights", w, all, app.athleteProfile, opts)).find(x => x.id === "hr_at_pace");
  assert.strictEqual(get(now, easy), undefined);
  assert.match(get(now, [...easy, ...iv]).compare.baseText, /3 Läufe mit ähnlichem Tempo/);
  const zone = plain(call("workoutMetricInsights", now, [], app.athleteProfile)).find(x => x.id === "hr_zone");
  assert.match(zone.rangeText, /Spitze je Abschnitt Ø 17\d bpm/);
  const whole = plain(call("workoutMetricInsights", now, [], app.athleteProfile, { whole: true })).find(x => x.id === "hr_zone");
  assert.ok(whole.value < zone.value);
});

// Echte Prompt-Builder und beide API-Adapter, ohne Netzaufruf.
function coachContext(workouts) {
  const ctx = vm.createContext({
    console, window: {}, ALL: workouts, DATA: workouts, plannedWorkouts: [],
    athleteProfile: app.athleteProfile, sportGroup: app.sportGroup, isIndoorRide: app.isIndoorRide,
    comparisonGroupLabel: w => w.sport, planShiftDay: (d, n) => ctx.ctxShift(d, n),
    getPrimaryGoal: () => null, getWeeklyTargets: () => null, getPhaseTimeline: () => [],
    plannedWorkoutsForGoal: () => [], goals: []
  });
  for (const file of ["utils/dates", "utils/formatting", "analytics/zones", "analytics/work-segments",
    "analytics/workout-comparison", "analytics/workout-profile", "ai/context-builder", "ai/context-extras",
    "ai/prompts", "ai/coach-chat", "ai/ollama", "ai/claude", "ai/provider", "components/morning-report"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "js", file + ".js"), "utf8"), ctx, { filename: file });
  }
  ctx.buildCompactContext = () => "";
  return ctx;
}

test("6 × 400 m: getrennte Daten in Analyse, Chat, Plan, Tagescheck und Morgenbericht bis zur API", async () => {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const w = build("Laufen", VO2, { _date: yesterday });
  const ctx = coachContext([w]);
  const effort = ctx.workView(w);
  const signals = { gate: { reasons: [] }, signs: [], strain: [] };
  const prompts = [
    ctx.buildWorkoutAnalysisPrompt(w, []),
    ctx.buildCoachChatPrompt({ messages: [{ role: "user", text: "Wie lief es?" }] }),
    ctx.buildPlanContext({ id: "g" }, [ctx.todayStr()]),
    ctx.buildDailyCheckPrompt(null, [], signals, null),
    ctx.buildMorningPrompt({}, [])
  ];
  const sent = [];
  ctx.apiCall = async (path, method, body) => {
    sent.push({ path, prompt: body.prompt });
    return { data: { response: "ok" } };
  };
  for (const available of [true, false]) {
    vm.runInContext(`claudeStatus = { available: ${available} }`, ctx);
    for (const prompt of prompts) {
      await ctx.callAiText(prompt);
      const request = sent.at(-1);
      assert.strictEqual(request.path, available ? "ai/claude/chat" : "ai/chat");
      assert.match(request.prompt, /6 × 400 m, zusammen 9:36 min, 2,4 km, Ø 4:00 min\/km/);
      assert.ok(request.prompt.includes("Ø HF " + effort.avg_hr));
      const total = request.prompt.split(/Übungsphase \(für Leistung maßgeblich\)|BELASTUNG \(maßgeblich\)/)[0];
      assert.ok(total.includes("Ø HF " + w.avg_hr));
      assert.ok(total.includes(w.pace_min_per_km + " min/km"));
      assert.ok(!total.includes("Ø HF " + effort.avg_hr));
      assert.match(request.prompt, /Zeit dazwischen separat: 5 × Ø 120 s/);
      assert.match(request.prompt, /Load 90/);
    }
  }
  assert.match(prompts[0], /R3 Erholung/);
});

test("Rolle: Leistungswerte und FTP-Anteil stammen aus dem Arbeitsblock", () => {
  const w = build("Rad", [[900, 8, 125, "warmup", 140], ...rep(4, [480, 9, 165, "interval", 260],
    [240, 7, 130, "recovery", 120]), [600, 8, 125, "cooldown", 130]], { sub_sport: "Virtuell" });
  const ctx = coachContext([w]);
  const prompt = ctx.buildWorkoutAnalysisPrompt(w, []);
  assert.match(prompt, /BELASTUNG .*4 × 8 min.*Ø 260 W.*NP 260 W.*104% FTP/);
  assert.ok(prompt.split("BELASTUNG (maßgeblich)")[0].includes("Ø " + w.avg_power_w + " W"));
  assert.match(ctx.chatWorkoutLine(w), /Ø 260 W/);
});

test("Tipps für geplantes Training: keine gemeinsamen Durchschnitte für Intervalle und Dauerlauf", () => {
  const run = build("Laufen", VO2);
  const easy = build("Laufen", [[2400, 2.8, 145]], { avg_hr: 141 });
  const ctx = coachContext([run, easy]);
  const prompt = ctx.buildLessonsPrompt({ sport: "Laufen", title: "Lauf" }, [run, easy]);
  assert.match(prompt, /6 × 400 m.*4:00 min\/km/);
  assert.match(prompt, /Ø HF bisher: 141 bpm/);
  assert.match(ctx.chatWorkoutLine(easy), /Ø HF 141/);
  const swim = build("Schwimmen", rep(5, [260, 200 / 260, 140, "active"], [40, 0, 105, "rest"]), { pace_min_per_100m: "2:10" });
  assert.match(ctx.ctxTrainingLine(swim), /25 min.*2:30 min\/100m inkl. Pausen.*21:40 min.*2:10 min\/100m/);
});
