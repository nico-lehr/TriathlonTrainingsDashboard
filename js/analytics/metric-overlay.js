// Messwerte EINER Einheit gemeinsam betrachten (Puls, Pace, Höhe, Leistung ...):
// Aufbereitung für die Ansicht "Messwerte vergleichen" in der Detailansicht
// (js/components/metric-overlay.js). Reine Berechnung, kein DOM.
//
// Alle Reihen teilen sich die Zeitachse aus workout.stream.t. Weil Puls, Meter
// und Watt keine gemeinsame Einheit haben, bekommt jede Reihe ihre eigene Skala
// (metricScale) - verglichen wird der VERLAUF, die echten Werte stehen im Text.

const METRIC_OVERLAY_MAX = 4; // mehr Linien übereinander kann niemand mehr lesen

// minSpan: kleinste Spanne der Skala. Ohne sie sähe ein flacher Kurs mit 3 m
// Höhenunterschied genauso bergig aus wie eine Alpenetappe.
const OVERLAY_METRICS = [
  { key: "hr", short: "Puls", minSpan: 20 },
  { key: "pace", short: "Pace", minSpan: 0.4 },
  { key: "alt", short: "Höhe", minSpan: 20 },
  { key: "power", short: "Watt", minSpan: 40 },
  { key: "cad", short: "Kadenz", minSpan: 10 },
  { key: "sl", short: "Schritt", minSpan: 100 },
  { key: "gct", short: "Boden", minSpan: 20 },
  { key: "vr", short: "Vertikal", minSpan: 1 },
];

function overlayMetricText(key, sportRaw) {
  const whole = unit => v => `${Math.round(v)} ${unit}`;
  if (key === "pace") {
    // Gerechnet wird mit m/s: mehr = schneller, und eine Gehpause sprengt die
    // Skala nicht (als Pace wären das 20 min/km und mehr).
    if (sportRaw === "running") return { label: "Pace", short: "Pace", fmt: v => `${secondsToPace(1000 / v)} /km` };
    if (sportRaw === "swimming") return { label: "Pace", short: "Pace", fmt: v => `${secondsToPace(100 / v)} /100m` };
    return { label: "Tempo", short: "Tempo", fmt: v => `${fmtNum(v * 3.6, 1)} km/h` };
  }
  if (key === "cad") {
    if (sportRaw === "cycling") return { label: "Trittfrequenz", fmt: whole("U/min") };
    if (sportRaw === "swimming") return { label: "Zugfrequenz", fmt: whole("Züge/min") };
    return { label: "Schrittfrequenz", fmt: whole("spm") };
  }
  return {
    hr: { label: "Puls", fmt: whole("bpm") },
    alt: { label: "Höhe", fmt: whole("m") },
    power: { label: "Leistung", fmt: whole("W") },
    sl: { label: "Schrittlänge", fmt: v => `${fmtNum(v / 1000, 2)} m` },
    gct: { label: "Bodenkontakt", fmt: whole("ms") },
    vr: { label: "Vertikales Verhältnis", fmt: v => `${fmtNum(v, 1)} %` },
  }[key];
}

// Reihe eines Messwerts, gleich lang wie stream.t (null = kein Messwert).
// null statt einer Reihe, wenn es keinen echten Verlauf gibt.
function overlayValues(w, key) {
  const stream = w.stream;
  const raw = stream && stream[key === "pace" ? "speed" : key];
  if (!raw) return null;
  // Becken: Tempo zwischen zwei Wenden ist von der Uhr nur interpoliert, und
  // die Bahnen haben keinen Zeitstempel - auf dieser Zeitachse nicht ehrlich
  // darstellbar (die Pace je Bahn zeigt das eigene Diagramm darunter).
  if (key === "pace" && w.sport_raw === "swimming" && Array.isArray(w.lengths) && w.lengths.length) return null;
  // Indoor simuliert die Plattform die Höhe
  if (key === "alt" && (w.sport_raw === "swimming" || isIndoorRide(w))) return null;
  const vals = stream.t.map((_, i) => {
    const v = raw[i];
    if (v == null || !isFinite(v)) return null;
    return v > 0 || key === "alt" || ((key === "power" || key === "cad") && v === 0) ? v : null;
  });
  const valid = vals.filter(v => v != null);
  if (valid.length < 5 || valid.length / vals.length < 0.15) return null;
  // Konstante Reihe = nur ein Durchschnitt bzw. gar nichts gemessen
  if (new Set(valid.map(v => Math.round(v * 1000))).size <= 1) return null;
  return vals;
}

// Skala über das ganze Training. Einzelne Ausreißer (GPS-Sprung, Stehpause)
// bleiben außen vor, damit sie den Rest nicht flach drücken.
function metricScale(vals, minSpan) {
  const s = vals.filter(v => v != null).sort((a, b) => a - b);
  const q = p => s[Math.round(p * (s.length - 1))];
  let lo = q(0.02), hi = q(0.98);
  if (hi - lo < minSpan) { const mid = (lo + hi) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  const pad = (hi - lo) * 0.06;
  return { lo: lo - pad, hi: hi + pad };
}

// Alle Messwerte dieser Einheit, die einen echten Verlauf haben.
function overlaySeries(w) {
  if (!w.stream || !Array.isArray(w.stream.t) || w.stream.t.length < 5) return [];
  return OVERLAY_METRICS.map(m => {
    const vals = overlayValues(w, m.key);
    return vals ? { ...m, ...overlayMetricText(m.key, w.sport_raw), vals, scale: metricScale(vals, m.minSpan) } : null;
  }).filter(Boolean);
}

// Gemerkte Auswahl, soweit diese Einheit sie hergibt - sonst ein sinnvoller Start.
function overlaySelection(series, saved) {
  const has = k => series.some(s => s.key === k);
  const kept = (Array.isArray(saved) ? saved : []).filter(has).slice(0, METRIC_OVERLAY_MAX);
  if (kept.length >= 2) return kept;
  return ["hr", "pace", "alt", "power", "cad", "sl", "gct", "vr"].filter(has).slice(0, has("alt") ? 3 : 2);
}

// Mittelwert im Ausschnitt [from, to] (Positionen in stream.t), null ohne Werte.
function overlayAverage(vals, from, to) {
  let sum = 0, n = 0;
  for (let i = from; i <= to; i++) if (vals[i] != null) { sum += vals[i]; n++; }
  return n ? sum / n : null;
}

// Zerlegt eine Reihe in zusammenhängende Stücke [[index, ...], ...]. Kurze
// Aussetzer werden überbrückt, echte Lücken (Pause, Sensor weg) bleiben Lücken.
function overlaySegments(t, vals, from, to, maxGap) {
  const out = [];
  let last = null;
  for (let i = from; i <= to; i++) {
    if (vals[i] == null) continue;
    if (last == null || t[i] - t[last] > maxGap) out.push([]);
    out[out.length - 1].push(i);
    last = i;
  }
  return out;
}

// Ab welcher Zeitlücke (s) eine Linie unterbrochen wird.
function overlayMaxGap(t) {
  const steps = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b);
  return Math.max(20, 4 * (steps[Math.floor(steps.length / 2)] || 0));
}

// Position des Messpunkts, der der Zeit am nächsten liegt.
function overlayNearestIndex(t, time) {
  let lo = 0, hi = t.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= time) lo = mid; else hi = mid; }
  return time - t[lo] <= t[hi] - time ? lo : hi;
}
