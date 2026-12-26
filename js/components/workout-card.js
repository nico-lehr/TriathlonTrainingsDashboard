// Workout-Tabelle (Ausklappen/Einklappen) und Detailansicht-Modal je Einheit.

let currentRowsByFile = new Map();

const TABLE_PREVIEW_COUNT = 10;

let tableExpanded = false;

let lastTableData = [];

function renderTable(data) {
  lastTableData = data;
  const tbody = document.querySelector("#workouts-table tbody");
  const rows = [...data].sort((a, b) => (b._date || 0) - (a._date || 0));
  currentRowsByFile = new Map(rows.map(w => [w.file, w]));
  const visibleRows = tableExpanded ? rows : rows.slice(0, TABLE_PREVIEW_COUNT);
  const expandWrap = document.getElementById("table-expand-wrap");
  const expandBtn = document.getElementById("table-expand-btn");
  if (rows.length > TABLE_PREVIEW_COUNT) {
    expandWrap.style.display = "flex";
    expandBtn.textContent = tableExpanded ? "Weniger anzeigen ↑" : `Alle ${rows.length} anzeigen ↓`;
  } else {
    expandWrap.style.display = "none";
  }
  tbody.innerHTML = visibleRows.map((whole, i) => {
    const w = workView(whole);
    const paceOrSpeed = w.pace_min_per_km ? w.pace_min_per_km + " /km"
      : w.pace_min_per_100m ? w.pace_min_per_100m + " /100m"
      : w.speed_kmh != null ? fmtNum(w.speed_kmh, 1) + " km/h" : "–";
    const cls = "row-enter" + (justAddedFiles.has(w.file) ? " row-added" : "");
    return `<tr data-file="${encodeURIComponent(w.file)}" class="${cls}" style="animation-delay:${Math.min(i, 14) * 22}ms">
      <td>${w._date ? fmtDateWeekday(w._date) : "–"}</td>
      <td class="sport-cell"><span class="sport-dot" style="background:${sportColor(w.sport)}"></span>${w.sport}${rideEnvBadgeHtml(w)}${w._work ? " · nur Übung" : ""}</td>
      <td class="num" data-col="duration">${w.duration_min != null ? fmtNum(w.duration_min, 0) + " min" : "–"}</td>
      <td class="num" data-col="distance">${w.distance_km != null ? fmtNum(w.distance_km, 2) + " km" : "–"}</td>
      <td class="num" data-col="hravg">${w.avg_hr ?? "–"}</td>
      <td class="num" data-col="hrmax">${w.max_hr ?? "–"}</td>
      <td class="num" data-col="pace">${paceOrSpeed}</td>
      <td class="num" data-col="elevation">${w.elevation_gain_m != null ? Math.round(w.elevation_gain_m) + " m" : "–"}</td>
      <td class="num" data-col="load">${w.training_load != null ? fmtNum(w.training_load, 0) : "–"}</td>
      <td class="num" data-col="kcal">${w.calories != null ? Math.round(w.calories) : "–"}</td>
    </tr>`;
  }).join("");
  if (!rows.length) tbody.innerHTML = `<tr><td colspan="${2 + WORKOUT_TOGGLE_COLUMNS.length}" class="empty-note">Keine Workouts im gewählten Zeitraum.</td></tr>`;
  applyWorkoutColumnVisibility();
}

/* ---------- Kompakte Workout-Tabelle im Coach-Tab -----------------------
   Kleinere Variante derselben Übersicht (nur Datum/Sportart/Dauer/Pace,
   keine Spaltenauswahl, keine "Alle anzeigen"-Ausklappung) - direkt im
   Coach-Tab statt erst in die Übersicht wechseln zu müssen (siehe
   CHANGE_REQUESTS.md). Nutzt dieselbe Detail-Modal-Funktion (openDetail). */
const COACH_TABLE_PREVIEW_COUNT = 6;
let coachRowsByFile = new Map();

function renderCoachWorkoutsMini(data) {
  const tbody = document.querySelector("#coach-workouts-table tbody");
  if (!tbody) return; // Coach-Tab-Markup evtl. noch nicht vorhanden
  const rows = [...data].sort((a, b) => (b._date || 0) - (a._date || 0)).slice(0, COACH_TABLE_PREVIEW_COUNT);
  coachRowsByFile = new Map(rows.map(w => [w.file, w]));
  tbody.innerHTML = rows.map((whole, i) => {
    const w = workView(whole);
    const paceOrSpeed = w.pace_min_per_km ? w.pace_min_per_km + " /km"
      : w.pace_min_per_100m ? w.pace_min_per_100m + " /100m"
      : w.speed_kmh != null ? fmtNum(w.speed_kmh, 1) + " km/h" : "–";
    return `<tr data-file="${encodeURIComponent(w.file)}" class="row-enter" style="animation-delay:${i * 22}ms">
      <td>${w._date ? fmtDateWeekday(w._date) : "–"}</td>
      <td class="sport-cell"><span class="sport-dot" style="background:${sportColor(w.sport)}"></span>${w.sport}${rideEnvBadgeHtml(w)}${w._work ? " · nur Übung" : ""}</td>
      <td class="num">${w.duration_min != null ? fmtNum(w.duration_min, 0) + " min" : "–"}</td>
      <td class="num">${paceOrSpeed}</td>
    </tr>`;
  }).join("");
  if (!rows.length) tbody.innerHTML = `<tr><td colspan="4" class="empty-note">Keine Workouts im gewählten Zeitraum.</td></tr>`;
}

/* ---------- Spalten-Auswahl der Workout-Tabelle (Übersicht) -------------
   Welche Zusatz-Spalten (über Datum/Sportart hinaus) angezeigt werden, ist
   selbst wählbar und je Gerät gemerkt (siehe CHANGE_REQUESTS.md) - über das
   ⚙-Icon neben der Kartenüberschrift, das denselben Popover-Mechanismus wie
   die (i)-Erklärungen nutzt (initInfoPopovers, chart.js). ------------------ */
const WORKOUT_COLUMNS_KEY = "triathlon_dashboard_workout_columns_v1";
const WORKOUT_TOGGLE_COLUMNS = ["duration", "distance", "hravg", "hrmax", "pace", "elevation", "load", "kcal"];

function loadWorkoutColumnPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(WORKOUT_COLUMNS_KEY) || "null");
    if (Array.isArray(raw)) return new Set(raw.filter(c => WORKOUT_TOGGLE_COLUMNS.includes(c)));
  } catch (e) { /* ignorieren */ }
  return new Set(WORKOUT_TOGGLE_COLUMNS); // Standard: alle Spalten sichtbar (bisheriges Verhalten)
}
let visibleWorkoutColumns = loadWorkoutColumnPrefs();

function saveWorkoutColumnPrefs() {
  try { localStorage.setItem(WORKOUT_COLUMNS_KEY, JSON.stringify([...visibleWorkoutColumns])); } catch (e) { /* ignorieren */ }
}

function applyWorkoutColumnVisibility() {
  const table = document.getElementById("workouts-table");
  if (!table) return;
  WORKOUT_TOGGLE_COLUMNS.forEach(col => {
    const show = visibleWorkoutColumns.has(col);
    table.querySelectorAll(`[data-col="${col}"]`).forEach(el => { el.style.display = show ? "" : "none"; });
  });
}

function initWorkoutColumnToggle() {
  const popover = document.getElementById("workouts-columns-popover");
  if (!popover) return;
  popover.querySelectorAll("input[type=checkbox][data-col]").forEach(cb => {
    cb.checked = visibleWorkoutColumns.has(cb.dataset.col);
    cb.addEventListener("change", () => {
      if (cb.checked) visibleWorkoutColumns.add(cb.dataset.col); else visibleWorkoutColumns.delete(cb.dataset.col);
      saveWorkoutColumnPrefs();
      applyWorkoutColumnVisibility();
    });
  });
  applyWorkoutColumnVisibility();
}
initWorkoutColumnToggle();

document.querySelector("#workouts-table tbody").addEventListener("click", e => {
  const tr = e.target.closest("tr[data-file]");
  if (!tr) return;
  const w = currentRowsByFile.get(decodeURIComponent(tr.dataset.file));
  if (w) openDetail(w);
});
document.getElementById("table-expand-btn").addEventListener("click", () => {
  tableExpanded = !tableExpanded;
  renderTable(lastTableData);
  if (!tableExpanded) document.getElementById("workouts-table").scrollIntoView({ behavior: "smooth", block: "nearest" });
});

const coachWorkoutsTbody = document.querySelector("#coach-workouts-table tbody");
if (coachWorkoutsTbody) coachWorkoutsTbody.addEventListener("click", e => {
  const tr = e.target.closest("tr[data-file]");
  if (!tr) return;
  const w = coachRowsByFile.get(decodeURIComponent(tr.dataset.file));
  if (w) openDetail(w);
});
const coachWorkoutsFullLink = document.getElementById("coach-workouts-full-link");
if (coachWorkoutsFullLink) coachWorkoutsFullLink.addEventListener("click", e => {
  e.preventDefault();
  if (typeof activateView === "function") activateView("overview");
});

/* ---------- Detail-Modal ---------- */

