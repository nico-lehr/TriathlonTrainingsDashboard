// "Messwerte vergleichen" in der Detailansicht einer Einheit: Puls, Pace,
// Höhe, Leistung usw. übereinandergelegt oder untereinander, mit einer
// gemeinsamen Markierung und einem Ausschnitt zum Hineinzoomen.
// Berechnung: js/analytics/metric-overlay.js. Eingebunden von workout-card.js
// (buildMetricOverlayHtml + renderMetricOverlay), dadurch auch im Kalender.

const METRIC_OVERLAY_KEY = "triathlon_dashboard_metric_overlay_v1"; // Geräte-Einstellung: {open, mode, keys}

function metricOverlayPrefs() {
  try { return JSON.parse(localStorage.getItem(METRIC_OVERLAY_KEY)) || {}; } catch (e) { return {}; }
}
function saveMetricOverlayPrefs(change) {
  try { localStorage.setItem(METRIC_OVERLAY_KEY, JSON.stringify({ ...metricOverlayPrefs(), ...change })); } catch (e) { /* dann gilt es nur jetzt */ }
}

function buildMetricOverlayHtml(w) {
  if (overlaySeries(w).length < 2) return ""; // nichts zu vergleichen
  return `<details class="mo"${metricOverlayPrefs().open ? " open" : ""}>
      <summary><span><b>Messwerte vergleichen</b><small>Verläufe übereinander oder untereinander</small></span></summary>
      <div class="mo-body"></div>
    </details>`;
}

