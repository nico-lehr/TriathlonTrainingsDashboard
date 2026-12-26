// Gemeinsame Einordnung für Dashboard und KI. Nur frühere Einheiten verwenden.
const MI_DAY_MS = 86400000;
const MI_BASE_DAYS = 120;   // so weit zurück zählen frühere Einheiten
const MI_BASE_MAX = 10;     // höchstens so viele (die jüngsten)
const MI_BASE_MIN = 3;      // darunter kein Vergleich

const miFmt = (v, d = 0) => Number(v).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d });

// Persönliche Streuung statt Techniknoten. Auflösung in den Roh-Einheiten.
// Die Mindestbreiten dienen der Anzeige, sie sind keine Sollwerte.
function miDef(label, key, unit, dec, noise, stream, explain, scale = 1) {
  return { label, key, unit, dec, noise, stream, explain, scale };
}
const MI_DEFS = {
  run_cadence: miDef("Schrittfrequenz", "avg_cadence", "spm", 0, 2, "cad", "Die Schrittzahl hängt von Tempo, Schrittlänge und Gelände ab. Es gibt keine universelle Zielfrequenz."),
  run_gct: miDef("Bodenkontaktzeit", "avg_stance_time_ms", "ms", 0, 5, "gct", "Bei langsamem Tempo bleibt der Fuß meist länger am Boden. Eine kürzere Kontaktzeit allein belegt keine bessere Laufökonomie."),
  run_vr: miDef("Vertikales Verhältnis", "avg_vertical_ratio_pct", "%", 1, 0.2, "vr", "Vertikale Bewegung geteilt durch Schrittlänge. Bei kürzeren Schritten steigt der Wert auch ohne mehr Bewegung nach oben."),
  run_vo: miDef("Vertikale Oszillation", "avg_vertical_oscillation_mm", "cm", 1, 3, "vo", "Auf und Ab pro Schritt. Körperbau, Tempo und Messposition beeinflussen den Wert.", 0.1),
  run_step: miDef("Schrittlänge", "avg_step_length_mm", "cm", 1, 20, "sl", "Tempo, Körpergröße und Schrittfrequenz beeinflussen die Länge. Verglichen werden nur deine eigenen Läufe.", 0.1),
  run_balance: miDef("Bodenkontaktbalance", "avg_balance_pct", "%", 1, 0.5, "balance", "Anteil laut Sensor. Eine Abweichung kann auch durch Kurven oder einen geneigten Weg entstehen. Aus ihr lässt sich keine Verletzung ableiten."),
  run_power: miDef("Laufleistung", "avg_power_w", "W", 0, 5, "power", "Laufwatt hängen auch von Gewicht, Wind, Steigung und Sensor ab. Bei einem Gerätewechsel sind Vergleiche eingeschränkt."),
  ride_cadence: miDef("Trittfrequenz", "avg_cadence", "U/min", 0, 3, "cad", "Gangwahl, Widerstand und Steigung bestimmen den Rhythmus mit. Verglichen werden Fahrten bei ähnlicher Leistung."),
  swim_swolf: miDef("SWOLF", "avg_swolf", "", 1, 1, null, "Sekunden plus Züge pro Bahn. Abstoß, Schwimmstil und Bahnlänge beeinflussen den Wert. Die Uhr erkennt den Stil nicht zuverlässig."),
  swim_stroke: miDef("Zugfrequenz", "avg_stroke_rate", "Züge/min", 0, 2, null, "Tempo, Stil und die Zählweise der Uhr beeinflussen den Wert."),
};

function miBand(bands, v) {
  for (const b of bands) if (v < b[1]) return b;
  return bands[bands.length - 1];
}

// Skala für den Farbbalken. fmt(x) schreibt eine Grenze als Text (mit
// Einheit), opts.span(von, bis) einen Bereich ("6,1–7,5 %"). Daraus wird je
// Farbe ein Hinweis wie "gut: 6,1–7,5 %", den die Detailansicht beim
// Zeigen/Antippen eines Farbabschnitts anzeigt. Der erste und letzte
// Bereich sind nach außen offen ("unter …", "ab …").
function miScale(bands, v, fmt, opts = {}) {
  const below = opts.below || "unter", above = opts.above || "ab";
  const span = opts.span || ((lo, hi) => `${fmt(lo)}–${fmt(hi)}`);
  const last = bands.length - 1;
  const range = (b, i) => !fmt ? ""
    : last === 0 ? span(b[0], b[1])
    : i === 0 ? `${below} ${fmt(b[1])}`
    : i === last ? `${above} ${fmt(b[0])}`
    : span(b[0], b[1]);
  return {
    bands: bands.map((b, i) => {
      const r = range(b, i);
      return { from: b[0], to: b[1], level: b[2], word: b[3] || "", range: r, text: [b[3], r].filter(Boolean).join(": ") };
    }),
    min: bands[0][0], max: bands[last][1], value: v,
  };
}

function miUnit(def) {
  return def.unit ? " " + def.unit : "";
}

function miValueText(def, v) {
  return `${miFmt(v * (def.scale || 1), def.dec)}${miUnit(def)}`;
}

function miPaceSec(w) {
  if (w.pace_min_per_km) return paceToSeconds(w.pace_min_per_km);
  if (w.pace_min_per_100m) return paceToSeconds(w.pace_min_per_100m);
  return null;
}

// Frühere Einheiten derselben Art (Sportart, Indoor/Outdoor, Becken/Freiwasser)
// mit diesem Wert - wenn genug, nur die mit ähnlichem Tempo.
function miBaseline(w, all, valueOf, { pace = false, similar = null } = {}) {
  if (!w || !w._date || !Array.isArray(all)) return null;
  const t = w._date.getTime();
  const before = all.filter(o => o && o.file !== w.file && !o.is_summary && o._date
    && o._date.getTime() < t && t - o._date.getTime() <= MI_BASE_DAYS * MI_DAY_MS
    && (typeof sameComparisonGroup !== "function" || sameComparisonGroup(w, o)) && valueOf(o) != null)
    .sort((a, b) => b._date - a._date);
  // Intervalle nie gegen lockere Dauerläufe stellen: ohne ähnliches Tempo nur
  // gegen andere Einheiten mit ähnlichen Abschnitten (work-segments.js).
  const kind = typeof sameWorkKind === "function" ? sameWorkKind : null;
  let pool = null, similarPace = false;
  const near = similar || (pace ? miSimilarPace(w) : null);
  if (near) {
    const sim = before.filter(o => (!kind || kind(w,o)) && near(o));
    if (sim.length >= MI_BASE_MIN) { pool = sim; similarPace = true; }
  }
  if (!pool) {
    if (similar) return null; // ohne ähnliche Einheiten wäre der Vergleich hier sinnlos
    pool = kind ? before.filter(o => kind(w, o)) : before;
    if (pool.length < MI_BASE_MIN) return null;
  }
  pool = pool.slice(0, MI_BASE_MAX);
  const vals = pool.map(valueOf);
  return { avg: vals.reduce((a, b) => a + b, 0) / vals.length, n: vals.length, similarPace };
}

