// Alternative Darstellung für die gemeinsame App. Aktionen laufen über
// dieselben data-m-Attribute wie in Graphit, auch im Offline-Demo-Build.
function mModernEnabled() {
  return document.documentElement.classList.contains("m-modern");
}

const MD_ICONS = {
  moon: '<path d="M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  power: '<path d="M14 2 4 14h7l-1 8 10-12h-7Z"/>',
  zone: '<path d="M3 18a10 10 0 1 1 18 0M12 15l4-6"/>',
  pulse: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  heart: '<path d="M12 21 4 13C-2 6 7 0 12 7c5-7 14-1 8 6Z"/>',
  coach: '<path d="m10 3 2 7 7 2-7 2-2 7-2-7-7-2 7-2Zm9-1v6m-3-3h6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M10 2h4l1 3 2 1 3-.5 2 3.5-2 2v2l2 2-2 3.5-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5L2 15l2-2v-2L2 9l2-3.5L7 6l2-1Z"/>',
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  race: '<path d="M5 22V3h14l-3 5 3 5H5"/>',
  rest: '<path d="M3 9h14v6a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5Zm14 0h2a3 3 0 0 1 0 6h-2M6 3v2m4-2v2m4-2v2"/>',
};

function mdIcon(key) {
  return `<svg class="md-icon" viewBox="0 0 24 24" aria-hidden="true">${MD_ICONS[key] || mSport(key).icon}</svg>`;
}

function mModernToolbar(host) {
  const active = mModernEnabled();
  const bar = host.querySelector(".md-toolbar");
  const home = host.querySelector('#m-tabs [data-m-page="heute"]');
  if (!active && !bar) return;
  if (!bar || !active) {
    const tabs = host.querySelector("#m-tabs");
    const analysis = tabs.querySelector('[data-m-classic="analysis"], [data-m-page="analyse"]');
    analysis.removeAttribute(active ? "data-m-classic" : "data-m-page");
    if (active) analysis.dataset.mPage = "analyse";
    else analysis.dataset.mClassic = "analysis";
    tabs.insertBefore(tabs.querySelector('[data-m-page="coach"]'), tabs.querySelector(active ? '[data-m-page="mehr"]' : '[data-m-page="training"]'));
    if (!active && mState.page === "analyse") mState.page = "heute";
    mState.mdDetail = false;
  }
  if (!bar || !active) home.lastChild.textContent = active ? "Heute" : "Übersicht";
  if (!active) {
    bar.remove();
    document.documentElement.classList.remove("md-dark");
    return;
  }
  const dark = currentIsDark();
  document.documentElement.classList.toggle("md-dark", dark);
  const initials = (athleteProfile.name || "").trim().split(/\s+/).slice(0, 2).map(s => s.charAt(0)).join("").toUpperCase();
  if (bar && bar.dataset.initials === initials && bar.dataset.dark === String(dark)) return;
  const html = `<div class="md-tools">
    <button type="button" class="md-brand" data-m-page="heute"><span aria-hidden="true"><i></i><i></i><i></i></span>Triathlon</button>
    <button type="button" data-m-act="design-theme" aria-label="${dark ? "Helles" : "Dunkles"} Design">${mdIcon(dark ? "sun" : "moon")}</button>
    <button type="button" data-m-classic="settings" aria-label="Einstellungen">${mdIcon("settings")}</button>
    ${initials ? `<button type="button" class="md-avatar" data-m-act="profile" aria-label="Trainingsprofil">${mEsc(initials)}</button>` : ""}
  </div>`;
  if (!bar) host.insertAdjacentHTML("afterbegin", `<div class="md-toolbar">${html}</div>`);
  else bar.innerHTML = html;
  const current = bar || host.firstElementChild;
  current.dataset.initials = initials;
  current.dataset.dark = String(dark);
}

function mdDuration(minutes) {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  return [hours && `${hours} h`, rounded % 60 && `${rounded % 60} min`].filter(Boolean).join(" ") || "0 min";
}