// Die Einheit öffnet als eigene Seite (Graphit): oben "‹ Zurück" und
// "Vergleichen", die Seite dahinter steht still (kein Mitscrollen), und die
// Zurück-Geste des Handys/Browsers schließt sie wieder.
const modalOverlay = document.getElementById("modal-overlay");
let detailWorkout = null;
let detailHistory = false; // eigener Verlaufseintrag, damit "Zurück" die Seite schließt
document.getElementById("modal-close").addEventListener("click", () => closeDetail());
document.getElementById("wd-back").addEventListener("click", () => closeDetail());
document.getElementById("wd-compare").addEventListener("click", () => {
  if (detailWorkout && typeof openComparePicker === "function") openComparePicker(detailWorkout);
});
modalOverlay.addEventListener("click", e => { if (e.target === modalOverlay) closeDetail(); });
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && modalOverlay.classList.contains("open") && !document.querySelector(".modal-overlay.open:not(#modal-overlay)")) closeDetail();
});
window.addEventListener("popstate", () => {
  if (detailHistory && modalOverlay.classList.contains("open")) { detailHistory = false; closeDetail(true); }
});

function closeDetail(fromHistory = false) {
  if (!modalOverlay.classList.contains("open")) return;
  modalOverlay.classList.remove("open");
  document.documentElement.classList.remove("wd-lock");
  detailWorkout = null;
  if (!fromHistory && detailHistory) { detailHistory = false; history.back(); }
}

function openDetail(w) {
  const body = document.getElementById("modal-body");
  detailWorkout = w;
  workDetailWhole = false;
  body.innerHTML = buildWorkoutDetailHtml(w);
  document.getElementById("wd-bar-title").textContent = w.title || w.name || w.sport || "Training";
  document.getElementById("wd-compare").hidden = !w.file;
  if (!modalOverlay.classList.contains("open") && !detailHistory) {
    try { history.pushState({ wdDetail: true }, ""); detailHistory = true; } catch (e) { /* ohne Verlauf geht es auch */ }
  }
  modalOverlay.classList.add("open");
  document.documentElement.classList.add("wd-lock");
  modalOverlay.scrollTop = 0;
  body.scrollTop = 0;
  renderWorkoutDetailCharts(w, body);
  analyseOnOpen(w);
  const compareBtn = body.querySelector(".wd-compare-btn");
  if (compareBtn) compareBtn.addEventListener("click", () => { if (typeof openComparePicker === "function") openComparePicker(w); });
}

// Baut das Detail-Markup einer Trainingseinheit (Kennzahl-Kacheln + Diagramm-
// Platzhalter) als HTML-String. Wiederverwendbar für das Modal UND für die
// aufklappbaren Einträge in der Kalender-Tagesansicht — deshalb Klassen statt
// fixer IDs für die Chart-Container (renderWorkoutDetailCharts sucht darin
// jeweils gescoped auf das übergebene Root-Element).
// Merkt sich, ob "Weitere Werte" zuletzt aufgeklappt war, damit die nächste
// geöffnete Einheit genauso aussieht (nur für die laufende Sitzung).
let workoutMoreStatsOpen = false;
document.addEventListener("toggle", e => {
  if (e.target && e.target.classList && e.target.classList.contains("wd-more-stats")) workoutMoreStatsOpen = e.target.open;
}, true);

