// Belastungsabschnitte einer Einheit: Welche Teile waren das eigentliche
// Training (Intervalle, Schwellenblock), was war nur Ein-/Auslaufen, Trabpause
// oder Pause am Beckenrand? Ein Ø über alles sagt bei Intervallen nichts aus.
//
// Quellen, die verlässlichste zuerst (workSegments):
//   1. Runden der Uhr mit Art (Einlaufen/Intervall/Erholung/Pause) - so
//      schreibt sie jedes strukturierte Workout.
//   2. Von Hand gedrückte Runden: schnelle und langsame Runden trennen.
//   3. Tempo- bzw. Wattkurve: zwei klar getrennte Stufen, und der Puls muss in
//      den schnellen Teilen steigen (sonst wäre jede Bergab-Strecke "Training").
//   Schwimmen zusätzlich: ohne erkennbare Intervalle zählt alles Geschwommene,
//   nur die Pausen am Beckenrand fallen weg (mode "swim").
// Im Zweifel null - dann gilt wie bisher die ganze Einheit.
//
// workView(w) liefert eine Kopie der Einheit, deren Ø-Werte nur aus diesen
// Abschnitten stammen (gleiche Feldnamen, dazu _work). Gesamtgrößen wie Load,
// Kalorien, Höhenmeter und Trainingseffekt bleiben die der ganzen Einheit.

const WORK_REST_LABELS = ["rest", "recovery", "warmup", "cooldown"];
const WORK_MIN_TOTAL_S = 180;     // weniger Belastung (z. B. ein paar Steigerungen) ändert die Einheit nicht
const WORK_MAX_SHARE = 0.92;      // fast alles Belastung -> der Ø der ganzen Einheit passt schon
const WORK_MIN_SPEED = { Laufen: 1, Rad: 1, Schwimmen: 0.2 }; // m/s, darunter steht man

const workSum = a => a.reduce((x, y) => x + y, 0);
const workGroup = w => (typeof sportGroup === "function" ? sportGroup(w.sport) : w.sport);
// Zeitgewichteter Ø eines Felds (fehlende Werte zählen nicht mit)
function workAvg(list, key) {
  const l = list.filter(x => x[key] != null && x.dur_s > 0);
  return l.length ? workSum(l.map(x => x[key] * x.dur_s)) / workSum(l.map(x => x.dur_s)) : null;
}
// Streuung relativ zum Mittel
function workCv(vals) {
  const m = workSum(vals) / vals.length;
  return m > 0 ? Math.sqrt(workSum(vals.map(v => (v - m) ** 2)) / vals.length) / m : Infinity;
}

// Teilt Werte so in zwei Gruppen, dass sie sich am stärksten unterscheiden
// (Otsu-Verfahren). items: [{ v, wt }] -> { cut, lo, hi, sep } (sep 0-1).
function workTwoLevels(items) {
  const s = items.filter(x => x.v != null && x.wt > 0).sort((a, b) => a.v - b.v);
  if (s.length < 2) return null;
  const W = workSum(s.map(x => x.wt)), M = workSum(s.map(x => x.v * x.wt)) / W;
  const total = workSum(s.map(x => x.wt * (x.v - M) ** 2));
  if (!(total > 0)) return null;
  let wl = 0, sl = 0, best = null;
  for (let i = 0; i < s.length - 1; i++) {
    wl += s[i].wt; sl += s[i].v * s[i].wt;
    if (s[i + 1].v === s[i].v) continue;
    const lo = sl / wl, hi = (M * W - sl) / (W - wl);
    const between = wl * (lo - M) ** 2 + (W - wl) * (hi - M) ** 2;
    if (!best || between > best.between) best = { between, lo, hi, cut: (s[i].v + s[i + 1].v) / 2 };
  }
  return best && { ...best, sep: best.between / total };
}

