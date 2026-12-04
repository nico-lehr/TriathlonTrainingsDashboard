// Schwimm-Analyse in der Detailansicht einer Beckeneinheit
// (eingebunden in buildWorkoutDetailHtml/renderWorkoutDetailCharts,
// workout-card.js). Rechnet nichts selbst - alle Werte kommen aus
// js/analytics/swim-intervals.js, damit Ansicht und KI dieselben Zahlen haben.
//
//   1. Kurzfazit: Zielbereich, effizienteste Frequenz, direkte Vergleiche
//   2. Verlauf zum Übereinanderlegen: Tempo, Puls, SWOLF, Zugfrequenz,
//      Züge/25 m je Bahn - frei an-/abschaltbar, jede Kurve mit eigener Skala
//   3. Punktwolke: jedes Intervall ein Punkt, Zugfrequenz gegen Tempo/SWOLF/
//      Puls/Zuglänge, Farbe = Puls
//   4. Intervall-Tabelle: Pause gehört zum Intervall, sortierbar, bester und
//      schwächster Wert je Spalte markiert

const SWIM_SERIES = [
  { key: "pace", label: "Tempo", unit: "/100m", color: "var(--c-schwimmen)", invert: true, fmt: v => secondsToPace(v), on: true },
  { key: "hr", label: "Puls", unit: "bpm", color: "var(--c-hr-max)", fmt: v => Math.round(v), on: true },
  { key: "swolf", label: "SWOLF", unit: "", color: "var(--c-warn)", fmt: v => Math.round(v), on: true, invert: true },
  { key: "rate", label: "Zugfrequenz", unit: "/min", color: "var(--c-laufen)", fmt: v => Math.round(v), on: true },
  { key: "spl", label: "Züge/25 m", unit: "", color: "var(--c-rad)", fmt: v => fmtNum(v, 0), on: false, invert: true },
];

const SWIM_SCATTER_Y = [
  { key: "sec100", label: "Tempo", fmt: v => `${secondsToPace(v)}/100m`, invert: true },
  { key: "swolf", label: "SWOLF", fmt: v => fmtNum(v, 1), invert: true },
  { key: "hr", label: "Puls", fmt: v => `${Math.round(v)} bpm`, invert: true },
  { key: "dps", label: "Strecke pro Zug", fmt: v => `${fmtNum(v, 2)} m` },
  { key: "spl", label: "Züge/25 m", fmt: v => fmtNum(v, 1), invert: true },
];

// Tabelle: Spalten; better = "low"/"high" markiert besten/schwächsten Wert
const SWIM_TABLE_COLS = [
  { key: "n", label: "Int.", fmt: i => `I${i.n}` },
  { key: "dist_m", label: "Strecke", fmt: i => `${i.lengths}×${i.dist_m / i.lengths} m` },
  { key: "time_s", label: "Zeit", fmt: i => fmtDurationClock(i.time_s) },
  { key: "sec100", label: "Tempo", better: "low", fmt: i => secondsToPace(i.sec100) },
  { key: "rate", label: "Zugfr.", fmt: i => (i.rate ? fmtNum(i.rate, 0) : "–") },
  { key: "spl", label: "Züge/25 m", better: "low", fmt: i => (i.spl ? fmtNum(i.spl, 1) : "–") },
  { key: "swolf", label: "SWOLF", better: "low", fmt: i => (i.swolf != null ? fmtNum(i.swolf, 1) : "–") },
  { key: "dps", label: "m/Zug", better: "high", fmt: i => (i.dps ? fmtNum(i.dps, 2) : "–") },
  { key: "hr", label: "Puls Ø/Max", better: "low", fmt: i => (i.hr ? `${i.hr}${i.maxHr ? ` <small>/ ${i.maxHr}</small>` : ""}` : "–") },
  { key: "restMaxHr", label: "Spitze Pause", fmt: i => (i.restMaxHr ? `${i.restMaxHr}` : "–") },
  { key: "mPerBeat", label: "m/Schlag", better: "high", fmt: i => (i.mPerBeat ? fmtNum(i.mPerBeat, 2) : "–") },
  { key: "rest_s", label: "Pause", fmt: i => (i.rest_s ? `${i.rest_s} s` : "–") },
];