function mdTargets(plan) {
  const facts = [];
  if (plan.duration_min) facts.push(["clock", mdDuration(plan.duration_min)]);
  if (plan.distance_m) facts.push(["Schwimmen", `${mNum(plan.distance_m, 0)} m`]);
  if (["Rad", "Laufen", "Schwimmen"].includes(plan.sport)) {
    const intervals = mFlatSteps(plannedWorkoutSteps(plan)).filter(s => s.type === "interval");
    const first = intervals[0];
    if (first && first.target?.zone && intervals.every(s => s.target?.kind === first.target.kind && s.target.zone === first.target.zone)) {
      if (first.target.kind === "power_zone") {
        const watts = computeBikePowerZones()?.[first.target.zone - 1];
        if (watts) facts.push(["power", `${watts.lowW}–${watts.highW} W`]);
      }
      facts.push(["zone", first.target.kind === "power_zone" ? `Zone ${first.target.zone}` : mStepTarget(first)]);
    }
  }
  if (!facts.some(([key]) => key === "zone") && plan.intensity) facts.push(["zone", plan.intensity]);
  return facts.map(([key, text]) => `<span>${mdIcon(key)}${mEsc(text)}</span>`).join("");
}

function mdPhoto(sport) {
  const motif = { Rad: "ride", Laufen: "run", Schwimmen: "swim", Kraft: "strength", Mobility: "mobility" }[String(sport).replace(/\s*\(.*\)$/, "")];
  return motif ? `md-photo md-${motif}${athleteProfile.gender === "w" ? "-w" : ""}` : "md-photo md-rest";
}

function mdFeature(main, mob, upcoming) {
  if (planInjuryToday()) return `<section class="md-feature ${mdPhoto()}"><div class="md-when">${mdIcon("rest")} Verletzung gemeldet</div>
    <h2>Heute ist Ruhetag</h2><button type="button" data-m-act="md-recovery">Erholungs-Check öffnen ${mdIcon("arrow")}</button></section>`;
  const open = upcoming.find(p => p.date === todayStr() && p.sport !== "Mobility" && !mDoneNote(p)) || upcoming.find(p => !mDoneNote(p));
  const plan = open || main || mob;
  if (!plan) return `<section class="md-feature ${mdPhoto()}">
    <h2>Heute ist nichts geplant</h2>
    <button type="button" data-m-page="coach">Plan ansehen ${mdIcon("arrow")}</button></section>`;
  const id = mEsc(plan.id);
  const done = mDoneNote(plan);
  const strength = plan.date === todayStr() && plan.sport === "Kraft" && plannedToStrengthSession(plan);
  const sport = plan.sport === "Rad" ? "Radfahren" : plan.sport;
  return `<section class="md-feature ${mdPhoto(plan.sport)}" style="--sport:${mSport(plan.sport).color}">
    <div class="md-when"><span>${mdIcon(plan.sport)}${mEsc(sport)}</span>${mEsc(done || mWhenLabel(plan))}</div>
    <h2>${mEsc(plan.title || sport)}</h2>
    <div class="md-facts">${mdTargets(plan)}</div>
    <div class="md-actions">
      <button type="button" data-m-act="plan" data-id="${id}">Einheit ansehen ${mdIcon("arrow")}</button>
      ${strength ? `<button type="button" data-m-act="start-strength" data-id="${id}">Mitmachen</button>` : ""}
      ${mob ? `<button type="button" data-m-act="start-mob" data-id="${mEsc(mob.id)}">Mobility starten</button>` : ""}
    </div></section>`;
}

function mdRecovery(rec, verdict, sleep, deep) {
  const hrv = rec?.hrv ?? latestWellness("hrv_ms", 2)?.value;
  const rows = [
    ["heart", "HRV", hrv == null ? "–" : `${Math.round(hrv)} ms`],
    ["pulse", "Ruhepuls", rec?.rhr == null ? "–" : `${rec.rhr} bpm`],
    ["moon", "Schlaf", sleep ? mdDuration(sleep.value) : "–"],
  ];
  const score = rec ? `${rec.score}<span class="m-unit"> %</span>` : "–";
  const color = verdict.cls === "neutral" ? "var(--m-muted)" : `var(--m-${verdict.cls})`;
  return `<section class="m-card md-recovery">
    <div class="m-head"><h2>Erholung</h2><button type="button" class="m-link" data-m-act="md-recovery" aria-label="Zum Erholungs-Check">↗</button></div>
    <div class="md-vitals">
      ${mRing((rec?.score || 0) / 100, color, score, rec?.live ? "Aktuell" : rec ? "Erholung" : "Keine Daten")}
      <div>${rows.map(([key, label, value]) => `<div>${mdIcon(key)}${label}<b>${value}</b></div>`).join("")}</div>
    </div>
    <button type="button" class="md-advice" data-m-page="coach" style="--signal:${color}">${mdIcon("coach")}<span><b>Coach</b> · ${mEsc(verdict.text)}</span></button>
    <details><summary>Weitere Werte</summary>
      <div class="m-empty">${mEsc(mRecoverySub(rec))}${deep ? ` · Tiefschlaf ${mdDuration(deep.value)}` : ""}</div>
      ${mNightValues()}
    </details>
  </section>`;
}