// Ist das Tempo/die Leistung mindestens "zügig" (ab etwa Zone 3 der
// Schwelle)? Ohne Schwellenwert im Profil entscheidet der Puls (ab Zone 4).
// null = nicht zu beurteilen.
function workIsHard(w, g, seg, profile) {
  const thr = g === "Laufen" ? profile.runThresholdPace : g === "Schwimmen" ? profile.swimCss : null;
  const sec = thr ? paceToSeconds(String(thr)) : null;
  if (sec && seg.speed) return seg.speed >= (g === "Laufen" ? 1000 / sec / 1.15 : 100 / sec / 1.06);
  if (g === "Rad" && Number(profile.ftpWatts) && seg.power) return seg.power >= 0.8 * Number(profile.ftpWatts);
  return workHrHigh(w, seg, profile);
}
// Kurze Abschnitte nach der Pulsspitze beurteilen: der Puls hinkt hinterher.
function workHrHigh(w, seg, profile) {
  const hr = seg.dur_s < 300 ? (seg.max_hr || seg.hr) : seg.hr;
  if (!hr || typeof hrZoneTable !== "function") return null;
  const t = hrZoneTable(w.sport, { workout: w, profile });
  return t ? hrZoneOf(Number(hr), t.lows) >= 4 : null;
}

/* ---------- 1) + 2) aus den Runden der Uhr ---------- */

// Runden -> Blöcke. Auto-Runden (je km) mitten in einem Schritt gehören zusammen.
function workLapBlocks(w) {
  const laps = (Array.isArray(w.laps) ? w.laps : []).filter(l => l && l.dur_s > 0);
  const out = [];
  let prev = null, clock = 0;
  laps.forEach(l => {
    const start = l.start_s != null ? l.start_s : clock;
    clock = start + l.dur_s;
    const b = out[out.length - 1];
    const same = b && prev.intensity === l.intensity
      && (l.step != null ? prev.step === l.step : prev.step == null && prev.trigger === "distance" && WORK_REST_LABELS.concat("interval").includes(l.intensity));
    if (same) { b.parts.push(l); b.end_s = clock; } else out.push({ label: l.intensity || null, start_s: start, end_s: clock, parts: [l] });
    prev = l;
  });
  return out.map(b => {
    const dur = workSum(b.parts.map(l => l.dur_s));
    const dists = b.parts.map(l => l.dist_m).filter(v => v != null);
    const dist = dists.length === b.parts.length ? workSum(dists) : null;
    const maxHr = Math.max(0, ...b.parts.map(l => l.max_hr || 0));
    return {
      pulse: b.parts[b.parts.length - 1].pulse, label: b.label, start_s: b.start_s, end_s: b.end_s, dur_s: dur, dist_m: dist,
      trigger: b.parts[b.parts.length - 1].trigger || null,
      speed: dist != null ? dist / dur : workAvg(b.parts, "speed"),
      hr: workAvg(b.parts, "hr"), max_hr: maxHr || null,
      power: workAvg(b.parts, "power"), np: workAvg(b.parts, "np"), cad: workAvg(b.parts, "cad"),
    };
  });
}

function workEffort(g, b) { return g === "Rad" ? b.power : b.speed; }