function miSimilarPace(w) {
  const sec = miPaceSec(w);
  if (sec != null) {
    const tol = w.pace_min_per_100m ? 8 : 20; // s/100 m bzw. s/km
    return o => { const s = miPaceSec(o); return s != null && Math.abs(s - sec) <= tol; };
  }
  if (w.speed_kmh != null) return o => o.speed_kmh != null && Math.abs(o.speed_kmh - w.speed_kmh) <= w.speed_kmh * 0.1;
  return null;
}

const MI_UNIT_WORD = { Laufen: ["Läufe", "Lauf"], Rad: ["Radeinheiten", "Radeinheit"], Schwimmen: ["Schwimmeinheiten", "Schwimmeinheit"] };

function miBaseText(w, base, valueText, simWord = "ähnlichem Tempo") {
  const g = typeof sportGroup === "function" ? sportGroup(w.sport) : w.sport;
  const word = (MI_UNIT_WORD[g] || ["Einheiten"])[0];
  return base.similarPace
    ? `sonst Ø ${valueText} (${base.n} ${word} mit ${simWord})`
    : `sonst Ø ${valueText} (letzte ${base.n} ${word}, Tempo unterschiedlich)`;
}

// Vergleich mit sich selbst: better/worse/same oder neutral more/less.
function miCompare(def, v, base, w, simWord) {
  if (!base) return null;
  const diff = v - base.avg;
  const baseText = miBaseText(w, base, miValueText(def, base.avg), simWord);
  if (Math.abs(diff) < def.noise) return { dir: "same", delta: 0, text: "wie sonst", baseText };
  const up = diff > 0;
  if (!def.better) return { dir: up ? "more" : "less", delta: diff, text: up ? "höher als sonst" : "niedriger als sonst", baseText };
  const good = def.better === "higher" ? up : !up;
  return { dir: good ? "better" : "worse", delta: diff, text: good ? "besser als sonst" : "schlechter als sonst", baseText };
}

function miMedian(values) {
  const a = [...values].sort((a,b) => a-b), mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid-1] + a[mid]) / 2;
}

function miTerrain(w) {
  const grades = w.stream?.grade?.filter(Number.isFinite) || [];
  if (grades.length >= 10) {
    const mean = a => a.reduce((x,y) => x+y,0) / a.length;
    return { slope:mean(grades), rough:mean(grades.map(Math.abs)), source:"Steigung" };
  }
  if (!w._work && w.distance_km > 0 && Number.isFinite(w.elevation_gain_m)) {
    return { slope:0, rough:w.elevation_gain_m / w.distance_km / 10, source:"Anstieg/km" };
  }
  return null;
}

function miTerrainText(w) {
  const t = miTerrain(w);
  if (!t) return "Steigung unbekannt";
  return t.source === "Steigung" ? "Ø Steigung " + miFmt(t.slope,1) + " %" : miFmt(t.rough*10,1) + " Höhenmeter/km";
}

function miSimilarTerrain(a,b) {
  return !a || !b ? a === b : a.source === b.source &&
    Math.abs(a.slope-b.slope) <= 1 && Math.abs(a.rough-b.rough) <= 1;
}

// Markierte Gehabschnitte einschließlich gemischter Messfenster auslassen.
// Bei bekannten Lauf-Geh-Einheiten ohne Trennsignal keine Technikskala.
function miTechniqueView(w) {
  const s = w.stream;
  const plan = miPlan(w);
  const text = [w.title, plan?.title, plan?.description, JSON.stringify(plan?.steps)].join(" ");
  const mixed = /gehpaus|lauf[- /]+geh|laufen und gehen|run.walk|im Wechsel.*gehen/i.test(text)
    || (plan?.steps || []).some(x => /\bgehen\b/i.test(JSON.stringify(x)));
  const walking = s?.walk?.includes(1);
  if (!walking && !mixed) return w;
  if (!walking && mixed && !s?.walk?.includes(0)) return {...w, _mixed:true};
  const indices = [];
  s?.walk?.forEach((x,i) => { if (x === 0 && s.speed?.[i] > 0) indices.push(i); });
  if (indices.length < 10) return {...w, _mixed:true};
  const mean = key => {
    const vals = indices.map(i => s[key]?.[i]).filter(v => Number.isFinite(v) && v > 0);
    return vals.length >= indices.length / 2 ? vals.reduce((a,b) => a+b,0) / vals.length : null;
  };
  const v = {...w, _runningOnly:true, pace_min_per_km:secondsToPace(1000/mean("speed")),
    stream:{...s, grade:indices.map(i => s.grade?.[i])}};
  for (const [id,d] of Object.entries(MI_DEFS)) if (id.startsWith("run_")) v[d.key] = mean(d.stream);
  return v;
}

