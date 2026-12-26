// Baut den kompakten Text-Kontext (Form, Umfang, Bestzeiten, Profil, Erholung, Ziel)
// fuer das LLM - bewusst aggregiert statt Rohdaten, siehe docs/AI_CONTEXT.md.

// Alle KI-Aufgaben nutzen dieselben Abschnitte wie die Trainingsansicht.
// Zeit zwischen Belastungen kann auch lockeres Weiterlaufen sein.
function ctxWorkText(w) {
  const view = typeof workView === "function" ? workView(w) : w;
  const k = view._work;
  if (!k) return "";
  const parts = [workSummaryText(view)];
  if (w.sport === "Rad" && view.normalized_power_w != null) parts.push(`NP ${Math.round(view.normalized_power_w)} W`);
  if (view.avg_power_w && view.speed_kmh != null && sportGroup(w.sport) === "Rad") {
    parts.push(`Ø ${fmtNum(view.speed_kmh, 1)} km/h`);
  }
  if (view.avg_cadence != null && k.mode === "interval" && sportGroup(w.sport) !== "Schwimmen") {
    parts.push(`Ø Kadenz ${Math.round(view.avg_cadence)}`);
  }
  if (k.source === "stream") parts.push("Abschnitte aus der Messkurve geschätzt");
  const gaps = k.segments.slice(1).map((seg, i) => seg.start_s - k.segments[i].end_s).filter(t => t > 0);
  if (gaps.length) {
    const avg = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
    parts.push(`Zeit dazwischen separat: ${gaps.length} × Ø ${avg} s`);
  }
  return parts.join(", ");
}

// Die Originalwerte sind Kontext für den Gesamtaufwand. Für Vergleiche
// ausschließlich die getrennt ausgewiesene Übungsphase verwenden.
function ctxTotalMetrics(w) {
  const values = [];
  if (w.pace_min_per_km) values.push(`Ø ${w.pace_min_per_km} min/km`);
  else if (w.sport === "Schwimmen" && w.distance_km > 0 && (w.duration_s || w.duration_min)) {
    // Die gespeicherte Schwimm-Pace enthält oft nur Zeit in Bewegung.
    const seconds = w.duration_s || w.duration_min * 60;
    values.push(`Ø ${secondsToPace(seconds / (w.distance_km * 10))} min/100m inkl. Pausen`);
  } else if (w.pace_min_per_100m) values.push(`Ø ${w.pace_min_per_100m} min/100m`);
  else if (w.speed_kmh != null) values.push(`Ø ${fmtNum(w.speed_kmh, 1)} km/h`);
  if (w.avg_hr != null) values.push(`Ø HF ${Math.round(w.avg_hr)}`);
  if (w.avg_power_w != null) values.push(`${w.sport === "Laufen" ? "Laufleistung " : ""}Ø ${Math.round(w.avg_power_w)} W`);
  if (w.sport === "Rad" && w.normalized_power_w != null) values.push(`NP ${Math.round(w.normalized_power_w)} W`);
  if (w.avg_cadence != null && w.sport !== "Schwimmen") values.push(`Ø Kadenz ${Math.round(w.avg_cadence)}`);
  return values.join(", ");
}

function ctxTrainingLine(w, withHr = false) {
  const info = typeof CoachEvidence !== "undefined" ? CoachEvidence.compact(w) : "";
  const extra = info ? " | " + info : "";
  const work = ctxWorkText(w);
  const parts = [];
  if (w.duration_min != null) parts.push(`${Math.round(w.duration_min)} min`);
  if (w.training_load != null) parts.push(`Load ${Math.round(w.training_load)}`);
  if (work) {
    if (w.distance_km != null) parts.push(`${fmtNum(w.distance_km, 2)} km`);
    parts.push(ctxTotalMetrics(w));
    return `${w.sport} gesamt (Umfang inkl. Aufwärmen, Erholung und Abwärmen): ${parts.filter(Boolean).join(", ")} | Übungsphase (für Leistung maßgeblich): ${work}${extra}`;
  }
  if (typeof CoachEvidence !== "undefined" && ctxTotalMetrics(w)) parts.push(ctxTotalMetrics(w));
  else if (withHr && w.avg_hr) parts.push(`Ø HF gesamt ${Math.round(w.avg_hr)}`);
  return w.sport + (parts.length ? " gesamt " + parts.join(", ") : "") + extra;
}

function ctxRecentEfforts(workouts) {
  if (typeof workSegments !== "function") return "";
  const efforts = workouts.filter(w => !w.is_summary && workSegments(w))
    .sort((a, b) => b._date - a._date).slice(0, 5);
  if (!efforts.length) return "";
  return "Letzte Einheiten mit getrennten Belastungswerten:\n" +
    efforts.map(w => `${fmtDate(w._date)} ${ctxTrainingLine(w)}`).join("\n");
}

// Eine Woche der Periodisierung (getWeeklyTargets, js/analytics/periodization.js)
// als Satzteil, z.B. "Belastungswoche (Aufbau), Zielumfang 315 min (105 % des
// aktuellen Wochenumfangs)". Ohne aktuellen Wochenumfang nur der Prozentwert.
function periodWeekText(w) {
  const label = `${PERIOD_WEEK_LABELS[w.type]} (${PERIOD_PHASES[w.phase].label})`;
  const pct = `${Math.round(w.targetPct * 100)} % des aktuellen Wochenumfangs`;
  return w.targetMin != null ? `${label}, Zielumfang ${w.targetMin} min (${pct})` : `${label}, Zielumfang ${pct} (in Minuten noch unbekannt)`;
}

// Gemessene Erholung der letzten Nacht (Garmin) als kurze Textbausteine -
// für den Coach-Kontext und den täglichen Plan-Check (js/components/plan-check.js).
function garminRecoveryBits() {
  const wellBits = [];
  if (typeof latestWellness !== "function") return wellBits;
  // Knapp formuliert (spart Tokens): je Wert eine Abweichung von der eigenen
  // Basislinie bzw. die Einordnung von Garmin - keine doppelten Angaben.
  const hrv = wellnessDeviation("hrv_ms");
  const hrvStatus = latestWellness("hrv_status");
  const bLow = latestWellness("hrv_baseline_low"), bHigh = latestWellness("hrv_baseline_high");
  if (hrv) {
    const d = Math.round(hrv.deltaPct);
    const extra = [hrvStatus ? `Garmin ${hrvStatus.value}` : null, bLow && bHigh ? `Normbereich ${Math.round(bLow.value)}-${Math.round(bHigh.value)}` : null].filter(Boolean);
    wellBits.push(`HRV ${Math.round(hrv.value)} ms (${d >= 0 ? "+" : ""}${d}% ggü. 30-T-Mittel ${Math.round(hrv.baseline)}${extra.length ? "; " + extra.join(", ") : ""})`);
  } else if (hrvStatus) wellBits.push(`HRV-Status laut Garmin: ${hrvStatus.value}`);
  const rhr = wellnessDeviation("resting_hr");
  if (rhr) {
    const d = Math.round(rhr.value - rhr.baseline);
    wellBits.push(`Ruhepuls ${Math.round(rhr.value)} (${d >= 0 ? "+" : ""}${d} ggü. Mittel)`);
  }
  const sleep = latestWellness("sleep_min");
  if (sleep) {
    const base = wellnessBaseline("sleep_min");
    const h = Math.floor(sleep.value / 60), m = Math.round(sleep.value % 60);
    const score = latestWellness("sleep_score");
    // Tiefschlaf sagt mehr über die Erholung als die reine Dauer
    const deep = latestWellness("sleep_deep_min");
    const extra = [base ? `Mittel ${fmtNum(base / 60, 1)} h` : null, score ? `Score ${Math.round(score.value)}` : null, deep ? `Tiefschlaf ${Math.round(deep.value)} min` : null].filter(Boolean);
    wellBits.push(`Schlaf ${h}:${String(m).padStart(2, "0")} h${extra.length ? ` (${extra.join(", ")})` : ""}`);
  }
  const bb = latestWellness("body_battery_high"), bbLow = latestWellness("body_battery_low");
  if (bb) {
    // Tagestief mitgeben: ein Hoch von 90 sagt wenig, wenn der Wert auf 5 faellt.
    wellBits.push(`Body Battery ${Math.round(bb.value)}${bbLow ? `/${Math.round(bbLow.value)}` : ""} (max/min)`);
  }
  const ts = latestWellness("training_status");
  if (ts) wellBits.push(`Trainingszustand laut Garmin: ${ts.value}`);
  // Weitere Nachtwerte der Uhr - Temperatur, Atmung und Sauerstoff sind
  // oft die ersten Zeichen eines Infekts, noch bevor man sich krank fühlt.
  const ready = latestWellness("readiness_score", 2);
  if (ready) {
    const lvl = latestWellness("readiness_level", 2);
    wellBits.push(`Trainingsbereitschaft laut Garmin morgens ${Math.round(ready.value)}/100${lvl ? ` (${lvl.value})` : ""}`);
  }
  // Über den Tag neu berechnet (sinkt z. B. nach einem Training)
  const live = typeof wellnessLiveToday === "function" ? wellnessLiveToday() : null;
  if (live) {
    const bits = [live.ready != null ? `Trainingsbereitschaft ${Math.round(live.ready)}/100` : null, live.battery != null ? `Body Battery ${Math.round(live.battery)}` : null].filter(Boolean);
    wellBits.push(`Aktuell${live.at ? ` (Stand ${live.at} Uhr)` : ""}: ${bits.join(", ")}`);
  }
  const temp = latestWellness("skin_temp_dev_c", 3);
  if (temp) wellBits.push(`Handgelenktemperatur nachts ${temp.value >= 0 ? "+" : "−"}${fmtNum(Math.abs(temp.value), 1)} °C ggue. eigenem Normalwert${temp.value >= 0.8 ? " (erhöht - möglicher Infekt)" : ""}`);
  const resp = wellnessDeviation("resp_sleep");
  if (resp) {
    const d = resp.value - resp.baseline;
    wellBits.push(`Atemfrequenz im Schlaf ${fmtNum(resp.value, 1)}/min (${d >= 0 ? "+" : "−"}${fmtNum(Math.abs(d), 1)} ggue. 30-Tage-Mittel)`);
  } else {
    const r = latestWellness("resp_sleep", 3) || latestWellness("resp_waking", 3);
    if (r) wellBits.push(`Atemfrequenz ${fmtNum(r.value, 1)}/min`);
  }
  // Blutsauerstoff nur, wenn er auffällig ist - sonst sagt er nichts
  const spo2 = latestWellness("spo2_avg", 3);
  const spo2Low = latestWellness("spo2_low", 3);
  if (spo2 && (spo2.value < 95 || (spo2Low && spo2Low.value < 88))) {
    wellBits.push(`Blutsauerstoff (SpO2) Ø ${Math.round(spo2.value)} %${spo2Low ? `, tiefster Wert ${Math.round(spo2Low.value)} %` : ""} (niedrig)`);
  }
  const stress = wellnessDeviation("stress_avg");
  if (stress) wellBits.push(`Stress (Garmin, 0-100) Ø ${Math.round(stress.value)} (30-Tage-Mittel ${Math.round(stress.baseline)})`);
  const sleepStress = latestWellness("sleep_stress", 2);
  if (sleepStress) wellBits.push(`Stress im Schlaf Ø ${Math.round(sleepStress.value)}`);
  return wellBits;
}