function swimAnalysisFor(w) {
  if (typeof swimRateAnalysis !== "function") return null;
  try { return swimRateAnalysis(w); } catch (e) { return null; }
}

// Bahnen mit Zeitpunkt und Werten für den Verlauf. Ohne Startzeit (ältere
// Daten) laufen die Bahnen ohne Pausen hintereinander.
function swimLengthPoints(w, a) {
  const lens = (w.lengths || []).filter(l => l && Number(l.duration_s) > 0);
  const stream = w.stream;
  const hrAt = t => {
    if (!stream || !Array.isArray(stream.t) || !Array.isArray(stream.hr)) return null;
    let best = null, bd = Infinity;
    stream.t.forEach((x, k) => { const d = Math.abs(x - t); if (d < bd && stream.hr[k] != null) { bd = d; best = stream.hr[k]; } });
    return bd <= 20 ? best : null;
  };
  let cum = 0;
  const interval = new Map();
  a.intervals.forEach(i => { for (let k = 0; k < i.lengths; k++) interval.set(interval.size, i); });
  return lens.map((l, k) => {
    const start = l.start_s != null ? Number(l.start_s) : cum;
    cum = start + Number(l.duration_s);
    const sec100 = Number(l.duration_s) * 100 / a.pool;
    const stroked = Number(l.strokes) > 0;
    return {
      k, no: l.length_no || k + 1, start, end: start + Number(l.duration_s), interval: interval.get(k) || null,
      pace: sec100, hr: Number(l.hr) > 0 ? Number(l.hr) : hrAt(start + Number(l.duration_s) / 2),
      swolf: stroked ? (l.swolf != null ? Number(l.swolf) : Number(l.duration_s) + Number(l.strokes)) : null,
      rate: Number(l.stroke_rate) > 0 ? Number(l.stroke_rate) : null,
      spl: stroked ? Number(l.strokes) * 25 / a.pool : null,
      type: l.stroke_type || null,
    };
  });
}