function buildWorkoutDetailHtml(whole) {
  // w: die Einheit, aus der die Kennzahlen kommen - bei Intervallen nur die
  // Belastungsabschnitte (js/analytics/work-segments.js), außer "Ganze
  // Einheit" ist gewählt. whole: immer die komplette Aufzeichnung.
  const w = workDetailView(whole);
  const stream = whole.stream;
  // Indoor/virtuell: Distanz und Geschwindigkeit stammen von der Plattform und
  // sind nicht mit Outdoor vergleichbar - deshalb werden sie als "(virtuell)"
  // gekennzeichnet und die Leistung nach vorne gezogen (siehe unten).
  const indoor = isIndoorRide(w);
  const paceOrSpeed = w.pace_min_per_km ? w.pace_min_per_km + " min/km"
    : w.pace_min_per_100m ? w.pace_min_per_100m + " min/100m"
    : w.speed_kmh != null ? fmtNum(w.speed_kmh, 1) + " km/h" + (indoor ? " (virtuell)" : "") : "–";

  // Zusätzliche Kennzahl-Kacheln nur anzeigen, wenn das Gerät/Zubehör die
  // jeweiligen Werte tatsächlich aufgezeichnet hat (Lauf-Dynamik/Leistung
  // brauchen z.B. eine HRM-Pro-Brustgurt oder einen Running-Dynamics-Pod).
  const extraStats = [];
  const cadUnit = w.sport_raw === "cycling" ? "U/min" : "spm";
  // Beim Schwimmen ist die "Kadenz" dieselbe Zahl wie die Zugfrequenz (unten) - nicht doppelt zeigen.
  if (w.avg_cadence != null && !(w.sport_raw === "swimming" && w.avg_stroke_rate != null)) extraStats.push(["Ø Kadenz" + (w.max_cadence != null ? " / Max" : ""), `${Math.round(w.avg_cadence)}${w.max_cadence != null ? " / " + Math.round(w.max_cadence) : ""} ${cadUnit}`]);
  if (w.avg_power_w != null) extraStats.push(["Ø Leistung" + (w.max_power_w != null ? " / Max" : ""), `${Math.round(w.avg_power_w)}${w.max_power_w != null ? " / " + Math.round(w.max_power_w) : ""} W`]);
  if (w.normalized_power_w != null) extraStats.push(["Normalized Power", `${Math.round(w.normalized_power_w)} W`]);
  if (w.avg_stance_time_ms != null) extraStats.push(["Ø Bodenkontaktzeit", `${fmtNum(w.avg_stance_time_ms, 0)} ms`]);
  if (w.avg_vertical_ratio_pct != null) extraStats.push(["Vertikales Verhältnis", `${fmtNum(w.avg_vertical_ratio_pct, 1)} %`]);
  if (w.avg_vertical_oscillation_mm != null) extraStats.push(["Vertikale Oszillation", `${fmtNum(w.avg_vertical_oscillation_mm, 1)} mm`]);
  if (w.avg_step_length_mm != null) extraStats.push(["Ø Schrittlänge", `${Math.round(w.avg_step_length_mm)} mm`]);
  if (w.total_steps != null) extraStats.push(["Gesamtschritte", `${w.total_steps.toLocaleString("de-DE")}`]);
  if (w.avg_grade_pct != null) extraStats.push(["Ø Steigung", `${fmtNum(w.avg_grade_pct, 1)} %`]);
  // SWOLF/Zugfrequenz: nur bei nativen Becken-Aufzeichnungen mit Bahnen-Daten
  // vorhanden (aktuell bei keiner HealthFit-Datei der Fall, siehe
  // DATA_MODEL.md) - Kachel bleibt bis dahin einfach weg statt "–" zu zeigen.
  if (w.avg_swolf != null) extraStats.push(["SWOLF" + (w.best_swolf != null ? " (Ø / Beste Bahn)" : ""), `${fmtNum(w.avg_swolf, 1)}${w.best_swolf != null ? " / " + w.best_swolf : ""}`]);
  if (w.avg_stroke_rate != null) extraStats.push(["Ø Zugfrequenz", `${fmtNum(w.avg_stroke_rate, 0)} Züge/min`]);
  // Garmin-Trainingseffekt (0-5) und Atemfrequenz - gibt es auch bei
  // Einheiten ohne Strecke (Mobility, Kraft), deshalb hier allgemein.
  if (w.aerobic_te != null || w.anaerobic_te != null) extraStats.push(["Trainingseffekt aerob / anaerob", `${w.aerobic_te != null ? fmtNum(w.aerobic_te, 1) : "–"} / ${w.anaerobic_te != null ? fmtNum(w.anaerobic_te, 1) : "–"}`]);
  if (w.avg_respiration_rate != null) extraStats.push(["Ø Atemfrequenz", `${fmtNum(w.avg_respiration_rate, 0)} Atemzüge/min`]);
  if (w.min_hr != null) extraStats.push(["Min HF", `${w.min_hr}`]);
  // Auf der Uhr nach der Einheit eingetragen (Garmin) und Temperatur am Gerät
  if (w.rpe != null) extraStats.push(["Gefühlte Anstrengung (Uhr)", `${fmtNum(w.rpe, 0)}/10 · ${workoutRpeWord(w.rpe)}`]);
  if (w.feel != null) extraStats.push(["Gefühl (Uhr)", workoutFeelWord(w.feel)]);
  if (w.avg_temp_c != null) extraStats.push(["Temperatur Ø" + (w.max_temp_c != null ? " / Max" : ""), `${Math.round(w.avg_temp_c)}${w.max_temp_c != null ? " / " + Math.round(w.max_temp_c) : ""} °C`]);
  // Schwimmstil (dominant_stroke) bewusst nicht mehr angezeigt - die Erkennung
  // war falsch (unverifizierte FIT-Feldnummern, siehe fit-parser.js) und wird
  // von der KI ohnehin nicht genutzt, siehe CHANGE_REQUESTS.md.

  // Indoor: Intensitätsfaktor (NP ÷ FTP) + Leistungszone. Nur wenn eine FTP im
  // Athletenprofil hinterlegt ist - ohne Bezugswert wäre die Zahl bedeutungslos.
  if (indoor) {
    const ftp = (typeof athleteProfile !== "undefined" && athleteProfile) ? athleteProfile.ftpWatts : null;
    const np = w.normalized_power_w ?? w.avg_power_w;
    if (ftp && np != null) {
      extraStats.push([`Intensität (IF)`, fmtNum(np / ftp, 2)]);
      extraStats.push([`% FTP`, Math.round((np / ftp) * 100) + " %"]);
    }
    const kg = (typeof athleteProfile !== "undefined" && athleteProfile) ? athleteProfile.weightKg : null;
    if (kg && w.avg_power_w != null) extraStats.push(["Ø Leistung pro kg", fmtNum(w.avg_power_w / kg, 2) + " W/kg"]);
  }

  // Einordnung der Werte (js/analytics/metric-insights.js): unter dem
  // passenden Diagramm; was kein Diagramm hat, steht danach gesammelt.
  const insights = typeof workoutMetricInsights === "function" ? workoutMetricInsights(whole, null, null, { whole: !w._work }) : [];
  const shownCharts = new Set();
  const mi = chart => { shownCharts.add(chart); return metricInsightsHtml(insights.filter(x => x.chart === chart)); };


  // Welche Detail-Charts (über HF/Pace hinaus) tatsächlich Sekundendaten
  // haben - nur die werden als Block eingefügt, damit das Modal nicht mit
  // leeren "keine Daten"-Kästen für nicht aufgezeichnete Werte vollläuft.
  const hasAlt = !!(stream && stream.alt && stream.alt.some(v => v != null));
  const hasCad = !!(stream && stream.cad && stream.cad.some(v => v != null));
  const hasPower = !!(stream && stream.power && stream.power.some(v => v != null));
  const hasGct = !!(stream && stream.gct && stream.gct.some(v => v != null));
  const hasVr = !!(stream && stream.vr && stream.vr.some(v => v != null));
  // Einheiten ohne Strecke (Mobility, Kraft, Yoga ...): Distanz, Pace und
  // Höhenmeter wären immer leer - statt "–"-Kacheln einfach weglassen.
  const noRoute = w.distance_km == null && !["running", "cycling", "swimming"].includes(w.sport_raw)
    && !(stream && stream.speed && stream.speed.some(v => v != null));
  const missingRunDynamics = w.sport_raw === "running" && !hasPower && !hasGct && !hasVr;

  // Kennzahl-Kacheln: nur die vier wichtigsten stehen sofort da, der Rest
  // steckt in einem aufklappbaren Bereich ("Weitere Werte") - sonst wirkt die
  // Detailansicht mit 15+ Kacheln wie ein Overload. Wichtig = Dauer, Distanz,
  // Ø HF, Pace; ohne Strecke (Mobility/Kraft) Load + Kalorien statt Distanz/Pace;
  // Indoor-Rad Leistung statt der virtuellen Distanz/Geschwindigkeit.
  const total = l => (w._work && /^(Höhenmeter|Load|Kalorien|Trainingseffekt|Ø Atemfrequenz)/.test(l) ? `${l} (ganze Einheit)` : l);
  const tile = (l, v, style = "") => `<div class="st"><div class="l">${total(l)}</div><div class="v"${style ? ` style="${style}"` : ""}>${v}</div></div>`;
  const tiles = [];
  const add = (key, l, v, style) => tiles.push({ key, html: tile(l, v, style) });
  if (w._work) add("dauer", w._work.mode === "swim" ? "Zeit im Wasser" : "Dauer", `${fmtDurationClock(w._work.dur_s)} min`);
  else add("dauer", `Dauer${w.moving_time_min ? " / in Bewegung" : ""}`, `${w.duration_min != null ? fmtNum(w.duration_min, 0) + " min" : "–"}${w.moving_time_min ? ` / ${fmtNum(w.moving_time_min, 0)} min` : ""}`);
  if (!noRoute) add("distanz", `Distanz${indoor ? " (virtuell)" : ""}`, w.distance_km != null ? fmtNum(w.distance_km, 2) + " km" : "–");
  add("hf", "Ø HF / Max HF", `${w.avg_hr ?? "–"} / ${w.max_hr ?? "–"}`);
  if (!noRoute) add("pace", indoor ? "Geschwindigkeit (virtuell)" : "Pace / Speed", paceOrSpeed);
  if (!indoor && !noRoute) add("hm", `Höhenmeter${w.elevation_gain_m == null && effectiveElevationGainM(w) != null ? " (nachgetragen)" : ""}`, effectiveElevationGainM(w) != null ? Math.round(effectiveElevationGainM(w)) + " m" : "–");
  add("load", "Load", w.training_load != null ? fmtNum(w.training_load, 0) : "–");
  add("kcal", "Kalorien", w.calories != null ? Math.round(w.calories) + " kcal" : "–");
  if (w._work && w._work.mode === "interval" && workPeakHr(w._work)) add("x", "Ø Pulsspitze je Abschnitt", `${workPeakHr(w._work)}`);
  extraStats.forEach(([l, v]) => add(l.startsWith("Ø Leistung") && !l.includes("pro kg") ? "power" : "x", l, v));
  add("datei", "Datei", escapeHtml(w.file), "font-size:11px; font-weight:500; word-break:break-all;");
  const priority = noRoute ? ["dauer", "hf", "load", "kcal"]
    : indoor ? ["dauer", "power", "hf", "load", "distanz", "pace"]
    : ["dauer", "distanz", "hf", "pace"];
  const mainKeys = priority.filter(k => tiles.some(t => t.key === k)).slice(0, 4);
  const mainTiles = mainKeys.map(k => tiles.find(t => t.key === k));
  const moreTiles = tiles.filter(t => !mainTiles.includes(t));
  const statTilesHtml = `<div class="modal-stats modal-stats-main">${mainTiles.map(t => t.html).join("")}</div>`
    + (moreTiles.length ? `<details class="wd-more-stats"${workoutMoreStatsOpen ? " open" : ""}><summary>Weitere Werte <small>${moreTiles.length}</small></summary><div class="modal-stats">${moreTiles.map(t => t.html).join("")}</div></details>` : "");

  return `
    <div class="modal-head">
      <span class="sport-dot" style="background:${sportColor(w.sport)}"></span>
      <h3>${w.sport}</h3>${rideEnvBadgeHtml(w)}
      <button type="button" class="wd-compare-btn" data-file="${encodeURIComponent(w.file)}" title="Diese Einheit mit anderen vergleichen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19.5h16M7 16V9M12 16V5M17 16v-4"/></svg><span>Vergleichen</span></button>
    </div>
    <p class="modal-sub">${w._date ? fmtDateFull(w._date) + " · " + w._date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) + " Uhr" : ""}</p>
    ${buildWorkoutScopeHtml(whole)}
    ${statTilesHtml}
    ${workoutEvidenceHtml(whole)}
    ${typeof buildMetricOverlayHtml === "function" ? buildMetricOverlayHtml(whole) : ""}
    <div class="modal-charts">
      <div>
        <h4>Herzfrequenz-Verlauf</h4>
        <div class="chart-wrap wd-hr-chart"></div>${mi("hr")}
      </div>
      ${noRoute ? "" : `<div>
        <h4>Pace- / Geschwindigkeitsverlauf</h4>
        <div class="chart-wrap wd-pace-chart"></div>${mi("pace")}
      </div>`}
      ${hasAlt ? `<div><h4>Höhenprofil</h4><div class="chart-wrap wd-alt-chart"></div></div>` : ""}
      ${hasCad ? `<div><h4>${w.sport === "Rad" ? "Trittfrequenz" : "Schrittfrequenz"}-Verlauf</h4><div class="chart-wrap wd-cad-chart"></div>${mi("cad")}</div>` : ""}
      ${hasPower ? `<div><h4>Leistungsverlauf</h4><div class="chart-wrap wd-power-chart"></div>${mi("power")}</div>` : ""}
      ${hasGct ? `<div><h4>Bodenkontaktzeit-Verlauf</h4><div class="chart-wrap wd-gct-chart"></div>${mi("gct")}</div>` : ""}
      ${hasVr ? `<div><h4>Vertikales Verhältnis-Verlauf</h4><div class="chart-wrap wd-vr-chart"></div>${mi("vr")}</div>` : ""}
      ${missingRunDynamics ? `<p class="empty-note" style="padding:4px 0 0;">Leistung, Bodenkontaktzeit und vertikales Verhältnis sind in dieser Aufzeichnung nicht enthalten — dafür braucht die Uhr einen kompatiblen Brustgurt (z.B. HRM-Pro Plus) oder einen Running-Dynamics-Pod bzw. eine Laufleistungs-Quelle.</p>` : ""}
      <div><h4>Herzfrequenzprofil</h4><div class="chart-wrap wd-hrprofile-chart"></div>${mi("hrprofile")}</div>
      <div><h4>Belastungsprofil${w._work ? " (ganze Einheit)" : ""}</h4><div class="chart-wrap wd-radar-chart"></div></div>
      ${(() => { const rest = insights.filter(x => !shownCharts.has(x.chart)); return rest.length ? `<div><h4>Weitere Werte eingeordnet</h4>${metricInsightsHtml(rest)}</div>` : ""; })()}
    </div>
    ${buildWorkoutFeelCheckHtml(whole)}
    ${buildWorkoutLapsHtml(whole)}
    ${buildWorkoutLoadStatsHtml(whole)}
    ${buildWorkoutEquipmentHtml(whole)}
    ${buildWorkoutRatingHtml(whole)}
    ${buildWorkoutAnalysisHtml(whole)}`;
}

/* ---------- Nur Belastung / ganze Einheit ---------- */

// Umschalter über den Kacheln. Standard ist immer "Nur Belastung"; die Wahl
// gilt, bis die nächste Einheit geöffnet wird.
let workDetailWhole = false;

function workDetailView(w) {
  return workDetailWhole || typeof workView !== "function" ? w : workView(w);
}