function workFromLabels(w, g, blocks, profile) {
  const isRest = b => WORK_REST_LABELS.includes(b.label) || (g === "Schwimmen" && !b.dist_m);
  const rest = blocks.filter(isRest);
  let work = blocks.filter(b => !isRest(b) && b.dur_s >= 10);
  if (!rest.some(b => WORK_REST_LABELS.includes(b.label)) || !work.length) return null;
  const eff = b => workEffort(g, b);
  // Lockere Teile, die nur "aktiv" heißen (z. B. 20 min locker vor den
  // Intervallen oder Weiterlaufen nach dem Workout), gehören nicht dazu.
  const lv = work.length > 1 ? workTwoLevels(work.map(b => ({ v: eff(b), wt: b.dur_s }))) : null;
  if (lv && lv.lo > 0 && lv.hi / lv.lo >= (g === "Schwimmen" ? 1.08 : 1.2)) {
    // Eine langsame Wiederholung mitten oder am Ende einer Serie darf
    // nicht gerade wegen ihres Leistungsabfalls aus der Analyse fallen.
    const repeated = new Set(work.filter(b => {
      const i = blocks.indexOf(b);
      const pause = x => ["rest","recovery"].includes(x?.label);
      return pause(blocks[i-1]) || pause(blocks[i+1]);
    }));
    work = work.filter(b => repeated.has(b) || eff(b) == null || eff(b) > lv.cut || workIsHard(w, g, b, profile) === true);
  }
  const avg = { speed: workAvg(work, "speed"), power: workAvg(work, "power"), hr: workAvg(work, "hr"),
    max_hr: Math.max(0, ...work.map(b => b.max_hr || 0)) || null, dur_s: workSum(work.map(b => b.dur_s)) / work.length };
  const moving = rest.filter(b => eff(b) != null && (b.speed == null || b.speed >= WORK_MIN_SPEED[g]));
  const own = work.some(b => eff(b) != null) ? workAvg(work.map(b => ({ dur_s: b.dur_s, e: eff(b) })), "e") : null;
  const base = moving.length ? workAvg(moving.map(b => ({ dur_s: b.dur_s, e: eff(b) })), "e") : null;
  const contrast = own != null && base > 0 ? own / base : null; // null: Pause im Stehen oder kein Messwert
  const hard = workIsHard(w, g, avg, profile);
  if (work.length >= 2) {
    // Beim Schwimmen reicht "aktiv/Pause" nicht: so sieht dort jede Einheit aus.
    if (g === "Schwimmen") return hard === true || contrast >= 1.08 ? work : null;
    return contrast == null || contrast >= 1.1 || workHrHigh(w, avg, profile) ? work : null;
  }
  return hard === true && (contrast == null || contrast >= 1.08) ? work : null;
}

function workFromManualLaps(w, g, blocks, profile) {
  if (g === "Schwimmen" || blocks.length < 3) return null;
  if (blocks.slice(0, -1).every(b => b.trigger === "distance")) return null; // nur Auto-Runden je km
  const eff = b => workEffort(g, b);
  if (blocks.some(b => eff(b) == null)) return null;
  const lv = workTwoLevels(blocks.map(b => ({ v: eff(b), wt: b.dur_s })));
  if (!lv || !(lv.lo > 0) || lv.hi / lv.lo < 1.15 || lv.sep < 0.6) return null;
  const idx = blocks.map((b, i) => (eff(b) > lv.cut && b.dur_s >= 20 ? i : -1)).filter(i => i >= 0);
  const work = idx.map(i => blocks[i]);
  if (!work.length) return null;
  const avg = { speed: workAvg(work, "speed"), power: workAvg(work, "power"), hr: workAvg(work, "hr"),
    max_hr: Math.max(0, ...work.map(b => b.max_hr || 0)) || null, dur_s: workSum(work.map(b => b.dur_s)) / work.length };
  if (workIsHard(w, g, avg, profile) !== true) return null;
  const separated = idx.some((v, k) => k > 0 && v - idx[k - 1] > 1);
  if (separated) return work;
  return idx[0] > 0 && idx[idx.length - 1] < blocks.length - 1 && workSum(work.map(b => b.dur_s)) >= 480 ? work : null;
}

/* ---------- 3) aus der Tempo-/Wattkurve ---------- */

// Zeitreihe -> Punkte mit Dauer; Tempo beim Laufen grob um die Steigung
// bereinigt (bergauf etwa 3 %, bergab etwa 2 % je Prozent Steigung).
function workStreamPoints(w, g) {
  const s = w.stream;
  if (!s || !Array.isArray(s.t) || s.t.length < 30) return null;
  const n = s.t.length, steps = [];
  for (let i = 1; i < n; i++) steps.push(s.t[i] - s.t[i - 1]);
  const mid = steps.slice().sort((a, b) => a - b)[Math.floor(steps.length / 2)];
  if (!(mid > 0) || mid > 40) return null; // zu grob, um Intervalle zu sehen
  const at = (k, i) => (Array.isArray(s[k]) && s[k][i] != null ? s[k][i] : null);
  return s.t.map((t, i) => {
    const dur = Math.min(i + 1 < n ? s.t[i + 1] - t : mid, mid * 3);
    const speed = at("speed", i);
    let v = g === "Rad" ? at("power", i) : speed;
    if (g === "Laufen" && v != null) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dd = at("dist", b) - at("dist", a);
      const alt = at("alt", a) != null && at("alt", b) != null && dd > 20 ? (at("alt", b) - at("alt", a)) / dd * 100 : 0;
      const grade = Math.max(-12, Math.min(12, alt));
      v *= 1 + grade * (grade > 0 ? 0.03 : 0.02);
    }
    return { i, t, dur, v, speed, hr: at("hr", i), dist: at("dist", i), standing: speed != null && speed < WORK_MIN_SPEED[g] };
  });
}

