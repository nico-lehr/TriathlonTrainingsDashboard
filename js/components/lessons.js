// Anzeige der Lessons Learned (Daten und Logik: js/data/lessons-learned.js).
//   - buildWorkoutLessonsHtml(w): Block unter der KI-Auswertung einer Einheit
//   - renderLessonsCard(): Karte "Was der Coach gelernt hat" im Coach-Bereich
//   - mLessonsCardHtml(): kompakte Karte in der Graphit-Ansicht (Coach-Seite)

const lessonsUi = { sport: "alle", showInactive: false };

const lEsc = s => escapeHtml(String(s == null ? "" : s));
const L_STATUS_CLASS = { gesichert: "ok", vermutung: "maybe", wackelt: "warn", verworfen: "off", veraltet: "off" };
const L_STATUS_HELP = {
  gesichert: "mehrfach belegt",
  vermutung: "erst wenige Belege – der Coach prüft das",
  wackelt: "zuletzt widersprochen – wird neu geprüft",
  verworfen: "widerlegt – der Coach empfiehlt das nicht mehr",
  veraltet: "lange kein neuer Beleg",
};
const L_UPDATE_TEXT = { neu: "neu erkannt", bestaetigt: "bestätigt", widerspricht: "widersprochen", anpassen: "angepasst" };

function lessonBadge(status) {
  return `<span class="ll-badge ${L_STATUS_CLASS[status] || ""}" title="${lEsc(L_STATUS_HELP[status] || "")}">${lEsc(LEARNING_STATUS_TEXT[status] || status)}</span>`;
}

function lessonConfidenceBar(c) {
  const pct = Math.round(c * 100);
  return `<span class="ll-conf" title="Vertrauen ${pct} %"><i style="width:${pct}%"></i></span>`;
}

/* ---------- Block in der Trainings-Detailansicht ---------- */

function buildWorkoutLessonsHtml(w) {
  if (!w || typeof getLessonSession !== "function") return "";
  let s = getLessonSession(w.file);
  if (!s || !s.facts) {
    // Noch nicht erfasst (z. B. ältere Einheit): Fakten jetzt anzeigen, ohne zu speichern.
    try { s = { ...(s || {}), facts: buildLessonFacts(w) }; } catch (e) { return ""; }
  }
  const facts = (s.facts || []).concat(...Object.values(s.extra || {}));
  const ai = s.ai;
  const updates = (s.updates || []).map(u => {
    const l = lessonsStore.learnings.find(x => x.id === u.id);
    return l && relevantLearning(l, s.sport) ? `<li><b>${lEsc(L_UPDATE_TEXT[u.urteil] || u.urteil)}:</b> ${lEsc(l.aussage)} ${lessonBadge(learningState(l).status)}</li>` : "";
  }).join("");
  if (!facts.length && !ai) return "";
  // Kurz zuerst: ein Satz Fazit und ein Tipp. Alles andere eingeklappt.
  const fazit = ai && ai.erkenntnisse && ai.erkenntnisse[0];
  const tipp = ai && ai.naechstes_mal && ai.naechstes_mal[0];
  const detailCount = facts.length + (ai ? (ai.erkenntnisse || []).length - (fazit ? 1 : 0) + (ai.naechstes_mal || []).length - (tipp ? 1 : 0) + (ai.test_idee ? 1 : 0) : 0) + (s.updates || []).length;
  return `
    <div class="ll-workout">
      <h4>Lessons Learned</h4>
      ${fazit ? `<p class="ll-fazit">${lEsc(fazit)}</p>` : ""}
      ${tipp ? `<p class="ll-tipp"><b>Nächstes Mal:</b> ${lEsc(tipp)}</p>` : ""}
      ${!ai ? `<p class="ll-hint">Das Fazit kommt mit der KI-Auswertung oben.</p>` : ""}
      ${detailCount ? `<details class="ll-facts"><summary>Details (${detailCount})</summary>
        ${ai && ai.erkenntnisse && ai.erkenntnisse.length > 1 ? `<p class="ll-sub">Was diese Einheit noch zeigt</p><ul class="ll-list">${ai.erkenntnisse.slice(1).map(t => `<li>${lEsc(t)}</li>`).join("")}</ul>` : ""}
        ${ai && ai.naechstes_mal && ai.naechstes_mal.length > 1 ? `<p class="ll-sub">Außerdem</p><ul class="ll-list">${ai.naechstes_mal.slice(1).map(t => `<li>${lEsc(t)}</li>`).join("")}</ul>` : ""}
        ${ai && ai.test_idee ? `<p class="ll-sub">Test-Idee</p><ul class="ll-list"><li>${lEsc(ai.test_idee)}</li></ul>` : ""}
        ${updates ? `<p class="ll-sub">Erkenntnis-Buch aktualisiert</p><ul class="ll-list">${updates}</ul>` : ""}
        ${facts.length ? `<p class="ll-sub">Fakten aus den Daten</p><ul class="ll-list">${facts.map(t => `<li>${lEsc(t)}</li>`).join("")}</ul>` : ""}
      </details>` : ""}
    </div>`;
}