function buildWorkoutScopeHtml(w) {
  const work = typeof workSegments === "function" ? workSegments(w) : null;
  if (!work) return "";
  const swim = work.mode === "swim";
  const btn = (whole, text) => `<button type="button" class="chip${workDetailWhole === whole ? " active" : ""}" data-whole="${whole ? 1 : ""}" aria-pressed="${workDetailWhole === whole}">${text}</button>`;
  const out = swim ? "Pausen am Beckenrand zählen nicht mit."
    : sportGroup(w.sport) === "Schwimmen" ? "Einschwimmen, Ausschwimmen und Pausen zählen nicht mit."
    : sportGroup(w.sport) === "Rad" ? "Einrollen, Ausrollen und lockere Teile zählen nicht mit."
    : "Einlaufen, Auslaufen und Erholung zählen nicht mit.";
  const how = work.source === "stream" ? " Automatisch aus Tempo bzw. Leistung und Puls erkannt." : "";
  return `
    <div class="wd-scope" data-file="${encodeURIComponent(w.file)}">
      <div class="wd-scope-btns" role="group" aria-label="Welcher Teil wird ausgewertet?">${btn(false, swim ? "Ohne Pausen" : "Nur Belastung")}${btn(true, "Ganze Einheit")}</div>
      <p>${workDetailWhole ? "Durchschnitt über alles, mit Pausen und lockeren Teilen." : `<b>${escapeHtml(work.label)}</b> · ${out}${how}`}</p>
    </div>`;
}

document.addEventListener("click", e => {
  const btn = e.target && e.target.closest ? e.target.closest(".wd-scope button") : null;
  if (!btn) return;
  const file = decodeURIComponent(btn.closest(".wd-scope").dataset.file);
  const host = btn.closest("#modal-body, .cal-day-item-body");
  const w = ALL.find(x => x.file === file) || (detailWorkout && detailWorkout.file === file ? detailWorkout : null);
  if (!host || !w) return;
  flushPendingNoteSaves(); // die Ansicht wird neu gebaut - getippte Notiz vorher sichern
  workDetailWhole = !!btn.dataset.whole;
  host.innerHTML = buildWorkoutDetailHtml(w);
  renderWorkoutDetailCharts(w, host);
  const cmp = host.querySelector(".wd-compare-btn");
  if (cmp) cmp.addEventListener("click", () => { if (typeof openComparePicker === "function") openComparePicker(w); });
});

// Einordnung eines Werts: Bereich (Balken mit Farbbereichen + Markierung),
// Vergleich mit früheren Einheiten und aufklappbar Erklärung + Tipp.
function metricInsightsHtml(list) {
  if (!list || !list.length) return "";
  const esc = escapeHtml;
  const bar = sc => {
    if (!sc) return "";
    const span = sc.max - sc.min;
    // Jeder Farbabschnitt verrät beim Zeigen (Maus), Antippen (Handy) oder
    // per Tastatur, ab welchem Wert er gilt (wireMetricScaleTips).
    const segs = sc.bands.map(b => `<i class="mi-seg mi-${b.level}" style="flex:${(b.to - b.from) / span}"${b.text ? ` tabindex="0" role="note" aria-label="${esc(b.text)}" data-tip="${esc(b.text)}"` : ""}></i>`).join("");
    const pos = Math.max(0, Math.min(100, (sc.value - sc.min) / span * 100));
    return `<div class="mi-bar">${segs}<b class="mi-mark" style="left:${pos.toFixed(1)}%" aria-hidden="true"></b><span class="mi-tip" role="status" hidden></span></div>`;
  };
  const arrow = c => (c.dir === "same" ? "=" : c.delta > 0 ? "↑" : "↓");
  return `<div class="mi-list">${list.map(x => `
    <div class="mi">
      <div class="mi-head"><span class="mi-label">${esc(x.label)}</span><span class="mi-val">${esc(x.valueText)}</span>${x.verdict ? `<span class="mi-chip mi-${x.level}">${esc(x.verdict)}</span>` : ""}</div>
      ${bar(x.scale)}
      ${x.rangeText ? `<div class="mi-meta">${esc(x.rangeText)}</div>` : ""}
      ${x.change ? `<div class="mi-meta">${esc(x.change)}</div>` : ""}
      ${x.plan ? `<div class="mi-plan mi-t-${x.plan.level}">${esc(x.plan.text)}</div>` : ""}
      ${x.compare ? `<div class="mi-cmp mi-cmp-${x.compare.dir}"><span class="mi-cmp-dir">${arrow(x.compare)} ${esc(x.compare.text)}</span> · ${esc(x.compare.baseText)}</div>` : ""}
      <details class="mi-more"><summary>Was heißt das?</summary><p>${esc(x.explain)}</p>${x.tip ? `<p><b>Tipp:</b> ${esc(x.tip)}</p>` : ""}</details>
    </div>`).join("")}</div>`;
}

// Blase über dem Farbbalken: zeigt den Bereich des Abschnitts unter der
// Maus bzw. des angetippten/fokussierten Abschnitts. Einmal für die ganze
// Seite (Event-Delegation), weil die Detailansicht immer neu gezeichnet wird.
function showMetricScaleTip(seg) {
  const bar = seg.closest(".mi-bar"), tip = bar && bar.querySelector(".mi-tip");
  if (!tip) return;
  bar.querySelectorAll(".mi-seg.is-tip").forEach(el => el.classList.remove("is-tip"));
  seg.classList.add("is-tip");
  tip.textContent = seg.dataset.tip;
  tip.hidden = false;
  const bw = bar.clientWidth, tw = tip.offsetWidth;
  const center = seg.offsetLeft + seg.offsetWidth / 2;
  tip.style.left = `${Math.max(0, Math.min(bw - tw, center - tw / 2))}px`;
}

function hideMetricScaleTip(bar) {
  const tip = bar && bar.querySelector(".mi-tip");
  if (!tip || tip.hidden) return;
  tip.hidden = true;
  bar.querySelectorAll(".mi-seg.is-tip").forEach(el => el.classList.remove("is-tip"));
}

function wireMetricScaleTips(doc) {
  if (!doc || !doc.addEventListener) return;
  const segOf = e => (e.target && e.target.closest ? e.target.closest(".mi-seg[data-tip]") : null);
  doc.addEventListener("pointerover", e => {
    if (e.pointerType === "touch") return; // Handy: per Antippen (click)
    const seg = segOf(e);
    if (seg) showMetricScaleTip(seg);
  });
  doc.addEventListener("pointerout", e => {
    if (e.pointerType === "touch") return;
    const bar = e.target && e.target.closest ? e.target.closest(".mi-bar") : null;
    if (bar && !(e.relatedTarget && bar.contains(e.relatedTarget))) hideMetricScaleTip(bar);
  });
  doc.addEventListener("click", e => {
    const seg = segOf(e);
    doc.querySelectorAll(".mi-bar").forEach(bar => { if (!seg || !bar.contains(seg)) hideMetricScaleTip(bar); });
    if (seg) showMetricScaleTip(seg);
  });
  doc.addEventListener("focusin", e => { const seg = segOf(e); if (seg) showMetricScaleTip(seg); });
  doc.addEventListener("focusout", e => {
    const bar = e.target && e.target.closest ? e.target.closest(".mi-bar") : null;
    if (bar && !(e.relatedTarget && bar.contains(e.relatedTarget))) hideMetricScaleTip(bar);
  });
}
if (typeof document !== "undefined") wireMetricScaleTips(document);

// Eigene Bewertung (1-5 Sterne, Klick toggelt an/aus) + Notiz zu dieser
// Einheit (js/data/workout-notes.js) - bewusst VOR dem KI-Auswertungs-Block
// platziert, damit die eigene Einschätzung zuerst kommt. Sterne speichern
// sofort bei Klick, die Notiz automatisch (wireWorkoutRatingBlock): kurz
// nach dem Tippen, beim Verlassen des Felds und wenn die App in den
// Hintergrund geht - ohne Speichern-Knopf.
function buildWorkoutRatingHtml(w) {
  const entry = getWorkoutNote(w.file) || {};
  const stars = [1, 2, 3, 4, 5].map(n =>
    `<button type="button" class="wd-rating-star${entry.rating >= n ? " filled" : ""}" data-n="${n}" title="${n} von 5 Sternen">★</button>`
  ).join("");
  // Höhenmeter-Nachtrag nur anbieten, wenn die Aufzeichnung selbst KEINE
  // Höhenmeter hat (sonst wäre das verwirrend - der echte Wert hat immer
  // Vorrang, siehe effectiveElevationGainM(), js/data/workout-notes.js).
  // Bei Swimming ergeben Höhenmeter (egal ob aufgezeichnet oder nachgetragen)
  // keinen Sinn - komplette Zeile daher nur für Nicht-Schwimmen-Sportarten.
  // Ebenso nicht bei Einheiten ohne Strecke (Mobility, Kraft ...).
  const elevationRowHtml = (w.elevation_gain_m == null && w.sport_raw !== "swimming" && w.distance_km != null) ? `
      <div class="wd-rating-elevation-row">
        <label for="wd-rating-elevation-${encodeURIComponent(w.file)}">Höhenmeter nachtragen (fehlt in der Aufzeichnung)</label>
        <div class="wd-rating-elevation-inputs">
          <input type="number" id="wd-rating-elevation-${encodeURIComponent(w.file)}" class="coach-input wd-rating-elevation" min="0" step="1" value="${entry.elevationOverrideM != null ? entry.elevationOverrideM : ""}" placeholder="m">
          <button type="button" class="chip wd-rating-gpx-btn">GPX hochladen</button>
          <input type="file" accept=".gpx" class="wd-rating-gpx-input" hidden>
        </div>
      </div>` : "";
  return `
    <div class="wd-rating" data-file="${encodeURIComponent(w.file)}">
      <h4>Deine Bewertung</h4>
      <div class="wd-rating-stars">${stars}</div>
      <textarea class="coach-input wd-rating-note" placeholder="Notiz zu dieser Einheit (z.B. wie es sich angefühlt hat, Wetter, Besonderheiten) …" maxlength="500">${escapeHtml(entry.note || "")}</textarea>
      <div class="wd-analysis-actions">
        <span class="goal-rec-date wd-rating-saved" aria-live="polite">${workoutNoteSavedText(entry)}</span>
      </div>
      ${workoutConditionsHtml(entry)}
      ${elevationRowHtml}
    </div>`;
}