function workFromStream(w, g, profile) {
  if (g !== "Laufen" && g !== "Rad") return null;
  const pts = workStreamPoints(w, g);
  if (!pts) return null;
  // Punkte direkt neben einem Stopp (Ampel) sind Mischwerte aus Laufen und Stehen
  const mixed = p => (pts[p.i - 1] && pts[p.i - 1].standing) || (pts[p.i + 1] && pts[p.i + 1].standing);
  const valid = pts.filter(p => p.v != null && !p.standing && !mixed(p) && (g !== "Rad" || p.v > 0));
  if (valid.length < pts.length * 0.4 || valid.filter(p => p.hr).length < valid.length * 0.7) return null;
  const lv = workTwoLevels(valid.map(p => ({ v: p.v, wt: p.dur })));
  if (!lv || !(lv.lo > 0) || lv.hi / lv.lo < (g === "Rad" ? 1.35 : 1.15) || lv.sep < 0.65) return null;
  const hi = pts.map(p => p.v != null && !p.standing && p.v > lv.cut);
  // Ein einzelner Ausreißer mitten im Abschnitt trennt ihn nicht
  for (let i = 1; i < hi.length - 1; i++) if (!hi[i] && hi[i - 1] && hi[i + 1] && pts[i].v > lv.lo * 1.05 && pts[i].dur <= 20) hi[i] = true;
  // Echte Erholung heißt: mindestens 25 s und klar lockerer als die Abschnitte
  // direkt davor und danach. Sonst schwankt nur das Tempo (Steigerungslauf) -
  // dann gehören die Teile zusammen.
  const minRatio = g === "Rad" ? 1.35 : 1.15;
  const mean = list => workAvg(list.map(p => ({ dur_s: p.dur, x: p.standing ? 0 : p.v })), "x");
  for (let changed = true; changed;) {
    changed = false;
    const runs = [];
    hi.forEach((h, i) => { const r = runs[runs.length - 1]; if (r && r.h === h) r.b = i + 1; else runs.push({ h, a: i, b: i + 1 }); });
    for (let k = 1; k < runs.length - 1; k++) {
      if (runs[k].h) continue;
      const part = r => pts.slice(r.a, r.b), gap = part(runs[k]);
      const inGap = mean(gap), around = Math.min(mean(part(runs[k - 1])), mean(part(runs[k + 1])));
      if (workSum(gap.map(p => p.dur)) >= 25 && (inGap == null || inGap * minRatio <= around)) continue;
      hi.fill(true, runs[k].a, runs[k].b);
      changed = true;
      break;
    }
  }
  const segs = [];
  for (let i = 0; i < pts.length; i++) {
    if (!hi[i]) continue;
    let j = i;
    while (j + 1 < pts.length && hi[j + 1]) j++;
    const part = pts.slice(i, j + 1), dur = workSum(part.map(p => p.dur));
    if (part.length >= 2 && dur >= 40) {
      const before = i > 0 ? pts[i - 1].dist : 0, last = pts[j].dist;
      const dist = before != null && last != null && last > before ? last - before : null;
      const hrs = part.map(p => p.hr).filter(Boolean);
      const col = k => workAvg(part.map(p => ({ dur_s: p.dur, x: Array.isArray(w.stream[k]) ? w.stream[k][p.i] : null })), "x");
      segs.push({
        label: null, trigger: null, start_s: pts[i].t, end_s: pts[j].t + pts[j].dur, dur_s: dur, dist_m: dist,
        speed: dist ? dist / dur : col("speed"), hr: col("hr"), max_hr: hrs.length ? Math.max(...hrs) : null,
        power: col("power"), np: null, cad: col("cad"), rise: hrs.length > 1 ? hrs[hrs.length - 1] - hrs[0] : null,
      });
    }
    i = j;
  }
  if (!segs.length) return null;
  const rises = segs.map(s => s.rise).filter(v => v != null);
  if (!rises.length || workSum(rises) / rises.length < 3) return null;
  const avg = { speed: workAvg(segs, "speed"), power: workAvg(segs, "power"), hr: workAvg(segs, "hr"),
    max_hr: Math.max(0, ...segs.map(s => s.max_hr || 0)) || null, dur_s: workSum(segs.map(s => s.dur_s)) / segs.length };
  if (workIsHard(w, g, avg, profile) !== true) return null;
  if (segs.length === 1) {
    const end = pts[pts.length - 1].t;
    return segs[0].dur_s >= 480 && segs[0].start_s >= 180 && end - segs[0].end_s >= 120 ? segs : null;
  }
  // Rad draußen: Hügel sehen in den Watt wie Intervalle aus -> nur bei
  // gleich langen Abschnitten.
  const indoor = typeof isIndoorRide === "function" && isIndoorRide(w);
  if (g === "Rad" && !indoor && (segs.length < 3 || workCv(segs.map(s => s.dur_s)) > 0.25)) return null;
  return segs;
}

