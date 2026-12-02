// Sammelt die echten KI-Anfragen der App (Beispieldaten) fuer den Modell-Vergleich.
const { chromium } = require("playwright");
const fs = require("fs");
(async () => {
  const res = await fetch("http://127.0.0.1:5055/api/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "nico", password: "richtig-langes-passwort" }) });
  const token = (await res.json()).data.token;
  const b = await chromium.launch(); const ctx = await b.newContext();
  await ctx.addInitScript(t => { localStorage.setItem("triathlon_dashboard_token_v1", t); localStorage.setItem("triathlon_dashboard_onboarding_done_v1", "1"); }, token);
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", e => errs.push(e.message)); p.on("console", m => { if (m.type() === "error") console.log("[seite]", m.text()); });
  // Nichts darf wirklich gespeichert werden
  await p.route("**/api/v1/store/**", r => r.request().method() === "GET" ? r.continue() : r.fulfill({ status: 200, contentType: "application/json", body: '{"success":true,"data":{}}' }));
  await p.goto("http://127.0.0.1:5055/index.html"); await p.waitForTimeout(3000);
  const out = await p.evaluate(() => {
    Object.assign(athleteProfile, { maxHr: 190, restingHr: 50, weeklyHours: 8, trainingDaysPerWeek: 6, gender: "m", birthDate: "1991-05-04",
      ftpWatts: 230, swimCss: "1:55", includeStrength: true, includeMobility: true, swimDays: ["di", "fr"], longDays: ["sa"],
      experienceLevel: "mittel", strongDiscipline: "Rad", weakDiscipline: "Schwimmen", limitations: "Leichte Achillessehnen-Reizung links (seit 2 Wochen)" });
    // Gesundheitsdaten der letzten 30 Tage (Beispiel), heute etwas schlechter
    const daily = {};
    for (let i = 30; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000); const k = wellnessDateKey(d);
      daily[k] = { sleep_min: i === 0 ? 372 : 440 + (i % 5) * 8, sleep_deep_min: i === 0 ? 48 : 80, hrv_ms: i === 0 ? 47 : 58 + (i % 4), resting_hr: i === 0 ? 54 : 49,
        body_battery_high: i === 0 ? 61 : 85, body_battery_low: 22, body_battery_charged: i === 0 ? 34 : 60, readiness_score: i === 0 ? 38 : 66, readiness_level: i === 0 ? "LOW" : "MODERATE",
        stress_avg: 28, resp_sleep: 14.2, skin_temp_dev_c: 0.2 };
    }
    WELLNESS = { generated_at: new Date().toISOString(), sync: null, daily };
    const today = todayStr();
    const prompts = [];
    const add = (id, label, task, prompt, schema = null, json = false) => prompts.push({ id, label, task, schema, json, prompt: claudePromptText(prompt, json, schema) });

    // 1) Trainingsplan: die nächsten 7 Tage neu
    const goal = goals.find(g => g.isPrimary) || goals[0];
    plannedWorkouts = plannedWorkouts.filter(x => x.date <= today);
    const windowDates = []; for (let i = 1; i <= 7; i++) windowDates.push(localDateStr(new Date(Date.now() + i * 86400000)));
    add("plan", "Trainingsplan (7 Tage)", "plan", buildTrainingPlanPrompt(goal, windowDates), null, true);
    const planMeta = { goalId: goal.id, windowDates };

    const safe = (id, fn) => { try { fn(); } catch (e) { console.error(id, e.message); } };
    const sp = (d, n) => localDateStr(new Date(new Date(d + "T12:00:00").getTime() + n * 86400000));
    const tomorrow = sp(today, 1);

    // Für die übrigen Aufgaben: ein Beispielplan für heute bis +6 Tage
    const pwBase = { goalId: goal.id, status: "geplant", source: "ai" };
    plannedWorkouts = plannedWorkouts.concat([
      { ...pwBase, id: "bm1", date: today, sport: "Rad", title: "Sweetspot-Intervalle", duration_min: 75, intensity: "hart", description: "15 min einfahren, 3x12 min bei 88-92% FTP (200-210 W), 5 min Pause, 10 min ausfahren" },
      { ...pwBase, id: "bm2", date: today, sport: "Mobility", title: "Mobility", duration_min: 15, intensity: "leicht", description: "Hüfte und Waden" },
      { ...pwBase, id: "bm3", date: tomorrow, sport: "Laufen", title: "Schwellenlauf", duration_min: 60, intensity: "hart", description: "15 min locker, 4x8 min an der Schwelle (4:35-4:45 min/km), 2 min Trabpause, 10 min auslaufen" },
      { ...pwBase, id: "bm4", date: sp(today, 2), sport: "Schwimmen", title: "Technik + Ausdauer", duration_min: 50, intensity: "mittel", description: "2500 m: 400 ein, 8x50 Technik, 6x200 bei 2:00/100m, 200 aus" },
      { ...pwBase, id: "bm5", date: sp(today, 4), sport: "Rad", title: "Lange Ausfahrt", duration_min: 180, intensity: "leicht", description: "Locker GA1, 140-165 W" },
    ]);

    // 2) Analysen: Lauf und Rad
    const analysisOf = (sport, id, label) => {
      const w = ALL.filter(x => !x.is_summary && x.sport === sport && x._date).sort((a, c) => c._date - a._date)
        .find(x => findComparableWorkouts(x, workoutsBefore(x, ALL)).length >= 3);
      if (w) add(id, label, "analysis", buildWorkoutAnalysisPrompt(w, findComparableWorkouts(w, workoutsBefore(w, ALL))));
      else console.error("keine passende Einheit:", sport);
    };
    safe("analysis", () => analysisOf("Laufen", "analysis", "Analyse: Laufeinheit"));
    safe("analysis_bike", () => analysisOf("Rad", "analysis_bike", "Analyse: Radeinheit"));

    // 3) Morgenbericht: schlechte und gute Nacht
    safe("morning", () => add("morning", "Morgenbericht: schlechte Nacht", "morning", buildMorningPrompt(morningNight(today), morningPlanToday(today))));
    safe("morning_good", () => {
      const keep = WELLNESS.daily[today];
      WELLNESS.daily[today] = { ...keep, sleep_min: 478, sleep_deep_min: 95, hrv_ms: 64, resting_hr: 47, body_battery_high: 92, body_battery_charged: 70, readiness_score: 84, readiness_level: "HIGH" };
      add("morning_good", "Morgenbericht: gute Nacht", "morning", buildMorningPrompt(morningNight(today), morningPlanToday(today)));
      WELLNESS.daily[today] = keep;
    });

    // 4) Chat: eine einfache und eine knifflige Frage
    const chat = text => ({ id: "c", title: "", messages: [{ id: "m1", role: "user", text, at: new Date().toISOString() }] });
    safe("chat_simple", () => add("chat_simple", "Chat: einfache Frage", "chat", buildCoachChatPrompt(chat("Warum soll ich die lockeren Läufe so langsam laufen? Fühlt sich fast wie Gehen an.")), null, true));
    safe("chat_hard", () => add("chat_hard", "Chat: Woche anpassen", "chat", buildCoachChatPrompt(chat("Ich habe schlecht geschlafen, meine Achillessehne zwickt wieder und am Samstag bin ich auf einer Hochzeit. Wie passe ich die Woche an?")), null, true));

    // 5) Mobility
    safe("mobility", () => {
      const tp = trainingProfile();
      const allowed = allowedMobilityExercises(tp, mobilityPainfulIds(today));
      const ids = allowed.map(e => e.id);
      const contextLines = [...trainingProfileContextLines(), `Verletzungen/Einschränkungen: ${athleteProfile.limitations}`];
      add("mobility", "Mobility-Einheit (20 min)", "mobility", buildMobilityPrompt({ minutes: 20, focus: null, allowed, contextLines,
        recent: recentMobilitySports(ALL, today), history: mobilityState.history }), mobilityResponseSchema(ids), true);
    });

    // 6) Tages-Check (heute/morgen hart, Erholung schlecht)
    safe("dailycheck", () => {
      const cands = plannedWorkouts.filter(p => ["bm1", "bm3"].includes(p.id));
      add("dailycheck", "Tages-Check (Plan an Erholung anpassen)", "dailycheck", buildDailyCheckPrompt(goal, cands, planCheckSignals(today), null), PLAN_CHECK_AI_SCHEMA, true);
    });

    // 7) Alternative / kürzere Variante einer geplanten Einheit
    safe("alternative", () => add("alternative", "Alternative für eine Einheit", "alternative", buildRegeneratePrompt(plannedWorkouts.find(p => p.id === "bm3"), "alternative", goal), null, true));
    safe("shorter", () => add("shorter", "Kürzere Variante einer Einheit", "alternative", buildRegeneratePrompt(plannedWorkouts.find(p => p.id === "bm5"), "shorter", goal), null, true));

    // 8) Hinweise vor einer geplanten Einheit
    safe("lessons", () => { const pw = plannedWorkouts.find(p => p.id === "bm3"); add("lessons", "Tipps vor einer Einheit", "lessons", buildLessonsPrompt(pw, findComparableWorkouts(pw, ALL))); });

    // 9) Einordnungen und Empfehlungen
    safe("focus", () => add("focus", "Trainingsfokus (Ist vs. Soll)", "focus", buildFocusPrompt()));
    safe("perfSummary", () => add("perfSummary", "Leistungszustand", "perfSummary", buildPerformanceSummaryPrompt()));
    safe("outlook", () => add("outlook", "Empfehlung Heute/Woche", "recommendation", buildOutlookPrompt(buildOutlookFacts(), goal), null, true));
    safe("recommendation", () => add("recommendation", "Ziel-Empfehlung", "recommendation", buildCoachPrompt(goal)));
    return { created: new Date().toISOString(), today, planMeta, prompts };
  });
  console.log(out.prompts.map(x => `${x.id}: ${x.prompt.length} Zeichen`).join("\n"), errs);
  fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
  await b.close();
})();
