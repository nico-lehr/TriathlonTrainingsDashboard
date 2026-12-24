// Reports are requested explicitly, with automatic selection of the cheaper
// background transport. The comparison never calls the plan writer.
function routerReportButton() {
  return routerActive() ? '<button type="button" class="m-btn soft" data-router-reports>Coach-Berichte</button>' : "";
}

const ROUTER_REPORTS = {
  week: "Wochenrückblick", month: "Monatsanalyse", season: "Saisonplanung",
  strategy: "Wettkampfstrategie", deep: "Detailanalyse"
};

function routerReportPrompt(kind, workout) {
  const goal = getPrimaryGoal();
  if (kind === "deep") {
    if (!workout) throw Error("Keine Einheit in den letzten 120 Tagen.");
    return buildWorkoutAnalysisPrompt(workout, findComparableWorkouts(workout, workoutsBefore(workout, ALL))) +
      "\nErkläre die wichtigsten Abweichungen zwischen Soll und Ist ausführlich. Trenne Hauptteil und Gesamteinheit.";
  }
  if (kind === "plan") {
    if (!goal) throw Error("Bitte zuerst ein Hauptziel wählen.");
    return buildTrainingPlanPrompt(goal, computePlanningWindow(goal.id));
  }
  const days = {week: 7, month: 30, season: 90, strategy: 28}[kind];
  const list = chatWorkoutsSince(days-1);
  if (!list.length && ["week", "month"].includes(kind)) throw Error("Keine Trainings in diesem Zeitraum.");
  if (!goal && ["strategy", "season"].includes(kind)) throw Error("Bitte zuerst ein Hauptziel wählen.");
  const directions = {
    week: "Vergleiche Wochenbelastung, Erholung und Zielerreichung. Nenne zwei konkrete Prioritäten für nächste Woche.",
    month: "Beurteile die Entwicklung der letzten 30 Tage nach Disziplin. Trenne belastbare Trends und Einzelbeobachtungen.",
    season: "Plane die Trainingsphasen bis zum Hauptziel mit Zeiträumen, Schwerpunkten, Entlastung und Tapering.",
    strategy: "Gib eine Wettkampfstrategie nach Disziplin, inklusive Tempo, Wechseln und Alternativen bei Problemen."
  };
  return `Du bist Triathlon-Coach. ${directions[kind]} Verwende nur belegte Daten, beachte Einschränkungen und Ruhetage. Keine Diagnosen. Antworte auf Deutsch als Klartext.
Stand ${todayStr()}
${buildCompactContext(goal, {forPlan:true})}
Einheiten der letzten ${days} Tage (Hauptteil und Gesamtwerte getrennt betrachten):
${list.map(w => ctxTrainingLine(w, true)).join("\n")}`;
}

