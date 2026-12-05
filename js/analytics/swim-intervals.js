// Schwimmen: Auswertung JE INTERVALL aus den Bahnen der Uhr - und die
// Auswertung von Zugfrequenz-Techniktrainings.
//
// Bisher kannte die KI bei einer Schwimmeinheit nur Durchschnittswerte der
// ganzen Einheit (Ø Zugfrequenz, Ø SWOLF). Bei einem Zugfrequenz-Training
// (z. B. 4×100 m mit 26, 30, 34, 38 Zügen/min) sagt ein Durchschnitt nichts:
// Wichtig ist, wie sich Tempo, Züge pro Bahn und SWOLF ändern, wenn sich die
// Frequenz ändert. Darum hier:
//
//   swimIntervals(w)          Bahnen -> Intervalle mit Kennzahlen
//   swimRateAnalysis(w)       Ist es ein Zugfrequenz-Training? Was folgt daraus?
//   swimIntervalContextLines  fertige Zeilen für die KI (nicht selbst rechnen)
//   latestSwimRateSessionLine Ergebnis des letzten Zugfrequenz-Trainings
//                             (für Coach-Chat, Ziel-Tipps und Trainingsplan)
//
// Garmin zählt die Züge NUR am Arm mit der Uhr. Ein "Zug" hier ist also ein
// ganzer Zugzyklus (linker + rechter Arm). Zugfrequenz = Zyklen pro Minute.
// Zuglänge = Meter pro Zyklus. Tempo = Zugfrequenz × Zuglänge.

const SWIM_RATE_KEYWORDS = /zugfrequenz|zug-?frequenz|zugrate|stroke ?rate|\bspm\b|tempo.?trainer|frequenz(?:training|stufen|leiter)|technik.*frequenz|frequenz.*technik/i;
const SWIM_RATE_MIN_SPREAD = 6;   // so weit müssen die Frequenzen auseinander liegen, damit es ohne Stichwort als Frequenz-Training zählt
const SWIM_RATE_STEP_FLAT = 0.5;  // s/100 m je +1 Zug/min: darunter bringt mehr Frequenz praktisch nichts mehr