function mdDay(date, i, today) {
  const key = localDateStr(date);
  // Dieselbe Zuordnung von geplanten und absolvierten Einheiten wie im Kalender.
  const entries = kEntries(key).filter(e => e.type !== "skip" && !e.w?.is_summary);
  const items = entries.filter(e => e.type !== "race");
  const race = entries.some(e => e.type === "race");
  const complete = items.length && items.every(e => e.type === "done");
  const sport = race ? "race" : items[0]?.sport || "rest";
  const name = sport === "rest" ? "Ruhetag" : sport === "Rad" ? "Radfahren" : sport;
  const minutes = items.reduce((total, item) => total + item.min, 0);
  const label = race ? "Wettkampf" : items.length > 1 ? `${items.length} Einheiten` : name;
  return `<button type="button" class="md-day" data-m-act="cal-day" data-date="${key}" ${mState.page === "kalender" ? `data-cal-drop="${key}"${kTileDrag(entries)}` : ""} ${key === today ? 'aria-current="date"' : ""}>
    <span>${key === today ? "Heute" : `${mWeekdays[i]} ${date.getDate()}.`}
    ${complete ? '<i aria-label="Erledigt">✓</i>' : ""}</span>
    <span class="md-badge" style="--sport:${mSport(sport).color}">${mdIcon(sport)}</span>
    <b>${mEsc(label)}</b><small>${minutes ? mdDuration(minutes) : entries.length ? "–" : "Erholung"}</small>
  </button>`;
}

function mdWeek(now) {
  const home = mState.page === "heute";
  const offset = home ? Math.max(0, mState.homeWeek) : mState.homeWeek;
  // Nur die Tagesliste kürzen. Das Wochenziel zählt weiterhin ab Montag.
  const first = home && !offset ? (now.getDay() + 6) % 7 : 0;
  const mon = mAddDays(mMonday(now), offset * 7);
  const sun = mAddDays(mon, 6);
  const { weekWorkouts, doneMin, targetMin } = mWeekData(mon, mdCompleted());
  const today = localDateStr(now);
  const fmt = d => d.toLocaleDateString("de-DE", { day: "numeric", month: "short" });
  const start = mon.getMonth() === sun.getMonth() ? `${mon.getDate()}.` : fmt(mon);
  return `<section class="m-card md-week">
    <div class="m-head"><h2>${offset ? "Wochenplan" : "Deine Woche"}</h2>
      <div class="md-week-nav">
        ${home && !offset ? "" : `<button type="button" data-m-act="home-week" data-week="${offset - 1}" aria-label="Vorherige Woche">‹</button>`}
        ${start} – ${fmt(sun)}
        <button type="button" data-m-act="home-week" data-week="${offset + 1}" aria-label="Nächste Woche">›</button>
      </div>
      <div class="md-progress"><span><b>${mdDuration(doneMin)}</b> von ${mdDuration(targetMin)}</span>
        <progress value="${Math.max(0, doneMin)}" max="${targetMin}" aria-label="Wochenziel"></progress>
      </div>
    </div>
    <div class="md-days" style="--day-count:${7 - first}">${mWeekdays.map((_, i) => i < first ? "" : mdDay(mAddDays(mon, i), i, today)).join("")}</div>
    <div class="md-week-foot">
      ${mState.page === "kalender" ? "" : '<button type="button" class="m-link" data-m-page="kalender">Kalender</button>'}
      ${offset ? '<button type="button" class="m-link" data-m-act="home-week" data-week="0">Aktuelle Woche</button>' : ""}
      <span>${weekWorkouts.length} absolviert</span>
      ${["Schwimmen", "Rad", "Laufen"].map(s => {
        const minutes = weekWorkouts.filter(w => sportGroup(w.sport) === s).reduce((sum, w) => sum + (w.duration_min || 0), 0);
        return minutes ? `<span style="--sport:${mSport(s).color}">${s} ${mdDuration(minutes)}</span>` : "";
      }).join("")}
    </div>
  </section>`;
}