// `goal` ist optional - ohne Ziel (z.B. für die allgemeine KI-
// Leistungszustand-Zusammenfassung im Coach-Tab, siehe buildPerformanceSummaryPrompt()
// in prompts.js) werden die zielspezifischen Zeilen (Ziel/Unterdisziplinen/
// Race-Readiness) einfach weggelassen statt mit leeren Werten aufzufüllen.
// `forPlan`: für die Planerstellung (buildPlanContext) - ohne VO2max,
// Bestzeiten, Körperzusammensetzung und Ernährung (für die Planung ohne
// Nutzen, kosten aber Tokens), ohne die Wochenzeile (steht dort ausführlicher
// unter "Periodisierung") und den Race-Readiness-Score ohne Einzelfaktoren
// (die wiederholen nur Form/ACWR).
function buildCompactContext(goal, { forPlan = false, forChat = false } = {}) {
  const series = computeLoadSeries();
  const last = series && series.length ? series[series.length - 1] : null;
  const ctl = last ? last.ctl : null;
  const atl = last ? last.atl : null;
  const tsb = last ? last.tsb : null;
  const acwr = (last && last.ctl > 0.5) ? last.atl / last.ctl : null;

  const cutoff = new Date(Date.now() - 28 * 86400000);
  const recent = DATA.filter(w => w._date && w._date >= cutoff);
  const hBySport = { Schwimmen: 0, Rad: 0, Laufen: 0 };
  recent.forEach(w => {
    const g = sportGroup(w.sport);
    if (hBySport[g] != null) hBySport[g] += (w.duration_min || 0);
  });

  const todayMid = new Date(); todayMid.setHours(0, 0, 0, 0);
  const eventDate = goal && goal.date ? new Date(goal.date + "T00:00:00") : null;
  const daysUntil = eventDate ? Math.round((eventDate - todayMid) / 86400000) : null;

  const lines = [];
  lines.push(`Heute: ${todayStr()}`);

  // Status-Texte (tsbStatusLabel/acwrStatusLabel, js/analytics/training-load.js)
  // sind dieselbe Einordnung wie die Badges im Dashboard - so muss die KI die
  // Schwellenwerte nicht selbst raten, sondern bekommt die fertige Einordnung.
  const tsbStatus = tsbStatusLabel(tsb);
  const acwrStatus = acwrStatusLabel(acwr);
  const formBits = [];
  if (ctl != null) formBits.push(`CTL ${fmtNum(ctl, 1)}`);
  if (atl != null) formBits.push(`ATL ${fmtNum(atl, 1)}`);
  if (tsb != null) formBits.push(`TSB ${tsb >= 0 ? "+" : ""}${fmtNum(tsb, 1)}${tsbStatus ? " (" + tsbStatus.text + ")" : ""}`);
  if (acwr != null) formBits.push(`ACWR ${fmtNum(acwr, 2)}${acwrStatus ? " (" + acwrStatus.text + ")" : ""}`);
  if (formBits.length) lines.push(`Form: ${formBits.join(" | ")}`);

  // Trainingsmonotonie (Foster 1998, computeMonotonyStrainSeries) - relevant
  // fürs Übertrainings-/Verletzungsrisiko, bisher nicht Teil des Kontexts.
  const monotonySeries = computeMonotonyStrainSeries();
  const monotony = monotonySeries && monotonySeries.length ? monotonySeries[monotonySeries.length - 1].monotony : null;
  if (monotony != null) {
    const monoStatus = monotonyStatusLabel(monotony);
    lines.push(`Trainingsmonotonie (7 Tage): ${fmtNum(monotony, 2)}${monoStatus ? " (" + monoStatus.text + ")" : ""}`);
  }

  // VO2max-Schätzung + Trend, getrennt je Sportart (js/analytics/performance.js)
  // - hilft, Zielzeiten realistisch einzuschätzen statt dass die KI dafür
  // raten muss. Laufen und Rad bewusst nicht vermischt (siehe dort).
  const vo2 = forPlan ? {} : computeVo2MaxEstimate();
  if (vo2.laufen) {
    lines.push(`VO2max Laufen: ${fmtNum(vo2.laufen.value, 1)} ml/kg/min (${vo2.laufen.methodLabel})${vo2.laufen.trendLabel ? ", " + vo2.laufen.trendLabel : ""}`);
  }
  if (vo2.rad) {
    lines.push(`VO2max Rad: ${fmtNum(vo2.rad.value, 1)} ml/kg/min (${vo2.rad.methodLabel})${vo2.rad.trendLabel ? ", " + vo2.rad.trendLabel : ""}`);
  }

  const volBits = [];
  if (hBySport.Schwimmen > 0) volBits.push(`Schwimmen ${fmtH(hBySport.Schwimmen)}h`);
  if (hBySport.Rad > 0) volBits.push(`Rad ${fmtH(hBySport.Rad)}h`);
  if (hBySport.Laufen > 0) volBits.push(`Laufen ${fmtH(hBySport.Laufen)}h`);
  if (volBits.length) lines.push(`Letzte 4 Wochen: ${volBits.join(" | ")}`);

  const profBits = [];
  const athleteAge = getAthleteAge();
  if (athleteAge != null) profBits.push(`${athleteAge} Jahre`);
  if (athleteProfile.experienceLevel) profBits.push(`Erfahrung ${ONB_EXP_LABELS[athleteProfile.experienceLevel] || athleteProfile.experienceLevel}`);
  if (athleteProfile.strongDiscipline) profBits.push(`Stärke ${athleteProfile.strongDiscipline}`);
  if (athleteProfile.weakDiscipline) profBits.push(`Schwäche ${athleteProfile.weakDiscipline}`);
  if (Array.isArray(athleteProfile.trainingDays) && athleteProfile.trainingDays.length) {
    profBits.push(`Trainingstage ${athleteProfile.trainingDays.map(d => WEEKDAY_LABELS[d] || d).join("/")}`);
  } else if (athleteProfile.trainingDaysPerWeek) {
    profBits.push(`${athleteProfile.trainingDaysPerWeek} Tage/Woche`);
  }
  if (Array.isArray(athleteProfile.swimDays) && athleteProfile.swimDays.length) {
    profBits.push(`Schwimmtage ${athleteProfile.swimDays.map(d => WEEKDAY_LABELS[d] || d).join("+")}`);
  }
  if (Array.isArray(athleteProfile.longDays) && athleteProfile.longDays.length) {
    profBits.push(`lange Einheit ${athleteProfile.longDays.map(d => WEEKDAY_LABELS[d] || d).join("+")}`);
  }
  if (athleteProfile.typicalSessionMin) profBits.push(`~${athleteProfile.typicalSessionMin} Min./Einheit`);
  const swimRange = typeof swimMeterRange === "function" ? swimMeterRange() : null;
  if (swimRange) profBits.push(`Schwimmeinheiten ${swimRange.min && swimRange.max ? `${swimRange.min}-${swimRange.max} m` : swimRange.min ? `mind. ${swimRange.min} m` : `max. ${swimRange.max} m`}`);
  if (athleteProfile.ftpWatts) profBits.push(`Rad-FTP ${athleteProfile.ftpWatts} W (nur Radfahren, Laufwatt separat)`);
  if (athleteProfile.runThresholdPace) profBits.push(`Schwellenpace Lauf ${athleteProfile.runThresholdPace}/km`);
  if (athleteProfile.swimCss) profBits.push(`CSS Schwimmen ${athleteProfile.swimCss}/100m`);
  if (athleteProfile.weeklyHours) profBits.push(`verfügbar ${athleteProfile.weeklyHours}h/Woche`);
  if (profBits.length) lines.push(`Profil: ${profBits.join(" | ")}`);
  // Ausgewertete, noch nicht übernommene Leistungstests (js/analytics/perf-tests.js)
  if (typeof perfTestResults === "function") {
    const applied = athleteProfile.perfTestApplied || {};
    const res = perfTestResults(plannedWorkouts, DATA, athleteProfile).filter(r => applied[r.key] !== r.date);
    if (res.length) lines.push(`Neue Testergebnisse (Schwellen im Profil evtl. veraltet): ${res.map(r => r.text).join(" | ")}`);
  }

  const rec = forPlan ? {} : computeCompactRecords();
  if (rec.laufen) {
    const b = [];
    ["1km", "5km", "10km"].forEach(k => { if (rec.laufen[k]) b.push(`${k} ${rec.laufen[k]}`); });
    if (rec.laufen.pace) b.push(`Ø ${rec.laufen.pace}`);
    if (b.length) lines.push(`Bestzeiten Laufen: ${b.join(" | ")}`);
  }
  if (rec.rad_outdoor) {
    const b = [];
    ["10km", "20km", "40km"].forEach(k => { if (rec.rad_outdoor[k]) b.push(`${k} ${rec.rad_outdoor[k]}`); });
    if (rec.rad_outdoor.geschw) b.push(`Ø ${rec.rad_outdoor.geschw}`);
    if (b.length) lines.push(`Bestzeiten Rad (Outdoor): ${b.join(" | ")}`);
  }
  // Indoor bewusst über die Leistung statt über Distanz/Tempo - die virtuellen
  // Kilometer der Plattform taugen nicht als Bestwert (siehe computeCompactRecords).
  if (rec.rad_indoor) {
    const b = [];
    if (rec.rad_indoor.watt_avg) b.push(`höchste Ø-Leistung ${rec.rad_indoor.watt_avg}`);
    if (rec.rad_indoor.np) b.push(`höchste NP ${rec.rad_indoor.np}`);
    if (rec.rad_indoor.w_pro_kg) b.push(`${rec.rad_indoor.w_pro_kg} W/kg`);
    if (rec.rad_indoor.laengste_dauer) b.push(`längste Dauer ${rec.rad_indoor.laengste_dauer}`);
    if (b.length) lines.push(`Bestwerte Rad (Indoor, Rolle/virtuell - Distanz & km/h simuliert, daher leistungsbasiert): ${b.join(" | ")}`);
  }
  if (rec.schwimmen && rec.schwimmen.pace) lines.push(`Bestzeit Schwimmen: Ø ${rec.schwimmen.pace}`);

  const recBits = [];
  if (recoveryCheck.soreness) recBits.push(`Muskelkater ${RECOVERY_SORENESS_LABELS[recoveryCheck.soreness]}${recoveryCheck.sorenessLocation ? " (" + recoveryCheck.sorenessLocation + ")" : ""}`);
  if (recoveryCheck.energy) recBits.push(`Energie ${RECOVERY_ENERGY_LABELS[recoveryCheck.energy]}`);
  if (recoveryCheck.injury === "yes") recBits.push(`Verletzung${recoveryCheck.injuryNote ? ": " + recoveryCheck.injuryNote : " (keine Details angegeben)"}`);
  if (recBits.length) lines.push(`Erholung heute: ${recBits.join(" | ")}`);

  // Gemessene Erholungswerte aus Garmin Connect - bewusst ERGAENZEND zur
  // subjektiven Abfrage oben, nicht als Ersatz: Gefuehl und Messwert fallen
  // regelmaessig auseinander, und genau diese Diskrepanz ist fuer eine
  // Empfehlung die interessanteste Information.
  //
  // HRV und Ruhepuls werden als Abweichung von der EIGENEN Basislinie
  // ausgegeben, nicht als nackte Zahl: ein HRV-Wert von 62 ms ist ohne
  // Vergleichsgroesse bedeutungslos, "12% unter dem eigenen 30-Tage-Mittel"
  // dagegen eine Aussage. Fehlende Tage bleiben Luecken (nie 0).
  const wellBits = garminRecoveryBits();

  // Koerperzusammensetzung als eigene Zeile mit Trend - fuer die Bewertung von
  // Gewichtsveraenderungen ist entscheidend, OB Muskelmasse oder Fett schwankt.
  if (!forPlan && typeof latestWellness === "function") {
    const compBits = [];
    const w = latestWellness("weight_kg", 30);
    if (w) {
      const base = wellnessBaseline("weight_kg", 60);
      const d = base != null ? w.value - base : null;
      compBits.push(`Gewicht ${fmtNum(w.value, 1)} kg${d != null && Math.abs(d) >= 0.1 ? ` (${d > 0 ? "+" : "−"}${fmtNum(Math.abs(d), 1)} kg ggue. 60-Tage-Mittel)` : ""}`);
    }
    const fat = latestWellness("body_fat_pct", 30);
    if (fat) compBits.push(`Koerperfett ${fmtNum(fat.value, 1)}%`);
    const muscle = latestWellness("muscle_mass_kg", 30);
    if (muscle) compBits.push(`Muskelmasse ${fmtNum(muscle.value, 1)} kg`);
    if (compBits.length) lines.push(`Koerperzusammensetzung (Garmin): ${compBits.join(" | ")}`);
  }
  if (wellBits.length) {
    lines.push(`Gemessene Erholung (Garmin, zuletzt verfuegbare Werte): ${wellBits.join(" | ")}`);
  }

  // Kompakte Zusammenfassung des Erholungs-Logbuchs der letzten 7 Tage, damit
  // die Empfehlung auch ein Muster erkennen kann (z.B. wiederkehrender
  // Muskelkater in derselben Körperregion), ohne den Kontext aufzublähen.
  const recentLog = recoveryLog.filter(e => !isRecoveryCheckEmpty(e)).slice(-7);
  if (recentLog.length) {
    const logBits = recentLog.map(e => {
      const parts = [];
      if (e.soreness && e.soreness !== "none") parts.push(`Muskelkater ${RECOVERY_SORENESS_LABELS[e.soreness]}${e.sorenessLocation ? " (" + e.sorenessLocation + ")" : ""}`);
      if (e.energy) parts.push(`Energie ${RECOVERY_ENERGY_LABELS[e.energy]}`);
      if (e.injury === "yes") parts.push(`Verletzung${e.injuryNote ? ": " + e.injuryNote : ""}`);
      return `${e.date}: ${parts.join(", ") || "unauffällig"}`;
    });
    lines.push(`Erholungs-Logbuch (letzte ${recentLog.length} Tage mit Eintrag): ${logBits.join(" | ")}`);
  }

  // Fertig berechnete Zusatzfakten (js/ai/context-extras.js): echte Intensität
  // aus dem Puls, Soll-Ist, 7-Tage-Trends, besondere Tage, Kennwerte der Uhr,
  // gefühlte Anstrengung und Muster aus 90 Tagen ("Gedächtnis").
  if (typeof CoachEvidence !== "undefined") lines.push(...[CoachEvidence.load(),CoachEvidence.memory()].filter(Boolean));
  if (typeof extraContextLines === "function") extraContextLines().forEach(l => lines.push(l));

  // Plan und Chat haben eigene Listen der absolvierten Einheiten.
  if (!forPlan && !forChat) {
    const efforts = ctxRecentEfforts(recent);
    if (efforts) lines.push(efforts);
  }

  // Ernährungsziel heute (js/analytics/nutrition.js, "Ernährung"-Tab) - dieselbe
  // Berechnung, die auch dort angezeigt wird, damit die Trainingsempfehlung/der
  // Trainingsplan nicht unabhängig davon eigene Ernährungstipps erfindet,
  // sondern auf denselben (schon fertig berechneten) Zahlen aufbaut.
  const macroTargets = (!forPlan && typeof computeDailyMacroTargets === "function") ? computeDailyMacroTargets() : null;
  if (macroTargets) {
    const bits = [`Kohlenhydrate ${macroTargets.carbG}g`];
    if (macroTargets.loadingNote) bits.push(macroTargets.loadingNote);
    else if (macroTargets.biasNote) bits.push(macroTargets.biasNote);
    else bits.push(macroTargets.category.label);
    bits.push(`Eiweiß ${macroTargets.proteinG}g`, `Fett ${macroTargets.fatG}g`);
    lines.push(`Ernährungsziel heute: ${bits.join(" | ")}`);
  }

  if (goal) {
    const zielBits = [`${goal.name}`, goal.sport, goal.date];
    if (daysUntil != null) zielBits.push(`in ${daysUntil} Tagen`);
    if (goal.targetTime) zielBits.push(`${goalIsRelay(goal) ? "Team-Zielzeit" : "Zielzeit"} ${goal.targetTime}`);
    if (goal.distanceKm) zielBits.push(`${fmtNum(goal.distanceKm, 1)}km`);
    lines.push(`Ziel: ${zielBits.join(" | ")}`);
    // Vorlage, Staffel, Streckenart (js/data/race-formats.js) - bei einer
    // Staffel ausdrücklich: nur die eigene Teilstrecke trainieren.
    const raceBits = goalRaceBits(goal);
    if (raceBits.length) lines.push(`Wettkampf: ${raceBits.join(" | ")}`);
    if (goalIsRelay(goal)) lines.push(`Staffel: Der Athlet macht nur ${raceLegNames(goalOwnLegKeys(goal))} - Training und Rennplanung auf diese Teilstrecke(n) ausrichten, die anderen übernimmt das Team.`);

    // Periodisierung: Phase heute mit Erklärung und der Zielumfang dieser
    // Woche - fertig berechnet, die KI soll darauf aufbauen statt eigene
    // Umfänge zu erfinden.
    const phaseNow = computeTrainingPhase(daysUntil);
    lines.push(`Trainingsphase: ${phaseNow.label}${PERIOD_PHASES[phaseNow.key] ? ` – ${PERIOD_PHASES[phaseNow.key].text}` : ""}`);
    const targets = getWeeklyTargets(goal, plannedWorkouts, DATA);
    if (targets && targets.weeks.length) {
      const w = targets.weeks[0];
      if (!forPlan) lines.push(`Diese Woche: ${periodWeekText(w)}; bisher absolviert ${w.doneMin} min, noch geplant ${w.plannedMin} min`);
      if (targets.baselineMin != null) lines.push(`Aktueller Wochenumfang: ${targets.baselineMin} min (${targets.returnAfterWeeks ? `Wiedereinstieg nach ${targets.returnAfterWeeks} leichteren Wochen in Folge` : targets.fromProfile ? "noch kein Training aufgezeichnet - Startwert aus den verfügbaren Stunden" : `letzte normale Woche ab ${targets.baselineWeek}`})${targets.availableMin ? `; Ziel steigt bis zu den verfügbaren ${targets.availableMin} min/Woche` : ""}`);
    }
    if (goal.subDisciplines && goal.subDisciplines.length) {
      const relay = goalIsRelay(goal);
      const subBits = goalLegs(goal).filter(l => l.distanceKm || l.targetTime).map(l => {
        const parts = [];
        if (l.distanceKm) parts.push(`${fmtNum(l.distanceKm, 2)}km`);
        if (l.targetTime) parts.push(`Ziel ${l.targetTime}`);
        return `${l.label}${parts.length ? " " + parts.join(", ") : ""}${relay ? (l.mine ? " (selbst)" : " (Team)") : ""}`;
      });
      if (subBits.length) lines.push(`Teilstrecken: ${subBits.join(" | ")}`);
    }
    if (goal.notes) lines.push(`Notiz: ${goal.notes}`);

    // Race Readiness Score (js/analytics/race-readiness.js) - fasst Form/ACWR/
    // Trainingskonstanz/Taper-Phase speziell für dieses Ziel zu einer
    // Einschätzung zusammen; wurde bisher nur im Coach-Tab angezeigt, nie an
    // die KI selbst weitergegeben, obwohl genau dafür berechnet.
    const readiness = computeRaceReadiness(goal);
    if (readiness) {
      const factorBits = forPlan ? "" : " — " + readiness.factors.map(f => `${f.label}: ${f.note}`).join(" | ");
      lines.push(`Race-Readiness-Score: ${readiness.score}/100 (${readiness.level.label})${factorBits}`);
    }
  }

  // Für Chat und Planung nur die jüngste Referenz, ohne weitere API-Anfrage.
  if ((forChat || forPlan) && typeof workoutMetricInsightLines === "function") {
    const run = recent.filter(w => w.sport === "Laufen" && !w.is_summary && w._date <= new Date())
      .sort((a,b) => b._date-a._date)[0];
    if (run) {
      const technique = workoutMetricInsightLines(run).filter(l => /^- (Bodenkontaktzeit|Schrittfrequenz):/.test(l));
      if (technique.length) lines.push("Letzter Lauf am " + fmtDate(run._date) +
        ". Technik beschreibend, kein Idealwert und keine Korrektur aus einzelnen Abweichungen ableiten.", ...technique);
    }
  }

  // "Dein Trainingsprofil" (js/data/training-profile.js): Ziele, Beschwerden,
  // Hilfsmittel, Mobility-Rückmeldungen - fließt in jede Empfehlung und Planung.
  if (typeof trainingProfileContextLines === "function") trainingProfileContextLines().forEach(l => lines.push(l));

  return lines.join("\n");
}