/* ---------- Ergebnis ---------- */

// -> null | { mode: "interval"|"swim", source: "laps"|"stream", segments, dur_s,
//             dist_m, avgSeg_s, label }
const workMemo = new WeakMap();
function workSegments(w, profile) {
  if (!w || typeof w !== "object" || w.is_summary) return null;
  if (w._work) return w._work;
  profile = profile || (typeof athleteProfile !== "undefined" ? athleteProfile : null) || {};
  const key = [profile.runThresholdPace, profile.swimCss, profile.ftpWatts, profile.maxHr,
    w.laps ? w.laps.length : 0, w.stream && w.stream.t ? w.stream.t.length : 0].join("|");
  const hit = workMemo.get(w);
  if (hit && hit.key === key) return hit.value;
  const value = workSegmentsRaw(w, profile);
  workMemo.set(w, { key, value, view: null });
  return value;
}

function workSegmentsRaw(w, profile) {
  const g = workGroup(w);
  if (!["Laufen", "Rad", "Schwimmen"].includes(g)) return null;
  const totalS = w.duration_s || (w.duration_min || 0) * 60;
  if (!(totalS > 0)) return null;
  const ok = segs => {
    const d = segs ? workSum(segs.map(s => s.dur_s)) : 0;
    return d >= WORK_MIN_TOTAL_S && d <= totalS * WORK_MAX_SHARE;
  };
  const make = (segs, mode, source) => {
    const dur = workSum(segs.map(s => s.dur_s));
    const dist = segs.every(s => s.dist_m != null) ? workSum(segs.map(s => s.dist_m)) : null;
    return { mode, source, segments: segs, dur_s: dur, dist_m: dist, avgSeg_s: dur / segs.length, label: workLabel(segs, mode, source) };
  };
  const blocks = workLapBlocks(w);
  let segs = null;
  if (blocks.length >= 2) {
    // Eindeutig markierte Phasen nie durch eine Tempo-Schätzung ersetzen.
    // Auch ein lockerer Hauptteil oder ein kurzer Satz ist eine Übungsphase.
    const phased = blocks.some(b => WORK_REST_LABELS.includes(b.label));
    if (phased) {
      const active = blocks.filter(b => !WORK_REST_LABELS.includes(b.label) &&
        (g !== "Schwimmen" || b.dist_m > 0 || (b.dist_m == null && b.label === "interval")));
      if (!active.length) return null;
      const structured = blocks.some(b => ["warmup", "cooldown", "interval"].includes(b.label));
      const detected = workFromLabels(w, g, blocks, profile);
      if (g === "Schwimmen" && !structured && !ok(detected)) return make(active, "swim", "laps");
      return make(ok(detected) ? detected : active, "interval", "laps");
    }
    segs = workFromManualLaps(w, g, blocks, profile);
    if (ok(segs)) return make(segs, "interval", "laps");
    if (g === "Schwimmen") {
      const swum = blocks.filter(b => b.dist_m > 0);
      if (swum.length && swum.length < blocks.length && blocks.some(b => b.dist_m === 0)) {
        return make(swum, "swim", "laps");
      }
    }
  }
  segs = workFromStream(w, g, profile);
  return ok(segs) ? make(segs, "interval", "stream") : null;
}