function mModernHome({ now, rec, verdict, sleep, deep, main, mob, upcoming, notices, morning, checks, history }) {
  const name = (athleteProfile.name || "").trim().split(/\s+/)[0];
  const hour = now.getHours();
  const greeting = hour < 12 ? "Guten Morgen" : hour < 18 ? "Hallo" : "Guten Abend";
  return `${mdIntro(greeting + (name ? ", " + name : ""))}
  ${notices}
  <div class="md-pair">${mdFeature(main, mob, upcoming)}${morning}${mdRecovery(rec, verdict, sleep, deep)}</div>
  ${checks}
  ${mdWeek(now)}
  <div class="md-pair">${mdTrend(6, false)}${mdRace()}</div>
  ${mdSection("Letzte Einheiten", mdList(mdCompleted().slice(0, 3).map(w => ({ w }))), '<button type="button" class="m-link" data-m-classic="overview" data-m-scroll="workouts">Alle ansehen ↗</button>')}
  <div class="md-history">${history}</div>`;
}

// Hauptansichten. Für die Bearbeitung bleiben Kalender, Übungsspieler und
// Coach-Dialoge mit ihren vorhandenen Aktionen und Datenquellen erhalten.
function mdIntro(title, planDate = todayStr()) {
  const date = new Date().toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `<header class="m-top md-intro"><div><div class="m-kicker">${date}</div><h1 class="m-title">${mEsc(title)}</h1></div>
    ${mSyncPill()}<button type="button" class="md-add" data-m-act="plan-new" data-date="${planDate}" aria-label="Mit KI-Coach planen">${mdIcon("plus")}<span>Einheit planen</span></button></header>`;
}

function mdAction(btn) {
  const { mAct, value } = btn.dataset;
  if (mAct === "md-garmin") {
    mOpenClassic("settings");
    openSettingsPanel("garmin");
    return true;
  }
  if (mAct === "md-recovery" || mAct === "md-mobility") {
    if (mAct === "md-mobility") { mState.sub = "mobility"; mState.planId = null; }
    mShow(mAct === "md-recovery" ? "coach" : "training", true);
  } else if (mAct === "md-detail") {
    if (mState.page === "kalender") {
      const mon = mAddDays(mMonday(new Date()), 7 * mState.homeWeek);
      mState.calFocus = mon;
      mState.calWeek = mState.homeWeek ? mon : mDay(new Date());
      kSyncMonth(mState.homeWeek ? mAddDays(mon, 3) : new Date());
      mState.calView = "month";
    }
    if (mState.page === "training") mState.planId = null;
    mShow(mState.page, true);
  } else if (mAct === "md-filter" || mAct === "md-range") {
    if (mAct === "md-filter") mState.mdSport = value;
    else mState.mdWeeks = Number(value);
    renderMApp();
    const selected = document.querySelector(`[data-m-act="${mAct}"][aria-pressed=true]`);
    selected?.focus({ preventScroll: true });
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      document.querySelectorAll(".md-list, .md-plot, .md-volume").forEach(el =>
        el.animate([{ opacity: .58, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }], { duration: 230, easing: "ease-out" }));
    }
    return true;
  } else return false;
  document.querySelector(".md-return")?.focus({ preventScroll: true });
  return true;
}

function mdPage() {
  const page = mState.page;
  if (page === "kalender") return mRenderKalender();
  const details = { training: mRenderTraining, coach: mRenderCoach };
  if (mState.mdDetail && details[page]) {
    const back = { training: "Trainingsübersicht", coach: "Plan-Check" }[page];
    return `<button type="button" class="m-link md-return" data-m-page="${page}">‹ ${back}</button>` + details[page]();
  }
  return ({ training: mdTraining, analyse: mdAnalysis, coach: mdCoach, mehr: mdMore })[page]?.();
}

function mdSection(title, body, extra = "") {
  return `<section class="m-card"><div class="m-head"><h2>${title}</h2>${extra}</div>${body}</section>`;
}

function mdTabs(options, active, action, label) {
  return `<div class="md-tabs" role="group" aria-label="${label}">${options.map(value =>
    `<button type="button" data-m-act="md-${action}" data-value="${value}" aria-pressed="${value === active}">${typeof value === "number" ? value + " Wo." : value === "Rad" ? "Radfahren" : value}</button>`
  ).join("")}</div>`;
}

function mdCompleted() {
  const tomorrow = mAddDays(mDay(new Date()), 1);
  return mAllWorkouts().filter(w => !w.is_summary && w._date < tomorrow).sort((a, b) => b._date - a._date);
}