function workoutNoteSavedText(entry) {
  return entry && entry.updatedAt
    ? `Wird automatisch gespeichert · zuletzt geändert: ${fmtDateFull(new Date(entry.updatedAt))}`
    : "Wird automatisch gespeichert";
}

// Notizen speichern sich selbst. Noch nicht gespeicherte Eingaben (das Feld
// wartet NOTE_AUTOSAVE_MS nach dem letzten Tastendruck) werden sofort
// gesichert, wenn die App in den Hintergrund geht oder die Seite schließt -
// storeSet legt sie dabei auch im Gerät ab (Ausgang, js/data/api-client.js),
// sie gehen also selbst ohne Netz nicht verloren.
const NOTE_AUTOSAVE_MS = 800;
const pendingNoteSaves = new Set();
function flushPendingNoteSaves() { [...pendingNoteSaves].forEach(save => save()); }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPendingNoteSaves(); });
window.addEventListener("pagehide", flushPendingNoteSaves);

// Verkabelt Sterne + Notiz EINER Bewertungs-Instanz - gescoped auf
// rootEl, gleiches Muster wie renderWorkoutDetailCharts (mehrere gleichzeitig
// offene Instanzen derselben Einheit möglich: Modal + Kalender-Tageszeile).
function wireWorkoutRatingBlock(rootEl, file) {
  const block = rootEl.querySelector(`.wd-rating[data-file="${encodeURIComponent(file)}"]`);
  if (!block) return;
  const starBtns = block.querySelectorAll(".wd-rating-star");
  starBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      const n = Number(btn.dataset.n);
      const current = getWorkoutNote(file);
      // Erneutes Klicken auf den bereits gesetzten Wert entfernt die
      // Bewertung wieder (Toggle) - sonst liesse sich z.B. eine
      // 1-Sterne-Bewertung nicht mehr löschen.
      setWorkoutRating(file, current && current.rating === n ? null : n);
      const updated = getWorkoutNote(file);
      starBtns.forEach((s, i) => s.classList.toggle("filled", (updated && updated.rating || 0) >= (i + 1)));
    });
  });
  const textarea = block.querySelector(".wd-rating-note");
  const savedEl = block.querySelector(".wd-rating-saved");
  const factors = [...block.querySelectorAll("[data-factor]")];
  factors.forEach(input => input.addEventListener("change", () => {
    if (!input.reportValidity()) return;
    const values = { ...getWorkoutNote(file)?.conditions };
    for (const field of factors) {
      if (field.validity.valid) values[field.dataset.factor] = field.type === "number" ? field.valueAsNumber : field.value;
    }
    setWorkoutConditions(file, values);
    if (savedEl) savedEl.textContent = "Gespeichert ✓";
  }));
  if (textarea) {
    let timer = null;
    const save = () => {
      clearTimeout(timer);
      pendingNoteSaves.delete(save);
      const current = getWorkoutNote(file);
      const before = (current && current.note) || "";
      const now = textarea.value.trim().slice(0, 500);
      if (now === before) {  // nichts geändert (z. B. nur Leerzeichen) - nichts schreiben
        if (savedEl) savedEl.textContent = workoutNoteSavedText(current);
        return;
      }
      setWorkoutNoteText(file, textarea.value);
      if (savedEl) savedEl.textContent = "Gespeichert ✓";
    };
    textarea.addEventListener("input", () => {
      clearTimeout(timer);
      pendingNoteSaves.add(save);
      if (savedEl) savedEl.textContent = "Wird gespeichert …";
      timer = setTimeout(save, NOTE_AUTOSAVE_MS);
    });
    textarea.addEventListener("blur", () => { if (pendingNoteSaves.has(save)) save(); });
  }

  const elevationInput = block.querySelector(".wd-rating-elevation");
  if (elevationInput) elevationInput.addEventListener("change", () => setWorkoutElevationOverride(file, elevationInput.value));
  const gpxBtn = block.querySelector(".wd-rating-gpx-btn");
  const gpxInput = block.querySelector(".wd-rating-gpx-input");
  if (gpxBtn && gpxInput) {
    gpxBtn.addEventListener("click", () => gpxInput.click());
    gpxInput.addEventListener("change", async () => {
      const gpxFile = gpxInput.files && gpxInput.files[0];
      if (!gpxFile) return;
      const text = await gpxFile.text();
      const profile = parseGpxElevation(text);
      if (!profile) {
        const hint = block.querySelector(".wd-rating-elevation-row");
        if (hint && !hint.querySelector(".goal-error")) hint.insertAdjacentHTML("beforeend", `<p class="goal-error">Konnte aus dieser GPX-Datei kein Höhenprofil lesen (keine Höhendaten in den Trackpunkten gefunden).</p>`);
        return;
      }
      setWorkoutElevationOverride(file, profile.ascentM);
      if (elevationInput) elevationInput.value = profile.ascentM;
    });
  }
}

// "Trainingsbelastung"-Kachel (TRIMP, TRIMP/Min., eigener Stress-Score,
// Ø-Herzfrequenzreserve) - braucht Max-/Ruhe-Herzfrequenz im Athletenprofil,
// siehe computeTrainingLoadStats() in js/analytics/workout-profile.js. Ohne
// diese zwei Profilwerte (oder ohne Pulsdaten in dieser Einheit) bleibt der
// Block komplett weg statt erfundene Zahlen zu zeigen.
// Gefühlte Anstrengung (Borg CR10, wie auf der Garmin-Uhr) in Worten.
function workoutRpeWord(v) {
  return v <= 2 ? "sehr leicht" : v <= 4 ? "leicht" : v <= 6 ? "mittel" : v <= 8 ? "hart" : "maximal";
}
// Garmin "Wie hast du dich gefühlt?" (0-100, 5 Smileys).
function workoutFeelWord(v) {
  return v >= 87 ? "sehr gut" : v >= 62 ? "gut" : v >= 37 ? "normal" : v >= 12 ? "schlecht" : "sehr schlecht";
}

// Gefühl gegen Puls: passt die eingetragene Anstrengung zum gemessenen Puls?
// Fühlt sich ein lockerer Puls hart an, ist das oft ein frühes Müdigkeitszeichen.
function buildWorkoutFeelCheckHtml(w) {
  if (w.rpe == null || typeof ctxHrBands !== "function") return "";
  const b = ctxHrBands(w, athleteProfile);
  if (!b || !b.total) return "";
  const easy = b.easy / b.total;
  const pulse = easy >= 0.8 ? "locker" : (b.hard / b.total) >= 0.3 ? "hart" : "mittel";
  const felt = w.rpe <= 4 ? "locker" : w.rpe <= 6 ? "mittel" : "hart";
  let text, cls;
  if (pulse === "locker" && felt === "hart") {
    text = "Dein Puls war locker, die Einheit hat sich aber hart angefühlt. Das kann ein Zeichen für Müdigkeit, wenig Schlaf, Hitze oder einen beginnenden Infekt sein. Passiert das öfter, plane ein paar leichtere Tage.";
    cls = "warn";
  } else if (pulse === "hart" && felt === "locker") {
    text = "Dein Puls war hoch, es hat sich aber leicht angefühlt. Das ist meist ein gutes Zeichen (frisch und fit) – oder der Puls wurde am Handgelenk falsch gemessen.";
    cls = "good";
  } else if (pulse === felt) {
    text = `Gefühl und Puls passen zusammen (beides eher ${pulse}).`;
    cls = "good";
  } else {
    text = `Gefühl (eher ${felt}) und Puls (eher ${pulse}) liegen nah beieinander – nichts Auffälliges.`;
    cls = "good";
  }
  return `
    <div class="wd-feelcheck wd-feelcheck-${cls}">
      <h4>Gefühl und Puls</h4>
      <p><b>Eingetragen: ${fmtNum(w.rpe, 0)}/10 (${workoutRpeWord(w.rpe)})</b> · Puls: ${Math.round(easy * 100)} % der Zeit locker (Zone 1–2), ${Math.round(b.hard / b.total * 100)} % hart (Zone 4–5)</p>
      <p>${text}</p>
    </div>`;
}