// "6 × 400 m", "3 × 10 min", "30 min am Stück", "7 Abschnitte"
function workLabel(segs, mode, source) {
  const n = segs.length, durs = segs.map(s => s.dur_s), dists = segs.map(s => s.dist_m);
  const mean = a => workSum(a) / a.length;
  const time = s => (s >= 90 || Math.round(s) === 60 ? `${Math.round(s / 60)} min` : `${Math.round(s / 5) * 5} s`);
  const ca = source === "stream" ? "etwa " : "";
  if (mode === "swim") return n === 1 ? "1 Abschnitt geschwommen" : `${n} Abschnitte geschwommen`;
  if (n === 1) return `${ca}${time(durs[0])} am Stück`;
  const byDist = dists.every(d => d > 0) && workCv(dists) < 0.03;
  // Gleiche Strecke UND gleiche Zeit: glatte Zeit gewinnt, außer die Strecke ist
  // eine typische Intervall-Länge oder hat die Runde beendet.
  const evenTime = workCv(durs) < 0.03 && Math.abs(mean(durs) - Math.round(mean(durs) / 30) * 30) <= 2;
  const typical = byDist && [100, 200, 300, 400, 500, 600, 800, 1000, 1200, 1500, 1600, 2000, 3000, 4000, 5000].some(x => Math.abs(mean(dists) - x) / x <= 0.01);
  const asTime = evenTime && !typical && !segs.every(s => s.trigger === "distance");
  if (source === "laps" && byDist && !asTime && !segs.every(s => s.trigger === "time")) {
    const m = mean(dists), step = m >= 200 ? 50 : 25, r = Math.round(m / step) * step;
    const v = Math.abs(r - m) / m <= 0.03 ? r : Math.round(m);
    return `${n} × ${v >= 1000 ? `${(v / 1000).toLocaleString("de-DE", { maximumFractionDigits: 2 })} km` : `${v} m`}`;
  }
  if (workCv(durs) < (source === "stream" ? 0.2 : 0.06)) return `${n} × ${ca}${time(mean(durs))}`;
  return `${n} Abschnitte`;
}

// Mittlere Pulsspitze der Abschnitte (kurze Intervalle: aussagekräftiger als Ø)
function workPeakHr(work) {
  const v = work.segments.map(s => s.max_hr).filter(Boolean);
  return v.length ? Math.round(workSum(v) / v.length) : null;
}

// Tempo (Rad: Leistung) der zweiten Hälfte der Abschnitte gegen die erste, in
// Prozent (positiv = schneller geworden). Nur bei mehreren gleich langen.
function workFadePct(work, sport) {
  const s = work.segments, h = Math.floor(s.length / 2);
  const k = sport === "Rad" ? "power" : "speed";
  if (work.mode !== "interval" || s.length < 2 || workCv(s.map(x => x.dur_s)) > 0.3) return null;
  const a = workAvg(s.slice(0, h), k), b = workAvg(s.slice(-h), k);
  return a && b ? (b - a) / a * 100 : null;
}

// Zahl der Bahnen je Runde -> nur die Bahnen der Belastung (null, wenn die
// Bahnen nicht eindeutig zu den Runden passen).
function workSwimLengths(w, work) {
  const L = Array.isArray(w.lengths) ? w.lengths : [];
  const blocks = workLapBlocks(w).filter(b => b.dist_m > 0);
  const pool = L.length ? workSum(blocks.map(b => b.dist_m)) / L.length : 0;
  if (!(pool > 0)) return null;
  const counts = blocks.map(b => Math.round(b.dist_m / pool));
  if (workSum(counts) !== L.length) return null;
  const starts = new Set(work.segments.map(s => s.start_s)), out = [];
  let i = 0;
  blocks.forEach((b, k) => { if (starts.has(b.start_s)) out.push(...L.slice(i, i + counts[k])); i += counts[k]; });
  return out.length ? out : null;
}

