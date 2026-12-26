// Lessons Learned: das "Erkenntnis-Buch" des Coaches.
//
// Zwei Ebenen, beide gespeichert in der Ablage pro Person (storeGet/storeSet,
// liegt auf dem Server, wie Notizen und KI-Auswertungen):
//
// 1. Trainings-Lesson je Einheit (sessions[file])
//    - facts: harte Fakten OHNE KI, für JEDE Einheit, sofort nach dem Import
//      (Plan erfüllt?, Vergleich mit ähnlichen Einheiten, Einordnung der
//      Messwerte, Puls-Drift, Split, RPE, eigene Notiz, Schwimm-Intervalle ...)
//    - ai: was die KI-Auswertung daraus gelernt hat (Erkenntnisse, nächstes
//      Mal, Test-Idee) - kommt als JSON-Zeile am Ende der Auswertung.
//
// 2. Erkenntnisse (learnings) - das lebende Wissen über den Athleten
//    Eine Erkenntnis ist eine Aussage ("Bei über 20 °C steigt dein Puls beim
//    Laufen um ~8 Schläge") mit Belegen aus echten Trainings. Bei jeder neuen
//    Auswertung sieht die KI die passenden Erkenntnisse und sagt je Punkt:
//      bestaetigt  - die neue Einheit stützt die Aussage
//      widerspricht - die neue Einheit spricht dagegen
//      anpassen    - stimmt teilweise, neue genauere Fassung
//      neu         - etwas Neues, das noch nicht im Buch steht
//    Die KI urteilt nur über die eine Einheit. Wie sicher eine Erkenntnis
//    ist, rechnet die App selbst (learningState): Belege zählen, ältere
//    weniger (Halbwertszeit 90 Tage), Widersprüche stärker als Bestätigungen.
//    Daraus folgt der Status:
//      vermutung  - erst 1-2 Belege: der Coach soll sie gezielt prüfen
//      gesichert  - mehrfach belegt, kaum Widerspruch
//      wackelt    - zuletzt widersprochen: noch mal prüfen
//      verworfen  - überwiegend widerlegt: der Coach empfiehlt das nicht mehr
//      veraltet   - lange kein Beleg mehr (Form ändert sich)
//    Vermutungen und wackelnde Punkte haben eine "pruefen"-Idee (Test oder
//    Trainingsform) - die bekommt der Trainingsplan als Vorschlag. So wird aus
//    jedem Training ein kleines Experiment, das Wissen festigt oder korrigiert.
//    Der Athlet kann jede Erkenntnis selbst bestätigen oder verwerfen (zählt
//    doppelt bzw. sofort). Jede Änderung steht mit Datum im Verlauf.

const LESSONS_KEY = "triathlon_dashboard_lessons_v1";
const LESSONS_MAX_SESSIONS = 400;       // ältere Trainings-Lessons fallen weg (Erkenntnisse bleiben)
const LESSONS_MAX_LEARNINGS = 80;       // aktive + verworfene
const LESSONS_MAX_BELEGE = 12;          // je Erkenntnis, neueste zuerst
const LESSONS_HALF_LIFE_DAYS = 90;
const LESSONS_STALE_DAYS = 150;
const LESSONS_FACT_DAYS = 120;          // Fakten werden für Einheiten der letzten 120 Tage angelegt
const LESSONS_REFRESH_DAYS = 14;        // ... und für die letzten 14 Tage aktuell gehalten (Notiz, Plan)
const LESSONS_AUTO_PER_DAY = 3;         // so viele automatische KI-Auswertungen höchstens am Tag
const LESSONS_AUTO_DAYS = 3;            // nur Trainings der letzten 3 Tage werden automatisch ausgewertet
const LESSONS_SPORTS_ALL = "Allgemein";

let lessonsStore = { v: 1, auto: true, autoRuns: { day: null, count: 0 }, sessions: {}, learnings: [], nextId: 1 };

function loadLessons() {
  const raw = typeof storeGet === "function" ? storeGet(LESSONS_KEY) : null;
  lessonsStore = {
    v: 1, auto: true, autoRuns: { day: null, count: 0 }, sessions: {}, learnings: [], nextId: 1,
    ...(raw && typeof raw === "object" ? raw : {}),
  };
  if (!lessonsStore.sessions || typeof lessonsStore.sessions !== "object") lessonsStore.sessions = {};
  if (!Array.isArray(lessonsStore.learnings)) lessonsStore.learnings = [];
}