function fmtOverlayTime(s) {
  const r = Math.round(s), h = Math.floor(r / 3600), m = Math.floor(r / 60) % 60, sec = String(r % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function renderMetricOverlay(w, rootEl) {
  const box = rootEl.querySelector(".mo");
  if (!box) return;
  let drawn = false;
  const start = () => { if (!drawn) { drawn = true; mountMetricOverlay(w, box.querySelector(".mo-body")); } };
  box.addEventListener("toggle", () => {
    saveMetricOverlayPrefs({ open: box.open });
    if (box.open) start();
  });
  if (box.open) start();
}

function mountMetricOverlay(w, body) {
  const series = overlaySeries(w);
  // Kurve und Cursor zeigen die Aufnahme, Mittelwerte folgen dem Umschalter.
  const view = workDetailView(w);
  if (view._work) {
    for (const s of series) {
      const raw = view.stream[s.key === "pace" ? "speed" : s.key];
      s.workVals = s.vals.map((v, i) => raw?.[i] == null ? null : v);
    }
  }
  const t = w.stream.t, dist = w.stream.dist || [], last = t.length - 1;
  const maxGap = overlayMaxGap(t);
  const minWindow = Math.min(last, 8); // kleinster Ausschnitt in Messpunkten
  let keys = overlaySelection(series, metricOverlayPrefs().keys);
  let mode = metricOverlayPrefs().mode === "stacked" ? "stacked" : "overlay";
  let from = 0, to = last, cursor = null;

  body.innerHTML = `
    <div class="mo-chips" role="group" aria-label="Messwerte auswählen">${series.map(s => `
      <button type="button" class="mo-chip" data-key="${s.key}" style="--mo-c:var(--mo-${s.key})"><i></i><span>${s.label}</span><b></b></button>`).join("")}
    </div>
    <div class="mo-row">
      <div class="cal-view-toggle mo-mode">
        <button type="button" class="cal-view-btn" data-mode="overlay">Übereinander</button>
        <button type="button" class="cal-view-btn" data-mode="stacked">Untereinander</button>
      </div>
      <span class="mo-pos"></span>
    </div>
    <div class="mo-plot" tabindex="0" role="group" aria-label="Verlaufsdiagramm. Mit den Pfeiltasten von Messpunkt zu Messpunkt gehen."></div>
    <div class="mo-zoom">
      <div class="mo-track"><div class="mo-window"></div>
        <button type="button" class="mo-handle" data-end="from" role="slider" aria-label="Anfang des Ausschnitts"></button>
        <button type="button" class="mo-handle" data-end="to" role="slider" aria-label="Ende des Ausschnitts"></button>
      </div>
      <button type="button" class="mo-reset">Alles zeigen</button>
    </div>
    <p class="mo-note"></p>`;
  const $ = sel => body.querySelector(sel);
  const plot = $(".mo-plot"), pos = $(".mo-pos"), track = $(".mo-track"), note = $(".mo-note");
  const shown = () => keys.map(k => series.find(s => s.key === k));
  let geo = null; // Geometrie der letzten Zeichnung, für Markierung und Zeiger

  /* ---------- Zeichnen ---------- */

  function draw() {
    const W = plot.clientWidth;
    if (!W) return;
    const stacked = mode === "stacked", list = shown();
    const padL = stacked ? 58 : 6, padR = stacked ? 8 : 50, axisH = 22;
    const laneH = stacked ? 92 : 230, laneGap = stacked ? 14 : 0;
    const lanes = stacked ? list.length : 1;
    const H = lanes * laneH + (lanes - 1) * laneGap + axisH + 6;
    const t0 = t[from], t1 = t[to];
    const x = time => padL + (time - t0) / ((t1 - t0) || 1) * (W - padL - padR);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, "aria-hidden": "true" });
    const text = (attrs, str) => { const el = svgEl("text", { class: "axis-label", ...attrs }); el.textContent = str; svg.appendChild(el); };
    const bottom = H - axisH;

    // Zeitachse: runde Abstände, höchstens etwa alle 70 px eine Beschriftung
    const step = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].find(s => (t1 - t0) / s <= (W - padL - padR) / 70) || 14400;
    for (let v = Math.ceil(t0 / step) * step; v <= t1; v += step) {
      svg.appendChild(svgEl("line", { x1: x(v), x2: x(v), y1: 6, y2: bottom, class: "grid-line" }));
      text({ x: Math.max(14, Math.min(W - 14, x(v))), y: H - 6, "text-anchor": "middle" }, fmtOverlayTime(v));
    }

    const rows = list.map((s, li) => {
      const top = 6 + (stacked ? li * (laneH + laneGap) : 0), h = laneH - 6;
      const y = v => top + h - Math.max(0, Math.min(1, (v - s.scale.lo) / (s.scale.hi - s.scale.lo))) * h;
      if (stacked || li === 0) svg.appendChild(svgEl("line", { x1: padL, x2: W - padR, y1: top + h, y2: top + h, class: "grid-line" }));
      return { s, y, top, h };
    });
    // Höhe zuerst, sie liegt als Fläche hinter den anderen Linien
    [...rows].sort((a, b) => (b.s.key === "alt") - (a.s.key === "alt")).forEach(({ s, y, top, h }) => {
      overlaySegments(t, s.vals, from, to, maxGap).forEach(seg => {
        const line = seg.map(i => `${x(t[i]).toFixed(1)} ${y(s.vals[i]).toFixed(1)}`).join(" L");
        const color = `stroke:var(--mo-${s.key})`;
        if (s.key === "alt") svg.appendChild(svgEl("path", { d: `M${x(t[seg[0]])} ${top + h} L${line} L${x(t[seg[seg.length - 1]])} ${top + h} Z`, class: "mo-area", style: "fill:var(--mo-alt)" }));
        svg.appendChild(svgEl("path", { d: `M${line}${seg.length === 1 ? " L" + line : ""}`, class: `mo-line${s.key === "alt" && !stacked ? " mo-back" : ""}`, style: color }));
      });
      if (stacked) {
        text({ x: padL - 6, y: top + 10, "text-anchor": "end" }, s.fmt(s.scale.hi).split(" ")[0]);
        text({ x: padL - 6, y: top + h, "text-anchor": "end" }, s.fmt(s.scale.lo).split(" ")[0]);
        text({ x: padL - 6, y: top + h / 2 + 4, "text-anchor": "end", class: "axis-label mo-name" }, s.short);
      }
    });
    if (!stacked) {
      // Namen am Linienende, mit Mindestabstand statt übereinander
      const ends = rows.map(r => {
        let i = to; while (i > from && r.s.vals[i] == null) i--;
        return { s: r.s, y: r.s.vals[i] == null ? r.top + r.h : r.y(r.s.vals[i]) };
      }).sort((a, b) => a.y - b.y);
      ends.forEach((e, i) => { e.ly = Math.max(e.y, i ? ends[i - 1].ly + 14 : 12); });
      for (let i = ends.length - 1, max = bottom - 4; i >= 0; i--, max -= 14) ends[i].ly = Math.min(ends[i].ly, max);
      ends.forEach(e => {
        svg.appendChild(svgEl("line", { x1: W - padR + 3, x2: W - padR + 9, y1: e.ly, y2: e.ly, class: "mo-line", style: `stroke:var(--mo-${e.s.key})` }));
        text({ x: W - padR + 12, y: e.ly + 4 }, e.s.short);
      });
    }
    const hair = svgEl("line", { y1: 6, y2: bottom, class: "mo-hair" });
    svg.appendChild(hair);
    const dots = rows.map(r => { const c = svgEl("circle", { r: 4.5, class: "mo-dot", style: `fill:var(--mo-${r.s.key})` }); svg.appendChild(c); return c; });
    plot.replaceChildren(svg);
    geo = { W, padL, padR, x, rows, hair, dots, t0, t1 };
    showCursor();
  }

  // Markierung + Zahlen: mit Markierung der Wert an dieser Stelle, ohne sie
  // der Durchschnitt des sichtbaren Ausschnitts.
  function showCursor() {
    if (!geo) return;
    const on = cursor != null;
    geo.hair.style.display = on ? "" : "none";
    if (on) { geo.hair.setAttribute("x1", geo.x(t[cursor])); geo.hair.setAttribute("x2", geo.x(t[cursor])); }
    geo.rows.forEach((r, i) => {
      const v = on ? r.s.vals[cursor] : null;
      geo.dots[i].style.display = v == null ? "none" : "";
      if (v != null) { geo.dots[i].setAttribute("cx", geo.x(t[cursor])); geo.dots[i].setAttribute("cy", r.y(v)); }
    });
    body.querySelectorAll(".mo-chip").forEach(btn => {
      const s = series.find(m => m.key === btn.dataset.key), active = keys.includes(s.key);
      const v = !active ? null : on ? s.vals[cursor] : overlayAverage(s.workVals || s.vals, from, to);
      btn.querySelector("b").textContent = !active ? "" : v == null ? "–" : (on ? "" : "Ø ") + s.fmt(v);
    });
    const km = on && dist[cursor] != null && dist[cursor] > 0 ? ` · ${fmtNum(dist[cursor] / 1000, 2)} km` : "";
    pos.textContent = on ? `bei ${fmtOverlayTime(t[cursor])}${km}`
      : from === 0 && to === last ? (view._work ? "Ø Übungsphase" : "Ø ganzes Training")
      : `Ø ${view._work ? "Übungsphase · " : ""}${fmtOverlayTime(t[from])}–${fmtOverlayTime(t[to])}`;
  }

  function refresh() {
    body.querySelectorAll(".mo-chip").forEach(btn => {
      const active = keys.includes(btn.dataset.key);
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
      // Mindestens einer bleibt an, höchstens METRIC_OVERLAY_MAX
      btn.disabled = active ? keys.length === 1 : keys.length >= METRIC_OVERLAY_MAX;
    });
    body.querySelectorAll(".mo-mode button").forEach(b => {
      b.classList.toggle("active", b.dataset.mode === mode);
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
    });
    const pct = i => (t[i] - t[0]) / ((t[last] - t[0]) || 1) * 100;
    $(".mo-window").style.cssText = `left:${pct(from)}%;right:${100 - pct(to)}%`;
    body.querySelectorAll(".mo-handle").forEach(h => {
      const i = h.dataset.end === "from" ? from : to;
      h.style.left = `${pct(i)}%`;
      h.setAttribute("aria-valuemin", "0");
      h.setAttribute("aria-valuemax", String(Math.round(t[last])));
      h.setAttribute("aria-valuenow", String(Math.round(t[i])));
      h.setAttribute("aria-valuetext", fmtOverlayTime(t[i]));
    });
    $(".mo-reset").hidden = from === 0 && to === last;
    note.textContent = (mode === "overlay" ? "Jede Linie hat ihre eigene Skala: Vergleiche den Verlauf, nicht die Höhe der Linien zueinander. " : "")
      + (keys.includes("pace") ? "Beim Tempo heißt weiter oben: schneller. " : "")
      + (from === 0 && to === last ? "Zieh die beiden Punkte zusammen, um hineinzuzoomen. " : "")
      + (series.length > METRIC_OVERLAY_MAX && keys.length >= METRIC_OVERLAY_MAX ? `Höchstens ${METRIC_OVERLAY_MAX} Werte gleichzeitig.` : "");
    draw();
  }

  /* ---------- Bedienung ---------- */

  body.querySelectorAll(".mo-chip").forEach(btn => btn.addEventListener("click", () => {
    const k = btn.dataset.key;
    keys = keys.includes(k) ? keys.filter(x => x !== k) : [...keys, k];
    keys = series.map(s => s.key).filter(x => keys.includes(x)); // feste Reihenfolge
    saveMetricOverlayPrefs({ keys });
    refresh();
  }));
  body.querySelectorAll(".mo-mode button").forEach(b => b.addEventListener("click", () => {
    mode = b.dataset.mode;
    saveMetricOverlayPrefs({ mode });
    refresh();
  }));

  const point = e => {
    if (!geo) return;
    const f = (e.clientX - plot.getBoundingClientRect().left - geo.padL) / (geo.W - geo.padL - geo.padR);
    cursor = Math.max(from, Math.min(to, overlayNearestIndex(t, geo.t0 + f * (geo.t1 - geo.t0))));
    showCursor();
  };
  plot.addEventListener("pointerdown", point);
  plot.addEventListener("pointermove", point);
  // Am Handy bleibt die Markierung nach dem Loslassen stehen, damit man die Werte lesen kann
  plot.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") { cursor = null; showCursor(); } });
  plot.addEventListener("keydown", e => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      cursor = cursor == null ? from : Math.max(from, Math.min(to, cursor + (e.key === "ArrowRight" ? 1 : -1)));
      showCursor();
    }
  });
  plot.addEventListener("blur", () => { cursor = null; showCursor(); });

  const setRange = (a, b) => {
    from = a; to = b;
    if (cursor != null && (cursor < from || cursor > to)) cursor = null;
    refresh();
  };
  const moveEnd = (end, i) => end === "from"
    ? setRange(Math.max(0, Math.min(i, to - minWindow)), to)
    : setRange(from, Math.min(last, Math.max(i, from + minWindow)));
  // Zieht ein Bedienelement; onMove bekommt die Zeit unter dem Finger
  const drag = (el, begin) => el.addEventListener("pointerdown", e => {
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const timeAt = ev => { const r = track.getBoundingClientRect(); return t[0] + (ev.clientX - r.left) / r.width * (t[last] - t[0]); };
    const onMove = begin(timeAt(e));
    const move = ev => onMove(timeAt(ev));
    const end = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", end); el.removeEventListener("pointercancel", end); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  });
  body.querySelectorAll(".mo-handle").forEach(h => {
    drag(h, () => { h.focus(); return time => moveEnd(h.dataset.end, overlayNearestIndex(t, time)); });
    h.addEventListener("keydown", e => {
      const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (d) { e.preventDefault(); moveEnd(h.dataset.end, (h.dataset.end === "from" ? from : to) + d * Math.max(1, Math.round(last / 50))); }
    });
  });
  // Den ganzen Ausschnitt verschieben
  drag($(".mo-window"), time0 => {
    const a = from, width = to - from, i0 = overlayNearestIndex(t, time0);
    return time => { const n = Math.max(0, Math.min(last - width, a + overlayNearestIndex(t, time) - i0)); setRange(n, n + width); };
  });
  $(".mo-reset").addEventListener("click", () => setRange(0, last));

  refresh();
  if (typeof ResizeObserver !== "undefined") {
    let width = plot.clientWidth;
    new ResizeObserver(() => { if (plot.clientWidth !== width) { width = plot.clientWidth; draw(); } }).observe(plot);
  }
}