function miTechniquePeers(w, all, sport) {
  const ride = sport === "Rad", swim = sport === "Schwimmen";
  const pace = miSimilarPace(w), terrain = miTerrain(w);
  const intensity = miPlan(w)?.intensity;
  if (!w._date || w._mixed || (ride ? !(w.avg_power_w > 0) : !pace) ||
      (swim && (!(w.pool_length_m > 0) || w.sub_sport === "Freiwasser"))) return [];
  return all.filter(o => o && o.sport === w.sport && !o.is_summary && o._date < w._date &&
    w._date-o._date <= MI_DAY_MS * MI_BASE_DAYS && (!w.file || w.file !== o.file) &&
    (typeof sameComparisonGroup !== "function" || sameComparisonGroup(w,o)) &&
    (typeof sameWorkKind !== "function" || sameWorkKind(w,o)))
    .sort((a,b) => b._date-a._date)
    .map(o => sport === "Laufen" ? miTechniqueView(o) : o)
    .filter(o => {
      const other = miPlan(o)?.intensity;
      if (o._mixed || (intensity && other && intensity !== other)) return false;
      if (w.duration_min && o.duration_min && Math.abs(o.duration_min/w.duration_min-1) > 0.35) return false;
      if (swim) return pace(o) && o.pool_length_m === w.pool_length_m && o.sub_sport === w.sub_sport;
      if (!miSimilarTerrain(terrain, miTerrain(o))) return false;
      return ride ? Math.abs(o.avg_power_w/w.avg_power_w-1) <= 0.07 : pace(o);
    });
}

function miFromDef(id,w,peers) {
  const def = MI_DEFS[id], v = w[def.key];
  const valid = x => Number.isFinite(x) && x > 0 && (id !== "run_balance" || x < 100);
  if (!valid(v)) return null;
  const values = peers.map(o => o[def.key]).filter(valid).slice(0, MI_BASE_MAX);
  const n = values.length;
  const item = {id, label:def.label, value:v, valueText:miValueText(def,v), explain:def.explain,
    level:"i1", verdict:"Keine Referenz", scale:null, compare:null,
    rangeText:w._mixed ? "Laufen und Gehen nicht trennbar" : n + " von mindestens " + MI_BASE_MIN + " vergleichbaren Einheiten"};
  if (w._wholePhases) item.rangeText = "Gesamtwert mit Nebenphasen";
  else if (id.startsWith("swim_")) item.rangeText += w.pool_length_m > 0 ? " · " + w.pool_length_m + " m pro Bahn" : " · Bahnlänge unbekannt";
  if (n < MI_BASE_MIN) return item;
  const center = miMedian(values);
  const width = Math.max(def.noise, 2 * miMedian(values.map(x => Math.abs(x-center))));
  const delta = v-center;
  const words = ["deutlich niedriger","niedriger","im eigenen Bereich","höher","deutlich höher"];
  const precision = 10 ** def.dec * def.scale;
  const cuts = [-3,-2,-1,1,2,3].map(x => Math.round((center+x*width)*precision)/precision);
  const bands = words.map((word,i) => [cuts[i],cuts[i+1],i===2?"personal":"ok",word]);
  const band = miBand(bands,Math.round(v*precision)/precision);
  const fmt = x => miValueText(def,x);
  return {...item, level:band[2], verdict:band[3], scale:miScale(bands,v,fmt),
    rangeText:`Persönlicher Bereich ${fmt(cuts[2])} bis unter ${fmt(cuts[3])}${id.startsWith("swim_") ? " · "+w.pool_length_m+" m pro Bahn" : ""}`,
    compare:{dir:delta===0?"same":delta>0?"more":"less", delta,
      text:(delta>0?"+":"")+(def.unit === "%" ? miFmt(delta,def.dec)+" Prozentpunkte" : fmt(delta)), baseText:`Median ${fmt(center)} · ${n} vergleichbare Einheiten`},
    tip:"Der Bereich beruht auf deiner üblichen Streuung. Abweichungen sind keine Techniknoten."};
}

function miIntervals(w) {
  return w._wholePhases || w._work?.mode === "interval" && w._work.segments?.length !== 1;
}

// Gleich schnelle Abschnitte im ersten und letzten Drittel, keine Pausen.
function miRunChange(w) {
  const s = w.stream;
  if (!s?.t?.length || !s.gct || !s.speed || w._mixed || w._runningOnly || miIntervals(w) || !(w.duration_min >= 30)) return null;
  const points = s.t.map((t,i) => ({t,g:s.gct[i],v:s.speed[i],c:s.cad?.[i],grade:s.grade?.[i]}))
    .filter(p => p.v > 0 && p.g > 0);
  if (points.length < 40) return null;
  const begin = points[0].t, span = points.at(-1).t-begin;
  if (span < 1500) return null;
  const speed = miMedian(points.map(p => p.v));
  const steady = points.filter(p => Math.abs(p.v/speed-1) <= 0.05);
  if (steady.length < points.length*0.7) return null;
  const a = steady.filter(p => p.t <= begin+span/3), b = steady.filter(p => p.t >= begin+2*span/3);
  if (Math.min(a.length,b.length) < 10) return null;
  const terrain = rows => miTerrain({stream:{grade:rows.map(p => p.grade)}});
  if (!miSimilarTerrain(terrain(a),terrain(b))) return null;
  const med = (rows,key) => Math.round(miMedian(rows.map(p => p[key])));
  const cad = [...a,...b].every(p => p.c > 0) ? ` · Kadenz ${med(a,"c")} → ${med(b,"c")} spm` : "";
  return `Erstes → letztes Drittel bei ähnlichem Tempo · ${med(a,"g")} → ${med(b,"g")} ms${cad}${terrain(a) ? "" : " · Steigung unbekannt"}. Allein kein Ermüdungsnachweis.`;
}

function miPlan(w) {
  if (!w._date || typeof plannedWorkouts === "undefined" || typeof localDateStr !== "function") return null;
  const key = localDateStr(w._date);
  const plans = plannedWorkouts.filter(x => x.date === key && x.sport === w.sport && x.status !== "uebersprungen");
  return plans.length === 1 ? plans[0] : null;
}

function miPlannedIntensity(w) {
  return w._work ? null : miPlan(w)?.intensity || null;
}