// Baut den kompakten Text-Kontext fuer die KI-Auswertung EINER Trainingseinheit
// im Vergleich zu `comparable` (gleiche Sportart + Umgebung + ähnliche Distanz/Dauer,
// siehe findComparableWorkouts). Deltas werden hier fertig berechnet - das
// Modell soll nur noch einordnen/interpretieren, nicht selbst rechnen.

// Baut den Kontext für die automatische Trainingsplan-Erstellung (siehe
// generateTrainingPlan in ollama.js): der komplette Ziel-Kontext von
// buildCompactContext() (Form, Monotonie, VO2max, Profil, Bestzeiten,
// Erholung, Race-Readiness) PLUS die planspezifischen Zusatzinfos - eine
// Berechnung wiederverwendet statt den Kontext zweimal aufzubauen.
function buildPlanContext(goal, windowDates) {
  const base = buildCompactContext(goal, { forPlan: true });
  const lines = [base];

  // Periodisierung für die Wochen des Planungsfensters (die Phase heute steht
  // schon im Basis-Kontext): Zielumfang je Woche und was davon schon
  // absolviert/geplant ist - die KI plant den Rest bis zum Ziel.
  const targets = getWeeklyTargets(goal, plannedWorkouts, DATA);
  const windowWeeks = targets ? targets.weeks.filter(w => windowDates.some(d => planWeekKey(d) === w.weekStart)) : [];
  if (windowWeeks.length) {
    lines.push(`Periodisierung (Zielumfang je Woche Mo-So, der Wettkampf selbst zählt nicht mit): ${windowWeeks.map(w => `Woche ab ${w.weekStart}: ${periodWeekText(w)}, davon schon absolviert/geplant ${w.doneMin + w.plannedMin} min`).join(" | ")}`);
  }
  const nextPhase = getPhaseTimeline(new Date(), goal)[1];
  if (nextPhase) lines.push(`Nächster Phasenwechsel: ${PERIOD_PHASES[nextPhase.phase].label} ab ${nextPhase.from}`);

  // "Erweiterte Einstellungen" des Ziels (js/components/coach.js,
  // js/data/goals.js) - alle optional, nur wenn tatsächlich hinterlegt.
  if (goal.priority) {
    const prioLabel = { A: "Hauptrennen", B: "Nebenziel", C: "Trainingswettkampf" }[goal.priority];
    lines.push(`Priorität dieses Ziels: ${goal.priority} (${prioLabel})`);
  }
  if (goal.courseElevationM != null) {
    lines.push(`Streckenprofil: ${goal.courseProfileLabel || goal.courseElevationM + " Hm"}`);
  }
  if (goal.strategyNote) {
    lines.push(`Wettkampf-Strategie-Notiz des Athleten: "${goal.strategyNote}"`);
  }

  // Schwimmtechnik aus den Uhrdaten (js/analytics/swim-technique.js): woran
  // gearbeitet wird und welche Technikübungen zur Wahl stehen.
  const swims = !goal || ["Triathlon", "Schwimmen"].includes(goal.sport) || (athleteProfile.swimDays || []).length;
  if (swims && typeof swimTechniqueContextText === "function") lines.push(swimTechniqueContextText());

  // Wetter-Vorhersage für die geplanten Tage (js/data/weather.js, nur mit Wohnort)
  if (typeof ctxWeatherLine === "function" && typeof weatherForDate === "function") {
    const wl = ctxWeatherLine(windowDates, weatherForDate);
    if (wl) lines.push(wl);
  }

  // Fällige Leistungstests (js/analytics/perf-tests.js) mit festem Tag.
  if (typeof perfTestsDue === "function") {
    const testLine = perfTestsContextLine(perfTestsDue(goal, windowDates, { planned: plannedWorkouts, history: DATA, profile: athleteProfile, todayKey: todayStr() }));
    if (testLine) lines.push(testLine);
    if (typeof perfTestsRecentLine === "function") {
      const recent = perfTestsRecentLine(perfTestLastDates(plannedWorkouts, athleteProfile, DATA, todayStr()), todayStr());
      if (recent) lines.push(recent);
    }
  }

  // Lessons Learned (js/data/lessons-learned.js): gesicherte Erkenntnisse und
  // offene Fragen, die eine Einheit im Plan gezielt prüfen darf.
  if (typeof lessonsContextLines === "function") {
    try { lines.push(...lessonsContextLines({ forPlan: true })); } catch (e) { /* optional */ }
  }

  const dowFull = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
  const windowBits = windowDates.map(d => `${d} (${dowFull[new Date(d + "T00:00:00").getDay()]})`);
  lines.push(`Zu planendes Zeitfenster (genau diese ${windowDates.length} Tage, keine anderen Daten verwenden): ${windowBits.join(", ")}`);

  const wantStrength = [];
  if (athleteProfile.includeStrength) wantStrength.push("Krafttraining");
  if (athleteProfile.includeMobility) wantStrength.push("Mobility/Beweglichkeit");
  lines.push(`Zusätzlich gewünscht: ${wantStrength.length ? wantStrength.join(" + ") : "kein Kraft-/Mobility-Training, nur Schwimmen/Rad/Laufen"}`);

  // Verletzungen/Einschränkungen (im Onboarding erfragt, js/data/athlete.js)
  // - reiner Nutzertext, 1:1 weitergereicht. Sicherheitsrelevant: die KI soll
  // Übungen/Belastungen meiden, die laut Athlet problematisch sind, statt
  // das zu ignorieren.
  if (athleteProfile.limitations && athleteProfile.limitations.trim()) {
    lines.push(`Verletzungen/Einschränkungen des Athleten (unbedingt berücksichtigen): ${athleteProfile.limitations.trim()}`);
  }

  // Freie Zusatzwünsche des Athleten ("Erweiterte Einstellungen" in der
  // Trainingsplan-Kachel, z.B. "1x Zugseiltraining pro Woche") - reiner
  // Nutzertext, wird 1:1 weitergereicht, die KI entscheidet in buildPlanPrompt
  // ob/wie sie plausibel eingebaut werden.
  if (athleteProfile.customPlanWishes && athleteProfile.customPlanWishes.trim()) {
    lines.push(`Zusätzliche Wünsche des Athleten: ${athleteProfile.customPlanWishes.trim()}`);
  }

  // Fertig berechnete Trainingszonen (js/analytics/zones.js) - die KI soll
  // für Ausdauereinheiten konkrete HF-/Pace-/Watt-Bereiche aus DIESEN Zahlen
  // zitieren statt "leicht/mittel/hart" unkonkret zu lassen (siehe
  // CHANGE_REQUESTS.md: präzisere Trainingsvorschläge). Nur vorhanden, wenn
  // die nötigen Schwellenwerte im Profil hinterlegt sind.
  const zoneLines = (typeof formatZonesForContext === "function") ? formatZonesForContext() : [];
  zoneLines.forEach(l => lines.push(l));

  // Zuletzt TATSÄCHLICH absolvierte Einheiten (granularer als die 4-Wochen-
  // Aggregation in buildCompactContext) - damit die KI nicht z.B. drei
  // Ruhetage in Folge vorschlägt, obwohl gerade erst eine Pause war, oder
  // umgekehrt nicht auf eine bereits gemachte harte Einheit draufsetzt.
  const cutoff14 = new Date(Date.now() - 14 * 86400000);
  const recentDone = DATA.filter(w => w._date && w._date >= cutoff14 && !w.is_summary)
    .sort((a, b) => b._date - a._date).slice(0, 12);
  if (recentDone.length) {
    const bits = recentDone.map(w => `${fmtDate(w._date)} ${ctxTrainingLine(w)}`);
    lines.push(`Zuletzt tatsächlich absolviert (neueste zuerst): ${bits.join(" | ")}`);
  } else {
    lines.push(`Zuletzt tatsächlich absolviert: keine Einheiten in den letzten 14 Tagen erfasst.`);
  }

  // Zuletzt VORGESCHLAGENE Einheiten + ob sie eingehalten wurden (Adherence) -
  // damit die KI aus der Reaktion des Athleten lernen kann (z.B. Einheiten
  // wiederholt übersprungen -> Umfang/Intensität anpassen).
  const recentPlanned = plannedWorkoutsForGoal(goal.id)
    .filter(p => p.date < windowDates[0])
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10);
  if (recentPlanned.length) {
    // Status aus den echten Einheiten (js/analytics/plan-adherence.js): wer
    // kürzer oder etwas anderes trainiert, hat trotzdem trainiert.
    const outs = typeof planOutcomes === "function" ? planOutcomes(plannedWorkouts, ALL, todayStr()) : new Map();
    const bits = recentPlanned.map(p => {
      const o = outs.get(p.id);
      const st = o ? planOutcomeText(p, o) : p.status;
      return `${p.date} ${p.sport} ${p.duration_min ? Math.round(p.duration_min) + "min" : ""} (${st})`;
    });
    lines.push(`Zuletzt von dir vorgeschlagene Einheiten + was tatsächlich gemacht wurde: ${bits.join(" | ")}`);
  }

  return lines.join("\n");
}