function mdPlanned() {
  const today = todayStr();
  const open = plannedWorkouts.filter(p => p.status === "geplant" && p.date >= today);
  const outcomes = planOutcomes(open.filter(p => p.date === today), mWorkoutsOn(new Date()), today);
  return open.filter(p => p.date !== today || (!planInjuryToday() && !planOutcomeDone(outcomes.get(p))))
    .sort((a, b) => a.date.localeCompare(b.date)).map(p => ({ p }));
}

function mdList(rows, calendar = false) {
  if (!rows.length) return '<p class="m-empty">Keine Einheiten in dieser Auswahl.</p>';
  return `<div class="md-list">${rows.map(({ w, p, g, note }) => {
    const item = w || p || g;
    const day = w ? localDateStr(w._date) : item.date;
    const sport = g ? "race" : w ? kSportKey(w.sport) : p.sport;
    const action = g ? 'data-m-classic="coach" data-m-scroll="goals"' : w
      ? `data-m-act="workout" data-file="${mEsc(w.file || w.id || "")}"`
      : `data-m-act="plan" data-id="${mEsc(p.id)}"`;
    const time = w ? w._date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) + " Uhr" : "";
    const meta = [day === todayStr() ? "Heute" : kDayLabel(day), time, note].filter(Boolean).join(" · ");
    const status = g ? "Wettkampf" : w || p.status === "erledigt" ? "Erledigt" : p.status === "uebersprungen" ? "Übersprungen" : p.intensity || "Geplant";
    const movable = calendar && p?.status === "geplant";
    const row = `<button type="button" class="md-row" ${action} style="--sport:${g ? "var(--m-accent)" : mSport(sport).color}">
      <span class="md-badge">${mdIcon(sport)}</span><span>${mEsc(item.title || item.name || sport)}<small>${mEsc(meta)}</small></span>
      <span>${item.duration_min ? mdDuration(item.duration_min) : ""}<small>${mEsc(status)}</small></span><i aria-hidden="true">›</i></button>`;
    return movable ? kMovable(p, row) : row;
  }).join("")}</div>`;
}

function mdCalendar() {
  const now = new Date();
  const mon = mAddDays(mMonday(now), mState.homeWeek * 7);
  const entries = mWeekdays.flatMap((_, i) => kEntries(localDateStr(mAddDays(mon, i)))).filter(e => !e.w?.is_summary);
  const start = mState.homeWeek > 0 ? localDateStr(mon) : todayStr();
  const hint = entries.some(e => e.type === "plan") ? '<p class="k-hint">Einheit auf einen Wochentag ziehen oder über den Griff verschieben.</p>' : "";
  return mdWeek(now) + mdSection("Einheiten", hint + mdList(entries, true),
    `<div class="md-links"><button type="button" class="m-link" data-m-act="md-detail">Monat &amp; Woche</button>
    <button type="button" class="m-link" data-m-act="plan-new" data-date="${start}">+ Planen</button></div>`);
}

function mdTraining() {
  const active = mState.mdSport || "Alle";
  const upcoming = mdPlanned().filter(({ p }) => active === "Alle" || p.sport === active);
  const done = mdCompleted().filter(w => active === "Alle" || kSportKey(w.sport) === active);
  return mdIntro("Training") + `<div class="md-controls">${mdTabs(["Alle", "Schwimmen", "Rad", "Laufen", "Kraft", "Mobility"], active, "filter", "Sportart")}
    <button type="button" class="m-btn soft" data-m-act="md-detail">Kraft &amp; Mobility starten ${mdIcon("arrow")}</button></div>
    <div class="md-columns">${mdSection("Geplant", mdList(upcoming.slice(0, 8)), '<button type="button" class="m-link" data-m-page="kalender">Kalender</button>')}
    ${mdSection("Zuletzt erledigt", mdList(done.slice(0, 5).map(w => ({ w }))) + '<button type="button" class="m-link" data-m-act="plan-new">+ Weitere Einheit planen</button>', '<button type="button" class="m-link" data-m-classic="overview" data-m-scroll="workouts">Alle</button>')}</div>`;
}