// Puls in Zonen - dieselben Zonen wie auf der Garmin-Uhr (hrZoneTable in
// js/analytics/zones.js), sonst Garmins Standard (% der max. Herzfrequenz).
const MI_HR_ZONE_WORDS = ["unter Zone 1 · sehr locker", "Zone 1 · sehr locker", "Zone 2 · locker (Grundlage)", "Zone 3 · mittel", "Zone 4 · hart (Schwelle)", "Zone 5 · sehr hart"];
function miHrZone(w, profile, all) {
  if (!w.avg_hr || typeof hrZoneTable !== "function") return null;
  const t = hrZoneTable(w.sport, { workout: w, workouts: all, profile });
  if (!t) return null;
  const L = t.lows;
  const avg = Math.round(w.avg_hr);
  const zone = hrZoneOf(avg, L);
  const top = Math.max(L[4] + 15, t.max || 0, avg + 1);
  const bot = Math.min(L[0] - 15, avg - 1);
  const bands = [[bot, L[1], "i1", MI_HR_ZONE_WORDS[1]], [L[1], L[2], "i2", MI_HR_ZONE_WORDS[2]], [L[2], L[3], "i3", MI_HR_ZONE_WORDS[3]], [L[3], L[4], "i4", MI_HR_ZONE_WORDS[4]], [L[4], top, "i5", MI_HR_ZONE_WORDS[5]]];
  const planned = miPlannedIntensity(w);
  let plan = null;
  if (planned === "leicht" && zone >= 3) plan = { level: "warn", text: "härter als geplant (locker geplant)" };
  else if (planned === "leicht") plan = { level: "good", text: "passt zum Plan (locker)" };
  else if (planned === "mittel" && zone >= 5) plan = { level: "warn", text: "härter als geplant (mittel geplant)" };
  else if (planned === "mittel" && zone <= 1) plan = { level: "ok", text: "lockerer als geplant" };
  else if (planned) plan = { level: "good", text: `passt zum Plan (${planned})` };
  // Zeit je Zone (von der Uhr oder aus der Pulskurve)
  const mins = typeof hrZoneMinutes === "function" ? hrZoneMinutes(w, L, { allowEstimate: false }) : null;
  const sum = mins ? mins.reduce((x, y) => x + y, 0) : 0;
  let timeText = "";
  if (mins && sum > 0 && (w.stream || (w.hr_zones && w.hr_zones.time_s))) {
    const parts = mins.map((m, i) => ({ i, p: Math.round(m / sum * 100) })).filter(x => x.p >= 1)
      .sort((x, y) => y.p - x.p).map(x => `${x.i === 0 ? "unter Z1" : "Z" + x.i} ${x.p} %`);
    if (parts.length) timeText = ` · Zeit: ${parts.join(", ")}`;
  }
  // Kurze Intervalle: der Puls braucht 1-2 Minuten, bis er oben ist - der Ø
  // wirkt dadurch zu niedrig, die Spitze zeigt die Anstrengung besser.
  const peak = w._work && w._work.mode === "interval" && w._work.avgSeg_s < 300 ? workPeakHr(w._work) : null;
  const peakText = peak ? ` · Spitze je Abschnitt Ø ${peak} bpm (Zone ${hrZoneOf(peak, L)}), der Puls hinkt bei kurzen Intervallen hinterher` : "";
  const zText = zone === 0 ? "unter Zone 1" : `Zone ${zone}`;
  return {
    id: "hr_zone", label: "Puls-Intensität", value: avg, valueText: `Ø ${Math.round(avg)} bpm · ${zText}`,
    level: zone <= 1 ? "i1" : `i${zone}`, verdict: MI_HR_ZONE_WORDS[zone], plan,
    rangeText: `Zone 2 (Grundlage): ${L[1]}–${L[2] - 1} bpm${peakText}${timeText}`,
    scale: miScale(bands, avg, x => `${Math.round(x)} bpm`, { span: (lo, hi) => `${Math.round(lo)}–${Math.round(hi) - 1} bpm` }),
    compare: null,
    explain: `Wie anstrengend die Einheit im Schnitt war – in denselben Pulszonen wie auf deiner Uhr (${t.source === "garmin" ? "von Garmin übernommen" : "Garmin-Standard: Prozent deiner maximalen Herzfrequenz"}). Der Großteil des Trainings (etwa 80 %) sollte locker in Zone 1–2 sein, damit die Ausdauer wächst, ohne dich zu ermüden.`,
    tip: plan && plan.level === "warn"
      ? "Lockere Einheiten wirklich locker halten: Tempo rausnehmen, am Berg gehen oder leichter treten. Ein Puls-Alarm auf der Uhr hilft."
      : "Passt. Halte die lockeren Tage locker, dann hast du für die harten Einheiten genug Kraft.",
  };
}

// Puls bei ähnlichem Tempo (Laufen/Schwimmen) bzw. ähnlicher Leistung (Rad):
// Unterschiede sind beschreibend, kein Fitnessurteil.
function miHrAtPace(w, all) {
  if (!w.avg_hr) return null;
  const g = typeof sportGroup === "function" ? sportGroup(w.sport) : w.sport;
  let similar = null, simWord = "ähnlichem Tempo";
  const power = w.normalized_power_w ?? w.avg_power_w;
  if (g === "Rad" && power) {
    const key = w.normalized_power_w ? "normalized_power_w" : "avg_power_w";
    similar = o => o[key] > 0 && Math.abs(o[key] - power) <= power * 0.07 &&
      (!w.duration_min || !o.duration_min || Math.abs(o.duration_min/w.duration_min-1) <= 0.35);
    simWord = "ähnlicher Leistung";
  } else if (g === "Laufen") {
    const pace = miSimilarPace(w), terrain = miTerrain(w);
    similar = pace && (o => pace(o) && miSimilarTerrain(terrain,miTerrain(o)) &&
      (!w.duration_min || !o.duration_min || Math.abs(o.duration_min/w.duration_min-1) <= 0.35) &&
      (g !== "Laufen" || miTechniqueView(o) === o));
  }
  if (!similar) return null;
  // Puls nur mit gleichartigen Einheiten vergleichen (kurze Intervalle: der
  // Puls erreicht seinen Endwert gar nicht erst).
  const base = miBaseline(w, all, o => ((typeof sameWorkKind !== "function" || sameWorkKind(w, o)) && o.avg_hr) || null, { similar });
  if (!base) return null;
  const def = { unit: "bpm", dec: 0, better: null, noise: 2 };
  const cmp = miCompare(def, w.avg_hr, base, w, simWord);
  const diff = Math.round(w.avg_hr) - Math.round(base.avg); // passt zu den gezeigten, gerundeten Werten
  return {
    id: "hr_at_pace", label: g === "Rad" && power ? "Puls bei ähnlicher Leistung" : "Puls bei ähnlichem Tempo",
    value: w.avg_hr, valueText: `Ø ${Math.round(w.avg_hr)} bpm (${diff > 0 ? "+" : ""}${diff})`,
    level:"ok", verdict:null, rangeText:null, scale:null, compare:cmp,
    explain:"Temperatur, Dauer, Tagesform und Flüssigkeit beeinflussen den Puls. Ein einzelner Unterschied belegt keine Formänderung.",
  };
}