function routerShowReports() {
  if (!routerActive() || document.getElementById("or-dialog")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "or-dialog";
  dialog.id = "or-dialog";
  dialog.setAttribute("aria-label", "Coach-Berichte");
  const workouts = chatWorkoutsSince(120).filter(w => w.file && !w.is_summary).reverse();
  const labels = Object.entries(ROUTER_REPORTS);
  const admin = claudeStatus.admin;
  const historyKey = "triathlon_router_reports_v1";
  const history = storeGet(historyKey) || {};
  dialog.innerHTML = `<div class="or-head"><strong>Coach-Berichte</strong><button class="chip" data-close>Schließen</button></div>
    <p>Der Coach arbeitet im Hintergrund, wenn das günstiger ist. Dein Trainingsplan bleibt unverändert.</p>
    <label class="or-key">Bericht<select class="coach-input" data-kind>${labels.map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select></label>
    <label class="or-key">Einheit für die Detailanalyse<select class="coach-input" data-workout></select></label>
    <div class="or-actions"><button class="update-btn" data-run>Bericht erstellen</button></div>
    <div data-report role="status"></div>
    ${admin ? `<details class="settings-disclosure"><summary>Modelle vergleichen</summary>
      <p>Zwei kostenpflichtige Antworten mit identischen Daten. Du kannst sie unabhängig bewerten.</p>
      <label class="or-key">Vergleich<select class="coach-input" data-type><option value="plan">Nächster Wochenplan</option><option value="deep">Ausgewählte Einheit</option></select></label>
      <div class="or-results"><select class="coach-input" aria-label="Modell A" data-a></select><select class="coach-input" aria-label="Modell B" data-b></select></div>
      <div class="or-actions"><button class="update-btn" data-compare disabled>Beide anfragen</button></div>
      <div class="or-results" data-results></div></details>` : ""}`;
  document.body.appendChild(dialog);
  const $ = sel => dialog.querySelector(sel);
  const kind = $("[data-kind]"), button = $("[data-run]"), out = $("[data-report]");
  const workout = $("[data-workout]");
  for (const [i,w] of workouts.entries()) workout.add(new Option(chatWorkoutDay(w) + " · " + w.sport + " · " + Math.round(w.duration_min || 0) + " min", i));
  // Frühere Detailberichte waren nur unter „deep“ abgelegt. Ohne Zuordnung
  // zu einer Datei könnte hier der Bericht einer ganz anderen Sportart stehen.
  const byKey = new Map(workouts.map(w => ["deep:" + w.file, w]));
  const reportKey = () => kind.value === "deep" ? "deep:" + workouts[workout.value]?.file : kind.value;
  // Detailberichte nur für weiterhin auswählbare Einheiten vorhalten.
  for (const key of Object.keys(history)) {
    if (key.startsWith("deep:") && !byKey.has(key)) delete history[key];
  }
  let timer, busy = false;
  function show() {
    clearTimeout(timer);
    workout.parentNode.hidden = kind.value !== "deep" && $("[data-type]")?.value !== "deep";
    const item = history[reportKey()];
    out.className = item ? "or-answer" : "";
    out.textContent = item ? item.at + " · " + item.model + "\n" + (item.text || "In Vorbereitung …") : "";
    button.disabled = busy || !!item?.pending || (kind.value === "deep" && !workouts.length);
    if (item?.pending) timer = setTimeout(() => collect(reportKey()), 60000);
  }
  function remember(key, data) {
    const selected = byKey.get(key);
    const local = selected && data.text && CoachEvidence.conflicts(selected, data.text);
    history[key] = { id:data.id, model:data.model, pending:data.status === "pending", at:history[key]?.id === data.id ? history[key].at : todayStr(),
      text:data.status === "failed" ? "Auftrag fehlgeschlagen. Bitte später erneut versuchen." : local ? CoachEvidence.localSummary(selected) : data.text };
    storeSet(historyKey, history);
    if (dialog.open) show();
  }
  async function collect(key) {
    if (!history[key]?.pending || !dialog.open) return;
    if (userIsActive()) {
      try {
        const data = await routerJob(history[key].id);
        if (data.status !== "pending") { remember(key, {...history[key], ...data}); return; }
      } catch (_) { /* wait for next poll */ }
    }
    if (dialog.open) show();
  }
  kind.onchange = workout.onchange = () => {
    $("[data-results]")?.replaceChildren();
    show();
    collect(reportKey());
  };
  button.onclick = async () => {
    const task = kind.value;
    const key = reportKey();
    const selected = workouts[workout.value];
    busy = button.disabled = kind.disabled = workout.disabled = true;
    out.textContent = "Wird vorbereitet …";
    try {
      const result = await routerAsk(routerReportPrompt(task, selected), {task});
      busy = false;
      remember(key,result);
    } catch (e) { out.textContent = e.message; busy = button.disabled = false; }
    finally { kind.disabled = workout.disabled = false; }
  };
  if (admin) {
    $("[data-type]").onchange = () => {
      $("[data-results]").replaceChildren();
      show();
    };
    $("details").ontoggle = async () => {
      if (!$("details").open || $("[data-a]").length) return;
      try {
        const {data} = await apiCall("ai/openrouter");
        for (const id of Object.keys(data.models).filter(id => data.models[id].zdr).sort()) {
          for (const sel of ["[data-a]", "[data-b]"]) $(sel).add(new Option(id,id));
        }
        $("[data-a]").value = "anthropic/claude-sonnet-5.6";
        $("[data-b]").value = "openai/gpt-6.1-terra";
        $("[data-compare]").disabled = false;
      } catch (e) { $("[data-results]").textContent = e.message; }
    };
    $("[data-compare]").onclick = async () => {
      const results = $("[data-results]");
      const pair = [$("[data-a]").value, $("[data-b]").value];
      const task = $("[data-type]").value;
      if (!pair[0] || !pair[1] || pair[0] === pair[1]) { results.textContent = "Zwei verschiedene Modelle auswählen."; return; }
      const selected = workouts[workout.value];
      let prompt;
      const dates = task === "plan" && getPrimaryGoal() ? computePlanningWindow(getPrimaryGoal().id) : [];
      try { prompt = routerReportPrompt(task, selected); }
      catch (e) { results.textContent = e.message; return; }
      $("[data-compare]").disabled = true;
      results.replaceChildren();
      await Promise.all(pair.map(async compare => {
        const col = document.createElement("article");
        results.append(col);
        const start = Date.now();
        col.textContent = compare + " …";
        try {
          const d = await routerAsk(prompt, {task, compare, json: task === "plan"});
          const answer = document.createElement("div");
          answer.className = "or-answer";
          answer.textContent = task === "deep" && CoachEvidence.conflicts(selected, d.text)
            ? "Antwort wegen widersprüchlicher Trainingsdaten ausgeblendet." : d.text;
          if (task === "plan") {
            try {
              const report = {};
              const list = parsePlanResponse(d.text, dates, report);
              const options = { planUntil:dates[dates.length - 1] };
              const violations = newPlanViolations(planRuleViolations(plannedWorkouts, options),
                planRuleViolations([...plannedWorkouts, ...list.map(w => buildPlannedWorkout({...w,goalId:getPrimaryGoal()?.id}))], options));
              if (Array.isArray(list) && list.length) {
                const minutes = list.reduce((sum,w) => sum + (Number(w.duration_min)||0), 0);
                answer.textContent = [list.length + " Einheiten · " + minutes + " min",
                  (report.dropped?.length || 0) + " verworfen · " + violations.length + " neue Regelhinweise",
                  ...violations.map(v => v.text),
                  ...list.map(w => [w.date, w.sport, w.title, w.duration_min+" min", w.intensity, w.description].filter(Boolean).join(" · "))].join("\n\n");
              }
            } catch (_) { /* keep text */ }
          }
          col.textContent = d.model + " · " + (d.estimated ? "ca. " : "") + routerUsd(d.cost) + " · " + ((Date.now()-start)/1000).toFixed(1) + " s";
          const grade = document.createElement("select");
          grade.className = "coach-input";
          grade.add(new Option("Deine Bewertung",""));
          for (let i=1;i<=5;i++) grade.add(new Option("★".repeat(i),i));
          const prior = (storeGet("triathlon_router_ratings_v1") || {})[d.id];
          if (prior) grade.value = prior.stars;
          grade.onchange = () => {
            const key = "triathlon_router_ratings_v1", ratings = storeGet(key) || {};
            ratings[d.id] = {model:d.model, task, stars:Number(grade.value), date:todayStr()};
            storeSet(key,ratings);
          };
          col.append(grade, answer);
        } catch(e) { col.textContent = compare + " · " + e.message; }
      }));
      $("[data-compare]").disabled = false;
    };
  }
  $("[data-close]").onclick = () => dialog.close();
  dialog.onclose = () => { clearTimeout(timer); dialog.remove(); };
  dialog.showModal();
  kind.value = Object.keys(ROUTER_REPORTS).find(k => k !== "deep" && history[k]?.pending) || "week";
  kind.onchange();
}

if (typeof document !== "undefined") document.addEventListener("click", e => {
  if (e.target.closest?.("[data-router-reports]")) routerShowReports();
});