// Die Einheit mit Ø-Werten nur aus den Belastungsabschnitten; ohne solche
// Abschnitte die Einheit selbst.
function workView(w, profile) {
  const work = workSegments(w, profile);
  if (!work || w._work) return w;
  const memo = workMemo.get(w);
  if (memo.view) return memo.view;
  const g = workGroup(w), segs = work.segments, s = w.stream;
  const r = (v, d = 0) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
  const v = { ...w, _work: work };
  v.duration_s = r(work.dur_s, 1);
  v.duration_min = r(work.dur_s / 60, 1);
  v.moving_time_min = null;
  v.distance_km = work.dist_m == null ? null : r(work.dist_m / 1000, 2);
  // Zeitreihe: Werte außerhalb der Abschnitte leeren (Zeitachse bleibt). Ein
  // Punkt zählt, wenn seine ganze Zeitspanne im Abschnitt liegt.
  if (s && Array.isArray(s.t)) {
    const n = s.t.length;
    const next = i => (i + 1 < n ? s.t[i + 1] : s.t[i]);
    const inside = s.t.map((t, i) => segs.some(x => t >= x.start_s - 1 && next(i) <= x.end_s + 1));
    v.stream = {};
    Object.keys(s).forEach(k => { v.stream[k] = k === "t" || !Array.isArray(s[k]) ? s[k] : s[k].map((x, i) => (inside[i] ? x : null)); });
  }
  const col = (k, d) => {
    const a = v.stream && Array.isArray(v.stream[k]) ? v.stream[k].filter(x => x != null) : [];
    return a.length ? r(workSum(a) / a.length, d) : null;
  };
  v.avg_hr = r(workAvg(segs, "hr")) ?? col("hr", 0);
  v.max_hr = Math.max(0, ...segs.map(x => x.max_hr || 0)) || null;
  v.min_hr = null;
  const speed = work.dist_m ? work.dist_m / work.dur_s : workAvg(segs, "speed");
  if (g === "Laufen") v.pace_min_per_km = speed ? secondsToPace(1000 / speed) : null;
  if (g === "Rad") { v.speed_kmh = speed ? r(speed * 3.6, 1) : null; v.max_speed_kmh = null; }
  if (g === "Schwimmen") {
    // Mit Bahnen-Daten nur die Zeit der Bahnen (wie Garmin), sonst Rundenzeit
    const L = work.mode === "swim" ? w.lengths : workSwimLengths(w, work);
    v.avg_cadence = v.max_cadence = null;
    if (work.mode === "interval" || !w.pace_min_per_100m || !L?.length) {
      const t = L ? workSum(L.map(l => l.duration_s || 0)) : 0;
      v.pace_min_per_100m = t && work.dist_m ? secondsToPace(t / work.dist_m * 100) : speed ? secondsToPace(100 / speed) : null;
    }
    if (work.mode === "interval") {
      const mean = k => { const a = (L || []).map(l => l[k]).filter(x => x != null); return a.length ? workSum(a) / a.length : null; };
      const sw = (L || []).map(l => l.swolf).filter(x => x != null);
      v.lengths = L;
      v.avg_swolf = r(mean("swolf"), 1); v.best_swolf = sw.length ? Math.min(...sw) : null;
      v.avg_stroke_rate = r(mean("stroke_rate"), 1);
      v.num_active_lengths = L ? L.length : null;
    }
  } else {
    v.avg_cadence = r(workAvg(segs, "cad"), 1) ?? col("cad", 0);
    v.max_cadence = null;
  }
  v.avg_power_w = r(workAvg(segs, "power")) ?? col("power", 0);
  const np = segs.filter(x => x.np);
  v.normalized_power_w = np.length === segs.length ? r((workSum(np.map(x => x.np ** 4 * x.dur_s)) / workSum(np.map(x => x.dur_s))) ** 0.25) : null;
  v.max_power_w = null;
  v.avg_stance_time_ms = col("gct", 0);
  v.avg_stance_time_pct = null;
  v.avg_balance_pct = col("balance", 2);
  v.avg_vertical_ratio_pct = col("vr", 1);
  v.avg_vertical_oscillation_mm = col("vo", 1);
  v.avg_step_length_mm = col("sl", 0);
  v.avg_grade_pct = null;
  v.total_steps = null;
  if (w.hr_zones) v.hr_zones = { ...w.hr_zones, time_s: null }; // Zeiten der Uhr gelten für die ganze Einheit
  memo.view = v;
  return v;
}

