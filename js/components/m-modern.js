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

function mdFeature(main, mob, upcoming) {
  const open = upcoming.find(p => p.date === todayStr() && p.sport !== "Mobility" && !mDoneNote(p)) || upcoming.find(p => !mDoneNote(p));
  const plan = open || main || mob;
  if (!plan) return `<section class="md-feature md-ride">
    <h2>Heute ist nichts geplant</h2>
    <button type="button" data-m-page="coach">Plan ansehen ${mdIcon("arrow")}</button></section>`;
  const id = mEsc(plan.id);
  const done = mDoneNote(plan);
  const strength = plan.date === todayStr() && plan.sport === "Kraft" && plannedToStrengthSession(plan);
  const sport = plan.sport === "Rad" ? "Radfahren" : plan.sport;
  return `<section class="md-feature ${plan.sport === "Rad" ? "md-ride" : ""}" style="--sport:${mSport(plan.sport).color}">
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
    <div class="m-head"><h2>Erholung</h2><button type="button" class="m-link" data-m-page="coach" aria-label="Zum Erholungs-Check">↗</button></div>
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
  const entries = kEntries(key).filter(e => e.type !== "skip");
  const items = entries.filter(e => e.type !== "race");
  const race = entries.some(e => e.type === "race");
  const complete = items.length && items.every(e => e.type === "done");
  const sport = race ? "race" : items[0]?.sport || "rest";
  const name = sport === "rest" ? "Ruhetag" : sport === "Rad" ? "Radfahren" : sport;
  const minutes = items.reduce((total, item) => total + item.min, 0);
  const label = race ? "Wettkampf" : items.length > 1 ? `${items.length} Einheiten` : name;
  return `<button type="button" class="md-day" data-m-act="cal-day" data-date="${key}" ${key === today ? 'aria-current="date"' : ""}>
    <span>${key === today ? "Heute" : `${mWeekdays[i]} ${date.getDate()}.`}
    ${complete ? '<i aria-label="Erledigt">✓</i>' : ""}</span>
    <span class="md-badge" style="--sport:${mSport(sport).color}">${mdIcon(sport)}</span>
    <b>${mEsc(label)}</b><small>${minutes ? mdDuration(minutes) : entries.length ? "–" : "Erholung"}</small>
  </button>`;
}

function mdWeek(now) {
  const offset = mState.homeWeek;
  const mon = mAddDays(mMonday(now), offset * 7);
  const sun = mAddDays(mon, 6);
  const { weekWorkouts, doneMin, targetMin } = mWeekData(mon);
  const today = localDateStr(now);
  const fmt = d => d.toLocaleDateString("de-DE", { day: "numeric", month: "short" });
  const start = mon.getMonth() === sun.getMonth() ? `${mon.getDate()}.` : fmt(mon);
  return `<section class="m-card md-week">
    <div class="m-head"><h2>${offset ? "Wochenplan" : "Deine Woche"}</h2>
      <div class="md-week-nav">
        <button type="button" data-m-act="home-week" data-week="${offset - 1}" aria-label="Vorherige Woche">‹</button>
        ${start} – ${fmt(sun)}
        <button type="button" data-m-act="home-week" data-week="${offset + 1}" aria-label="Nächste Woche">›</button>
      </div>
      <div class="md-progress"><span><b>${mdDuration(doneMin)}</b> von ${mdDuration(targetMin)}</span>
        <progress value="${Math.max(0, doneMin)}" max="${targetMin}" aria-label="Wochenziel"></progress>
      </div>
    </div>
    <div class="md-days">${mWeekdays.map((_, i) => mdDay(mAddDays(mon, i), i, today)).join("")}</div>
    <div class="md-week-foot">
      <button type="button" class="m-link" data-m-page="kalender">Kalender</button>
      ${offset ? '<button type="button" class="m-link" data-m-act="home-week" data-week="0">Aktuelle Woche</button>' : ""}
      <span>${weekWorkouts.length} absolviert</span>
      ${["Schwimmen", "Rad", "Laufen"].map(s => {
        const minutes = weekWorkouts.filter(w => sportGroup(w.sport) === s).reduce((sum, w) => sum + (w.duration_min || 0), 0);
        return minutes ? `<span style="--sport:${mSport(s).color}">${s} ${mdDuration(minutes)}</span>` : "";
      }).join("")}
    </div>
  </section>`;
}

function mModernHome({ now, rec, verdict, sleep, deep, main, mob, upcoming, notices, morning, checks, formCard, goalCard, history, nextCard }) {
  const name = (athleteProfile.name || "").trim().split(/\s+/)[0];
  const hour = now.getHours();
  const greeting = hour < 12 ? "Guten Morgen" : hour < 18 ? "Hallo" : "Guten Abend";
  const date = now.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `<header class="m-top md-intro">
    <div><div class="m-kicker">${date}</div><h1 class="m-title">${greeting}${name ? ", " + mEsc(name) : ""}</h1></div>
    ${mSyncPill()}
    <button type="button" class="md-add" data-m-act="plan-new" aria-label="Einheit planen">${mdIcon("plus")}<span>Einheit planen</span></button>
  </header>
  ${notices}
  <div class="md-pair">${mdFeature(main, mob, upcoming)}${mdRecovery(rec, verdict, sleep, deep)}</div>
  ${checks}
  ${mdWeek(now)}
  ${morning}
  <div class="md-pair">${formCard}<div class="md-goal"><h2>Nächster Wettkampf</h2>${goalCard}</div></div>
  ${nextCard}
  <div class="md-history">${history}</div>`;
}