// Puls-Drift (aerobe Entkopplung): steigt der Puls in der zweiten Hälfte bei
// gleichem Tempo/gleicher Leistung? Nur bei gleichmäßigen Einheiten ab 40 min.
function miDecoupling(w) {
  const s = w.stream;
  if (!s || !Array.isArray(s.t) || !Array.isArray(s.hr) || !w.duration_min || w.duration_min < 40) return null;
  const g = typeof sportGroup === "function" ? sportGroup(w.sport) : w.sport;
  if (g !== "Laufen" && g !== "Rad") return null;
  if (miPlan(w)?.intensity === "hart" || miIntervals(w) || s.walk?.includes(1)) return null;
  if (g === "Laufen" && miTechniqueView(w)._mixed) return null;
  const usePower = g === "Rad" && Array.isArray(s.power) && s.power.filter(v => v != null).length > s.t.length * 0.5;
  if (g === "Rad" && !usePower) return null;
  const out = usePower ? s.power : s.speed;
  if (!Array.isArray(out)) return null;
  const pts = [];
  const startT = w._work ? s.t[0] : s.t[0] + (s.t[s.t.length - 1] - s.t[0]) * 0.1; // ersten 10 % = Einlaufen/-fahren
  for (let i = 0; i < s.t.length; i++) {
    const o = out[i], h = s.hr[i];
    if (s.t[i] < startT || o == null || h == null || h < 60 || (usePower ? o < 30 : o < 1)) continue;
    pts.push({ o, h, grade:s.grade?.[i], t:s.t[i] });
  }
  if (pts.length < 40) return null;
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const outs = pts.map(p => p.o), avgO = mean(outs);
  const cv = Math.sqrt(mean(outs.map(o => (o - avgO) ** 2))) / avgO;
  if (cv > (usePower ? 0.35 : 0.2)) return null; // Intervalle/Stopps: Drift sagt nichts
  const half = Math.floor(pts.length / 2);
  if (pts.at(-1).t-pts[0].t < 1800 || Math.abs(mean(outs.slice(0,half))/mean(outs.slice(half))-1) > 0.05) return null;
  const grade = rows => miTerrain({stream:{grade:rows.map(p => p.grade)}});
  if (!usePower && !miSimilarTerrain(grade(pts.slice(0,half)),grade(pts.slice(half)))) return null;
  const ef = arr => mean(arr.map(p => p.o)) / mean(arr.map(p => p.h));
  const ef1 = ef(pts.slice(0, half)), ef2 = ef(pts.slice(half));
  const pct = (ef1 - ef2) / ef1 * 100;
  const bands = [[-15,-5,"ok","negative Drift"],[-5, 5, "i2", "stabil"], [5, 10, "ok", "leichte Drift"], [10, 25, "warn", "deutliche Drift"]];
  const v = Math.max(-10, Math.min(24.9, pct));
  const band = miBand(bands, v);
  return {
    id: "decoupling", label: "Puls-Drift", value: pct, valueText: `${pct >= 0 ? "+" : ""}${miFmt(pct, 1)} %`,
    level: band[2], verdict: band[3],
    rangeText: "Orientierung bei gleichmäßiger Belastung",
    scale: miScale(bands, v, x => `${miFmt(x, 0)} %`, { span: (lo, hi) => `${miFmt(lo, 0)}–${miFmt(hi, 0)} %` }), compare: null,
    explain: `Wie stark dein Puls in der zweiten Hälfte steigt, obwohl ${usePower ? "die Leistung" : "das Tempo"} gleich bleibt. Die Grenzen sind Näherungswerte. Zu schnelles Angehen, Hitze oder zu wenig Trinken erhöhen die Drift.`,
    tip: pct >= 5
      ? "Ruhiger anfangen und unterwegs trinken. Viele lockere, lange Einheiten verbessern die Ausdauerbasis – dann sinkt die Drift."
      : "Vergleiche ähnliche Dauer, Temperatur und Belastung.",
  };
}

// Rad mit Leistung: Intensität (NP ÷ FTP) und Gleichmäßigkeit (NP ÷ Ø Leistung).
function miRidePower(w, profile) {
  const list = [];
  const np = w.normalized_power_w, ap = w.avg_power_w;
  const ftp = profile && Number(profile.ftpWatts);
  if (ftp && (np || ap)) {
    const iF = (np || ap) / ftp;
    const bands = [[0.4, 0.75, "i2", "locker / Grundlage"], [0.75, 0.85, "i3", "zügig (Tempo)"], [0.85, 0.95, "i4", "hart (Schwelle)"], [0.95, 1.05, "i5", "sehr hart"], [1.05, 1.3, "i5", "maximal"]];
    const band = miBand(bands, Math.min(1.29, Math.max(0.4, iF)));
    const planned = miPlannedIntensity(w);
    const plan = planned === "leicht" && iF > 0.8 ? { level: "warn", text: "härter als geplant (locker geplant)" }
      : planned === "leicht" ? { level: "good", text: "passt zum Plan (locker)" }
      : planned ? { level: "good", text: `geplant: ${planned}` } : null;
    const kg = profile && Number(profile.weightKg);
    list.push({
      id: "ride_if", label: "Intensität (% FTP)", value: iF,
      valueText: `${Math.round(iF * 100)} % FTP${kg && ap ? ` · ${miFmt(ap / kg, 2)} W/kg` : ""}`,
      level: band[2], verdict: band[3], plan,
      rangeText: "Orientierung anhand deiner Rad-FTP",
      scale: miScale(bands, Math.min(1.29, Math.max(0.4, iF)), x => `${Math.round(x * 100)} % FTP (${Math.round(x * ftp)} W)`,
        { span: (lo, hi) => `${Math.round(lo * 100)}–${Math.round(hi * 100)} % FTP (${Math.round(lo * ftp)}–${Math.round(hi * ftp)} W)` }), compare: null,
      explain: "Wie hart die Fahrt war, gemessen an deiner FTP (der Leistung, die du etwa eine Stunde halten kannst). Für eine Mitteldistanz fährt man meist 75–83 % FTP, damit der Lauf danach noch geht.",
      tip: iF > 0.85 && (!planned || planned === "leicht") ? "Lange, lockere Fahrten unter 75 % FTP halten – das trainiert die Ausdauer, ohne zu ermüden." : "Passt.",
    });
  }
  if (np && ap && ap > 0) {
    const vi = np / ap;
    const bands = [[1, 1.05, "ok", "sehr gleichmäßig"], [1.05, 1.1, "ok", "gleichmäßig"], [1.1, 1.2, "i1", "wechselnd"], [1.2, 1.5, "i1", "stark wechselnd"]];
    const v = Math.min(1.49, vi);
    const band = miBand(bands, v);
    list.push({
      id: "ride_vi", label: "Gleichmäßigkeit", value: vi, valueText: `${miFmt(vi, 2)} (NP ÷ Ø Leistung)`,
      level: band[2], verdict: band[3],
      rangeText: "abhängig von Streckenprofil und Trainingsziel",
      scale: miScale(bands, v, x => miFmt(x, 2)), compare: null,
      explain: "Wie gleichmäßig du getreten hast. 1,00 heißt völlig gleichmäßig. Im Triathlon spart gleichmäßiges Fahren Kraft für den Lauf. Bei Intervallen oder im Hügelland ist ein höherer Wert normal.",
    });
  }
  return list;
}