// Runden/Intervalle aus der Uhr (laps im Parser-Ergebnis) als kleine Tabelle.
const WORKOUT_LAP_LABELS = { warmup: "Einlaufen", cooldown: "Auslaufen", rest: "Pause", recovery: "Erholung", interval: "Intervall", active: "", other: "" };
function buildWorkoutLapsHtml(w) {
  const laps = Array.isArray(w.laps) ? w.laps : [];
  if (laps.length < 2) return "";
  const sport = sportGroup(w.sport);
  const pace = speed => {
    if (!speed) return "–";
    if (sport === "Laufen") return `${secondsToPace(1000 / speed)} /km`;
    if (sport === "Schwimmen") return `${secondsToPace(100 / speed)} /100m`;
    return `${fmtNum(speed * 3.6, 1)} km/h`;
  };
  const hasPower = laps.some(l => l.power), hasHr = laps.some(l => l.hr), hasDist = laps.some(l => l.dist_m);
  const dist = m => (!m ? "–" : m >= 1000 ? `${fmtNum(m / 1000, 2)} km` : `${Math.round(m)} m`);
  // Ausgewertete Runden hervorheben, alles andere grau
  const work = typeof workSegments === "function" ? workSegments(w) : null;
  const counted = l => work.segments.some(s => l.start_s >= s.start_s - 1 && l.start_s < s.end_s - 1);
  const isRest = l => (work && work.source === "laps" && l.start_s != null ? !counted(l) : WORK_REST_LABELS.includes(l.intensity));
  const rows = laps.map(l => `<tr class="${isRest(l) ? "wd-lap-rest" : ""}">
      <td>${l.n}${WORKOUT_LAP_LABELS[l.intensity] ? ` <small>${WORKOUT_LAP_LABELS[l.intensity]}</small>` : ""}</td>
      <td>${fmtDurationClock(l.dur_s || 0)}</td>
      ${hasDist ? `<td>${dist(l.dist_m)}</td><td>${pace(l.speed)}</td>` : ""}
      ${hasHr ? `<td>${l.hr ? Math.round(l.hr) : "–"}${l.max_hr ? ` <small>/ ${Math.round(l.max_hr)}</small>` : ""}</td>` : ""}
      ${hasPower ? `<td>${l.power ? Math.round(l.power) + " W" : "–"}</td>` : ""}
    </tr>`).join("");
  return `
    <div class="wd-laps">
      <h4>Runden</h4>
      <div class="wd-laps-scroll"><table class="wd-laps-table">
        <thead><tr><th>Runde</th><th>Zeit</th>${hasDist ? "<th>Strecke</th><th>Tempo</th>" : ""}${hasHr ? "<th>Puls Ø / Max</th>" : ""}${hasPower ? "<th>Leistung</th>" : ""}</tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </div>`;
}

function buildWorkoutLoadStatsHtml(w) {
  // Jeder Wert als Karte mit Farbskala, Vergleich und Erklärung
  // (workoutLoadInsights, js/analytics/metric-insights.js).
  const list = typeof workoutLoadInsights === "function" ? workoutLoadInsights(w) : [];
  if (!list.length) return "";
  return `
    <div class="wd-loadstats">
      <h4>Trainingsbelastung</h4>
      <p class="mi-intro">Wie stark hat dich diese Einheit belastet? Tippe auf eine Farbe für ihren Bereich und auf „Was heißt das?“ für die Erklärung.</p>
      ${metricInsightsHtml(list)}
    </div>`;
}

// Auswertungs-Block (Button + Ergebnis/Fehler/Lade-Zustand) für die KI-
// Auswertung einer einzelnen Einheit im Vergleich zu ähnlichen früheren
// Einheiten. Eigene Funktion, damit sich nach dem Generieren NUR dieser Block
// neu zeichnen lässt (renderWorkoutAnalysisBlock), ohne die Diagramme
// drumherum neu aufzubauen.
function buildWorkoutAnalysisHtml(w) {
  const state = workoutAnalysisCache[w.file] || {};
  const suspect = state.analysis && !state.local && CoachEvidence.conflicts(w, state.analysis);
  const analysis = suspect ? CoachEvidence.localSummary(w) : state.analysis;
  const btnLabel = state.pending ? "Auswertung läuft im Hintergrund …" : state.loading ? "Werte aus …" : (state.analysis ? "Neu auswerten" : "KI-Auswertung starten");
  return `
    <div class="wd-analysis" data-file="${encodeURIComponent(w.file)}">
      <div class="wd-analysis-head">
        <h4>KI-Auswertung <span class="wd-analysis-hint">vergleicht mit ähnlichen früheren Einheiten (gleiche Sportart, Distanz/Dauer ±20%) und kennt, was du seitdem trainiert hast</span></h4>
        <div class="wd-analysis-actions">
          <button type="button" class="chip wd-analysis-btn" ${state.loading || state.pending ? "disabled" : ""}>${btnLabel}</button>
          ${state.analysisAt ? `<span class="goal-rec-date">Stand: ${fmtDateFull(new Date(state.analysisAt))}</span>` : ""}
        </div>
      </div>
      ${state.error ? `<p class="goal-error">${escapeHtml(state.error)}</p>` : ""}
      ${state.analysis && !state.loading && !suspect && !(state.ctx >= workoutAnalysisCtxNeeded(w)) ? `<p class="wd-analysis-old">Diese ältere Auswertung berücksichtigt die neuen persönlichen Vergleichsbereiche noch nicht. Mit „Neu auswerten“ erhältst du die aktuelle Einordnung.</p>` : ""}
      ${state.analysis ? `<div class="goal-recommendation">${formatRecommendation(analysis)}</div>` : ""}
      ${typeof buildWorkoutLessonsHtml === "function" ? buildWorkoutLessonsHtml(w) : ""}
    </div>`;
}

// Aktualisiert NUR den Auswertungs-Block einer Einheit (kann mehrfach
// gleichzeitig existieren: Modal + aufgeklappte Kalender-Tageszeile) - baut
// dessen HTML neu und verkabelt den Button erneut (geht bei outerHTML-Ersatz
// verloren).
function renderWorkoutAnalysisBlock(file) {
  const w = ALL.find(x => x.file === file);
  if (!w) return;
  document.querySelectorAll(`.wd-analysis[data-file="${encodeURIComponent(file)}"]`).forEach(el => {
    el.outerHTML = buildWorkoutAnalysisHtml(w);
  });
  document.querySelectorAll(`.wd-analysis[data-file="${encodeURIComponent(file)}"] .wd-analysis-btn`).forEach(btn => {
    btn.addEventListener("click", () => generateWorkoutAnalysis(file));
  });
}