// Baut 0-2 Kontext-Zeilen aus vorhandenen Nutzer-Bewertungen/Notizen einer
// Vergleichsgruppe (js/data/workout-notes.js) - genutzt von der
// Workout-Auswertung UND von Lessons Learned, damit die KI echtes
// Nutzer-Feedback aus ähnlichen früheren Einheiten mit einbeziehen kann statt
// nur Zahlen zu sehen. Nur Einheiten mit tatsächlich eingetragener Bewertung/
// Notiz fließen ein - AI_RULES: nichts wird ergänzt oder geraten.
function workoutFeedbackContextLines(comparable) {
  const lines = [];
  if (typeof getWorkoutNote !== "function") return lines;
  const rated = comparable
    .map(o => ({ o, entry: getWorkoutNote(o.file) }))
    .filter(x => x.entry && (x.entry.rating != null || x.entry.note));
  if (!rated.length) return lines;

  const ratings = rated.map(x => x.entry.rating).filter(r => r != null);
  if (ratings.length) {
    const avg = ratings.reduce((a, b) => a + b, 0) / ratings.length;
    lines.push(`Ø Nutzer-Bewertung ähnlicher früherer Einheiten: ${fmtNum(avg, 1)}/5 Sterne (${ratings.length} bewertet)`);
  }
  // Mit Datum und Namen: ohne Datum hält die KI eine fremde Notiz (z. B.
  // "CSS-Test") leicht für eine Notiz zu der gerade ausgewerteten Einheit.
  const notes = rated.filter(x => x.entry.note).slice(0, 3)
    .map(x => `${x.o._date ? fmtDateFull(x.o._date) : "ohne Datum"}${workoutDisplayName(x.o) ? ` („${workoutDisplayName(x.o)}“)` : ""}: "${x.entry.note}"`);
  if (notes.length) lines.push(`Notizen des Athleten zu ANDEREN Einheiten der Vergleichsgruppe (nicht zu dieser Einheit): ${notes.join(" | ")}`);

  return lines;
}