// Schwimmen: Tempo im Verhältnis zur CSS (Schwellentempo) + Vergleich.
function miSwimPace(w, all, profile) {
  const sec = w.pace_min_per_100m ? paceToSeconds(w.pace_min_per_100m) : null;
  if (sec == null) return null;
  const css = profile && profile.swimCss ? paceToSeconds(String(profile.swimCss)) : null;
  const base = miBaseline(w, all.filter(o => o && o.pool_length_m === w.pool_length_m && o.sub_sport === w.sub_sport), o => (o.pace_min_per_100m ? paceToSeconds(o.pace_min_per_100m) : null));
  const cmpDef = { unit: "", dec: 0, better: null, noise: 2 };
  let compare = null;
  if (base) {
    compare = miCompare(cmpDef, sec, base, w);
    compare.text = compare.dir === "same" ? "wie sonst" : compare.delta > 0 ? "langsamer" : "schneller";
    compare.baseText = `sonst Ø ${secondsToPace(base.avg)} min/100 m (letzte ${base.n} Schwimmeinheiten)`;
  }
  if (!css) {
    if (!compare) return null;
    return { id: "swim_pace", label: "Schwimmtempo", value: sec, valueText: `${w.pace_min_per_100m} min/100 m`, level: "ok", verdict: null, rangeText: "Tipp: CSS im Profil eintragen für eine Einordnung", scale: null, compare,
      explain: "Dein Tempo pro 100 m im Vergleich zu früheren Einheiten.", tip: "Mit einem CSS-Test weißt du, welches Tempo für dich locker, mittel oder hart ist." };
  }
  const d = sec - css;
  const bands = [[-20, -2, "i5", "schneller als CSS"], [-2, 6, "i4", "Schwelle (CSS)"], [6, 15, "i3", "zügig / Ausdauer"], [15, 40, "i2", "locker"]];
  const v = Math.max(-20, Math.min(39, d));
  const band = miBand(bands, v);
  return {
    id: "swim_pace", label: "Schwimmtempo", value: sec, valueText: `${w.pace_min_per_100m} min/100 m (${d >= 0 ? "+" : "−"}${Math.abs(Math.round(d))} s zur CSS)`,
    level: band[2], verdict: band[3],
    rangeText: `deine CSS: ${secondsToPace(css)} min/100 m`,
    // Grenzen als echtes Tempo (CSS + Abstand): kleiner = schneller
    scale: miScale(bands, v, x => `${secondsToPace(css + x)} min/100 m`,
      { below: "schneller als", above: "langsamer als", span: (lo, hi) => `${secondsToPace(css + lo)}–${secondsToPace(css + hi)} min/100 m` }), compare,
    explain: "Die CSS ist dein Schwellentempo: so schnell kannst du etwa 30 Minuten schwimmen. Lockeres Ausdauerschwimmen liegt etwa 10–15 Sekunden pro 100 m darüber. Pausen am Beckenrand zählen nicht mit, wenn die Uhr Bahnen oder Runden aufgezeichnet hat.",
    tip: d < 6 ? "Viel Tempo heute – gönn dir in der nächsten Einheit ruhige Technikbahnen." : "Passt für eine Ausdauereinheit.",
  };
}

// Aerober Trainingseffekt von Garmin (0-5): was die Einheit bewirkt hat.
function miTrainingEffect(w) {
  if (w.aerobic_te == null) return null;
  const bands = [[0, 1, "i1", "keine Wirkung"], [1, 2, "i2", "Erholung"], [2, 3, "i3", "erhaltend"], [3, 4, "i4", "verbessernd"], [4, 5, "i5", "stark verbessernd"], [5, 5.01, "i5", "sehr hohe Belastung"]];
  const band = miBand(bands, Math.min(5, w.aerobic_te));
  const planned = miPlannedIntensity(w);
  const plan = planned === "leicht" && w.aerobic_te >= 3.5 ? { level: "warn", text: "für eine lockere Einheit recht hoch" } : null;
  return {
    id: "aerobic_te", label: "Trainingseffekt (aerob)", value: w.aerobic_te, valueText: `${miFmt(w.aerobic_te, 1)} von 5`,
    level: band[2], verdict: band[3], plan,
    rangeText: "locker: 2–3 · Reiz für mehr Ausdauer: 3–4",
    scale: miScale(bands.slice(0, 5), Math.min(4.99, w.aerobic_te), x => miFmt(x, 1)), compare: null,
    explain: "Garmins Einschätzung, wie stark die Einheit deine Ausdauer anregt. Lockere Tage liegen bei 2–3, Schlüsseleinheiten bei 3–4. Werte über 4 brauchen danach mehr Erholung.",
    tip: plan ? "Lockere Tage dürfen sich leicht anfühlen – genau dann wirken die harten Tage besser." : "Passt.",
  };
}

