// Wurde eine geplante Einheit gemacht? EINE Stelle für Kalender, Startseite,
// Plan-Fenster und KI-Kontext.
//
// Der Status einer Planeinheit ("geplant"/"erledigt"/"uebersprungen") wird
// nur von Hand gesetzt. Wer ein Training von Garmin hat, tippt aber selten
// noch "Erledigt" - und macht oft nicht exakt das Geplante (kürzer, andere
// Sportart). Deshalb wird hier mit den echten Einheiten desselben Tages
// abgeglichen:
//   done     - dieselbe Sportart gemacht (oder von Hand "erledigt")
//   shorter  - dieselbe Sportart, aber deutlich kürzer (< 70 % der Zeit)
//   other    - an dem Tag etwas anderes trainiert (z. B. Rad statt Laufen)
//   skipped  - von Hand "übersprungen"
//   missed   - Tag vorbei, nichts gemacht
//   open     - heute oder später, noch nichts gemacht
// Jede echte Einheit zählt nur für EINE Planeinheit (zwei geplante Läufe,
// ein gemachter -> einer gemacht, einer offen/verpasst).

const PLAN_SHORTER_RATIO = 0.7;
const PLAN_MOBILITY_SPORTS = ["Mobility", "Flexibilität", "Yoga"];

function planAdhDay(w) {
  if (w._date) return localDateStr(w._date);
  return String(w.date || "").slice(0, 10);
}

// Gleiche Sportart? Rad-Varianten (Indoor) haben sport "Rad"; Mobility,
// Yoga & Co. gelten untereinander als gleich.
function planSameSport(planSport, workoutSport) {
  if (planSport === workoutSport) return true;
  return PLAN_MOBILITY_SPORTS.includes(planSport) && PLAN_MOBILITY_SPORTS.includes(workoutSport);
}

const planAdhMin = w => Number(w.duration_min) || 0;

// Alle Planeinheiten der Liste -> Map(Planeinheit und ihre id -> { state, actual }).
function planOutcomes(planned, workouts, todayKey = todayStr()) {
  const byDay = new Map();
  (workouts || []).forEach(w => {
    if (!w || w.is_summary) return;
    const k = planAdhDay(w);
    if (!k) return;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(w);
  });
  const res = new Map();
  const out = { set: (p, o) => { res.set(p, o); if (p.id != null) res.set(p.id, o); } };
  const plansByDay = new Map();
  (planned || []).forEach(p => {
    if (!p || !p.date) return;
    if (!plansByDay.has(p.date)) plansByDay.set(p.date, []);
    plansByDay.get(p.date).push(p);
  });
  plansByDay.forEach((plans, day) => {
    const free = [...(byDay.get(day) || [])];
    const take = pred => {
      const i = free.findIndex(pred);
      return i < 0 ? null : free.splice(i, 1)[0];
    };
    // 1) gleiche Sportart zuerst (die mit der passendsten Dauer)
    const pending = [];
    plans.forEach(p => {
      if (p.status === "uebersprungen") { out.set(p, { state: "skipped", actual: null }); return; }
      const same = free.filter(w => planSameSport(p.sport, w.sport))
        .sort((a, b) => Math.abs(planAdhMin(a) - (p.duration_min || 0)) - Math.abs(planAdhMin(b) - (p.duration_min || 0)))[0];
      if (same) {
        free.splice(free.indexOf(same), 1);
        const short = p.duration_min > 0 && planAdhMin(same) > 0 && planAdhMin(same) / p.duration_min < PLAN_SHORTER_RATIO;
        out.set(p, { state: short ? "shorter" : "done", actual: same });
      } else pending.push(p);
    });
    // 2) übrige Planeinheiten: von Hand erledigt, sonst etwas anderes an dem Tag?
    pending.forEach(p => {
      if (p.status === "erledigt") { out.set(p, { state: "done", actual: null }); return; }
      // Mobility geplant, aber stattdessen ein Lauf: der Lauf ersetzt nicht
      // die Mobility (und umgekehrt) - nur Ausdauer/Kraft ersetzen einander.
      const isMob = PLAN_MOBILITY_SPORTS.includes(p.sport);
      const other = take(w => PLAN_MOBILITY_SPORTS.includes(w.sport) === isMob);
      if (other) { out.set(p, { state: "other", actual: other }); return; }
      out.set(p, { state: day < todayKey ? "missed" : "open", actual: null });
    });
  });
  return res;
}

function planOutcome(p, workouts, todayKey = todayStr()) {
  // Andere Planeinheiten desselben Tages mit abgleichen (sonst zählt ein
  // Training doppelt).
  const all = typeof plannedWorkouts !== "undefined" && Array.isArray(plannedWorkouts) ? plannedWorkouts : [];
  // Reihenfolge wie im Plan, damit jede Ansicht dieselbe Zuordnung bekommt.
  const sameDay = all.filter(x => x.date === p.date);
  const list = sameDay.some(x => x === p || (p.id != null && x.id === p.id)) ? sameDay : [...sameDay, p];
  const res = planOutcomes(list, workouts, todayKey);
  return res.get(p) || (p.id != null && res.get(p.id)) || { state: "open", actual: null };
}

// Name einer echten Einheit für Texte ("Rad 45 min").
function planActualText(w) {
  if (!w) return "";
  const min = planAdhMin(w);
  return `${w.sport || "Training"}${min ? ` ${Math.round(min)} min` : ""}`;
}

// Kurzer Text für Anzeige und KI.
function planOutcomeText(p, o) {
  if (!o) return "";
  const a = o.actual;
  switch (o.state) {
    case "done": return a && p.duration_min && planAdhMin(a) ? `gemacht (${Math.round(planAdhMin(a))} von ${Math.round(p.duration_min)} min)` : "gemacht";
    case "shorter": return `gemacht, aber kürzer (${Math.round(planAdhMin(a))} statt ${Math.round(p.duration_min)} min)`;
    case "other": return `anders trainiert: ${planActualText(a)} statt ${p.sport}`;
    case "skipped": return "übersprungen";
    case "missed": return "nicht gemacht";
    default: return "offen";
  }
}

// Zählt als "es wurde trainiert" (für Kalender-Haken, Streak, KI).
function planOutcomeDone(o) {
  return !!o && (o.state === "done" || o.state === "shorter" || o.state === "other");
}