function buildSwimAnalysisHtml(w) {
  const a = swimAnalysisFor(w);
  if (!a || !a.intervals || a.intervals.length < 2) return "";
  const pairs = typeof swimIntervalPairs === "function" ? swimIntervalPairs(a.intervals, 4) : [];
  const facts = [];
  if (a.isRateSession && a.steps) {
    facts.push(`<div class="sa-fact"><span>Zielbereich</span><b>${a.range[0]}–${a.range[1]} Züge/min</b></div>`);
    facts.push(`<div class="sa-fact"><span>Effizienteste Frequenz</span><b>${a.best.rate}/min</b><small>SWOLF ${fmtNum(a.best.swolf, 1)} · ${secondsToPace(a.best.sec100)}/100m</small></div>`);
    if (a.sweetSpot) facts.push(`<div class="sa-fact"><span>Ab hier kaum schneller</span><b>${a.sweetSpot.rate}/min</b><small>${secondsToPace(a.sweetSpot.sec100)}/100m</small></div>`);
    if (a.usualRate != null) facts.push(`<div class="sa-fact"><span>Gewohnt sonst</span><b>${fmtNum(a.usualRate, 0)}/min</b></div>`);
  }
  const pairHtml = pairs.length ? `<ul class="sa-pairs">${pairs.map(p => `<li>${escapeHtml(swimPairText(p))}</li>`).join("")}</ul>` : "";
  const chips = SWIM_SERIES.map(s => `<button type="button" class="chip sa-series${s.on ? " active" : ""}" data-key="${s.key}" style="--sa-c:${s.color}" aria-pressed="${s.on}"><i></i>${s.label}</button>`).join("");
  const yChips = SWIM_SCATTER_Y.map((s, k) => `<button type="button" class="chip sa-ychip${k === 0 ? " active" : ""}" data-key="${s.key}" aria-pressed="${k === 0}">${s.label}</button>`).join("");
  return `
    <div class="wd-swim">
      <h4>Schwimm-Analyse${a.isRateSession ? " · Zugfrequenz-Training" : ""}</h4>
      ${facts.length ? `<div class="sa-facts">${facts.join("")}</div>` : ""}
      ${pairHtml}
      <div class="sa-block">
        <h5>Verlauf je Bahn – Kurven übereinanderlegen</h5>
        <div class="sa-chips">${chips}</div>
        <div class="chart-wrap sa-overlay"></div>
        <p class="sa-hint">Jede Kurve hat ihre eigene Skala; oben ist immer „besser“ (schneller, weniger Züge, niedrigerer SWOLF). Grau hinterlegt: die Intervalle. Antippen zeigt alle Werte der Bahn.</p>
      </div>
      <div class="sa-block">
        <h5>Zugfrequenz im Vergleich – jedes Intervall ein Punkt</h5>
        <div class="sa-chips">${yChips}</div>
        <div class="chart-wrap sa-scatter"></div>
        <p class="sa-hint">Farbe = Ø Puls im Intervall (grün niedrig, rot hoch). Liegen zwei Punkte gleich hoch, aber einer ist grüner, warst du dort gleich gut mit weniger Puls.</p>
      </div>
      <details class="sa-block sa-details">
        <summary>Alle Intervall-Details (${a.intervals.length} Intervalle)</summary>
        <div class="wd-laps-scroll"><table class="wd-laps-table sa-table"><thead></thead><tbody></tbody></table></div>
        <p class="sa-hint">Die Pause gehört zum Intervall davor. <span class="sa-best">grün</span> = bester, <span class="sa-worst">orange</span> = schwächster Wert der Kraul-Intervalle. Spalte antippen zum Sortieren. „Spitze Pause“: Unter Wasser kommt der Puls verzögert an, die Spitze liegt oft erst in der Pause.</p>
      </details>
    </div>`;
}

function renderSwimAnalysis(w, rootEl) {
  const host = rootEl.querySelector(".wd-swim");
  if (!host) return;
  const a = swimAnalysisFor(w);
  if (!a) return;
  const pts = swimLengthPoints(w, a);
  const active = new Set(SWIM_SERIES.filter(s => s.on).map(s => s.key));
  const drawOverlay = () => drawSwimOverlay(host.querySelector(".sa-overlay"), pts, a, active);
  host.querySelectorAll(".sa-series").forEach(btn => btn.addEventListener("click", () => {
    const k = btn.dataset.key;
    if (active.has(k)) { if (active.size > 1) active.delete(k); } else active.add(k);
    btn.classList.toggle("active", active.has(k));
    btn.setAttribute("aria-pressed", active.has(k));
    drawOverlay();
  }));
  drawOverlay();

  let yKey = SWIM_SCATTER_Y[0].key;
  const drawScatter = () => drawSwimScatter(host.querySelector(".sa-scatter"), a, SWIM_SCATTER_Y.find(s => s.key === yKey));
  host.querySelectorAll(".sa-ychip").forEach(btn => btn.addEventListener("click", () => {
    yKey = btn.dataset.key;
    host.querySelectorAll(".sa-ychip").forEach(b => { b.classList.toggle("active", b === btn); b.setAttribute("aria-pressed", b === btn); });
    drawScatter();
  }));
  drawScatter();

  renderSwimTable(host.querySelector(".sa-table"), a);
}