// Zeichnet die Diagramme in die von buildWorkoutDetailHtml() erzeugten
// Platzhalter — gescoped auf rootEl, damit dieselbe Einheit gleichzeitig
// in mehreren Containern (Modal + mehrere aufgeklappte Tageszeilen) ohne
// ID-Kollisionen dargestellt werden kann.
function renderWorkoutDetailCharts(w, rootEl) {
  const stream = w.stream;
  const cadUnit = w.sport_raw === "cycling" ? "U/min" : "spm";
  const hasAlt = !!(stream && stream.alt && stream.alt.some(v => v != null));
  const hasCad = !!(stream && stream.cad && stream.cad.some(v => v != null));
  const hasPower = !!(stream && stream.power && stream.power.some(v => v != null));
  const hasGct = !!(stream && stream.gct && stream.gct.some(v => v != null));
  const hasVr = !!(stream && stream.vr && stream.vr.some(v => v != null));

  const fmtMin = t => { const m = Math.floor(t / 60), s = Math.round(t % 60); return `${m}:${String(s).padStart(2, "0")}`; };

  // Belastungsabschnitte in den Verläufen farbig hinterlegen
  const work = typeof workSegments === "function" ? workSegments(w) : null;
  const shade = pts => (work ? work.segments : []).map(seg => {
    const idx = pts.map((p, i) => (p.t >= seg.start_s - 1 && p.t <= seg.end_s + 1 ? i : -1)).filter(i => i >= 0);
    return idx.length ? [idx[0], idx[idx.length - 1]] : null;
  }).filter(Boolean);

  const hrHost = rootEl.querySelector(".wd-hr-chart");
  const hrPts = stream ? stream.t.map((t, i) => ({ t, y: stream.hr[i] })).filter(p => p.y != null) : [];
  const hrCoverage = stream ? hrPts.length / stream.t.length : 0;
  if (stream && hrPts.length >= 5 && hrCoverage >= 0.15) {
    drawMiniLine(hrHost, hrPts.map(p => ({ y: p.y, xLabel: fmtMin(p.t), tooltip: `<b>${fmtMin(p.t)}</b><br>${p.y} bpm` })),
      { color: "var(--c-hr-max)", width: 600, height: 150, maxLabels: 6, shade: shade(hrPts), fmtAxis: v => Math.round(v) });
  } else if (stream && hrPts.length) {
    hrHost.innerHTML = `<p class='empty-note' style='padding:12px 0;'>Herzfrequenz war in dieser Aufzeichnung nur lückenhaft verfügbar (${hrPts.length} Messpunkte) — Ø ${w.avg_hr ?? "–"} bpm laut Gerät.</p>`;
  } else {
    hrHost.innerHTML = "<p class='empty-note' style='padding:12px 0;'>Keine Sekundendaten für diese Einheit vorhanden.</p>";
  }

  const paceHost = rootEl.querySelector(".wd-pace-chart");
  // Becken-Schwimmen: die Sekunden-Stream-Daten (record-Nachrichten) sind
  // beim Schwimmen kein echtes GPS-/Beschleunigungssignal, sondern werden
  // vom Gerät zwischen den Bahnen-Wandanschlägen nur LINEAR INTERPOLIERT
  // (echte Distanz ist erst am Bahnende bekannt) - genau das ergab die
  // "immer linear" wirkende Kurve, die real nichts über Schwankungen
  // innerhalb der Einheit aussagt (siehe CHANGE_REQUESTS.md). Die
  // Bahnen-Nachrichten (mesg 101, w.lengths) liefern dagegen eine echte
  // Ø-Geschwindigkeit JE BAHN - das ist die feinste ehrliche Auflösung, die
  // bei Becken-Schwimmen überhaupt zur Verfügung steht.
  const swimLengths = (w.sport_raw === "swimming" && Array.isArray(w.lengths))
    ? w.lengths.filter(l => l.speed_mps != null && l.speed_mps > 0)
    : null;
  if (!paceHost) {
    // Einheit ohne Strecke - kein Pace-Diagramm (siehe noRoute oben)
  } else if (swimLengths && swimLengths.length >= 2) {
    let cum = 0;
    const pts = swimLengths.map(l => {
      cum += l.duration_s || 0;
      return { t: cum, y: 100 / l.speed_mps, n: l.length_no };
    });
    drawMiniLine(paceHost, pts.map(p => ({
      y: p.y, xLabel: `Bahn ${p.n}`,
      tooltip: `<b>Bahn ${p.n}</b><br>${secondsToPace(p.y)} /100m`
    })), { color: "var(--c-rad)", width: 600, height: 150, maxLabels: 6, invert: true, fmtAxis: v => secondsToPace(v) });
  } else if (stream && stream.speed && stream.speed.some(v => v != null)) {
    const invert = w.sport_raw === "running" || w.sport_raw === "swimming";
    const unit = w.sport_raw === "running" ? "min/km" : w.sport_raw === "swimming" ? "min/100m" : "km/h";
    // Bekannter Datenfehler (siehe CHANGE_REQUESTS.md): bei den bisher
    // geprüften Dateien enthält record.speed/enhanced_speed für JEDE Sekunde
    // exakt denselben Wert (= Ø-Pace der ganzen Einheit) statt echter
    // Schwankung - Ursache vermutlich im Python-Build (parse_fit.py:
    // get_record_stream) oder im Garmin-Connect-Export selbst, an echten
    // Rohdaten noch nicht verifiziert. Eine perfekt flache "Sekunden"-Kurve
    // sähe hier nach echten Messwerten aus, ist aber nur der Durchschnitt -
    // deshalb lieber ehrlich sagen, dass keine echte Kurve vorliegt, statt
    // eine vorzutäuschen (AI_RULES: keine erfundenen Daten).
    const rawSpeeds = stream.speed.filter(v => v != null && v > 0);
    const distinctSpeeds = new Set(rawSpeeds.map(v => Math.round(v * 1000)));
    const looksFlat = rawSpeeds.length >= 5 && distinctSpeeds.size <= 1;
    const pts = looksFlat ? [] : stream.t.map((t, i) => {
      const sp = stream.speed[i];
      if (sp == null || sp <= 0) return null;
      let val;
      if (w.sport_raw === "running") val = 1000 / sp;
      else if (w.sport_raw === "swimming") val = 100 / sp;
      else val = sp * 3.6;
      return { t, y: val };
    }).filter(Boolean);
    if (looksFlat) {
      const avgLabel = w.pace_min_per_km ? `${w.pace_min_per_km} min/km` : w.pace_min_per_100m ? `${w.pace_min_per_100m} min/100m` : w.speed_kmh != null ? `${fmtNum(w.speed_kmh, 1)} km/h` : "–";
      paceHost.innerHTML = `<p class='empty-note' style='padding:12px 0;'>Diese Datei enthält keine echte Sekunden-Pace, nur einen konstanten Durchschnittswert (${avgLabel}) - eine Kurve würde hier eine Genauigkeit vortäuschen, die nicht vorhanden ist.</p>`;
    } else if (pts.length) {
      drawMiniLine(paceHost, pts.map(p => ({
        y: p.y, xLabel: fmtMin(p.t),
        tooltip: `<b>${fmtMin(p.t)}</b><br>${invert ? secondsToPace(p.y) : fmtNum(p.y, 1)} ${unit}`
      })), { color: "var(--c-rad)", width: 600, height: 150, maxLabels: 6, shade: shade(pts), invert, fmtAxis: v => invert ? secondsToPace(v) : fmtNum(v, 1) });
    } else {
      paceHost.innerHTML = "<p class='empty-note' style='padding:12px 0;'>Keine Pace-/Speed-Daten für diese Einheit vorhanden.</p>";
    }
  } else {
    paceHost.innerHTML = "<p class='empty-note' style='padding:12px 0;'>Keine Sekundendaten für diese Einheit vorhanden.</p>";
  }

  // Höhenprofil (Meter über NN im Zeitverlauf)
  if (hasAlt) {
    const pts = stream.t.map((t, i) => ({ t, y: stream.alt[i] })).filter(p => p.y != null);
    drawMiniLine(rootEl.querySelector(".wd-alt-chart"), pts.map(p => ({
      y: p.y, xLabel: fmtMin(p.t), tooltip: `<b>${fmtMin(p.t)}</b><br>${fmtNum(p.y, 0)} m`
    })), { color: "var(--c-sonstiges)", width: 600, height: 150, maxLabels: 6, shade: shade(pts), fmtAxis: v => Math.round(v) + " m" });
  }

  // Schrittfrequenz- bzw. Trittfrequenz-Verlauf
  if (hasCad) {
    const pts = stream.t.map((t, i) => ({ t, y: stream.cad[i] })).filter(p => p.y != null);
    drawMiniLine(rootEl.querySelector(".wd-cad-chart"), pts.map(p => ({
      y: p.y, xLabel: fmtMin(p.t), tooltip: `<b>${fmtMin(p.t)}</b><br>${Math.round(p.y)} ${cadUnit}`
    })), { color: "var(--c-schwimmen)", width: 600, height: 150, maxLabels: 6, shade: shade(pts), fmtAxis: v => Math.round(v) });
  }

  // Leistungsverlauf (Watt)
  if (hasPower) {
    const pts = stream.t.map((t, i) => ({ t, y: stream.power[i] })).filter(p => p.y != null);
    drawMiniLine(rootEl.querySelector(".wd-power-chart"), pts.map(p => ({
      y: p.y, xLabel: fmtMin(p.t), tooltip: `<b>${fmtMin(p.t)}</b><br>${Math.round(p.y)} W`
    })), { color: "var(--c-warn)", width: 600, height: 150, maxLabels: 6, shade: shade(pts), fmtAxis: v => Math.round(v) + " W" });
  }

  // Bodenkontaktzeit-Verlauf (ms)
  if (hasGct) {
    const pts = stream.t.map((t, i) => ({ t, y: stream.gct[i] })).filter(p => p.y != null);
    drawMiniLine(rootEl.querySelector(".wd-gct-chart"), pts.map(p => ({
      y: p.y, xLabel: fmtMin(p.t), tooltip: `<b>${fmtMin(p.t)}</b><br>${Math.round(p.y)} ms`
    })), { color: "var(--c-laufen)", width: 600, height: 150, maxLabels: 6, shade: shade(pts), fmtAxis: v => Math.round(v) + " ms" });
  }

  // Vertikales-Verhältnis-Verlauf (%)
  if (hasVr) {
    const pts = stream.t.map((t, i) => ({ t, y: stream.vr[i] })).filter(p => p.y != null);
    drawMiniLine(rootEl.querySelector(".wd-vr-chart"), pts.map(p => ({
      y: p.y, xLabel: fmtMin(p.t), tooltip: `<b>${fmtMin(p.t)}</b><br>${fmtNum(p.y, 1)} %`
    })), { color: "var(--c-tsb-neg)", width: 600, height: 150, maxLabels: 6, shade: shade(pts), fmtAxis: v => fmtNum(v, 1) + "%" });
  }

  if (typeof renderMetricOverlay === "function") renderMetricOverlay(w, rootEl);

  const hrProfileHost = rootEl.querySelector(".wd-hrprofile-chart");
  if (hrProfileHost) renderWorkoutHrProfile(w, hrProfileHost);
  const radarHost = rootEl.querySelector(".wd-radar-chart");
  if (radarHost) renderWorkoutLoadRadar(w, radarHost);

  const analysisBtn = rootEl.querySelector(".wd-analysis-btn");
  if (analysisBtn) analysisBtn.addEventListener("click", () => generateWorkoutAnalysis(w.file));
  wireWorkoutEquipmentBlock(rootEl, w.file);
  wireWorkoutRatingBlock(rootEl, w.file);
}

// Herzfrequenzprofil dieser einen Einheit (Fläche, bpm-Farbverlauf) im
// Vergleich zur sonstigen Verteilung derselben Sportart (gestrichelte
// Vergleichskurve) - Berechnung in computeWorkoutHrProfile()
// (js/analytics/workout-profile.js). Eindeutige Gradient-ID pro Aufruf
// nötig, da dieselbe Einheit gleichzeitig in mehreren Containern (Modal +
// mehrere aufgeklappte Kalendertage) dargestellt werden kann.
let wdHrProfileGradientCounter = 0;