// Trainingsbelastung (Block "Trainingsbelastung" der Detailansicht): TRIMP,
// TRIMP/Min., Stress-Score und Ø Herzfrequenzreserve aus
// computeTrainingLoadStats (js/analytics/workout-profile.js), jeweils mit
// Farbskala, Vergleich mit früheren Einheiten derselben Art und Erklärung.
// TRIMP pro Minute bei einem bestimmten Anteil der Herzfrequenzreserve
// (Formel wie in computeTrainingLoadStats) - so passen die Grenzen genau zu
// den Pulszonen.
const miTrimpRate = r => r * 0.64 * Math.exp(1.92 * r);

function workoutLoadInsights(w, all, profile) {
  if (!w || typeof computeTrainingLoadStats !== "function") return [];
  const stats = computeTrainingLoadStats(w);
  if (!stats) return [];
  all = all || (typeof ALL !== "undefined" ? ALL : []);
  profile = profile || (typeof athleteProfile !== "undefined" ? athleteProfile : {}) || {};
  const max = Number(profile.maxHr), rest = Number(profile.restingHr);
  const g = typeof sportGroup === "function" ? sportGroup(w.sport) : w.sport;
  const word = (MI_UNIT_WORD[g] || ["Einheiten"])[0];

  // Vergleich: für alle (auch diese Einheit) nur aus Ø-Puls und Dauer
  // gerechnet - frühere Einheiten haben meist keine Sekundendaten geladen,
  // so wird nicht Äpfel mit Birnen verglichen.
  const plainStats = o => { try { return computeTrainingLoadStats({ ...o, stream: null }); } catch (e) { return null; } };
  const mine = plainStats(w);
  const cmp = (key, dec, rel) => {
    if (!mine) return null;
    const base = miBaseline(w, all, o => { const st = plainStats(o); return st ? st[key] : null; });
    if (!base) return null;
    const diff = mine[key] - base.avg;
    const baseText = `sonst Ø ${miFmt(base.avg, dec)} (letzte ${base.n} ${word})`;
    if (Math.abs(diff) < Math.max(rel * base.avg, Math.pow(10, -dec))) return { dir: "same", delta: 0, text: "wie sonst", baseText };
    return { dir: diff > 0 ? "more" : "less", delta: diff, text: diff > 0 ? "mehr als sonst" : "weniger als sonst", baseText };
  };
  const make = (id, label, value, valueText, bands, fmt, span, rangeText, explain, tip, compare) => {
    const band = miBand(bands, value);
    return { id, label, value, valueText, level: band[2], verdict: band[3], rangeText,
      scale: miScale(bands, Math.min(bands[bands.length - 1][1] - 1e-6, Math.max(bands[0][0], value)), fmt, { span }),
      compare, explain, tip };
  };
  const out = [];

  const trimpBands = [[0, 50, "i1", "leicht"], [50, 120, "i2", "mittel"], [120, 200, "i3", "hoch"], [200, 300, "i4", "sehr hoch"], [300, 450, "i5", "extrem"]];
  out.push(make("load_trimp", "TRIMP", stats.trimp, String(stats.trimp), trimpBands,
    x => String(x), (lo, hi) => `${lo}–${hi}`,
    "Gesamtbelastung aus Dauer und Pulsreserve",
    "TRIMP (Trainingsimpuls) ist die gesamte Belastung der Einheit: Dauer mal Anstrengung. Harte Minuten zählen deutlich mehr als lockere – eine Minute in Zone 4 ungefähr doppelt so viel wie in Zone 2. So kann man ganz verschiedene Einheiten (kurz und hart, lang und locker) miteinander vergleichen.",
    stats.trimp >= 200
      ? "Eine große Belastung – plane danach einen lockeren Tag oder Ruhe ein, damit sich der Körper erholen kann."
      : "Betrachte die Belastung zusammen mit Erholung, Trainingsziel und deinem Befinden.",
    cmp("trimp", 0, 0.1)));

  const rates = [0.3, 0.6, 0.7, 0.8, 0.9, 1].map(miTrimpRate);
  const rateBands = [[rates[0], rates[1], "i1", "sehr locker"], [rates[1], rates[2], "i2", "locker (Grundlage)"], [rates[2], rates[3], "i3", "mittel"], [rates[3], rates[4], "i4", "hart"], [rates[4], rates[5], "i5", "sehr hart"]];
  out.push(make("load_trimp_min", "TRIMP / Min.", stats.trimpPerMin, miFmt(stats.trimpPerMin, 2), rateBands,
    x => miFmt(x, 2), (lo, hi) => `${miFmt(lo, 2)}–${miFmt(hi, 2)}`,
    `locker (Grundlage): ${miFmt(rates[1], 2)}–${miFmt(rates[2], 2)}`,
    "Wie viel Belastung pro Minute entstanden ist – also wie intensiv die Einheit im Schnitt war, unabhängig von ihrer Länge. Die Grenzen entsprechen den Pulszonen: Zone 2 (locker) liegt etwa bei 1,2–1,7.",
    stats.trimpPerMin >= rates[2]
      ? "Eine intensive Einheit. Solche Tage sind wertvoll, aber höchstens 2–3 pro Woche – die übrigen locker halten."
      : "Eine lockere Einheit – genau richtig für den Großteil deines Trainings (etwa 80 %).",
    cmp("trimpPerMin", 2, 0.05)));

  const stressBands = [[0, 25, "i1", "leicht"], [25, 30, "i2", "mittel"], [30, 35, "i3", "fordernd"], [35, 40, "i4", "hart"], [40, 60, "i5", "sehr hart"]];
  out.push(make("load_stress", "Herzfrequenz-Stress-Score", stats.stressScore, String(stats.stressScore), stressBands,
    x => String(x), (lo, hi) => `${lo}–${hi}`,
    "App-interner Vergleich aus Dauer und Puls",
    "Eine eigene Zahl dieser App: Sie verbindet, wie hoch dein Puls war, mit der Dauer. Die Dauer zählt dabei gedämpft, damit sehr lange lockere Einheiten nicht allein durch ihre Länge riesig werden. Gut, um deine eigenen Einheiten untereinander zu vergleichen – nicht mit Werten anderer Apps (z. B. TSS).",
    "Nutze ihn als schnellen Vergleich: Liegt eine „lockere“ Einheit plötzlich deutlich höher als sonst, warst du müder, es war heiß oder du warst schneller unterwegs als geplant.",
    cmp("stressScore", 0, 0.08)));

  // Bewusst ohne "Zone": die Pulszonen kommen von der Uhr (Puls-Intensität),
  // die Reserve ist eine eigene Kennzahl mit eigenen Grenzen.
  const hrrBands = [[30, 60, "i1", "sehr locker"], [60, 70, "i2", "locker"], [70, 80, "i3", "mittel"], [80, 90, "i4", "hart"], [90, 101, "i5", "sehr hart"]];
  const bpm = x => Math.round(rest + (max - rest) * x / 100);
  const hasHr = max > rest && rest > 0;
  out.push(make("load_hrr", "Ø Herzfrequenzreserve", stats.hrrPercent, `${miFmt(stats.hrrPercent, 0)} %`, hrrBands,
    x => hasHr ? `${Math.round(x)} % (${bpm(x)} bpm)` : `${Math.round(x)} %`,
    (lo, hi) => hasHr ? `${Math.round(lo)}–${Math.round(hi)} % (${bpm(lo)}–${bpm(hi)} bpm)` : `${Math.round(lo)}–${Math.round(hi)} %`,
    "Grundlage: 60–70 %",
    "Die Herzfrequenzreserve ist der Bereich zwischen deinem Ruhepuls (0 %) und deinem Maximalpuls (100 %). Der Wert zeigt, wo dein Puls im Schnitt in diesem Bereich lag. Weil dein Ruhepuls mit einfließt, liegen die Grenzen etwas anders als bei den Pulszonen deiner Uhr („Puls-Intensität“ weiter oben) – beides beschreibt dieselbe Einheit, nur mit einem anderen Maßstab.",
    stats.hrrPercent >= 70
      ? "Für lockere Einheiten unter 70 % bleiben – ein Puls-Alarm auf der Uhr hilft dabei."
      : "Gut für Grundlagentraining: Hier wächst die Ausdauer, ohne dass du dich stark ermüdest.",
    cmp("hrrPercent", 0, 0.03)));
  return out;
}