// Mehrere Kurven je Bahn übereinander, jede mit eigener Skala (0..1 normiert).
function drawSwimOverlay(hostEl, pts, a, active) {
  hostEl.innerHTML = "";
  const series = SWIM_SERIES.filter(s => active.has(s.key) && pts.some(p => p[s.key] != null));
  if (!series.length || pts.length < 2) { hostEl.innerHTML = "<p class='empty-note'>Keine Bahn-Daten für diese Werte.</p>"; return; }
  // Breite wie der Platz auf dem Bildschirm, damit die Schrift auf dem Handy lesbar bleibt
  const W = Math.max(320, Math.min(900, hostEl.clientWidth || 640)), H = W < 500 ? 240 : 250, L = 40, R = 40, T = 12, B = 26;
  const t0 = pts[0].start, t1 = pts[pts.length - 1].end;
  const x = t => L + (t - t0) / Math.max(1, t1 - t0) * (W - L - R);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "sa-svg", role: "img", "aria-label": "Verlauf je Bahn" });
  // Intervalle hinterlegen
  const seen = new Set();
  pts.forEach(p => {
    const iv = p.interval;
    if (!iv || seen.has(iv.n)) return;
    seen.add(iv.n);
    const ps = pts.filter(q => q.interval === iv);
    const x0 = x(ps[0].start), x1 = x(ps[ps.length - 1].end);
    svg.appendChild(svgEl("rect", { x: x0, y: T, width: Math.max(1, x1 - x0), height: H - T - B, class: `sa-band${iv.kind !== "Kraul" || iv.role ? " sa-band-muted" : ""}` }));
    if (x1 - x0 > 22) {
      const lab = svgEl("text", { x: (x0 + x1) / 2, y: H - 8, class: "sa-band-label", "text-anchor": "middle" });
      lab.textContent = iv.rate && iv.kind === "Kraul" ? `I${iv.n} · ${Math.round(iv.rate)}` : `I${iv.n}`;
      svg.appendChild(lab);
    }
  });
  const scales = {};
  series.forEach((s, si) => {
    // Skala aus den Kraul-Bahnen (mit Zügen), damit langsame Technikbahnen
    // die Unterschiede zwischen den Intervallen nicht zusammendrücken
    const stroked = pts.filter(p => p.spl != null).map(p => p[s.key]).filter(v => v != null);
    const vals = stroked.length >= 2 ? stroked : pts.map(p => p[s.key]).filter(v => v != null);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.08;
    lo -= pad; hi += pad;
    const y = v => { const f = Math.max(-0.02, Math.min(1.02, (v - lo) / (hi - lo))); return T + (s.invert ? f : 1 - f) * (H - T - B); };
    scales[s.key] = { y, lo, hi };
    // Stufen je Bahn (wie auf der Uhr), Lücke bei Pause oder fehlendem Wert
    let d = "";
    let prev = null;
    pts.forEach(p => {
      const v = p[s.key];
      if (v == null) { prev = null; return; }
      const yy = y(v).toFixed(1);
      d += prev && Math.abs(p.start - prev.end) < 1.5 ? `L${x(p.start).toFixed(1)},${yy}` : `M${x(p.start).toFixed(1)},${yy}`;
      d += `L${x(p.end).toFixed(1)},${yy}`;
      prev = p;
    });
    svg.appendChild(svgEl("path", { d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", class: "sa-line" }));
    // Achse: erste Kurve links, zweite rechts
    if (si < 2) {
      [lo + pad, hi - pad].forEach(v => {
        const tx = svgEl("text", { x: si === 0 ? L - 6 : W - R + 6, y: y(v) + 4, "text-anchor": si === 0 ? "end" : "start", class: "sa-axis", fill: s.color });
        tx.textContent = s.fmt(v);
        svg.appendChild(tx);
      });
    }
  });
  const cursor = svgEl("line", { x1: 0, x2: 0, y1: T, y2: H - B, class: "sa-cursor", opacity: 0 });
  svg.appendChild(cursor);
  const hit = svgEl("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent" });
  const show = evt => {
    const box = svg.getBoundingClientRect();
    const px = (evt.clientX - box.left) / box.width * W;
    const t = t0 + (px - L) / (W - L - R) * (t1 - t0);
    const p = pts.reduce((b, q) => (Math.abs((q.start + q.end) / 2 - t) < Math.abs((b.start + b.end) / 2 - t) ? q : b), pts[0]);
    cursor.setAttribute("x1", x((p.start + p.end) / 2)); cursor.setAttribute("x2", x((p.start + p.end) / 2)); cursor.setAttribute("opacity", 1);
    const rows = SWIM_SERIES.filter(s => p[s.key] != null).map(s => `<span style="color:${s.color}">●</span> ${s.label}: ${s.fmt(p[s.key])}${s.unit ? " " + s.unit : ""}`);
    const iv = p.interval;
    showTip(evt, `<b>Bahn ${p.no}${iv ? ` · Intervall ${iv.n}` : ""}</b>${p.type && p.type !== "Kraul" ? ` (${escapeHtml(p.type)})` : ""}<br>${rows.join("<br>")}`, hostEl);
  };
  hit.addEventListener("pointermove", show);
  hit.addEventListener("pointerdown", show);
  hit.addEventListener("pointerleave", () => { hideTip(); cursor.setAttribute("opacity", 0); });
  svg.appendChild(hit);
  hostEl.appendChild(svg);
  const legend = document.createElement("div");
  legend.className = "sa-legend";
  legend.innerHTML = series.map(s => { const sc = scales[s.key]; const pad = (sc.hi - sc.lo) * 0.08 / 1.16; return `<span><i style="background:${s.color}"></i>${s.label} ${s.fmt(sc.lo + pad)}–${s.fmt(sc.hi - pad)}${s.unit ? " " + s.unit : ""}</span>`; }).join("") + (pts.some(p => p.spl == null && p.pace != null) ? "<span>Technikbahnen ohne Züge: nur Tempo und Puls</span>" : "");
  hostEl.appendChild(legend);
}

// Punktwolke: x = Zugfrequenz, y = gewählter Wert, Farbe = Puls.
function drawSwimScatter(hostEl, a, ySpec) {
  hostEl.innerHTML = "";
  const items = a.intervals.filter(i => i.kind === "Kraul" && !i.role && i.rate > 0 && i[ySpec.key] != null);
  if (items.length < 2) { hostEl.innerHTML = "<p class='empty-note'>Zu wenige Kraul-Intervalle mit Zugfrequenz für einen Vergleich.</p>"; return; }
  const W = Math.max(320, Math.min(900, hostEl.clientWidth || 640)), H = 240, L = 56, R = 16, T = 18, B = 34;
  const xs = items.map(i => i.rate), ys = items.map(i => i[ySpec.key]);
  const pad = (lo, hi) => { const p = Math.max((hi - lo) * 0.12, 0.5); return [lo - p, hi + p]; };
  const [x0, x1] = pad(Math.min(...xs), Math.max(...xs)), [y0, y1] = pad(Math.min(...ys), Math.max(...ys));
  const x = v => L + (v - x0) / (x1 - x0) * (W - L - R);
  const y = v => { const f = (v - y0) / (y1 - y0); return T + (ySpec.invert ? f : 1 - f) * (H - T - B); };
  const hrs = items.map(i => i.hr).filter(Boolean);
  const hrLo = Math.min(...hrs), hrHi = Math.max(...hrs);
  const hrColor = hr => { if (!hr || !hrs.length) return "var(--text-muted)"; const f = hrHi > hrLo ? (hr - hrLo) / (hrHi - hrLo) : 0.5; return `hsl(${Math.round(130 - f * 125)} 70% 48%)`; };
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "sa-svg", role: "img", "aria-label": `Zugfrequenz gegen ${ySpec.label}` });
  [0, 0.5, 1].forEach(f => {
    const v = y0 + (y1 - y0) * f;
    svg.appendChild(svgEl("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "sa-grid" }));
    const tx = svgEl("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", class: "sa-axis" });
    tx.textContent = ySpec.fmt(v);
    svg.appendChild(tx);
  });
  const step = Math.max(1, Math.round((x1 - x0) / 6));
  for (let v = Math.ceil(x0); v <= x1; v += step) {
    const tx = svgEl("text", { x: x(v), y: H - 16, "text-anchor": "middle", class: "sa-axis" });
    tx.textContent = v;
    svg.appendChild(tx);
  }
  const xl = svgEl("text", { x: (L + W - R) / 2, y: H - 2, "text-anchor": "middle", class: "sa-axis" });
  xl.textContent = "Zugfrequenz (Züge/min)";
  svg.appendChild(xl);
  if (a.range && a.isRateSession) {
    svg.insertBefore(svgEl("rect", { x: x(a.range[0]), y: T, width: Math.max(2, x(a.range[1]) - x(a.range[0])), height: H - T - B, class: "sa-range" }), svg.firstChild);
  }
  items.forEach(i => {
    const r = 6 + Math.min(6, i.dist_m / 50);
    const c = svgEl("circle", { cx: x(i.rate), cy: y(i[ySpec.key]), r, fill: hrColor(i.hr), class: "sa-dot", tabindex: 0 });
    const tip = evt => showTip(evt, `<b>Intervall ${i.n}</b> · ${i.lengths}×${i.dist_m / i.lengths} m<br>${fmtNum(i.rate, 0)} Züge/min · ${secondsToPace(i.sec100)}/100m<br>SWOLF ${i.swolf != null ? fmtNum(i.swolf, 1) : "–"} · ${i.spl ? fmtNum(i.spl, 1) : "–"} Züge/25 m · ${i.dps ? fmtNum(i.dps, 2) : "–"} m/Zug<br>Puls ${i.hr || "–"}${i.peakHr ? ` (Spitze ${i.peakHr})` : ""}`, hostEl);
    c.addEventListener("pointermove", tip);
    c.addEventListener("pointerdown", tip);
    c.addEventListener("pointerleave", hideTip);
    svg.appendChild(c);
    const lab = svgEl("text", { x: x(i.rate), y: y(i[ySpec.key]) - r - 3, "text-anchor": "middle", class: "sa-dot-label" });
    lab.textContent = `I${i.n}`;
    svg.appendChild(lab);
  });
  hostEl.appendChild(svg);
}