/* ---------- Karte im Coach-Bereich ---------- */

function lessonLearningHtml(x) {
  const l = x.l, s = x.s;
  const belege = (l.belege || []).map(b => `<li class="${b.urteil === "-" ? "neg" : "pos"}">${b.urteil === "-" ? "✗" : "✓"} ${b.date ? lessonsShortDay(b.date) + " " : ""}${b.by === "du" ? "(du) " : b.by === "chat" ? "(Chat) " : ""}${lEsc(b.text)}</li>`).join("");
  const verlauf = (l.verlauf || []).map(v => `<li>${lEsc(v.text)}</li>`).join("");
  return `<li class="ll-item">
    <div class="ll-item-head">${lessonBadge(s.status)}${lessonConfidenceBar(s.confidence)}<span class="ll-meta">${lEsc(l.sport)}${l.thema ? " · " + lEsc(l.thema) : ""} · ${s.count} ${s.count === 1 ? "Beleg" : "Belege"}</span></div>
    <p class="ll-text">${lEsc(l.aussage)}</p>
    ${l.pruefen && (s.status === "vermutung" || s.status === "wackelt") ? `<p class="ll-check">Prüfen: ${lEsc(l.pruefen)}</p>` : ""}
    <details class="ll-more"><summary>Belege &amp; Verlauf</summary><ul class="ll-belege">${belege}</ul>${verlauf ? `<ul class="ll-verlauf">${verlauf}</ul>` : ""}</details>
    <div class="ll-actions">
      <button type="button" class="chip" data-ll-verdict="bestaetigt" data-ll-id="${lEsc(l.id)}"${l.userVerdict === "bestaetigt" ? " disabled" : ""}>Stimmt</button>
      <button type="button" class="chip" data-ll-verdict="verworfen" data-ll-id="${lEsc(l.id)}"${l.userVerdict === "verworfen" ? " disabled" : ""}>Stimmt nicht</button>
      ${l.userVerdict ? `<button type="button" class="chip" data-ll-verdict="" data-ll-id="${lEsc(l.id)}">Mein Urteil zurücknehmen</button>` : ""}
    </div>
  </li>`;
}