// Darf man Puls und Tempo zweier (Belastungs-)Einheiten vergleichen? Nur
// Gleiches mit Gleichem: Dauerlauf mit Dauerlauf, Intervalle mit ähnlich
// langen Intervallen (bei kurzen steigt der Puls nicht bis zum Endwert).
const workBreaks = k => k.segments.slice(1).map((s,i) => Math.max(0,s.start_s-k.segments[i].end_s));
const workSimilar = (x,y,tol) => Math.abs(x-y) <= tol*Math.max(x,y);
function workCloseStructure(x,y,sport) {
  if (!x || !y || x.mode !== y.mode) return false;
  const a = x.segments, b = y.segments;
  if (!workSimilar(a.length,b.length,.2) || !workSimilar(x.dur_s,y.dur_s,.2) || !workSimilar(x.avgSeg_s,y.avgSeg_s,.2)) return false;
  if (a.length > 1) {
    const bx = workBreaks(x), by = workBreaks(y);
    if (!workSimilar(workSum(bx)/x.dur_s,workSum(by)/y.dur_s,.25) || !workSimilar(workSum(bx)/bx.length,workSum(by)/by.length,.25)) return false;
  }
  return a.every((s,i) => {
    const r = b[Math.floor(i*b.length/a.length)];
    return workSimilar(s.dur_s,r.dur_s,.25) && (sport === "Rad" || !s.dist_m || !r.dist_m || workSimilar(s.dist_m,r.dist_m,.2));
  });
}

function sameWorkKind(a, b) {
  const x = a && a._work, y = b && b._work;
  if (!x && !y) return true;
  if (!x || !y || x.mode !== y.mode) return false;
  return workCloseStructure(x,y,workGroup(a));
}

// Eine Zeile für KI-Kontext, Lessons Learned und Coach-Chat.
function workSummaryText(w) {
  const v = workView(w), k = v._work;
  if (!k) return "";
  const g = workGroup(w);
  const bits = [k.label, `zusammen ${fmtDurationClock(k.dur_s)} min`];
  if (k.dist_m) bits.push(k.dist_m >= 1000 && g !== "Schwimmen" ? `${fmtNum(k.dist_m / 1000, 2)} km` : `${Math.round(k.dist_m)} m`);
  if (v.pace_min_per_km) bits.push(`Ø ${v.pace_min_per_km} min/km`);
  else if (v.pace_min_per_100m) bits.push(`Ø ${v.pace_min_per_100m} min/100m`);
  if (v.avg_power_w) bits.push(`${g === "Laufen" ? "Laufleistung " : ""}Ø ${Math.round(v.avg_power_w)} W`);
  else if (g === "Rad" && v.speed_kmh) bits.push(`Ø ${fmtNum(v.speed_kmh, 1)} km/h`);
  if (v.avg_hr) bits.push(`Ø HF ${v.avg_hr}`);
  const peak = workPeakHr(k);
  if (peak && k.mode === "interval") bits.push(`Pulsspitze je Abschnitt Ø ${peak}`);
  const f = workFadePct(k, g);
  if (f != null) bits.push(Math.abs(f) < 1.5 ? "gleichmäßig durchgezogen" : `zweite Hälfte der Abschnitte ${fmtNum(Math.abs(f), 1)} % ${f > 0 ? (g === "Rad" ? "stärker" : "schneller") : (g === "Rad" ? "schwächer" : "langsamer")}`);
  return bits.join(", ");
}