// Name einer absolvierten Einheit (Garmin-Titel), falls vorhanden.
function workoutDisplayName(w) {
  const n = String((w && (w.title || w.name)) || "").trim();
  return n && n !== w.sport ? n.slice(0, 60) : "";
}

const WEEKDAY_FULL_DE = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];

// Mittelwert eines Garmin-Messwerts in den `days` Tagen VOR `key` - die
// Basislinie für "wie war der Körper an genau diesem Tag".
function wellnessBaselineBefore(field, key, days = 30) {
  const daily = typeof wellnessDaily === "function" ? wellnessDaily() : {};
  const end = new Date(key + "T00:00:00"), start = new Date(end - days * 86400000);
  const vals = Object.keys(daily)
    .filter(k => { const d = new Date(k + "T00:00:00"); return d < end && d >= start; })
    .map(k => daily[k] && daily[k][field]).filter(v => v != null);
  return vals.length >= 3 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

// Zeitlinie für die Auswertung EINER Einheit: wann sie war (und wann heute
// ist), was an dem Tag geplant war, wie der Körper an dem Tag drauf war,
// was in den Tagen davor los war, was SEITDEM schon absolviert wurde und
// welche Schwellenwerte heute gelten. Ohne das empfiehlt die KI z. B. einen
// CSS-Test, obwohl der schon am Tag danach gemacht wurde.
function workoutTimelineContextLines(w, now = new Date()) {
  const lines = [];
  if (!w || !w._date) return lines;
  const key = localDateStr(w._date);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const day = new Date(w._date); day.setHours(0, 0, 0, 0);
  const ago = Math.round((today - day) / 86400000);
  const agoText = ago <= 0 ? "heute" : ago === 1 ? "gestern" : `vor ${ago} Tagen`;
  lines.push(`Heute ist ${WEEKDAY_FULL_DE[today.getDay()]}, ${fmtDateFull(today)}. Diese Einheit war am ${WEEKDAY_FULL_DE[day.getDay()]}, ${fmtDateFull(day)} (${agoText}).`);

  // Was an dem Tag geplant war (gleiche Sportart)
  const planned = (typeof plannedWorkouts !== "undefined" ? plannedWorkouts : [])
    .filter(p => p.date === key && p.sport === w.sport && p.status !== "uebersprungen").slice(0, 2);
  planned.forEach(p => {
    const desc = p.description ? `: ${String(p.description).replace(/\s+/g, " ").slice(0, 220)}` : "";
    lines.push(`Geplant war an diesem Tag: „${p.title || p.sport}“ (${p.duration_min ? p.duration_min + " min, " : ""}${p.intensity || "ohne Angabe"})${desc}`);
  });

  // Körper an diesem Tag (Garmin-Nachtwerte vom Morgen der Einheit)
  const wd = typeof wellnessForDate === "function" ? wellnessForDate(day) : null;
  if (wd) {
    const body = [];
    const cmp = (field, label, unit, digits = 0) => {
      if (wd[field] == null) return;
      const base = wellnessBaselineBefore(field, key);
      const d = base != null ? wd[field] - base : null;
      body.push(`${label} ${fmtNum(wd[field], digits)}${unit}${d != null ? ` (Mittel davor ${fmtNum(base, digits)}${unit})` : ""}`);
    };
    cmp("hrv_ms", "HRV", " ms");
    cmp("resting_hr", "Ruhepuls", " bpm");
    if (wd.sleep_min != null) body.push(`Schlaf ${Math.floor(wd.sleep_min / 60)}:${String(Math.round(wd.sleep_min % 60)).padStart(2, "0")} h`);
    if (wd.sleep_score != null) body.push(`Schlafscore ${Math.round(wd.sleep_score)}/100`);
    if (wd.body_battery_high != null) body.push(`Body Battery max ${Math.round(wd.body_battery_high)}`);
    if (wd.readiness_score != null) body.push(`Trainingsbereitschaft ${Math.round(wd.readiness_score)}/100`);
    if (wd.hrv_status) body.push(`HRV-Status ${wd.hrv_status}`);
    if (body.length) lines.push(`Körperwerte am Tag der Einheit (Garmin): ${body.join(" | ")}`);
  }

  // Belastung in den 7 Tagen davor
  const all = (typeof DATA !== "undefined" ? DATA : []).filter(o => o._date && o.file !== w.file && !o.is_summary);
  const before = all.filter(o => o._date < w._date && o._date >= new Date(w._date - 7 * 86400000));
  if (before.length) {
    const min = before.reduce((a, o) => a + (o.duration_min || 0), 0);
    const load = before.reduce((a, o) => a + (o.training_load || 0), 0);
    const prev = before.filter(o => o._date >= new Date(w._date - 2 * 86400000)).sort((a, b) => a._date - b._date)
      .map(o => `${fmtDate(o._date)} ${o.sport}${o.duration_min ? " " + Math.round(o.duration_min) + " min" : ""}`);
    lines.push(`Die 7 Tage davor: ${before.length} Einheiten, ${Math.round(min)} min${load ? `, Load ${Math.round(load)}` : ""}${prev.length ? `; in den 2 Tagen davor: ${prev.join(", ")}` : ""}`);
  } else {
    lines.push("Die 7 Tage davor: keine Einheit erfasst.");
  }

  // Was SEITDEM passiert ist (inkl. Name und eigener Notiz)
  const after = all.filter(o => o._date > w._date).sort((a, b) => a._date - b._date).slice(0, 10);
  if (after.length) {
    const bits = after.map(o => {
      // Andere Sportarten erklären die Vorbelastung, liefern aber keine Vergleichswerte.
      if (o.sport !== w.sport) {
        return fmtDate(o._date) + " " + o.sport + (o.duration_min ? " " + Math.round(o.duration_min) + " min" : "");
      }
      const note = typeof getWorkoutNote === "function" ? getWorkoutNote(o.file) : null;
      const pace = o.pace_min_per_100m ? ` ${o.pace_min_per_100m} min/100m` : o.pace_min_per_km ? ` ${o.pace_min_per_km} min/km` : "";
      const dist = o.distance_km != null ? (o.sport === "Schwimmen" ? ` ${Math.round(o.distance_km * 1000)} m` : ` ${fmtNum(o.distance_km, 1)} km`) : "";
      const title = workoutDisplayName(o) ? ` „${workoutDisplayName(o)}“` : "";
      const details = ctxWorkText(o) ? ctxTrainingLine(o) + title : `${o.sport}${title}${dist}${o.duration_min ? ` ${Math.round(o.duration_min)} min` : ""}${pace}`;
      return `${WEEKDAY_FULL_DE[o._date.getDay()].slice(0, 2)} ${fmtDate(o._date)} ${details}${note && note.note ? ` – Notiz: "${note.note}"` : ""}`;
    });
    lines.push(`SEIT dieser Einheit schon absolviert (danach, nicht davor): ${bits.join(" | ")}`);
  } else {
    lines.push("Seit dieser Einheit wurde nichts weiter absolviert.");
  }

  // Schwellenwerte, die HEUTE gelten
  const p = typeof athleteProfile !== "undefined" && athleteProfile ? athleteProfile : {};
  const thr = [];
  if (w.sport === "Schwimmen" && p.swimCss) {
    const t = p.swimCssTest;
    thr.push(`CSS ${p.swimCss} min/100m${t && t.date ? ` (aus CSS-Test vom ${fmtDateFull(new Date(t.date + "T12:00:00"))}${t.t400 && t.t200 ? `: 400 m in ${t.t400}, 200 m in ${t.t200}` : ""})` : ""}`);
  }
  if (w.sport === "Rad" && p.ftpWatts) thr.push(`Rad-FTP ${p.ftpWatts} W`);
  if (w.sport === "Laufen" && p.runThresholdPace) thr.push(`Lauf-Schwelle ${p.runThresholdPace} min/km`);
  if (thr.length) lines.push(`Aktuelle Schwellenwerte im Profil (Stand heute): ${thr.join(" | ")}`);
  return lines;
}

function buildWorkoutAnalysisContext(w, comparable) {
  const lines = [];
  comparable = comparable.filter(o => o.sport === w.sport);
  const indoor = w.sport === "Rad" && isIndoorRide(w);
  if (w.sport === "Laufen") {
    lines.push("Lauftraining. Intensität anhand des Laufziels, der Laufpace und der Lauf-Herzfrequenz beurteilen. Watt sind Laufleistung. Ohne eigene Laufschwelle in Watt nur beschreibend verwenden. Keine Leistungsprozente oder Wattzonen ableiten.");
  }
  const view = typeof workView === "function" ? workView(w) : w;
  const paceOrSpeed = w.pace_min_per_km ? `${w.pace_min_per_km} min/km`
    : w.pace_min_per_100m ? `${w.pace_min_per_100m} min/100m`
    : w.speed_kmh != null ? `${fmtNum(w.speed_kmh, 1)} km/h${indoor ? " (virtuell)" : ""}` : null;

  const ownEntry = (typeof getWorkoutNote === "function") ? getWorkoutNote(w.file) : null;

  // Virtuelle Kilometer kennzeichnen. Watt und FTP-Anteil beziehen sich
  // bei Intervallen auf dieselben Abschnitte wie der Puls.
  const bits = [indoor ? `${w.sport} (Indoor/virtuell)` : w.sport, w._date ? fmtDateFull(w._date) : null];
  const power = [];
  if (indoor) {
    if (!view._work && view.avg_power_w != null) power.push(`Ø ${Math.round(view.avg_power_w)} W`);
    if (!view._work && view.normalized_power_w != null) power.push(`NP ${Math.round(view.normalized_power_w)} W`);
    const kg = (typeof athleteProfile !== "undefined" && athleteProfile) ? athleteProfile.weightKg : null;
    if (kg && view.avg_power_w != null) power.push(`${fmtNum(view.avg_power_w / kg, 2)} W/kg`);
    const ftp = (typeof athleteProfile !== "undefined" && athleteProfile) ? athleteProfile.ftpWatts : null;
    const np = view.normalized_power_w ?? view.avg_power_w;
    if (ftp && np != null) power.push(`IF ${fmtNum(np / ftp, 2)} (${Math.round((np / ftp) * 100)}% FTP)`);
  }
  if (!view._work) bits.push(...power);
  if (w.distance_km != null) bits.push(w.sport === "Schwimmen" ? `${Math.round(w.distance_km * 1000)} m` : `${fmtNum(w.distance_km, 2)} km${indoor ? " (virtuell)" : ""}`);
  if (w.duration_min != null) bits.push(`${fmtNum(w.duration_min, 0)} min`);
  if (view._work) bits.push(ctxTotalMetrics(w));
  else {
    if (paceOrSpeed) bits.push(paceOrSpeed);
    if (w.sport === "Laufen" && w.avg_power_w != null) bits.push(`Laufleistung Ø ${Math.round(w.avg_power_w)} W`);
    if (w.avg_hr != null) bits.push(`Ø HF ${w.avg_hr}`);
    if (w.avg_cadence != null) bits.push(`Ø Kadenz ${Math.round(w.avg_cadence)}`);
  }
  if (w.training_load != null) bits.push(`Load ${fmtNum(w.training_load, 0)}`);
  const effElev = (typeof effectiveElevationGainM === "function") ? effectiveElevationGainM(w) : w.elevation_gain_m;
  if (effElev != null && !indoor) bits.push(`${Math.round(effElev)} Hm${w.elevation_gain_m == null ? " (nachgetragen)" : ""}`);
  if (ownEntry && ownEntry.rating != null) bits.push(`eigene Bewertung ${ownEntry.rating}/5`);
  // Auf der Uhr eingetragen (Garmin): gefühlte Anstrengung und Gefühl
  if (w.rpe != null) bits.push(`gefühlte Anstrengung (Uhr) RPE ${fmtNum(w.rpe, 1)}/10`);
  if (w.feel != null) bits.push(`Gefühl (Uhr) ${Math.round(w.feel)}/100`);
  if (w.avg_temp_c != null && typeof CoachEvidence === "undefined") bits.push(`Sensor Ø ${Math.round(w.avg_temp_c)} °C`);
  lines.push(`Diese Einheit (gesamt): ${bits.filter(Boolean).join(" | ")}`);
  if (view._work) {
    lines.push(`BELASTUNG (maßgeblich): ${[ctxWorkText(w), ...power].join(" | ")}`);
    lines.push("Gesamtwerte inklusive Aufwärmen, Pausen und Abwärmen nur für Umfang und Ermüdung verwenden. Leistung nur anhand der Übungsphase bewerten. Fehlende Belastungswerte nicht aus Gesamtwerten ableiten.");
  }
  if (typeof CoachEvidence !== "undefined") lines.push(CoachEvidence.report(w));
  lines.push("Für Zonenziele gilt die berechnete Zielprüfung des jeweiligen Abschnittsmittels. Eine Spitze allein belegt weder die Dauer einer Überschreitung noch ein verfehltes Ziel. Fehlende oder unsichere Zielzuordnungen offen lassen.");
  if (typeof ctxLapsLine === "function" && (!view._work || typeof CoachEvidence === "undefined")) {
    const lapLine = ctxLapsLine(w, 500);
    if (lapLine) lines.push(lapLine);
  }
  if (workoutDisplayName(w)) lines.push(`Name der Einheit: „${workoutDisplayName(w)}“`);
  lines.push(ownEntry && ownEntry.note ? `Eigene Notiz des Athleten zu dieser Einheit: "${ownEntry.note}"` : "Zu dieser Einheit gibt es keine eigene Notiz des Athleten.");
  lines.push(...workoutTimelineContextLines(w));

  // Der Hinweis steht VOR der Vergleichsgruppe und den Kennzahlen, damit das
  // Modell die folgenden Zahlen von Anfang an richtig einordnet: sonst liest es
  // simulierte Kilometer/km-h als Leistungsfortschritt.
  if (indoor) {
    lines.push("Hinweis: Indoor-/virtuelle Radeinheit (Rollentrainer mit virtueller Plattform). Distanz, Geschwindigkeit und Höhenmeter werden von der Plattform simuliert und sind NICHT mit Outdoor-Werten vergleichbar - auf keinen Fall als Geschwindigkeits- oder Streckenfortschritt interpretieren. Belastbar sind ausschließlich Leistung (Ø Watt, NP, W/kg, % FTP), Herzfrequenz, Dauer und Trainingsbelastung. Beachte außerdem: auf der Rolle liegt der Puls bei gleicher Leistung wärmebedingt oft höher als draußen.");
  }

  const dates = comparable.map(o => o._date).filter(Boolean);
  const spanBits = dates.length ? [`vom ${fmtDate(new Date(Math.min(...dates)))} bis ${fmtDate(new Date(Math.max(...dates)))}`] : [];
  const groupNote = indoor
    ? " - die Gruppe enthält ausschließlich Indoor-Einheiten, die Ähnlichkeit wurde über die DAUER (±20%) bestimmt, nicht über die Distanz"
    : "";
  // Seit 3.3.0 (Lessons Learned) wird auch ohne ähnliche Einheiten ausgewertet.
  if (!comparable.length) lines.push("Vergleichsgruppe: keine ähnlichen früheren Einheiten - Auswertung nur aus dieser Einheit selbst.");
  else lines.push(`Vergleichsgruppe: ${comparable.length} ähnliche ${comparisonGroupLabel(w)}-Einheiten VOR dieser Einheit${spanBits.length ? " (" + spanBits.join("") + ")" : ""}${groupNote}`);

  // Tempo, Puls und Leistung nur mit gleichartigen Einheiten vergleichen
  // (Intervalle mit ähnlichen Intervallen, Dauerläufe mit Dauerläufen).
  const peers = typeof sameWorkKind === "function" ? comparable.map(o => workView(o)).filter(o => sameWorkKind(view, o)) : comparable;
  if (peers.length) lines.push("Vergleichsbasis n=" + peers.length + (peers.length < 3 ? " (sehr klein, keinen Trend behaupten)" : " (nur deskriptiv, unbekannte Bedingungen möglich)"));
  if (view._work && peers.length) lines.push(`Leistungsvergleich nur für die Belastungsabschnitte von ${peers.length} gleichartigen Einheiten. Load und Höhenmeter gelten jeweils für das gesamte Training.`);
  if (comparable.length && !peers.length) lines.push("Für Tempo und Puls gibt es in der Vergleichsgruppe keine gleichartige Einheit (ähnliche Intervalle) - dazu keinen Vergleich ziehen.");
  const avgPaceSec = averageComparisonStat(peers.map(o => ({ v: paceOrSpeedSeconds(o) })), "v");
  const thisPaceSec = paceOrSpeedSeconds(view);
  const avgLines = [];
  if (indoor) {
    // Indoor: Leistungs-Delta statt Geschwindigkeits-Delta - das ist die
    // eigentliche Anpassung der Auswertung, km/h wären hier bedeutungslos.
    const npKey = peers.some(o => o.normalized_power_w != null) && view.normalized_power_w != null ? "normalized_power_w" : "avg_power_w";
    const avgPower = averageComparisonStat(peers, npKey);
    const ownPower = view[npKey];
    if (avgPower != null && ownPower != null) {
      const deltaPct = Math.round(((ownPower - avgPower) / avgPower) * 100);
      avgLines.push(`Ø ${npKey === "normalized_power_w" ? "NP" : "Leistung"} ${Math.round(avgPower)} W (diese Einheit ${deltaPct >= 0 ? "+" : ""}${deltaPct}%)`);
    }
  } else if (avgPaceSec != null && thisPaceSec != null) {
    const deltaPct = Math.round(((thisPaceSec - avgPaceSec) / avgPaceSec) * -100); // positiv = schneller als Ø
    avgLines.push(`Ø Pace/Tempo ${secondsToPace(avgPaceSec)} (diese Einheit ${deltaPct >= 0 ? deltaPct + "% schneller" : Math.abs(deltaPct) + "% langsamer"})`);
  } else if (peers.some(o => o.speed_kmh != null) && view.speed_kmh != null) {
    const avgSpeed = averageComparisonStat(peers, "speed_kmh");
    if (avgSpeed) {
      const deltaPct = Math.round(((view.speed_kmh - avgSpeed) / avgSpeed) * 100);
      avgLines.push(`Ø Geschwindigkeit ${fmtNum(avgSpeed, 1)} km/h (diese Einheit ${deltaPct >= 0 ? "+" : ""}${deltaPct}%)`);
    }
  }
  const avgHr = averageComparisonStat(peers, "avg_hr");
  if (avgHr != null && view.avg_hr != null) {
    const deltaHr = Math.round(view.avg_hr - avgHr);
    avgLines.push(`Ø HF ${Math.round(avgHr)} bpm (diese Einheit ${deltaHr >= 0 ? "+" : ""}${deltaHr})`);
  }
  const avgLoad = averageComparisonStat(comparable, "training_load");
  if (avgLoad != null && w.training_load != null) avgLines.push(`Ø Load ${fmtNum(avgLoad, 0)} (diese Einheit ${fmtNum(w.training_load, 0)})`);
  // Höhenmeter indoor weglassen: simuliert, also kein verwertbarer Vergleich.
  const avgElev = indoor ? null : averageComparisonStat(comparable, "elevation_gain_m");
  if (avgElev != null && effElev != null) avgLines.push(`Ø Höhenmeter ${Math.round(avgElev)} (diese Einheit ${Math.round(effElev)})`);
  const cadLine = typeof workoutMetricInsightLines === "function" ? null : cadenceComparisonLine(view, peers);
  if (cadLine) avgLines.push(cadLine);
  if (avgLines.length) lines.push(avgLines.join(" | "));

  // Bereits im Detail-Modal derselben Einheit berechnete Kennzahlen
  // (js/analytics/workout-profile.js) - dieselbe Berechnung, jetzt auch als
  // Kontext für die KI-Auswertung statt nur visuell in der Kachel/im Chart.
  const loadStats = computeTrainingLoadStats(w);
  if (loadStats) {
    lines.push(`Trainingsbelastung (gesamte Einheit): TRIMP ${loadStats.trimp} (${fmtNum(loadStats.trimpPerMin, 2)}/Min.) | Ø Herzfrequenzreserve ${fmtNum(loadStats.hrrPercent, 0)}% | Stress-Score ${loadStats.stressScore}`);
  }
  const negSplit = view._work ? null : computeNegSplitPercent(w);
  if (negSplit != null) {
    lines.push(`Negativer Split: ${negSplit >= 0 ? "+" : ""}${fmtNum(negSplit, 1)}% (zweite Hälfte ${negSplit >= 0 ? "schneller" : "langsamer"} als erste)`);
  }

  // Einordnung der Messwerte (js/analytics/metric-insights.js): dieselben
  // Richtwerte und Vergleiche, die der Athlet in der Detailansicht sieht.
  const insightLines = typeof workoutMetricInsightLines === "function" ? workoutMetricInsightLines(w) : [];
  if (insightLines.length) {
    lines.push("Einordnung der Messwerte (persönlicher Vergleich nur mit früheren Einheiten VOR dieser Einheit. Technik nur anhand der angegebenen Referenz einordnen, nie nach allgemeiner Norm. Ohne Referenz keine Qualitätsaussage):");
    lines.push(...insightLines);
  }

  lines.push(...workoutFeedbackContextLines(comparable));

  return lines.join("\n");
}

// Kontext fuer "Lessons Learned" EINER geplanten (noch nicht absolvierten)
// Einheit - vorausschauend statt rueckblickend: nutzt dieselbe
// Vergleichsgruppen-Logik wie die Workout-Auswertung (findComparableWorkouts
// toleriert auch ein Objekt ohne file/distance_km, siehe planned-workouts.js
// Schema), zusaetzlich aber bis zu 3 bereits vorhandene fruehere KI-Auswertungen
// (workoutAnalysisCache) aehnlicher Einheiten - so lernen Einheiten
// "voneinander", ohne dass fuer jede geplante Einheit neu wiederholt werden
// muss, was in der letzten Auswertung schon stand.
function buildLessonsContext(pw, comparable) {
  const lines = [];
  const bits = [pw.sport, pw.title, pw.duration_min != null ? `${pw.duration_min} min` : null, pw.intensity ? `Intensitaet ${pw.intensity}` : null];
  lines.push(`Geplante Einheit: ${bits.filter(Boolean).join(" | ")}`);
  if (pw.description) lines.push(`Geplante Beschreibung: ${pw.description}`);

  if (!comparable.length) {
    lines.push("Vergleichsgruppe: keine aehnlichen frueheren Einheiten gefunden (gleiche Sportart und Umgebung, Distanz/Dauer +/-20%).");
    return lines.join("\n");
  }

  const dates = comparable.map(o => o._date).filter(Boolean);
  const spanBits = dates.length ? [`vom ${fmtDate(new Date(Math.min(...dates)))} bis ${fmtDate(new Date(Math.max(...dates)))}`] : [];
  lines.push(`Vergleichsgruppe: ${comparable.length} aehnliche ${comparisonGroupLabel(pw)}-Einheiten${spanBits.length ? " (" + spanBits.join("") + ")" : ""}`);

  // Eine geplante Einheit hat noch keine gemessenen Abschnitte. Daher
  // keine gemischten Leistungsdurchschnitte über die Vergleichsgruppe bilden.
  const continuous = [];
  const efforts = [];
  for (const w of comparable) {
    const work = ctxWorkText(w);
    if (work) efforts.push(`${w._date ? fmtDate(w._date) + " " : ""}${ctxTrainingLine(w)}`);
    else continuous.push(w);
  }
  if (efforts.length) {
    lines.push("Gesamtwerte nur für den Umfang. Nur die Übungsphasen ähnlich langer Intervalle vergleichen:\n" + efforts.join("\n"));
  }
  if (continuous.length) {
    lines.push(`Ganze Einheiten ohne erkannte Abschnitte (${continuous.length}), keine Intervallwerte:`);
    const avgPaceSec = averageComparisonStat(continuous.map(o => ({ v: paceOrSpeedSeconds(o) })), "v");
    if (avgPaceSec != null) lines.push(`Ø Pace/Tempo bisher: ${secondsToPace(avgPaceSec)}`);
    const avgHr = averageComparisonStat(continuous, "avg_hr");
    if (avgHr != null) lines.push(`Ø HF bisher: ${Math.round(avgHr)} bpm`);
  }
  const avgLoad = averageComparisonStat(comparable, "training_load");
  if (avgLoad != null) lines.push(`Ø Load aller ganzen Einheiten: ${fmtNum(avgLoad, 0)}`);

  const priorAnalyses = comparable
    .map(o => {
      const entry = typeof workoutAnalysisCache !== "undefined" ? workoutAnalysisCache[o.file] : null;
      if (entry?.local || (entry?.analysis && typeof CoachEvidence !== "undefined" && CoachEvidence.conflicts(o, entry.analysis))) return null;
      if (entry && typeof workoutAnalysisCtxNeeded === "function" && !(entry.ctx >= workoutAnalysisCtxNeeded(o))) return null;
      return entry;
    })
    .filter(a => a && a.analysis)
    .slice(0, 3)
    .map(a => a.analysis.split(/\n\s*\n/)[0].slice(0, 300));
  if (priorAnalyses.length) {
    lines.push("Auszuege aus frueheren KI-Auswertungen aehnlicher Einheiten (bereits vorhanden, nicht neu erfinden):");
    priorAnalyses.forEach((a, i) => lines.push(`(${i + 1}) ${a}`));
  }
  if (typeof lessonsForComparable === "function") {
    const ll = lessonsForComparable(comparable);
    if (ll.length) lines.push(`Gespeicherte Lessons Learned dieser ähnlichen Einheiten:\n${ll.join("\n")}`);
  }
  if (typeof lessonsContextLines === "function") {
    const book = lessonsContextLines({ forPlan: true, sport: typeof lessonsSportOf === "function" ? lessonsSportOf(pw) : null });
    if (book.length) lines.push(...book);
  }

  lines.push(...workoutFeedbackContextLines(comparable));

  return lines.join("\n");
}

// Kontext fuer die kurze KI-Einordnung im "Trainingsbelastungsfokus"-Chart
// (Ist-Belastung letzte 7 Tage vs. hochgerechnete Soll-Belastung aus dem
// KI-Trainingsplan der naechsten 7 Tage) - nutzt ausschliesslich die bereits
// fertig berechneten Zahlen aus computeFocusForecast() (js/analytics/
// training-load.js), erfindet nichts selbst.
function buildFocusContext() {
  const f = computeFocusForecast();
  const lines = [];
  lines.push(`Tatsaechliche Trainingsbelastung letzte 7 Tage (Ist): ${f.istLoad}`);
  if (f.sollLoad != null) {
    lines.push(`Hochgerechnete geplante Belastung naechste 7 Tage (Soll, aus ${f.upcomingCount} geplanten Einheiten): ${f.sollLoad}`);
    const diffPct = f.istLoad > 0 ? Math.round(((f.sollLoad - f.istLoad) / f.istLoad) * 100) : null;
    if (diffPct != null) lines.push(`Differenz Soll vs. Ist: ${diffPct >= 0 ? "+" : ""}${diffPct}%`);
  } else {
    lines.push("Keine Soll-Hochrechnung moeglich (noch zu wenig Trainingshistorie mit Load-Werten fuer eine seriöse Schaetzung).");
  }
  if (f.tsb != null && f.tsbStatus) lines.push(`Aktueller Erholungsstatus (TSB): ${fmtNum(f.tsb, 0)} - ${f.tsbStatus.text}`);
  if (f.acwr != null && f.acwrStatus) lines.push(`Aktuelles Belastungsverhaeltnis (ACWR): ${fmtNum(f.acwr, 2)} - ${f.acwrStatus.text}`);
  return lines.join("\n");
}


// Kontext fuer die kurze KI-Zusammenfassung "aktueller Leistungszustand" im
// Coach-Tab (siehe buildPerformanceSummaryPrompt(), prompts.js) - der
// allgemeine Athletenkontext OHNE Ziel-Bezug (buildCompactContext(goal)),
// PLUS das bereits deterministisch berechnete Kurzverdikt aus
// computePerformanceState() (js/analytics/training-load.js) als fertige
// Einordnung, die die KI nur noch in Worte fassen, nicht neu bewerten soll
// (AI_RULES: "Analytics feed AI, AI doesn't calculate"). Nutzt trotzdem das
// Hauptevent als Kontext, falls eines hinterlegt ist (fuer "wie gut passt
// das gerade zum Ziel"), ohne dass die Zusammenfassung zwingend eines braucht.
function buildPerformanceSummaryContext() {
  const goal = typeof getPrimaryGoal === "function" ? getPrimaryGoal() : null;
  const lines = [buildCompactContext(goal)];
  const state = typeof computePerformanceState === "function" ? computePerformanceState() : null;
  if (state) {
    lines.push(`Bereits berechnetes Kurzverdikt: "${state.verdict}" (Fitness/CTL ${fmtNum(state.ctl, 1)}, Trend ${state.ctlDelta >= 0 ? "+" : ""}${fmtNum(state.ctlDelta, 1)} ggü. vor 4 Wochen).`);
  }
  return lines.join("\n\n");
}

// Fakten für die Empfehlungen "Heute / Diese Woche / Nächste Woche"
// (generateOutlook, js/ai/ollama.js). Jede Zahl stammt aus den vorhandenen
// Berechnungen - computePerformanceState() (Form, ACWR, Fitness), heutiger
// Erholungs-Check, wellnessDeviation() (Garmin), Hauptevent-Datum,
// Trainingsplan, Regelwerk (planRuleViolations) - und steht hier schon als
// fertiger Satz: dieselben Sätze bekommt die KI im Prompt und sieht der
// Athlet unter jeder Empfehlung ("Grundlage"). Fehlt ein Wert, fehlt der Satz.
function buildOutlookFacts() {
  const facts = { today: [], thisWeek: [], nextWeek: [], ruleHints: [] };
  const signed = (n, dec) => `${n >= 0 ? "+" : "-"}${fmtNum(Math.abs(n), dec)}`;
  const todayMid = new Date(); todayMid.setHours(0, 0, 0, 0);
  const todayKey = localDateStr(todayMid);
  const shift = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return localDateStr(x); };
  const effortStart = shift(todayMid, -6);
  const recentEfforts = ctxRecentEfforts(DATA.filter(w => w._date && localDateStr(w._date) >= effortStart && localDateStr(w._date) <= todayKey));
  if (recentEfforts) facts.today.push(recentEfforts);
  const wk = weekStart(todayMid);
  const doneMin = (from, to) => Math.round(DATA.filter(w => w._date && localDateStr(w._date) >= from && localDateStr(w._date) <= to)
    .reduce((sum, w) => sum + (w.duration_min || 0), 0));
  const openPlan = (from, to) => plannedWorkouts.filter(p => p.status === "geplant" && p.date >= todayKey && p.date >= from && p.date <= to);
  const planSummary = list => `${list.length} ${list.length === 1 ? "Einheit" : "Einheiten"}, ${Math.round(list.reduce((sum, p) => sum + (Number(p.duration_min) || 0), 0))} min, davon ${list.filter(p => planIsHard({ ...p, duration_min: Number(p.duration_min) || 0 })).length} hart`;

  // Heute: Belastung/Form, Erholung (Selbsteinschätzung + Garmin), Plan
  const state = computePerformanceState();
  if (state) {
    facts.today.push(`Form (TSB) ${signed(state.tsb, 1)}: ${state.tsbStatus.text}`);
    if (state.acwr != null) facts.today.push(`Belastungsverhältnis (ACWR) ${fmtNum(state.acwr, 2)}: ${state.acwrStatus.text}`);
  } else {
    facts.today.push("Belastung und Form: noch zu wenige Trainings mit Belastungswert");
  }
  const rec = recoveryCheck.date === todayKey ? recoveryCheck : {};
  const recBits = [];
  if (rec.soreness) recBits.push(`Muskelkater ${RECOVERY_SORENESS_LABELS[rec.soreness]}`);
  if (rec.energy) recBits.push(`Energie ${RECOVERY_ENERGY_LABELS[rec.energy]}`);
  if (rec.injury === "yes") recBits.push(`Verletzung gemeldet${rec.injuryNote ? ` (${rec.injuryNote})` : ""}`);
  facts.today.push(recBits.length ? `Erholungs-Check heute: ${recBits.join(", ")}` : "Erholungs-Check heute: nicht ausgefüllt");
  const hrv = wellnessDeviation("hrv_ms");
  if (hrv) facts.today.push(`HRV (Garmin, ${fmtDate(new Date(hrv.date + "T00:00:00"))}): ${signed(Math.round(hrv.deltaPct), 0)} % gegenüber dem eigenen 30-Tage-Mittel`);
  const rhr = wellnessDeviation("resting_hr");
  if (rhr) facts.today.push(`Ruhepuls (Garmin, ${fmtDate(new Date(rhr.date + "T00:00:00"))}): ${signed(Math.round(rhr.value - rhr.baseline), 0)} Schläge gegenüber dem eigenen 30-Tage-Mittel`);
  const ready = latestWellness("readiness_score", 2);
  if (ready) facts.today.push(`Trainingsbereitschaft (Garmin) morgens: ${Math.round(ready.value)} von 100`);
  const liveNow = typeof wellnessLiveToday === "function" ? wellnessLiveToday() : null;
  if (liveNow) facts.today.push(`Aktuell${liveNow.at ? ` (Stand ${liveNow.at} Uhr)` : ""}: ${[liveNow.ready != null ? `Trainingsbereitschaft ${Math.round(liveNow.ready)} von 100` : null, liveNow.battery != null ? `Body Battery ${Math.round(liveNow.battery)}` : null].filter(Boolean).join(", ")}`);
  const temp = latestWellness("skin_temp_dev_c", 2);
  if (temp) facts.today.push(`Handgelenktemperatur nachts (Garmin): ${signed(Math.round(temp.value * 10) / 10, 1)} °C gegenüber dem eigenen Normalwert${temp.value >= 0.8 ? " – erhöht, möglicher Infekt" : ""}`);
  const resp = wellnessDeviation("resp_sleep");
  if (resp) facts.today.push(`Atemfrequenz im Schlaf (Garmin): ${signed(Math.round((resp.value - resp.baseline) * 10) / 10, 1)} Atemzüge/min gegenüber dem eigenen 30-Tage-Mittel`);
  const spo2 = latestWellness("spo2_avg", 2);
  if (spo2) facts.today.push(`Blutsauerstoff nachts (Garmin): Ø ${Math.round(spo2.value)} %`);
  const stress = wellnessDeviation("stress_avg");
  if (stress) facts.today.push(`Stress (Garmin): Ø ${Math.round(stress.value)} von 100 (eigenes Mittel ${Math.round(stress.baseline)})`);
  const todayPlan = openPlan(todayKey, todayKey);
  facts.today.push(todayPlan.length
    ? `Heute geplant: ${todayPlan.map(p => [p.sport, p.duration_min != null ? `${Math.round(p.duration_min)} min` : "", p.intensity || ""].filter(Boolean).join(" ")).join(", ")}`
    : "Heute ist kein Training geplant");

  // Diese Woche: Umfang bisher/geplant, Vorwoche, Wettkampf
  facts.thisWeek.push(`Diese Woche bisher absolviert: ${doneMin(localDateStr(wk), todayKey)} min`);
  const restOfWeek = openPlan(localDateStr(wk), shift(wk, 6));
  facts.thisWeek.push(restOfWeek.length ? `Diese Woche noch geplant: ${planSummary(restOfWeek)}` : "Diese Woche ist nichts mehr geplant");
  facts.thisWeek.push(`Letzte Woche absolviert: ${doneMin(shift(wk, -7), shift(wk, -1))} min`);
  const goal = getPrimaryGoal();
  const daysUntil = goal && goal.date ? Math.round((new Date(goal.date + "T00:00:00") - todayMid) / 86400000) : null;
  if (daysUntil != null && daysUntil >= 0) {
    facts.thisWeek.push(`Wettkampf „${goal.name}“ in ${Math.floor(daysUntil / 7)} Wochen (${daysUntil} Tage), Phase jetzt: ${computeTrainingPhase(daysUntil).label}`);
  } else {
    facts.thisWeek.push("Kein Hauptevent mit Datum in der Zukunft");
  }
  const targets = getWeeklyTargets(goal, plannedWorkouts, DATA);
  if (targets && targets.weeks[0]) facts.thisWeek.push(`Diese Woche laut Periodisierung: ${periodWeekText(targets.weeks[0])}`);

  // Nächste Woche: Plan, Phase, Fitness-Trend
  const nextWeek = openPlan(shift(wk, 7), shift(wk, 13));
  facts.nextWeek.push(nextWeek.length ? `Nächste Woche geplant: ${planSummary(nextWeek)}` : "Nächste Woche ist noch nichts geplant");
  if (targets && targets.weeks[1]) facts.nextWeek.push(`Phase nächste Woche: ${periodWeekText(targets.weeks[1])}`);
  if (state) facts.nextWeek.push(`Fitness (CTL) ${fmtNum(state.ctl, 1)}, ${signed(state.ctlDelta, 1)} in den letzten 4 Wochen (${state.verdict})`);

  facts.ruleHints = planRuleViolations(plannedWorkouts).slice(0, 6).map(v => `${v.severity === "block" ? "Regelverstoß" : "Hinweis"}: ${v.text}`);
  return facts;
}