function renderLessonsCard() {
  const host = document.getElementById("lessons-body");
  if (!host || typeof learningsFor !== "function") return;
  const sport = lessonsUi.sport === "alle" ? null : lessonsUi.sport;
  const all = learningsFor(sport, { includeInactive: true });
  const active = all.filter(x => x.s.status !== "verworfen" && x.s.status !== "veraltet");
  const inactive = all.filter(x => !active.includes(x));
  const open = lessonsOpenQuestions({ sport, max: 5 });
  const recent = Object.values(lessonsStore.sessions).map(checkedLessonSession)
    .filter(s => (!sport || s.sport === sport) && (s.ai || (s.facts && s.facts.length)))
    .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 6);
  const sports = ["alle", ...new Set(lessonsStore.learnings.map(l => l.sport).concat(Object.values(lessonsStore.sessions).map(s => s.sport)).filter(Boolean))];
  const counts = st => all.filter(x => x.s.status === st).length;

  host.innerHTML = `
    <div class="ll-filter">${sports.map(sp => `<button type="button" class="chip${lessonsUi.sport === sp ? " active" : ""}" data-ll-sport="${lEsc(sp)}">${sp === "alle" ? "Alle" : lEsc(sp)}</button>`).join("")}</div>
    <p class="card-sub">${counts("gesichert")} gesichert · ${counts("vermutung")} Vermutungen · ${counts("wackelt")} wackeln${inactive.length ? ` · ${inactive.length} verworfen/veraltet` : ""}</p>
    ${active.length ? `<ul class="ll-items">${active.map(lessonLearningHtml).join("")}</ul>`
      : `<p class="ll-hint">Noch keine Erkenntnisse. Nach jedem Training wertet der Coach automatisch aus (höchstens ${LESSONS_AUTO_PER_DAY}× am Tag, nur wenn du die App benutzt) und trägt hier ein, was er über dich lernt.</p>`}
    ${open.length ? `<h3 class="ll-h">Offene Fragen – passende Tests</h3><ul class="ll-list">${open.map(o => `<li>${o.id ? `<b>${lEsc(o.id)}</b> ` : ""}${lEsc(o.text)}</li>`).join("")}</ul><p class="ll-hint">Der Trainingsplan darf eine davon gezielt einbauen.</p>` : ""}
    ${recent.length ? `<h3 class="ll-h">Letzte Trainings</h3><ul class="ll-list">${recent.map(s => {
      const t = s.ai && s.ai.erkenntnisse && s.ai.erkenntnisse.length ? s.ai.erkenntnisse[0] : (s.facts || [])[0] || "";
      return `<li><a href="#" data-ll-open="${lEsc(s.file)}">${lessonsShortDay(s.date)} ${lEsc(s.sport)}${s.title ? " · " + lEsc(s.title) : ""}</a> – ${lEsc(lessonsClip(t, 160))}</li>`;
    }).join("")}</ul>` : ""}
    ${inactive.length ? `<details class="ll-more"${lessonsUi.showInactive ? " open" : ""} data-ll-inactive><summary>Verworfene und veraltete Erkenntnisse (${inactive.length})</summary><ul class="ll-items">${inactive.map(lessonLearningHtml).join("")}</ul></details>` : ""}
    <div class="ll-foot">
      <label class="ll-auto"><input type="checkbox" id="ll-auto"${lessonsStore.auto ? " checked" : ""}> Trainings beim Öffnen automatisch auswerten</label>
      <p class="ll-hint">Bei aktiven Konten holt der Server nachts bis zu drei fehlende Auswertungen nach. Er nutzt günstige Sammelaufträge, soweit verfügbar und freigegeben.</p>
      <button type="button" class="chip" id="ll-download">Als Datei herunterladen</button>
    </div>`;
}

function initLessonsCard() {
  const host = document.getElementById("lessons-body");
  if (!host) return;
  host.addEventListener("click", e => {
    const sp = e.target.closest("[data-ll-sport]");
    if (sp) { lessonsUi.sport = sp.dataset.llSport; renderLessonsCard(); return; }
    const v = e.target.closest("[data-ll-verdict]");
    if (v) { setLearningVerdict(v.dataset.llId, v.dataset.llVerdict || null); renderLessonsCard(); return; }
    const op = e.target.closest("[data-ll-open]");
    if (op) {
      e.preventDefault();
      const w = lessonsAll().find(x => x.file === op.dataset.llOpen);
      if (w && typeof openDetail === "function") openDetail(w);
      return;
    }
    if (e.target.id === "ll-download") {
      const blob = new Blob([lessonsMarkdown()], { type: "text/markdown" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `lessons-learned-${lessonsToday()}.md`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
  });
  host.addEventListener("change", e => {
    if (e.target.id === "ll-auto") { lessonsStore.auto = e.target.checked; saveLessons(); if (lessonsStore.auto) runLessonsAuto(); }
  });
  host.addEventListener("toggle", e => { if (e.target.matches && e.target.matches("[data-ll-inactive]")) lessonsUi.showInactive = e.target.open; }, true);
  renderLessonsCard();
}

/* ---------- Graphit (Coach-Seite) ---------- */

function mLessonsCardHtml() {
  if (typeof learningsFor !== "function") return "";
  const active = learningsFor(null);
  const open = lessonsOpenQuestions({ max: 1 });
  const top = active.slice(0, 3).map(x => `<li>${lessonBadge(x.s.status)} ${lEsc(lessonsClip(x.l.aussage, 120))}</li>`).join("");
  return `<section class="m-card"><div class="m-head"><h2>Was der Coach gelernt hat</h2><button type="button" class="m-link" data-m-classic="coach" data-m-scroll="coach-lessons">Alle</button></div>
    ${top ? `<ul class="ll-list m-ll">${top}</ul>` : `<p class="m-say small muted">Nach jedem Training lernt der Coach dazu. Erkenntnisse mit Belegen erscheinen hier – sie werden bestätigt, angepasst oder verworfen, sobald neue Daten kommen.</p>`}
    ${open.length ? `<p class="m-say small"><b>Als Nächstes prüfen:</b> ${lEsc(lessonsClip(open[0].text, 140))}</p>` : ""}
  </section>`;
}