const siNum = (v, d = 1) => {
  if (v == null || !Number.isFinite(v)) return "–";
  const f = Math.pow(10, d);
  return String(Math.round(v * f) / f).replace(".", ",");
};
const siPace = sec => {
  if (!Number.isFinite(sec)) return "–";
  let m = Math.floor(sec / 60), s = Math.round(sec % 60);
  if (s === 60) { m += 1; s = 0; }
  return `${m}:${String(s).padStart(2, "0")}`;
};
const siMean = arr => {
  const a = arr.filter(v => Number.isFinite(v));
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
};
const siMedian = arr => {
  const a = arr.filter(v => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
// Gerade durch die Punkte (kleinste Quadrate): { slope, r } oder null
function siFit(xs, ys) {
  const pts = xs.map((x, i) => [x, ys[i]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (pts.length < 3) return null;
  const mx = siMean(pts.map(p => p[0])), my = siMean(pts.map(p => p[1]));
  let sxy = 0, sxx = 0, syy = 0;
  pts.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; });
  if (!sxx) return null;
  return { slope: sxy / sxx, r: syy ? sxy / Math.sqrt(sxx * syy) : 0 };
}

// Bahnlänge aus Distanz und Bahnenzahl (25 oder 50 m), sonst null.
function swimPoolLength(w, lengths) {
  if (Number(w.pool_length_m) > 0) return Number(w.pool_length_m);
  if (!lengths.length || !(Number(w.distance_km) > 0)) return null;
  const raw = Number(w.distance_km) * 1000 / lengths.length;
  const pool = raw > 37.5 ? 50 : 25;
  return Math.abs(raw - pool) > pool * 0.25 ? null : pool;
}

// Bahnen in Intervalle teilen. Erst über die Runden der Uhr (beim
// Bahnenschwimmen ist jedes Intervall bis zur Pause eine Runde), sonst über
// Sprünge in der Zugfrequenz.
function swimSplitLengths(w, lengths, pool) {
  const laps = Array.isArray(w.laps) ? w.laps : [];
  const swimLaps = laps.filter(l => Number(l.dist_m) > 0);
  if (swimLaps.length >= 2) {
    const counts = swimLaps.map(l => Math.max(1, Math.round(Number(l.dist_m) / pool)));
    if (counts.reduce((a, b) => a + b, 0) === lengths.length) {
      const out = [];
      let k = 0;
      swimLaps.forEach(lap => {
        const n = Math.max(1, Math.round(Number(lap.dist_m) / pool));
        // Pause = direkt folgende Runde ohne Strecke
        const idx = laps.indexOf(lap);
        const next = laps[idx + 1];
        const rest = next && !(Number(next.dist_m) > 0) ? Number(next.dur_s) || null : null;
        out.push({ lengths: lengths.slice(k, k + n), hr: lap.hr ?? null, maxHr: lap.max_hr ?? null, rest_s: rest, lapStep: lap.step ?? null });
        k += n;
      });
      return { groups: out, by: "laps" };
    }
  }
  // Ohne passende Runden: neue Gruppe, sobald die Frequenz deutlich springt
  const groups = [];
  let cur = [];
  lengths.forEach(l => {
    const r = Number(l.stroke_rate);
    const m = siMedian(cur.map(x => Number(x.stroke_rate)));
    if (cur.length >= 2 && Number.isFinite(r) && m != null && Math.abs(r - m) >= 3) { groups.push(cur); cur = []; }
    cur.push(l);
  });
  if (cur.length) groups.push(cur);
  // einzelne Ausreißer-Bahnen an die vorige Gruppe hängen
  const merged = [];
  groups.forEach(g => { if (g.length < 2 && merged.length) merged[merged.length - 1].push(...g); else merged.push(g); });
  return { groups: merged.map(g => ({ lengths: g, hr: null, maxHr: null, rest_s: null })), by: "rate" };
}

/* Intervalle einer Beckeneinheit:
   { pool, by: "laps"|"rate", intervals: [{ n, lengths, dist_m, time_s, sec100,
     rate, spl, swolf, dps, si, hr, maxHr, rest_s, fade_s, splDrift, kind }] }
   oder null (keine Bahn-Daten). spl = Züge je 25 m, swolf je Bahn (wie auf
   der Uhr), dps = Meter je Zugzyklus, si = Schwimmindex (m/s × m/Zyklus),
   fade_s = letzte minus erste Bahn (s), splDrift = Züge letzte minus erste. */
function swimIntervals(w) {
  if (!w || !Array.isArray(w.lengths)) return null;
  const lengths = w.lengths.filter(l => l && Number(l.duration_s) > 0);
  if (lengths.length < 4) return null;
  const pool = swimPoolLength(w, lengths);
  if (!pool) return null;
  const { groups, by } = swimSplitLengths(w, lengths, pool);
  const intervals = groups.map((g, i) => {
    const ls = g.lengths;
    const time = ls.reduce((a, l) => a + Number(l.duration_s), 0);
    const dist = ls.length * pool;
    const stroked = ls.filter(l => Number(l.strokes) > 0);
    const rate = siMean(ls.map(l => Number(l.stroke_rate)).filter(v => v > 0));
    const strokes = siMean(stroked.map(l => Number(l.strokes)));
    const swolfs = ls.map(l => Number.isFinite(Number(l.swolf)) && l.swolf != null ? Number(l.swolf)
      : (Number(l.strokes) > 0 ? Number(l.duration_s) + Number(l.strokes) : NaN));
    const speed = dist / time;
    const dps = strokes ? pool / strokes : null;
    const types = ls.map(l => l.stroke_type).filter(Boolean);
    const mainType = types.length ? types.sort((a, b) => types.filter(t => t === b).length - types.filter(t => t === a).length)[0] : null;
    const kind = !stroked.length ? "Beine/Übung" : mainType && mainType !== "Kraul" ? mainType : "Kraul";
    return {
      n: i + 1, lengths: ls.length, dist_m: dist, time_s: Math.round(time * 10) / 10,
      sec100: time * 100 / dist,
      rate: rate != null ? Math.round(rate * 10) / 10 : null,
      spl: strokes != null ? Math.round(strokes * 25 / pool * 10) / 10 : null,
      swolf: siMean(swolfs) != null ? Math.round(siMean(swolfs) * 10) / 10 : null,
      dps: dps != null ? Math.round(dps * 100) / 100 : null,
      si: dps != null ? Math.round(speed * dps * 100) / 100 : null,
      hr: g.hr != null ? Math.round(g.hr) : null, maxHr: g.maxHr != null ? Math.round(g.maxHr) : null,
      rest_s: g.rest_s != null ? Math.round(g.rest_s) : null,
      rateRange: (() => { const r = ls.map(l => Number(l.stroke_rate)).filter(v => v > 0); return r.length >= 2 ? Math.round((Math.max(...r) - Math.min(...r)) * 10) / 10 : null; })(),
      paceCv: ls.length >= 3 ? Math.round(Math.sqrt(siMean(ls.map(l => (Number(l.duration_s) - time / ls.length) ** 2))) / (time / ls.length) * 1000) / 10 : null,
      mPerBeat: g.hr ? Math.round(speed * 60 / g.hr * 100) / 100 : null,
      fade_s: ls.length >= 3 ? Math.round((Number(ls[ls.length - 1].duration_s) - Number(ls[0].duration_s)) * 10) / 10 : null,
      splDrift: stroked.length >= 3 ? Number(stroked[stroked.length - 1].strokes) - Number(stroked[0].strokes) : null,
      kind,
    };
  });
  return { pool, by, intervals };
}

// Soll-Frequenzen aus einem Text, z. B. „4×100 m mit 26, 30, 34, 38 Zügen/min“
// oder „Tempo Trainer 32 spm“ -> [26, 30, 34, 38]. Nur Zahlen 15-70 direkt
// vor einer Frequenz-Einheit.
function swimTargetRates(text) {
  const out = [];
  const re = /((?:\d{2}(?:[.,]\d)?\s*(?:,|;|und|–|-|\/|bis|→|->)\s*)*\d{2}(?:[.,]\d)?)\s*(?:spm|z(?:ü|ue)ge?n?\s*(?:\/|pro|je)\s*min(?:ute)?|z\/min|\/min)/gi;
  let m;
  while ((m = re.exec(String(text || "")))) {
    (m[1].match(/\d{2}(?:[.,]\d)?/g) || []).map(x => Number(x.replace(",", "."))).filter(x => x >= 15 && x <= 70).forEach(x => out.push(x));
  }
  return out;
}

function swimPlannedTexts(w) {
  const day = w._date ? (typeof localDateStr === "function" ? localDateStr(w._date) : new Date(w._date).toISOString().slice(0, 10)) : String(w.date || "").slice(0, 10);
  const texts = [w.title, w.name];
  const note = typeof getWorkoutNote === "function" ? getWorkoutNote(w.file) : null;
  if (note && note.note) texts.push(note.note);
  (typeof plannedWorkouts !== "undefined" && Array.isArray(plannedWorkouts) ? plannedWorkouts : [])
    .filter(p => p && p.date === day && (p.sport === w.sport || p.sport === "Schwimmen"))
    .forEach(p => { texts.push(p.title, p.description); (Array.isArray(p.steps) ? p.steps : []).forEach(st => texts.push(st && st.note)); });
  return texts.filter(Boolean).map(String);
}

// Text, an dem man ein Zugfrequenz-Training erkennt: Name, eigene Notiz,
// geplante Einheit am selben Tag.
function swimRateKeywordSource(w) {
  const hit = swimPlannedTexts(w).find(t => SWIM_RATE_KEYWORDS.test(t));
  return hit ? hit.replace(/\s+/g, " ").slice(0, 80) : null;
}

/* Zugfrequenz-Auswertung einer Einheit (oder null ohne Bahn-Daten):
   { isRateSession, reason, pool, by, intervals, swim (nur Kraul-Intervalle),
     rateMin, rateMax, paceSlope, splSlope, swolfSlope, best (niedrigster SWOLF),
     fastest, flatAbove (ab hier kein Tempo-Gewinn mehr), range: [lo, hi],
     usualRate, siBest, hrSlope, steps: [...] } */
function swimRateAnalysis(w, opts = {}) {
  const base = swimIntervals(w);
  if (!base) return null;
  const swim = base.intervals.filter(i => i.kind === "Kraul" && i.rate > 0 && i.spl > 0);
  const rates = swim.map(i => i.rate);
  const rateMin = rates.length ? Math.min(...rates) : null, rateMax = rates.length ? Math.max(...rates) : null;
  const keyword = opts.keyword !== undefined ? opts.keyword : swimRateKeywordSource(w);
  const spread = rateMax != null ? rateMax - rateMin : 0;
  const isRateSession = swim.length >= 3 && (spread >= SWIM_RATE_MIN_SPREAD || (!!keyword && spread >= 3));
  const out = { ...base, swim, rateMin, rateMax, isRateSession, keyword,
    reason: !isRateSession ? null : keyword ? `Stichwort „${keyword}“` : `Frequenz von ${siNum(rateMin, 0)} bis ${siNum(rateMax, 0)} Zügen/min bewusst verändert` };
  if (!isRateSession) return out;

  // Zusammenhänge über alle Kraul-Intervalle
  const pace = swim.map(i => i.sec100), spl = swim.map(i => i.spl), swolf = swim.map(i => i.swolf);
  const fp = siFit(rates, pace), fs = siFit(rates, spl), fw = siFit(rates, swolf), fd = siFit(rates, swim.map(i => i.dps));
  out.paceSlope = fp && fp.slope; out.paceR = fp && fp.r;
  out.splSlope = fs && fs.slope;
  out.swolfSlope = fw && fw.slope;
  out.dpsSlope = fd && fd.slope;
  const withHr = swim.filter(i => i.hr);
  const fh = withHr.length >= 3 ? siFit(withHr.map(i => i.rate), withHr.map(i => i.hr)) : null;
  out.hrSlope = fh && fh.slope;

  // Frequenz-Stufen: Intervalle mit ähnlicher Frequenz (±1,5) zusammenfassen
  const sorted = [...swim].sort((a, b) => a.rate - b.rate);
  const steps = [];
  sorted.forEach(i => {
    const s = steps[steps.length - 1];
    if (s && Math.abs(i.rate - s.items[0].rate) <= 1.5) s.items.push(i); else steps.push({ items: [i] });
  });
  out.steps = steps.map(s => {
    const it = s.items, dist = it.reduce((a, i) => a + i.dist_m, 0);
    return {
      rate: Math.round(siMean(it.map(i => i.rate))), intervals: it.map(i => i.n), dist_m: dist,
      sec100: it.reduce((a, i) => a + i.sec100 * i.dist_m, 0) / dist,
      spl: Math.round(siMean(it.map(i => i.spl)) * 10) / 10,
      swolf: Math.round(siMean(it.map(i => i.swolf)) * 10) / 10,
      dps: Math.round(siMean(it.map(i => i.dps)) * 100) / 100,
      si: Math.round(siMean(it.map(i => i.si)) * 100) / 100,
      hr: siMean(it.map(i => i.hr)) != null ? Math.round(siMean(it.map(i => i.hr))) : null,
      mPerBeat: siMean(it.map(i => i.mPerBeat)) != null ? Math.round(siMean(it.map(i => i.mPerBeat)) * 100) / 100 : null,
      rateRange: siMean(it.map(i => i.rateRange)) != null ? Math.round(siMean(it.map(i => i.rateRange)) * 10) / 10 : null,
    };
  });
  // Effizienteste Stufe = niedrigster SWOLF; schnellste = niedrigste Pace
  out.best = out.steps.reduce((a, s) => (s.swolf < a.swolf ? s : a), out.steps[0]);
  out.fastest = out.steps.reduce((a, s) => (s.sec100 < a.sec100 ? s : a), out.steps[0]);
  out.siBest = out.steps.reduce((a, s) => (s.si > a.si ? s : a), out.steps[0]);
  const beat = out.steps.filter(s => s.mPerBeat);
  out.beatBest = beat.length >= 2 ? beat.reduce((a, s) => (s.mPerBeat > a.mPerBeat ? s : a), beat[0]) : null;
  // Ab welcher Frequenz bringt mehr Frequenz kein Tempo mehr?
  out.flatAbove = null;
  for (let k = 1; k < out.steps.length; k++) {
    const a = out.steps[k - 1], b = out.steps[k];
    const gain = (a.sec100 - b.sec100) / (b.rate - a.rate); // s/100 m je +1 Zug/min
    if (gain < SWIM_RATE_STEP_FLAT) { out.flatAbove = a.rate; break; }
  }
  // Zielbereich: von der effizientesten Stufe bis zur Stufe, ab der es nicht
  // mehr schneller wird (bzw. der schnellsten)
  const hiCand = out.flatAbove != null ? out.flatAbove : out.fastest.rate;
  const lo = Math.min(out.best.rate, hiCand), hi = Math.max(out.best.rate, hiCand);
  out.range = [lo, hi === lo ? lo + 2 : hi];

  // Soll-Ist: Frequenzen laut Plan/Name/Notiz
  const targets = opts.targets !== undefined ? opts.targets : swimPlannedTexts(w).flatMap(swimTargetRates);
  const uniq = [...new Set(targets)];
  if (uniq.length) {
    const seq = targets.length === swim.length ? targets : null; // Reihenfolge passt 1:1
    out.targets = uniq;
    out.targetCheck = swim.map((i, k) => {
      const t = seq ? seq[k] : uniq.reduce((a, x) => (Math.abs(x - i.rate) < Math.abs(a - i.rate) ? x : a), uniq[0]);
      return { n: i.n, target: t, rate: i.rate, diff: Math.round((i.rate - t) * 10) / 10 };
    });
    out.targetMeanAbs = Math.round(siMean(out.targetCheck.map(c => Math.abs(c.diff))) * 10) / 10;
  }
  // Zum Vergleich: die gewohnte Frequenz aus den normalen Beckeneinheiten
  if (opts.usualRate !== undefined) out.usualRate = opts.usualRate;
  else if (typeof swimTechniqueAnalysis === "function" && typeof DATA !== "undefined") {
    const others = DATA.filter(o => o && o.file !== w.file);
    try { out.usualRate = swimTechniqueAnalysis(others, w._date || new Date(w.date || Date.now())).metrics.rate; } catch (e) { out.usualRate = null; }
  } else out.usualRate = null;
  return out;
}

function swimIntervalText(i) {
  const bits = [`I${i.n} ${i.lengths}×${i.dist_m / i.lengths} m${i.kind !== "Kraul" ? ` (${i.kind})` : ""}`, `${siPace(i.sec100)}/100m`];
  if (i.rate) bits.push(`${siNum(i.rate, 0)} Züge/min`);
  if (i.spl) bits.push(`${siNum(i.spl)} Züge/25 m`);
  if (i.swolf != null) bits.push(`SWOLF ${siNum(i.swolf)}`);
  if (i.dps) bits.push(`${siNum(i.dps, 2)} m/Zug`);
  if (i.hr) bits.push(`HF ${i.hr}${i.maxHr ? `/${i.maxHr}` : ""}`);
  if (i.mPerBeat) bits.push(`${siNum(i.mPerBeat, 2)} m/Herzschlag`);
  if (i.rateRange != null && i.rateRange >= 3) bits.push(`Frequenz schwankte um ${siNum(i.rateRange, 0)}/min`);
  if (i.paceCv != null && i.paceCv >= 5) bits.push(`Bahnzeiten ungleichmäßig (±${siNum(i.paceCv, 0)} %)`);
  if (i.fade_s != null && Math.abs(i.fade_s) >= 2) bits.push(`letzte Bahn ${i.fade_s > 0 ? "+" : ""}${siNum(i.fade_s)} s ggü. erster`);
  if (i.splDrift != null && Math.abs(i.splDrift) >= 2) bits.push(`${i.splDrift > 0 ? "+" : ""}${i.splDrift} Züge letzte ggü. erster Bahn`);
  if (i.rest_s) bits.push(`danach ${i.rest_s} s Pause`);
  return bits.join(" ");
}

/* Fertige Zeilen für die KI-Auswertung einer Schwimmeinheit (leer ohne Bahn-
   Daten). `comparable`: Vergleichsgruppe -> Ø SWOLF/Zugfrequenz früher. */
function swimIntervalContextLines(w, comparable = [], analysis) {
  const a = analysis !== undefined ? analysis : swimRateAnalysis(w);
  if (!a || !a.intervals.length) return [];
  const lines = [];
  const max = 16;
  lines.push(`Intervalle aus den Bahnen der Uhr (${a.pool}-m-Becken, ${a.by === "laps" ? "nach den Runden der Uhr" : "nach Frequenzwechseln getrennt"}; Züge = Zugzyklen am Uhr-Arm, SWOLF je Bahn = Sekunden + Züge, m/Zug = Strecke je Zugzyklus; berechnet, nicht nachrechnen)${a.intervals.length > max ? `, erste ${max} von ${a.intervals.length}` : ""}: ${a.intervals.slice(0, max).map(swimIntervalText).join(" | ")}`);

  // Gleichmäßigkeit über die Einheit
  const swim = a.intervals.filter(i => i.kind === "Kraul" && i.swolf != null);
  if (swim.length >= 2) {
    const bestI = swim.reduce((x, i) => (i.swolf < x.swolf ? i : x), swim[0]);
    const worstI = swim.reduce((x, i) => (i.swolf > x.swolf ? i : x), swim[0]);
    lines.push(`SWOLF je Intervall: bester ${siNum(bestI.swolf)} (I${bestI.n}), höchster ${siNum(worstI.swolf)} (I${worstI.n}), Spanne ${siNum(worstI.swolf - bestI.swolf)}.`);
  }
  const cmp = (comparable || []).filter(o => o && o.avg_swolf != null);
  if (cmp.length && w.avg_swolf != null) {
    const avg = siMean(cmp.map(o => o.avg_swolf));
    const rateAvg = siMean((comparable || []).map(o => o.avg_stroke_rate).filter(v => v != null));
    lines.push(`Vergleich mit ${cmp.length} ähnlichen früheren Beckeneinheiten: Ø SWOLF früher ${siNum(avg)} (diese Einheit ${siNum(w.avg_swolf)}, ${w.avg_swolf <= avg ? "besser" : "schlechter"} um ${siNum(Math.abs(w.avg_swolf - avg))})${rateAvg != null && w.avg_stroke_rate != null ? `; Ø Zugfrequenz früher ${siNum(rateAvg, 0)}/min (diese ${siNum(w.avg_stroke_rate, 0)}/min)` : ""}.`);
  }

  if (!a.isRateSession) return lines;
  lines.push(`ZUGFREQUENZ-TECHNIKTRAINING erkannt (${a.reason}). Auswertung der Frequenz-Stufen (Kraul, sortiert nach Frequenz): ${a.steps.map(s => `${s.rate}/min → ${siPace(s.sec100)}/100m, ${siNum(s.spl)} Züge/25 m, SWOLF ${siNum(s.swolf)}, ${siNum(s.dps, 2)} m/Zug${s.hr ? `, HF ${s.hr}` : ""} (I${s.intervals.join("+I")})`).join(" | ")}`);
  const rel = [];
  if (a.paceSlope != null) rel.push(`je +1 Zug/min ${a.paceSlope <= 0 ? "schneller" : "langsamer"} um ${siNum(Math.abs(a.paceSlope))} s/100 m`);
  if (a.splSlope != null) rel.push(`${a.splSlope >= 0 ? "+" : "−"}${siNum(Math.abs(a.splSlope), 2)} Züge/25 m`);
  if (a.dpsSlope != null) rel.push(`Zuglänge ${a.dpsSlope >= 0 ? "+" : "−"}${siNum(Math.abs(a.dpsSlope * 100), 1)} cm je Zug`);
  if (a.swolfSlope != null) rel.push(`SWOLF ${a.swolfSlope >= 0 ? "+" : "−"}${siNum(Math.abs(a.swolfSlope), 2)}`);
  if (a.hrSlope != null) rel.push(`Puls ${a.hrSlope >= 0 ? "+" : "−"}${siNum(Math.abs(a.hrSlope), 1)} Schläge`);
  if (rel.length) lines.push(`Zusammenhang (Gerade durch alle Kraul-Intervalle): ${rel.join(", ")}.`);
  const res = [`effizienteste Frequenz (niedrigster SWOLF ${siNum(a.best.swolf)}): ${a.best.rate}/min bei ${siPace(a.best.sec100)}/100m`,
    `schnellste Stufe: ${a.fastest.rate}/min mit ${siPace(a.fastest.sec100)}/100m`];
  if (a.siBest && a.siBest.rate !== a.best.rate) res.push(`bester Schwimmindex (Tempo × Zuglänge): ${a.siBest.rate}/min`);
  if (a.flatAbove != null) res.push(`über ${a.flatAbove}/min kaum noch schneller (weniger als ${siNum(SWIM_RATE_STEP_FLAT)} s/100 m je +1 Zug/min), nur mehr Züge`);
  else if (a.fastest.rate === a.steps[a.steps.length - 1].rate) res.push("bis zur höchsten getesteten Frequenz noch schneller geworden – die Grenze liegt evtl. höher");
  res.push(`Zielbereich daraus: ${a.range[0]}–${a.range[1]} Züge/min`);
  if (a.beatBest && a.beatBest.rate !== a.best.rate) res.push(`meiste Meter pro Herzschlag (sparsamste Stufe für den Kreislauf): ${a.beatBest.rate}/min`);
  if (a.usualRate != null) res.push(`gewohnte Frequenz sonst (90 Tage): ${siNum(a.usualRate, 0)}/min (${a.usualRate < a.range[0] ? "darunter" : a.usualRate > a.range[1] ? "darüber" : "im Zielbereich"})`);
  lines.push(`Ergebnis (berechnet): ${res.join("; ")}.`);
  if (a.targetCheck) {
    const off = a.targetCheck.filter(c => Math.abs(c.diff) >= 2);
    lines.push(`Soll-Ist Zugfrequenz (Soll aus Plan/Name/Notiz: ${a.targets.join(", ")}/min): ${a.targetCheck.map(c => `I${c.n} Soll ${siNum(c.target, 0)} Ist ${siNum(c.rate, 1)}`).join(" | ")}; Ø Abweichung ${siNum(a.targetMeanAbs)}/min${off.length ? ` – deutlich daneben (≥ 2/min): ${off.map(c => `I${c.n} ${c.diff > 0 ? "zu hoch" : "zu niedrig"}`).join(", ")}` : " – Vorgaben gut getroffen"}.`);
  }
  const order = a.swim.map(i => i.rate);
  const rising = order.every((r, k) => k === 0 || r >= order[k - 1] - 1);
  if (rising && a.swim.length >= 3) lines.push("Hinweis: Die Frequenz stieg im Lauf der Einheit an – spätere (schnellere) Stufen kamen mit mehr Ermüdung, das kann das Tempo dort etwas drücken.");
  return lines;
}

// Letztes Zugfrequenz-Training (innerhalb `days`) als eine Zeile für die KI.
function latestSwimRateSessionLine(list, today = new Date(), days = 60) {
  const all = Array.isArray(list) ? list : (typeof DATA !== "undefined" ? DATA : []);
  const t = new Date(today).getTime();
  const cand = all.filter(w => w && Array.isArray(w.lengths) && w.lengths.length >= 4
    && (typeof sportGroup === "function" ? sportGroup(w.sport) : w.sport) === "Schwimmen")
    .map(w => ({ w, at: new Date(w._date || w.date).getTime() }))
    .filter(x => x.at <= t && x.at >= t - days * 86400000)
    .sort((a, b) => b.at - a.at);
  for (const { w, at } of cand) {
    const a = swimRateAnalysis(w);
    if (!a || !a.isRateSession) continue;
    const d = new Date(at);
    return `Letztes Zugfrequenz-Training (${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}): getestet ${siNum(a.rateMin, 0)}–${siNum(a.rateMax, 0)} Züge/min; effizienteste Frequenz ${a.best.rate}/min (SWOLF ${siNum(a.best.swolf)}, ${siPace(a.best.sec100)}/100m), schnellste ${a.fastest.rate}/min (${siPace(a.fastest.sec100)}/100m)${a.flatAbove != null ? `, über ${a.flatAbove}/min kaum schneller` : ""}; Zielbereich ${a.range[0]}–${a.range[1]} Züge/min${a.usualRate != null ? `, gewohnt sonst ${siNum(a.usualRate, 0)}/min` : ""}.`;
  }
  return "";
}