function renderSwimTable(table, a) {
  const rows = a.intervals.slice();
  const ref = rows.filter(i => i.kind === "Kraul" && !i.role);
  const mark = {};
  SWIM_TABLE_COLS.filter(c => c.better).forEach(c => {
    const vals = ref.map(i => i[c.key]).filter(v => v != null && v > 0);
    if (vals.length < 2) return;
    const lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) return;
    mark[c.key] = c.better === "low" ? { best: lo, worst: hi } : { best: hi, worst: lo };
  });
  let sortKey = "n", dir = 1;
  const draw = () => {
    table.querySelector("thead").innerHTML = `<tr>${SWIM_TABLE_COLS.map(c => `<th data-key="${c.key}" class="sa-th${c.key === sortKey ? " sa-sorted" : ""}">${c.label}${c.key === sortKey ? (dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr>`;
    const sorted = rows.slice().sort((p, q) => ((p[sortKey] ?? Infinity) - (q[sortKey] ?? Infinity)) * dir);
    table.querySelector("tbody").innerHTML = sorted.map(i => {
      const muted = i.kind !== "Kraul" || i.role;
      return `<tr class="${muted ? "wd-lap-rest" : ""}">${SWIM_TABLE_COLS.map(c => {
        const m = !muted && mark[c.key];
        const cls = m && i[c.key] === m.best ? "sa-best" : m && i[c.key] === m.worst ? "sa-worst" : "";
        const extra = c.key === "n" && muted ? ` <small>${escapeHtml(i.role || i.kind)}</small>` : "";
        return `<td class="${cls}">${c.fmt(i)}${extra}</td>`;
      }).join("")}</tr>`;
    }).join("");
    table.querySelectorAll(".sa-th").forEach(th => th.addEventListener("click", () => {
      if (sortKey === th.dataset.key) dir = -dir; else { sortKey = th.dataset.key; dir = 1; }
      draw();
    }));
  };
  draw();
}