function mdTrend(weeks, interactive, workouts = mdCompleted()) {
  const controls = interactive ? mdTabs([2, 4, 6], weeks, "range", "Zeitraum in Wochen") :
    '<button type="button" class="m-link" data-m-page="analyse">Letzte 6 Wochen ↗</button>';
  const pts = (mLoadSeries(workouts) || []).slice(-7 * weeks);
  const last = pts.at(-1);
  if (!last) return mdSection("Fitness &amp; Form", '<p class="m-empty">Für diesen Verlauf fehlen Belastungsdaten.</p>', controls);
  const lines = [["ctl", "Fitness", "var(--m-bike)"], ["tsb", "Form", "var(--m-good)"], ["atl", "Ermüdung", "var(--m-muted)"]];
  const values = pts.flatMap(p => lines.map(([key]) => p[key]));
  const min = Math.min(0, ...values), max = Math.max(1, ...values);
  const y = v => (12 + 142 * (max - v) / (max - min)).toFixed(1);
  const dates = [-pts.length + 1, Math.round((-pts.length + 1) / 2), 0].map(i =>
    mAddDays(new Date(), i).toLocaleDateString("de-DE", { day: "numeric", month: "short" }));
  const stats = lines.map(([key, label, color]) => `<div style="--line:${color}"><small>${label}</small><b>${key === "tsb" && Math.round(last[key]) > 0 ? "+" : ""}${Math.round(last[key])}</b></div>`).join("");
  const plot = pts.length < 2 ? '<p class="m-empty">Ein Trainingstag mit Belastungsdaten. Der Verlauf erscheint ab dem zweiten Tag.</p>' :
    `<div class="md-plot"><svg viewBox="0 0 540 168" preserveAspectRatio="none" role="img" aria-label="Verlauf von Fitness, Form und Ermüdung vom ${dates[0]} bis ${dates[2]}">
      ${[max, (max + min) / 2, min, 0].map(n => `<path d="M0 ${y(n)}H540" stroke="var(--m-line)" stroke-dasharray="${n ? '4 4' : 'none'}"/>`).join("")}
      ${lines.slice().reverse().map(([key,,color]) => `<polyline fill="none" stroke="${color}" stroke-width="${key === 'atl' ? 1.5 : 2.8}" stroke-dasharray="${key === 'atl' ? '5 5' : 'none'}" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${pts.map((p, i) => `${540 * i / (pts.length - 1)},${y(p[key])}`).join(" ")}"/>`).join("")}
    </svg><div>${dates.map(d => `<span>${d}</span>`).join("")}</div></div>`;
  return mdSection("Fitness &amp; Form", `<div class="md-stats">${stats}</div>${plot}`, controls);
}

function mdAnalysis() {
  const weeks = mState.mdWeeks || 6;
  const start = mAddDays(mDay(new Date()), 1 - 7 * weeks);
  const all = mdCompleted();
  const done = all.filter(w => w._date >= start);
  const bySport = new Map();
  let total = 0;
  for (const w of done) {
    const sport = kSportKey(w.sport);
    const minutes = Number(w.duration_min) || 0;
    bySport.set(sport, (bySport.get(sport) || 0) + minutes);
    total += minutes;
  }
  const bars = [...bySport].sort((a, b) => b[1] - a[1]).map(([sport, min]) =>
    `<div><span>${mEsc(sport)}</span><b>${mdDuration(min)}</b></div><div class="md-track"><i style="width:${100 * min / (total || 1)}%;background:${mSport(sport).color}"></i></div>`).join("");
  return mdIntro("Analyse") + `<div class="md-pair">${mdTrend(weeks, true, all)}
    ${mdSection("Trainingsumfang", `<div class="md-volume"><p>${done.length} Einheiten · ${mdDuration(total)}</p>${bars}</div>`)}</div>`
    + mdSection("Trainingstagebuch", mdList(done.map(w => ({ w }))), `<div class="md-links">
      <button type="button" class="m-link" data-m-classic="analysis">Sportanalysen</button>
      <button type="button" class="m-link" data-m-classic="overview">Insights</button></div>`);
}

function mdRace() {
  const goal = mUpcomingGoals()[0];
  const edit = '<button type="button" class="m-link" data-m-classic="coach" data-m-scroll="goals">Wettkämpfe ↗</button>';
  if (!goal) return mdSection("Nächster Wettkampf", '<p class="m-empty">Noch kein Wettkampf geplant.</p><button type="button" class="m-btn soft" data-m-classic="coach" data-m-scroll="goals">Ziel eintragen</button>', edit);
  const date = new Date(goal.date + "T12:00:00");
  const days = planCheckDays(todayStr(), goal.date);
  const phases = getPhaseTimeline(new Date(), goal).filter(s => s.phase !== "erholung");
  const segments = phases.map(s => `<i style="flex:${1 + planCheckDays(s.from, s.to)}"></i>`).join("");
  return mdSection("Nächster Wettkampf", `<div class="md-race"><div><span class="md-badge" style="--sport:var(--m-accent)">${mdIcon("race")}</span>
    <div>${mEsc(goal.name)}<small>${date.toLocaleDateString("de-DE", { dateStyle: "full" })}</small></div></div>
    <p>${days ? `Noch <b>${days}</b> ${days === 1 ? "Tag" : "Tage"}` : "Heute"}</p>
    ${segments ? `<div class="md-phases">${segments}</div><small>${mEsc(PERIOD_PHASES[phases[0].phase]?.label || "")} · bis ${kDayLabel(phases[0].to)}</small>` : ""}
  </div>`, edit);
}

function mdCoach() {
  const next = mdPlanned().slice(0, 4);
  const rec = mRecovery();
  const verdict = mVerdict(rec, next.some(({ p }) => p.date === todayStr() && p.intensity === "hart"));
  const advice = planInjuryToday() || !next.length ? "" : `<p class="md-next">${mdIcon("coach")}<span>Als Nächstes steht „${mEsc(next[0].p.title || next[0].p.sport)}“ an. Im Plan kannst du die Einheit ändern.</span></p>`;
  const card = mdSection("Plan-Check", `<p class="m-say">${mEsc(verdict.text)}</p>${advice}
    <div class="md-links"><button type="button" class="m-btn primary" data-m-page="kalender">Plan öffnen</button>
    <button type="button" class="m-btn soft" data-m-act="md-recovery">Erholung ansehen</button></div>${mPlanCheckStatus()}`,
    '<button type="button" class="m-link" data-m-act="md-detail">Coach &amp; Chat ↗</button>');
  return mdIntro("Coach") + (typeof routerReportButton === "function" ? routerReportButton() : "") + `<div class="md-pair">${card}${mdRace()}</div>` + mPlanCheckCard()
    + mdSection("Deine nächsten Einheiten", mdList(next), '<button type="button" class="m-link" data-m-classic="coach" data-m-scroll="trainingplan">Plan bearbeiten</button>');
}

function mdMore() {
  const row = (label, icon, attrs) => `<button type="button" class="md-menu" ${attrs}>${mdIcon(icon)}${label}<i>›</i></button>`;
  return mdIntro("Mehr") + `<div class="md-columns">${mdSection("Training &amp; Gesundheit",
    row("Erholung", "heart", 'data-m-act="md-recovery"') + row("Mobilität", "Mobility", 'data-m-act="md-mobility"')
    + row("Ernährung", "rest", 'data-m-classic="nutrition"') + row("Rekorde", "clock", 'data-m-classic="records"')
    + row("Wettkämpfe", "race", 'data-m-classic="coach" data-m-scroll="goals"'))}
    ${mdSection("Mein Dashboard", row("Analyse", "pulse", 'data-m-page="analyse"') + row("Insights", "zone", 'data-m-classic="overview"')
    + row("Garmin", "clock", 'data-m-act="md-garmin"') + row("Dein Trainingsprofil", "Laufen", 'data-m-act="profile"') + row("Einstellungen", "settings", 'data-m-classic="settings"')
    + (typeof mAdmin !== "undefined" && mAdmin.isAdmin ? row("Admin · Statistik", "power", 'data-m-page="admin"') : ""))}</div>`;
}

// Eigener Dialog außerhalb von #m-body. Datenaktualisierungen im Hintergrund
// dürfen die Tastatur, die Auswahl im Textfeld und das Datum nicht zurücksetzen.
function mdDialog(title, body) {
  const box = document.createElement("dialog");
  box.className = "md-dialog";
  box.setAttribute("aria-labelledby", "md-dialog-title");
  box.innerHTML = `<div class="m-head"><h2 id="md-dialog-title">${title}</h2>
    <button class="md-close" type="button" aria-label="Schließen">×</button></div>${body}`;
  document.body.appendChild(box);
  box.querySelector(".md-close").onclick = () => box.close();
  box.addEventListener("close", () => box.remove(), { once: true });
  return box;
}

function mdPlanDialog(date, goalId) {
  const start = date < todayStr() ? todayStr() : date;
  const goal = getPrimaryGoal();
  const box = mdDialog("Mit KI-Coach planen", `<form>
    <label for="md-request">Was möchtest du trainieren?</label>
    <textarea id="md-request" class="m-note" autofocus rows="4" required maxlength="2000"
      placeholder="Zum Beispiel 45 Minuten lockerer Lauf oder eine Woche mit zwei Schwimmeinheiten">${mEsc(mState.coachText)}</textarea>
    <div class="md-date"><label for="md-start">Planung ab</label>
      <input id="md-start" type="date" min="${todayStr()}" value="${start}" required></div>
    <p class="md-explain">Der Coach kann eine Einheit oder bis zu sieben Tage direkt in deinen Plan eintragen.</p>
    <div role="status" class="md-response"></div>
    ${goal ? '<button class="m-btn primary" type="submit">Mit KI planen</button>' :
      '<button class="m-btn primary" type="button" data-goal>Hauptziel festlegen</button>'}
    <button type="button" class="m-link" data-manual>Manuell eintragen</button>
    </form>`);
  const form = box.querySelector("form");
  const input = form.querySelector("textarea");
  const day = form.querySelector("input");
  const status = form.querySelector(".md-response");
  const manual = form.querySelector("[data-manual]");
  const submit = form.querySelector("[type=submit]");
  const close = box.querySelector(".md-close");
  input.oninput = () => { mState.coachText = input.value; input.setCustomValidity(""); };
  manual.onclick = () => {
    box.close();
    openPlanEdit(null, { date: day.value || start, goalId: goalId || goal?.id });
  };
  if (!goal) {
    status.textContent = "Für die KI-Planung fehlt noch dein Hauptziel. Dein Text bleibt beim Wechsel erhalten.";
    form.querySelector("[data-goal]").onclick = () => { box.close(); mOpenClassic("coach", "goals"); };
  }
  let busy = false;
  box.oncancel = e => { if (busy) e.preventDefault(); };
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy || !goal) return;
    if (!input.value.trim()) {
      input.setCustomValidity("Schreib kurz, was du trainieren möchtest.");
      input.reportValidity();
      return;
    }
    if (mState.coachNote?.loading) { status.textContent = "Der Coach bearbeitet gerade deine vorige Anfrage."; return; }
    mState.coachText = input.value;
    busy = true;
    for (const control of [input, day, manual, submit, close]) control.disabled = true;
    status.textContent = "Der Coach erstellt und prüft deinen Plan …";
    await mSendCoachNote(day.value);
    busy = false;
    for (const control of [input, day, manual, submit, close]) control.disabled = false;
    const result = mState.coachNote;
    if (result.error) {
      status.textContent = result.error;
      input.focus();
      return;
    }
    const selected = day.value;
    form.innerHTML = `<div role="status" class="md-response">${[result.reply, ...(result.hints || [])].map(t => `<p>${mEsc(t)}</p>`).join("")}</div>
      <button type="button" class="m-btn primary" data-md-view>Im Kalender ansehen</button>
      ${result.undo ? '<button type="button" class="m-link" data-undo>Rückgängig</button>' : ""}`;
    const view = form.querySelector("[data-md-view]");
    view.onclick = () => {
      box.close();
      kSelectDay(selected, true);
    };
    view.focus();
    const undo = form.querySelector("[data-undo]");
    if (undo) undo.onclick = () => {
      if (mState.coachNote === result) {
        result.undo();
        mState.coachNote = { reply: "Änderung zurückgenommen." };
        renderMApp();
      }
      box.close();
    };
  };
  box.showModal();
  input.focus();
}

function mdMoveDialog(id) {
  const p = plannedWorkouts.find(item => item.id === id && item.status === "geplant");
  if (!p) return;
  const box = mdDialog("Einheit verschieben", `<form>
    <p class="m-say">${mEsc(p.title || p.sport)} · ${kDayLabel(p.date)}</p>
    <div class="md-date"><label for="md-target">Neuer Tag</label>
      <input id="md-target" type="date" required min="${todayStr()}" value="${p.date}"></div>
    <button class="m-btn primary" type="submit">Verschieben</button>
    <button type="button" class="m-link">Abbrechen</button></form>`);
  const form = box.querySelector("form");
  form.querySelector(".m-link").onclick = () => box.close();
  form.onsubmit = e => {
    e.preventDefault();
    box.close();
    kMove(id, form.querySelector("input").value);
  };
  box.showModal();
}