// Alle Einordnungen einer Einheit. chart: unter welchem Diagramm sie steht.
// Bei Intervallen zählen nur die Belastungsabschnitte (workView,
// js/analytics/work-segments.js) - für diese und alle Vergleichseinheiten.
// opts.whole: bewusst die ganze Einheit einordnen.
function workoutMetricInsights(w, all, profile, opts = {}) {
  if (!w) return [];
  all = all || (typeof ALL !== "undefined" ? ALL : []);
  profile = profile || (typeof athleteProfile !== "undefined" ? athleteProfile : {}) || {};
  if (opts.whole && typeof workSegments === "function" && workSegments(w,profile)) {
    // Beim bewussten Wechsel auf Gesamtwerte keine Technikreferenz aus gemischten Phasen.
    all = [];
    w = {...w, _wholePhases:true};
  } else if (typeof workView === "function") {
    w = workView(w, profile);
    all = all.map(o => (o ? workView(o, profile) : o));
  }
  const g = typeof sportGroup === "function" ? sportGroup(w.sport) : w.sport;
  const out = [];
  const add = (ins, chart) => { if (ins) out.push({ ...ins, chart }); };
  if (g === "Laufen" || w.sport_raw === "running") {
    const run = miTechniqueView(w);
    const peers = miTechniquePeers(run,all,"Laufen");
    const env = typeof runEnvironment === "function" ? runEnvironment(w) : w.sub_sport;
    const context = [run._runningOnly ? "Nur Laufphasen" : null, run.pace_min_per_km && run.pace_min_per_km+" min/km",
      env && env !== "unbekannt" ? env : "Umgebung unbekannt", miTerrainText(run),
      miPlan(w)?.intensity].filter(Boolean).join(" · ");
    for (const [id,chart] of Object.entries({run_cadence:"cad",run_gct:"gct",run_vr:"vr",run_vo:"vr",run_step:"cad",run_balance:"gct",run_power:"power"})) {
      const item = miFromDef(id,run,peers);
      if (item && id === "run_step" && profile.heightCm > 0) {
        item.rangeText += " · " + miFmt(item.value / (10*profile.heightCm)*100) + " % der Körpergröße";
      }
      if (item && id === "run_power" && profile.weightKg > 0) {
        item.rangeText += " · " + miFmt(item.value/profile.weightKg,2) + " W/kg mit Profilgewicht";
      }
      if (item && id === "run_gct") {
        item.rangeText += " · " + context;
        item.change = miRunChange(run);
      }
      add(item,chart);
    }
    if (!run._mixed && !run._runningOnly) add(miHrAtPace(w, all), "pace");
  } else if (g === "Rad") {
    add(miFromDef("ride_cadence",w,miTechniquePeers(w,all,g)), "cad");
    miRidePower(w, profile).forEach(ins => add(ins, "power"));
    add(miHrAtPace(w, all), (w.normalized_power_w ?? w.avg_power_w) ? "power" : "pace");
  } else if (g === "Schwimmen") {
    add(miSwimPace(w, all, profile), "pace");
    const peers = miTechniquePeers(w,all,g);
    add(miFromDef("swim_swolf", w, peers), "pace");
    add(miFromDef("swim_stroke", w, peers), "pace");
  }
  add(miHrZone(w, profile, all), "hrprofile");
  add(miDecoupling(w), "hr");
  add(miTrainingEffect(w), "hrprofile");
  return out;
}

// Eine Zeile je Wert für die KI ("Einordnung der Messwerte").
function workoutMetricInsightLines(w, all, profile) {
  return workoutMetricInsights(w, all, profile).map(ins => {
    const bits = [`${ins.label}: ${ins.valueText}`];
    if (ins.verdict) bits.push(`Bereich: ${ins.verdict}${ins.rangeText ? ` (${ins.rangeText})` : ""}`);

    if (ins.plan) bits.push(ins.plan.text);
    if (ins.compare) bits.push(`${ins.compare.text} – ${ins.compare.baseText}`);
    if (ins.change) bits.push(ins.change);
    return `- ${bits.join("; ")}`;
  });
}