function saveLessons() {
  const files = Object.keys(lessonsStore.sessions);
  if (files.length > LESSONS_MAX_SESSIONS) {
    files.sort((a, b) => String(lessonsStore.sessions[b].date || "").localeCompare(String(lessonsStore.sessions[a].date || "")))
      .slice(LESSONS_MAX_SESSIONS).forEach(f => { delete lessonsStore.sessions[f]; });
  }
  if (lessonsStore.learnings.length > LESSONS_MAX_LEARNINGS) {
    // Zuerst Verworfene/Veraltete mit wenig Belegen entfernen
    const rank = l => ({ verworfen: 0, veraltet: 1 }[learningState(l).status] ?? 2) * 100 + (l.belege || []).length;
    lessonsStore.learnings.sort((a, b) => rank(b) - rank(a));
    lessonsStore.learnings = lessonsStore.learnings.slice(0, LESSONS_MAX_LEARNINGS);
  }
  if (typeof storeSet === "function") storeSet(LESSONS_KEY, lessonsStore);
}

/* ---------- kleine Helfer ---------- */

const lessonsAll = () => (typeof ALL !== "undefined" && Array.isArray(ALL) ? ALL : []);
const lessonsDayKey = w => (w && w._date ? localDateStr(w._date) : String((w && w.date) || "").slice(0, 10));
const lessonsDaysBetween = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 86400000);
const lessonsToday = () => (typeof todayStr === "function" ? todayStr() : new Date().toISOString().slice(0, 10));
const lessonsShortDay = key => { const d = new Date(key + "T12:00:00"); return `${d.getDate()}.${d.getMonth() + 1}.`; };
const lessonsClip = (s, n) => { const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const lessonsNum = (v, d = 0) => (typeof fmtNum === "function" ? fmtNum(v, d) : Number(v).toFixed(d));
const lessonsName = w => (typeof workoutDisplayName === "function" ? workoutDisplayName(w) : "");

function lessonsSportOf(w) {
  if (!w) return LESSONS_SPORTS_ALL;
  if (typeof sportGroup === "function") { const g = sportGroup(w.sport); if (g) return g; }
  return w.sport || LESSONS_SPORTS_ALL;
}

/* ---------- 1) Fakten je Einheit (ohne KI) ---------- */

// Fertige deutsche Sätze. Jede Zeile nur, wenn die Daten dafür da sind.
function buildLessonFacts(w, all = lessonsAll()) {
  const facts = [];
  const safe = fn => { try { return fn(); } catch (e) { return null; } };
  const day = lessonsDayKey(w);
  let unplanned = false; // steht als letzte Zeile, ist selten die wichtigste

  // Plan: war die Einheit so geplant?
  safe(() => {
    if (typeof planOutcomes !== "function" || typeof plannedWorkouts === "undefined") return;
    const plans = plannedWorkouts.filter(p => p.date === day);
    if (!plans.length) { unplanned = true; return; }
    const res = planOutcomes(plans, all.filter(o => lessonsDayKey(o) === day));
    const p = plans.find(x => { const o = res.get(x); return o && o.actual === w; });
    if (!p) return;
    const o = res.get(p);
    const what = [p.sport, p.title && p.title !== p.sport ? `„${lessonsClip(p.title, 40)}“` : null, p.duration_min ? `${Math.round(p.duration_min)} min` : null, p.intensity || null].filter(Boolean).join(" ");
    facts.push(`Plan: geplant war ${what} – ${planOutcomeText(p, o)}.`);
  });

  // Intervalle/Schwellenblock: Werte nur aus der Belastung
  safe(() => {
    const text = typeof workSummaryText === "function" ? workSummaryText(w) : "";
    if (text) facts.push(`Belastung (ohne Pausen und lockere Teile): ${text}.`);
  });

  // Vergleich mit ähnlichen früheren Einheiten
  safe(() => {
    if (typeof findComparableWorkouts !== "function") return;
    const v = typeof workView === "function" ? workView(w) : w;
    const before = all.filter(o => !o._date || !w._date || o._date < w._date);
    // Bei Intervallen zählen nur die Belastungsabschnitte, und nur Einheiten
    // mit ähnlichen Abschnitten sind ein Vergleich (work-segments.js).
    let cmp = findComparableWorkouts(w, before);
    if (typeof workView === "function") cmp = cmp.map(o => workView(o)).filter(o => sameWorkKind(v, o));
    if (cmp.length < 3) return;
    const bits = [];
    const own = typeof paceOrSpeedSeconds === "function" ? paceOrSpeedSeconds(v) : null;
    const avg = averageComparisonStat(cmp.map(o => ({ v: paceOrSpeedSeconds(o) })), "v");
    if (own != null && avg) {
      const pct = Math.round(((avg - own) / avg) * 100);
      bits.push(pct === 0 ? "gleiches Tempo" : `${Math.abs(pct)} % ${pct > 0 ? "schneller" : "langsamer"}`);
    }
    const hr = averageComparisonStat(cmp, "avg_hr");
    if (hr != null && v.avg_hr != null) { const d = Math.round(v.avg_hr - hr); bits.push(`Puls ${d >= 0 ? "+" : ""}${d}`); }
    const pwrKey = v.normalized_power_w != null ? "normalized_power_w" : "avg_power_w";
    const pwr = averageComparisonStat(cmp, pwrKey);
    if (pwr && v[pwrKey] != null) { const d = Math.round(((v[pwrKey] - pwr) / pwr) * 100); bits.push(`Leistung ${d >= 0 ? "+" : ""}${d} %`); }
    if (!bits.length) return;
    let verdict = "";
    const pace = own != null && avg ? (avg - own) / avg : null;
    const dHr = hr != null && v.avg_hr != null ? v.avg_hr - hr : null;
    if (pace != null && dHr != null) {
      if (pace >= 0.02 && dHr <= 1) verdict = " → schneller bei ähnlichem oder niedrigerem Puls";
      else if (pace <= -0.02 && dHr >= 2) verdict = " → langsamer bei höherem Puls";
    }
    facts.push(`Vergleich mit ${cmp.length} ähnlichen früheren Einheiten: ${bits.join(", ")}${verdict}.`);
  });

  // Einordnung der Messwerte (Puls-Zone, Drift, Kadenz, Leistung, Trainingseffekt ...)
  safe(() => {
    if (typeof workoutMetricInsightLines !== "function") return;
    workoutMetricInsightLines(w, all).filter(l => !l.includes("Keine Referenz")).slice(0, 10).forEach(l => facts.push(lessonsClip(l.replace(/^-\s*/, ""), 260)));
  });

  // Negativer Split
  safe(() => {
    if (typeof computeNegSplitPercent !== "function") return;
    if (typeof workSegments === "function" && workSegments(w)) return; // steht schon bei der Belastung
    const s = computeNegSplitPercent(w);
    if (s == null || Math.abs(s) < 1) return;
    facts.push(`Split: zweite Hälfte ${lessonsNum(Math.abs(s), 1)} % ${s > 0 ? "schneller (negativer Split)" : "langsamer (eingebrochen oder bewusst ausgelaufen)"}.`);
  });

  // Gefühl: RPE / Gefühl von der Uhr, eigene Bewertung und Notiz
  safe(() => {
    const bits = [];
    if (w.rpe != null) bits.push(`RPE ${lessonsNum(w.rpe, 0)}/10`);
    if (w.feel != null) bits.push(`Gefühl laut Uhr: ${w.feel}`);
    const note = typeof getWorkoutNote === "function" ? getWorkoutNote(w.file) : null;
    if (note && note.rating != null) bits.push(`eigene Bewertung ${note.rating}/5`);
    if (bits.length) facts.push(`Empfinden: ${bits.join(", ")}.`);
    if (note && note.note) facts.push(`Eigene Notiz: „${lessonsClip(note.note, 220)}“`);
  });

  // Temperatur (Hitze erklärt oft hohen Puls)
  if (w.avg_temp_c != null && (w.avg_temp_c >= 24 || w.avg_temp_c <= 3)) {
    facts.push(`Temperatur Ø ${Math.round(w.avg_temp_c)} °C (${w.avg_temp_c >= 24 ? "warm – Puls steigt meist" : "kalt"}).`);
  }
  if (unplanned) facts.push("Plan: an diesem Tag war nichts geplant (freiwillige Einheit).");
  return facts;
}

function lessonSessionBase(w) {
  return { file: w.file, date: lessonsDayKey(w), sport: lessonsSportOf(w), title: lessonsName(w) || null };
}

// Fakten für neue Einheiten anlegen, die der letzten 14 Tage auffrischen.
// Speichert nur, wenn sich etwas geändert hat. Rückgabe: Anzahl Änderungen.
function refreshLessonFacts(all = lessonsAll(), todayKey = lessonsToday()) {
  let changed = 0;
  all.forEach(w => {
    if (!w || !w.file || w.is_summary) return;
    const day = lessonsDayKey(w);
    if (!day) return;
    const age = lessonsDaysBetween(day, todayKey);
    if (age > LESSONS_FACT_DAYS) return;
    const cur = lessonsStore.sessions[w.file];
    if (cur && cur.facts && age > LESSONS_REFRESH_DAYS) return;
    const facts = buildLessonFacts(w, all);
    if (cur && JSON.stringify(cur.facts) === JSON.stringify(facts)) return;
    lessonsStore.sessions[w.file] = { ...(cur || {}), ...lessonSessionBase(w), facts, factsAt: new Date().toISOString() };
    changed++;
  });
  if (changed) saveLessons();
  return changed;
}

// Ältere Auswertungen bleiben gespeichert. Fachfremde Aussagen dürfen nicht
// als persönliche Erfahrung in künftige Auswertungen und Pläne einfließen.
function checkedLessonSession(session) {
  if (!session?.ai || typeof CoachEvidence === "undefined") return session;
  const cached = typeof workoutAnalysisCache !== "undefined" ? workoutAnalysisCache[session.file] : null;
  if (cached?.local || CoachEvidence.foreignThreshold(session.sport, cached?.analysis)
      || CoachEvidence.foreignThreshold(session.sport, JSON.stringify(session.ai))) {
    return { ...session, ai: null, updates: [] };
  }
  return session;
}

function getLessonSession(file) { return checkedLessonSession(lessonsStore.sessions[file]) || null; }

function relevantLearning(l, sport) {
  if (typeof CoachEvidence === "undefined") return true;
  return !CoachEvidence.foreignThreshold(sport || l.sport, [l.thema, l.aussage, l.pruefen].join(" "));
}

// Für andere Bausteine: eigene Fakten zu einer Einheit ablegen.
function addLessonFacts(file, lines, source = "extra") {
  const w = lessonsAll().find(x => x.file === file);
  const cur = lessonsStore.sessions[file] || (w ? lessonSessionBase(w) : { file });
  cur.extra = { ...(cur.extra || {}), [source]: (lines || []).map(l => lessonsClip(l, 300)).slice(0, 6) };
  lessonsStore.sessions[file] = cur;
  saveLessons();
}

/* ---------- 2) Erkenntnisse: Vertrauen und Status ---------- */

// Reine Berechnung aus den Belegen. now: "YYYY-MM-DD".
function learningState(l, now = lessonsToday()) {
  let pos = 0, neg = 0, confirms = 0, lastDay = null;
  (l.belege || []).forEach(b => {
    const age = Math.max(0, lessonsDaysBetween(b.date || now, now));
    let wgt = Math.pow(0.5, age / LESSONS_HALF_LIFE_DAYS);
    if (b.alt) wgt *= 0.5;                 // Beleg zu einer älteren Fassung der Aussage
    if (b.by === "du") wgt *= 2;           // eigenes Urteil des Athleten zählt doppelt
    if (b.urteil === "-") neg += wgt * 1.5; // ein Widerspruch wiegt schwerer als eine Bestätigung
    else { pos += wgt; confirms++; }
    if (!lastDay || (b.date && b.date > lastDay)) lastDay = b.date;
  });
  const confidence = pos / (pos + neg + 1);
  const newest = (l.belege || [])[0];
  let status;
  if (l.userVerdict === "verworfen") status = "verworfen";
  else if (lastDay && lessonsDaysBetween(lastDay, now) > LESSONS_STALE_DAYS) status = "veraltet";
  else if (neg >= 1.2 && confidence < 0.3) status = "verworfen";
  else if (newest && newest.urteil === "-") status = "wackelt";
  else if ((confirms >= 3 && confidence >= 0.6) || l.userVerdict === "bestaetigt") status = "gesichert";
  else status = "vermutung";
  return { confidence: Math.round(confidence * 100) / 100, status, pos, neg, count: (l.belege || []).length, lastDay };
}

const LEARNING_STATUS_TEXT = {
  gesichert: "gesichert", vermutung: "Vermutung", wackelt: "wackelt", verworfen: "verworfen", veraltet: "veraltet",
};

function learningsFor(sport, { includeInactive = false } = {}) {
  return lessonsStore.learnings
    .filter(l => relevantLearning(l, sport))
    .map(l => ({ l, s: learningState(l) }))
    .filter(x => includeInactive || (x.s.status !== "verworfen" && x.s.status !== "veraltet"))
    .filter(x => !sport || x.l.sport === sport || x.l.sport === LESSONS_SPORTS_ALL)
    .sort((a, b) => b.s.confidence - a.s.confidence);
}

function learningLogLine(l, text, at = new Date().toISOString()) {
  l.verlauf = [{ at, text: lessonsClip(text, 200) }, ...(l.verlauf || [])].slice(0, 10);
  l.updatedAt = at;
}

function addLearningBeleg(l, beleg) {
  l.belege = [beleg, ...(l.belege || []).filter(b => !(b.file && b.file === beleg.file && b.by === beleg.by))]
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
    .slice(0, LESSONS_MAX_BELEGE);
}

// Ähnliche Aussage schon im Buch? (gegen doppelte "neue" Erkenntnisse)
function lessonsWords(s) {
  return new Set(String(s || "").toLowerCase().replace(/[^a-zäöüß0-9 ]/g, " ").split(/\s+/).filter(x => x.length > 3));
}
function findSimilarLearning(sport, aussage) {
  const a = lessonsWords(aussage);
  if (!a.size) return null;
  let best = null, bestScore = 0;
  lessonsStore.learnings.forEach(l => {
    if (l.sport !== sport && l.sport !== LESSONS_SPORTS_ALL) return;
    const b = lessonsWords(l.aussage);
    const inter = [...a].filter(x => b.has(x)).length;
    const score = inter / Math.max(1, Math.min(a.size, b.size));
    if (score > bestScore) { bestScore = score; best = l; }
  });
  return bestScore >= 0.7 ? best : null;
}

// Urteile der KI zu EINER Einheit einarbeiten. Läuft dieselbe Einheit noch
// einmal ("Neu auswerten"), ersetzen die neuen Urteile die alten dieser Einheit.
function applyLearningUpdates(w, updates, { by = "ki" } = {}) {
  const day = w ? lessonsDayKey(w) : lessonsToday();
  const sport = w ? lessonsSportOf(w) : LESSONS_SPORTS_ALL;
  const file = w ? w.file : null;
  const now = new Date().toISOString();
  const log = [];
  // alte Urteile dieser Einheit entfernen
  if (file) {
    lessonsStore.learnings.forEach(l => { l.belege = (l.belege || []).filter(b => !(b.file === file && b.by !== "du")); });
    lessonsStore.learnings = lessonsStore.learnings.filter(l => (l.belege || []).length || l.userVerdict);
  }

  (updates || []).slice(0, 4).forEach(u => {
    if (!u || typeof u !== "object") return;
    const beleg = { file, date: day, text: lessonsClip(u.beleg || "", 220), by };
    const urteil = String(u.urteil || (u.neu ? "neu" : "")).toLowerCase();
    let l = u.id ? lessonsStore.learnings.find(x => x.id === String(u.id)) : null;
    if (!l && (urteil === "neu" || u.neu) && u.aussage) {
      const lSport = w ? (u.sport === LESSONS_SPORTS_ALL ? LESSONS_SPORTS_ALL : sport) : (lessonsKnownSport(u.sport) || LESSONS_SPORTS_ALL);
      const similar = findSimilarLearning(lSport, u.aussage);
      if (similar) {
        addLearningBeleg(similar, { ...beleg, urteil: "+" });
        learningLogLine(similar, `${lessonsShortDay(day)}: erneut beobachtet`, now);
        log.push({ id: similar.id, urteil: "bestaetigt" });
        return;
      }
      l = {
        id: `L${lessonsStore.nextId++}`, sport: lSport, thema: lessonsClip(u.thema || "", 30) || null,
        aussage: lessonsClip(u.aussage, 220), pruefen: u.pruefen ? lessonsClip(u.pruefen, 200) : null,
        belege: [], verlauf: [], createdAt: now, updatedAt: now,
      };
      addLearningBeleg(l, { ...beleg, urteil: "+" });
      learningLogLine(l, `${lessonsShortDay(day)}: neu erkannt`, now);
      lessonsStore.learnings.push(l);
      log.push({ id: l.id, urteil: "neu" });
      return;
    }
    if (!l) return;
    if (urteil === "bestaetigt" || urteil === "bestätigt") {
      addLearningBeleg(l, { ...beleg, urteil: "+" });
      learningLogLine(l, `${lessonsShortDay(day)}: bestätigt`, now);
    } else if (urteil === "widerspricht") {
      addLearningBeleg(l, { ...beleg, urteil: "-" });
      learningLogLine(l, `${lessonsShortDay(day)}: Widerspruch – ${beleg.text}`, now);
    } else if (urteil === "anpassen" && u.neue_fassung) {
      const old = l.aussage;
      l.aussage = lessonsClip(u.neue_fassung, 220);
      if (u.pruefen) l.pruefen = lessonsClip(u.pruefen, 200);
      (l.belege || []).forEach(b => { b.alt = true; });
      addLearningBeleg(l, { ...beleg, urteil: "+" });
      learningLogLine(l, `${lessonsShortDay(day)}: angepasst (vorher: „${lessonsClip(old, 120)}“)`, now);
    } else return;
    if (u.pruefen && !l.pruefen) l.pruefen = lessonsClip(u.pruefen, 200);
    log.push({ id: l.id, urteil: urteil === "bestätigt" ? "bestaetigt" : urteil });
  });
  return log;
}

const lessonsKnownSport = s => (["Schwimmen", "Rad", "Laufen", "Kraft", "Mobility"].includes(s) ? s : null);

// Was der Athlet im Coach-Chat über sich sagt (js/ai/coach-chat.js).
function applyChatLearnings(updates) {
  const log = applyLearningUpdates(null, updates, { by: "chat" });
  if (log.length) saveLessons();
  return log;
}

// Eigenes Urteil des Athleten (Knöpfe "Stimmt" / "Stimmt nicht" / zurücksetzen).
function setLearningVerdict(id, verdict) {
  const l = lessonsStore.learnings.find(x => x.id === id);
  if (!l) return;
  const day = lessonsToday();
  l.belege = (l.belege || []).filter(b => b.by !== "du");
  if (verdict === "bestaetigt") {
    l.userVerdict = "bestaetigt";
    addLearningBeleg(l, { file: null, date: day, urteil: "+", text: "Von dir bestätigt", by: "du" });
    learningLogLine(l, `${lessonsShortDay(day)}: von dir bestätigt`);
  } else if (verdict === "verworfen") {
    l.userVerdict = "verworfen";
    addLearningBeleg(l, { file: null, date: day, urteil: "-", text: "Von dir verworfen", by: "du" });
    learningLogLine(l, `${lessonsShortDay(day)}: von dir verworfen`);
  } else {
    delete l.userVerdict;
    learningLogLine(l, `${lessonsShortDay(day)}: dein Urteil zurückgenommen`);
  }
  saveLessons();
}

/* ---------- 3) KI: Zusatz zum Auswertungs-Prompt + Antwort lesen ---------- */

// Hängt an den Auswertungs-Prompt (generateWorkoutAnalysis, js/ai/ollama.js):
// die passenden Erkenntnisse mit ID und das JSON-Format für die Ablage.
function lessonsPromptAddon(w) {
  const sport = lessonsSportOf(w);
  const known = learningsFor(sport, { includeInactive: true })
    .filter(x => x.s.status !== "veraltet").slice(0, 12)
    .map(x => `- ${x.l.id} [${LEARNING_STATUS_TEXT[x.s.status]}, ${x.s.count} Belege${x.l.sport === LESSONS_SPORTS_ALL ? ", allgemein" : ""}]: ${x.l.aussage}`);
  return `

ERKENNTNIS-BUCH (was der Coach bisher über diesen Athleten gelernt hat${known.length ? "" : " – noch leer"}):
${known.length ? known.join("\n") : "- (noch keine Einträge)"}

Zum Schluss, NACH dem Text, genau eine letzte Zeile, die mit LESSONS_JSON: beginnt, danach ein JSON-Objekt in einer Zeile (zählt nicht zum Wortlimit):
LESSONS_JSON: {"erkenntnisse":["das Fazit in EINEM kurzen Satz (max. 15 Wörter, einfache Worte, höchstens eine Zahl)","optional 1 weiterer kurzer Satz"],"naechstes_mal":["1 kurzer, konkreter Tipp für die nächste ähnliche Einheit (max. 12 Wörter)"],"test_idee":"ein konkreter Test oder eine Trainingsform, die eine offene Frage klären würde, sonst null","learnings":[{"id":"L3","urteil":"bestaetigt|widerspricht|anpassen","neue_fassung":"nur bei anpassen","beleg":"ein Satz mit Zahl aus DIESER Einheit"},{"urteil":"neu","thema":"1-2 Wörter","aussage":"allgemeingültige Regel über den Athleten, mit Zahl","pruefen":"wie man es gezielt prüft","beleg":"ein Satz mit Zahl"}]}
Regeln für "learnings": höchstens 3 Einträge. Nur Punkte aus dem Erkenntnis-Buch beurteilen, zu denen diese Einheit wirklich etwas aussagt (sonst weglassen). "widerspricht", wenn die Daten klar dagegen sprechen – auch bei "gesichert". "anpassen", wenn die Aussage teilweise stimmt und genauer werden muss. "neu" nur für ein Muster, das noch nicht im Buch steht und über diese eine Einheit hinaus gilt (z. B. Pacing, Puls bei Hitze, Technik, Ermüdung, Ernährung, Erholung), nie für Einzelwerte. Belege nur mit Zahlen aus den Daten oben, nichts erfinden. Leere Liste, wenn nichts passt.`;
}

function lessonsStrArr(v, max, len) {
  return (Array.isArray(v) ? v : v ? [v] : []).map(x => lessonsClip(x, len)).filter(Boolean).slice(0, max);
}

// Trennt die JSON-Zeile vom Text. Rückgabe { text, data } (data null, wenn
// keine gültige Zeile da ist - der Text bleibt dann unverändert).
function parseLessonsFromAnalysis(raw) {
  const text = String(raw || "");
  const idx = text.lastIndexOf("LESSONS_JSON");
  if (idx < 0) return { text: text.trim(), data: null };
  const before = text.slice(0, idx).replace(/```(json)?\s*$/i, "").trim();
  const rest = text.slice(idx);
  const start = rest.indexOf("{"), end = rest.lastIndexOf("}");
  if (start < 0 || end <= start) return { text: before, data: null };
  try {
    const j = JSON.parse(rest.slice(start, end + 1));
    const data = {
      erkenntnisse: lessonsStrArr(j.erkenntnisse, 3, 220),
      naechstes_mal: lessonsStrArr(j.naechstes_mal, 2, 200),
      test_idee: j.test_idee && String(j.test_idee).toLowerCase() !== "null" ? lessonsClip(j.test_idee, 200) : null,
      learnings: Array.isArray(j.learnings) ? j.learnings.slice(0, 4) : [],
    };
    return { text: before, data };
  } catch (e) {
    return { text: before, data: null };
  }
}

// Nach einer KI-Auswertung: Lesson der Einheit + Erkenntnis-Buch aktualisieren.
// Gibt den Text OHNE JSON-Zeile zurück (für die Anzeige).
function recordLessonsFromAnalysis(w, rawText) {
  const { text, data } = parseLessonsFromAnalysis(rawText);
  if (!w || !data) return text;
  const cur = lessonsStore.sessions[w.file] || { ...lessonSessionBase(w), facts: buildLessonFacts(w) };
  cur.ai = { erkenntnisse: data.erkenntnisse, naechstes_mal: data.naechstes_mal, test_idee: data.test_idee };
  cur.aiAt = new Date().toISOString();
  cur.updates = applyLearningUpdates(w, data.learnings);
  lessonsStore.sessions[w.file] = cur;
  saveLessons();
  return text;
}

/* ---------- 4) Kontext für den Coach ---------- */

function learningLine(x) {
  const s = x.s;
  const extra = [x.l.sport, `${LEARNING_STATUS_TEXT[s.status]} ${Math.round(s.confidence * 100)} %`, `${s.count} ${s.count === 1 ? "Beleg" : "Belege"}`, s.lastDay ? `zuletzt ${lessonsShortDay(s.lastDay)}` : null].filter(Boolean).join(", ");
  return `- ${x.l.id} (${extra}): ${x.l.aussage}`;
}

function sessionLessonLine(s) {
  s = checkedLessonSession(s);
  const bits = [];
  if (s.ai && s.ai.erkenntnisse && s.ai.erkenntnisse.length) bits.push(s.ai.erkenntnisse.join(" "));
  else if (s.facts && s.facts.length) bits.push(s.facts.slice(0, 2).join(" "));
  if (s.ai && s.ai.naechstes_mal && s.ai.naechstes_mal.length) bits.push(`Nächstes Mal: ${s.ai.naechstes_mal.join(" ")}`);
  if (!bits.length) return null;
  return `- ${lessonsShortDay(s.date)} ${s.sport}${s.title ? ` „${s.title}“` : ""}: ${lessonsClip(bits.join(" "), 320)}`;
}

// Offene Fragen: Vermutungen/wackelnde Punkte mit Prüf-Idee + Test-Ideen der letzten Trainings.
function lessonsOpenQuestions({ sport = null, max = 4, todayKey = lessonsToday() } = {}) {
  const out = [];
  learningsFor(sport).filter(x => (x.s.status === "vermutung" || x.s.status === "wackelt") && x.l.pruefen)
    .forEach(x => out.push({ id: x.l.id, text: `${x.l.aussage} → prüfen: ${x.l.pruefen}`, sport: x.l.sport }));
  Object.values(lessonsStore.sessions).map(checkedLessonSession)
    .filter(s => s.ai && s.ai.test_idee && s.date && lessonsDaysBetween(s.date, todayKey) <= 30 && (!sport || s.sport === sport))
    .sort((a, b) => b.date.localeCompare(a.date))
    .forEach(s => {
      if (out.some(o => o.text.toLowerCase().includes(s.ai.test_idee.toLowerCase().slice(0, 30)))) return;
      out.push({ id: null, text: `${s.ai.test_idee} (Idee aus ${s.sport} vom ${lessonsShortDay(s.date)})`, sport: s.sport });
    });
  return out.slice(0, max);
}

// Zeilen für Coach-Chat (ausführlich) und Trainingsplan (knapp).
function lessonsContextLines({ forPlan = false, sport = null, todayKey = lessonsToday() } = {}) {
  const lines = [];
  const active = learningsFor(sport).slice(0, forPlan ? 8 : 15);
  if (active.length) {
    lines.push("Erkenntnis-Buch des Athleten (aus seinen Trainings gelernt; gesichert = mehrfach belegt, Vermutung = noch wenige Belege, wackelt = zuletzt widersprochen). Nutze es für Empfehlungen; widersprich einem gesicherten Punkt nur mit neuen Daten:");
    active.forEach(x => lines.push(learningLine(x)));
  }
  const dropped = learningsFor(sport, { includeInactive: true }).filter(x => x.s.status === "verworfen").slice(0, 3);
  if (dropped.length && !forPlan) lines.push(`Verworfene frühere Annahmen (nicht mehr empfehlen): ${dropped.map(x => `${x.l.id} „${lessonsClip(x.l.aussage, 100)}“`).join(" | ")}`);
  const open = lessonsOpenQuestions({ sport, max: forPlan ? 3 : 5, todayKey });
  if (open.length) {
    lines.push(forPlan
      ? "Offene Fragen aus den Lessons Learned (wenn es in Phase und Woche passt, darf EINE Einheit gezielt eine davon prüfen – dann in der Beschreibung „Test: …“ nennen):"
      : "Offene Fragen, die ein gezielter Test oder eine Trainingsform klären würde (aktiv vorschlagen, wenn es passt):");
    open.forEach(o => lines.push(`- ${o.id ? o.id + ": " : ""}${o.text}`));
  }
  if (!forPlan) {
    const recent = Object.values(lessonsStore.sessions)
      .filter(s => s.date && lessonsDaysBetween(s.date, todayKey) <= 21 && (!sport || s.sport === sport))
      .sort((a, b) => b.date.localeCompare(a.date))
      .map(sessionLessonLine).filter(Boolean).slice(0, 8);
    if (recent.length) lines.push(`Lessons Learned der letzten Trainings (neueste zuerst):\n${recent.join("\n")}`);
  }
  return lines;
}

// Für die Vorschau einer geplanten Einheit: Lessons ähnlicher früherer Einheiten.
function lessonsForComparable(comparable, max = 3) {
  return (comparable || []).map(o => lessonsStore.sessions[o.file]).filter(Boolean)
    .map(sessionLessonLine).filter(Boolean).slice(0, max);
}

/* ---------- 5) Nach jedem Training automatisch auswerten ---------- */

let lessonsAutoBusy = false;

function lessonsAutoCandidates(all = lessonsAll(), todayKey = lessonsToday()) {
  const cache = typeof workoutAnalysisCache !== "undefined" ? workoutAnalysisCache : {};
  return all.filter(w => w && w.file && !w.is_summary && (w.duration_min || 0) >= 10)
    .filter(w => { const d = lessonsDayKey(w); return d && lessonsDaysBetween(d, todayKey) <= LESSONS_AUTO_DAYS && lessonsDaysBetween(d, todayKey) >= 0; })
    .filter(w => { const c = cache[w.file]; return !c || (!c.analysis && !c.loading); })
    .sort((a, b) => (b._date || 0) - (a._date || 0));
}

// Bei Serverunterstützung nur fertige Ergebnisse holen. Auslösen bei
// geöffnetem Workout oder nachts auf dem Server. Ältere Server wie bisher.
async function runLessonsAuto() {
  if (lessonsAutoBusy || typeof generateWorkoutAnalysis !== "function") return;
  if (typeof userIsActive === "function" && !userIsActive()) return;
  if (typeof ensureClaudeStatus === "function") {
    const status = await ensureClaudeStatus();
    if (!status || status.analysis_jobs) {
      if (status && claudeAvailable()) await syncWorkoutAnalyses();
      return;
    }
  }
  if (!lessonsStore.auto) return;
  const today = lessonsToday();
  if (lessonsStore.autoRuns.day !== today) lessonsStore.autoRuns = { day: today, count: 0 };
  lessonsAutoBusy = true;
  try {
    for (const w of lessonsAutoCandidates()) {
      if (lessonsStore.autoRuns.count >= LESSONS_AUTO_PER_DAY) break;
      lessonsStore.autoRuns.count++;
      saveLessons();
      await generateWorkoutAnalysis(w.file);
    }
  } catch (e) {
    console.warn("Lessons Learned (automatisch):", e);
  } finally {
    lessonsAutoBusy = false;
    if (typeof renderLessonsCard === "function") renderLessonsCard();
  }
}

let lessonsRefreshTimer = null;
// Nach jedem Neuzeichnen (neue Daten von Garmin, Import): Fakten auffrischen,
// dann neue Trainings auswerten. Entprellt, damit renderAll nicht bremst.
function scheduleLessonsRefresh(delayMs = 4000) {
  if (lessonsRefreshTimer) clearTimeout(lessonsRefreshTimer);
  lessonsRefreshTimer = setTimeout(() => {
    lessonsRefreshTimer = null;
    try { refreshLessonFacts(); } catch (e) { console.warn("Lessons Learned:", e); }
    if (typeof renderLessonsCard === "function") renderLessonsCard();
    runLessonsAuto();
  }, delayMs);
}

/* ---------- 6) Export als Text (zum Herunterladen) ---------- */

function lessonsMarkdown(todayKey = lessonsToday()) {
  const out = [`# Lessons Learned – Stand ${todayKey}`, ""];
  const all = learningsFor(null, { includeInactive: true });
  ["gesichert", "vermutung", "wackelt", "verworfen", "veraltet"].forEach(st => {
    const list = all.filter(x => x.s.status === st);
    if (!list.length) return;
    out.push(`## ${LEARNING_STATUS_TEXT[st][0].toUpperCase()}${LEARNING_STATUS_TEXT[st].slice(1)}`, "");
    list.forEach(x => {
      out.push(`- **${x.l.id} · ${x.l.sport}${x.l.thema ? " · " + x.l.thema : ""}** (${Math.round(x.s.confidence * 100)} %, ${x.s.count} Belege): ${x.l.aussage}`);
      if (x.l.pruefen) out.push(`  - Prüfen: ${x.l.pruefen}`);
      (x.l.belege || []).forEach(b => out.push(`  - ${b.urteil === "-" ? "✗" : "✓"} ${b.date || ""}: ${b.text}`));
    });
    out.push("");
  });
  out.push("## Trainings", "");
  Object.values(lessonsStore.sessions).sort((a, b) => String(b.date).localeCompare(String(a.date))).forEach(s => {
    out.push(`### ${s.date} · ${s.sport}${s.title ? " · " + s.title : ""}`);
    (s.facts || []).forEach(f => out.push(`- ${f}`));
    if (s.ai) {
      (s.ai.erkenntnisse || []).forEach(t => out.push(`- Erkenntnis: ${t}`));
      (s.ai.naechstes_mal || []).forEach(t => out.push(`- Nächstes Mal: ${t}`));
      if (s.ai.test_idee) out.push(`- Test-Idee: ${s.ai.test_idee}`);
    }
    out.push("");
  });
  return out.join("\n");
}