function renderWorkoutHrProfile(w, host) {
  // Bei Intervallen nur der Puls in der Belastung; reichen die Messpunkte
  // dafür nicht (sehr kurze Intervalle), die ganze Einheit.
  const view = workDetailView(w);
  const own = view._work ? computeWorkoutHrProfile(view, ALL.map(o => workView(o))) : null;
  const profile = own || computeWorkoutHrProfile(w, ALL);
  if (!profile) { host.innerHTML = "<p class='empty-note' style='padding:12px 0;'>Zu wenig Puls-Streckendaten für ein Herzfrequenzprofil dieser Einheit.</p>"; return; }

  const { minHr, maxHr, binCount, ownDensity, compareDensity, variability, zoneLows } = profile;
  const W = 600, padL = 44, padR = 16, padT = 30, padB = 34, peakH = 108;
  const innerW = W - padL - padR;
  const H = padT + peakH + padB;
  const baseline = padT + peakH;
  const span = maxHr - minHr;
  const x = i => padL + (binCount <= 1 ? innerW / 2 : i / (binCount - 1) * innerW);
  const xForHr = hr => padL + ((hr - minHr) / span) * innerW;

  const gradId = `wd-hrprofile-gradient-${++wdHrProfileGradientCounter}`;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, class: "chart-enter" });
  const defs = svgEl("defs", {});
  const grad = svgEl("linearGradient", { id: gradId, gradientUnits: "userSpaceOnUse", x1: padL, x2: W - padR, y1: 0, y2: 0 });
  defs.appendChild(grad);
  svg.appendChild(defs);
  drawHrZoneGuides(svg, grad, { minHr, maxHr, lows: zoneLows, xForHr, lineTop: padT - 14, lineBottom: baseline, numY: baseline + 16, labelY: padT - 18 });

  if (compareDensity) {
    let d = `M ${x(0)} ${baseline} `;
    compareDensity.forEach((v, i) => { d += `L ${x(i)} ${baseline - v * peakH} `; });
    d += `L ${x(binCount - 1)} ${baseline} Z`;
    svg.appendChild(svgEl("path", { d, fill: "none", stroke: "var(--text-muted)", "stroke-width": 1.5, "stroke-dasharray": "4 4", opacity: "0.85" }));
  }

  let d2 = `M ${x(0)} ${baseline} `;
  ownDensity.forEach((v, i) => { d2 += `L ${x(i)} ${baseline - v * peakH} `; });
  d2 += `L ${x(binCount - 1)} ${baseline} Z`;
  const ownArea = svgEl("path", { d: d2, fill: `url(#${gradId})`, opacity: "0.85", stroke: "var(--text-primary)", "stroke-width": "1.2", "stroke-opacity": "0.4", class: "chart-area" });
  svg.appendChild(ownArea);

  host.innerHTML = ""; host.appendChild(svg);

  const legend = document.createElement("div");
  legend.className = "legend";
  legend.innerHTML = `<span class="item"><b>${variability}</b></span>` +
    (view._work ? `<span class="item">${!own ? "ganze Einheit" : view._work.mode === "swim" ? "ohne Pausen" : "nur Belastung"}</span>` : "") +
    (compareDensity ? `<span class="item"><span class="swatch line" style="background:var(--text-muted)"></span>Ø ${comparisonGroupLabel(w)} sonst</span>` : "");
  host.appendChild(legend);
}

// Belastungsprofil (Radar, 6 Achsen) dieser Einheit im Vergleich zum
// Sportart-Durchschnitt - Berechnung in computeLoadRadar()
// (js/analytics/workout-profile.js). Werte je Achse sind bereits 0..1
// normiert (Min-Max über Vergleichsgruppe + diese Einheit).
function fmtRadarValue(axis, useAvg) {
  const v = useAvg ? axis.avgRaw : axis.ownRaw;
  switch (axis.label) {
    case "Ø-Schnitt": return fmtNum(v, 1) + " km/h";
    case "kcal/Min.": return fmtNum(v, 1) + " kcal/min";
    case "HF Ø": return Math.round(v) + " bpm";
    case "Strecke": return fmtNum(v, 2) + " km";
    case "Ø Watt": case "NP": return Math.round(v) + " W"; // Indoor-Achsen (RADAR_AXES_INDOOR_RIDE)
    case "Dauer": return fmtNum(v, 0) + " min";
    case "Negativer Split": return (v >= 0 ? "+" : "") + fmtNum(v, 1) + " %";
    default: return fmtNum(v, 1);
  }
}

function renderWorkoutLoadRadar(w, host) {
  const axes = computeLoadRadar(w, ALL);
  if (!axes) { host.innerHTML = "<p class='empty-note' style='padding:12px 0;'>Noch nicht genug vergleichbare Einheiten dieser Sportart für ein Belastungsprofil (mind. 5 nötig).</p>"; return; }

  const n = axes.length;
  const W = 320, H = 300, cx = W / 2, cy = H / 2 - 6, r = 106;
  const angleFor = i => -Math.PI / 2 + i * (2 * Math.PI / n);
  const pointAt = (i, frac) => {
    const a = angleFor(i);
    const rr = r * Math.max(0, Math.min(1, frac));
    return [cx + rr * Math.cos(a), cy + rr * Math.sin(a)];
  };
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, class: "chart-enter" });

  [0.25, 0.5, 0.75, 1].forEach(f => {
    let d = "";
    for (let i = 0; i < n; i++) { const [x, y] = pointAt(i, f); d += (i === 0 ? "M" : "L") + x + " " + y + " "; }
    d += "Z";
    svg.appendChild(svgEl("path", { d, fill: "none", stroke: "var(--grid)", "stroke-width": 1 }));
  });
  for (let i = 0; i < n; i++) {
    const [x, y] = pointAt(i, 1);
    svg.appendChild(svgEl("line", { x1: cx, y1: cy, x2: x, y2: y, stroke: "var(--grid)", "stroke-width": 1 }));
  }
  axes.forEach((axis, i) => {
    const [x, y] = pointAt(i, 1.22);
    const t = svgEl("text", { x, y: y + 4, "text-anchor": "middle", class: "axis-label", "font-weight": "620" });
    t.textContent = axis.label;
    svg.appendChild(t);
  });

  function polygon(valueKey) {
    let d = "";
    axes.forEach((axis, i) => { const [x, y] = pointAt(i, axis[valueKey]); d += (i === 0 ? "M" : "L") + x + " " + y + " "; });
    d += "Z";
    return d;
  }

  svg.appendChild(svgEl("path", { d: polygon("avg"), fill: "none", stroke: "var(--text-muted)", "stroke-width": 1.5, "stroke-dasharray": "4 4" }));
  svg.appendChild(svgEl("path", { d: polygon("own"), fill: "var(--accent-wash)", stroke: "var(--accent)", "stroke-width": 2, "stroke-linejoin": "round", class: "chart-area" }));

  axes.forEach((axis, i) => {
    const [x, y] = pointAt(i, axis.own);
    const visDot = svgEl("circle", { cx: x, cy: y, r: 3.5, fill: "var(--accent)", class: "chart-bar", style: "cursor:pointer;" });
    const dot = svgEl("circle", { cx: x, cy: y, r: 9, fill: "transparent" });
    dot.addEventListener("mousemove", e => { showTip(e, `<b>${axis.label}</b><br>Diese Einheit: ${fmtRadarValue(axis)}<br>Ø ${comparisonGroupLabel(w)}: ${fmtRadarValue(axis, true)}`, host); visDot.classList.add("chart-line-active"); visDot.setAttribute("r", "5"); });
    dot.addEventListener("mouseleave", () => { hideTip(); visDot.setAttribute("r", "3.5"); });
    svg.appendChild(visDot);
    svg.appendChild(dot);
  });

  host.innerHTML = ""; host.appendChild(svg);
  const legend = document.createElement("div");
  legend.className = "legend";
  legend.innerHTML = `<span class="item"><span class="swatch line" style="background:var(--accent)"></span>Diese Einheit</span><span class="item"><span class="swatch line" style="background:var(--text-muted)"></span>Ø ${comparisonGroupLabel(w)}</span>`;
  host.appendChild(legend);
}

/* ---------- Alles neu rendern ---------- */

function workoutEvidenceHtml(w) {
  if (typeof CoachEvidence === "undefined" || w.is_summary) return "";
  const {rows,facts,estimated} = CoachEvidence.detail(w);
  const history = w._date ? [CoachEvidence.load(w._date), CoachEvidence.memory(w._date,w.sport)].filter(Boolean) : [];
  if (!rows.length && !facts.length && !history.length) return "";
  const lines = list => list.map(s => `<p>${escapeHtml(s)}</p>`).join("");
  const content = rows.map((r,i) => `<tr>${CoachEvidence.cells(r,i,w.sport).map(c => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("");
  return `<details class="wd-evidence">
    <summary>Trainingsanalyse${rows.length ? " · "+rows.length+(rows.length === 1 ? " Abschnitt" : " Abschnitte") : ""}</summary>
    ${lines(facts)}
    ${rows.length ? `<div class="wd-sets" tabindex="0" role="region" aria-label="Abschnitte und Pausen">
      <table><thead><tr>${CoachEvidence.columns.map(c => `<th scope="col">${c}</th>`).join("")}</tr></thead><tbody>${content}</tbody></table>
      </div><p>${estimated ? "Abschnitte aus der Messkurve geschätzt." : "Abschnitte aus den Runden der Uhr."}
      Zonen nach Uhr oder aktuellem Profil. Puls in bpm. Pulsabfall aus Messwerten bis 3 Sekunden vor dem Zeitpunkt oder näherungsweise aus der verdichteten Kurve (≈). Negative Werte bedeuten einen Anstieg. Ein Strich steht für fehlende oder nicht anwendbare Werte.</p>` : ""}
    ${history.length ? `<details><summary>Vorbelastung und persönliche Muster</summary>${lines(history)}</details>` : ""}
  </details>`;
}

function workoutConditionsHtml(entry) {
  if (typeof CoachEvidence === "undefined") return "";
  const c = entry.conditions || {};
  return `<details class="wd-evidence wd-conditions">
    <summary>Wetter und Verpflegung</summary>
    <p>Optional für den Coach. Mengen während der gesamten Einheit. Unbekannte Werte leer lassen.</p>
    <div class="wd-factors"><label>Wetter<select class="coach-input" data-factor="weather">
      <option value="">Keine Angabe</option>${CoachEvidence.weather.map(s => `<option${c.weather === s ? " selected" : ""}>${s}</option>`).join("")}
    </select></label>
    ${CoachEvidence.fields.map(([key,label,unit,min,max]) => `<label>${label} (${unit})<input data-factor="${key}" class="coach-input" type="number" step="any" min="${min}" max="${max}" value="${Number.isFinite(c[key]) ? c[key] : ""}"></label>`).join("")}</div>
  </details>`;
}
