// Gemeinsame, lokal berechnete Fakten für Dashboard und Coach.
// Unbekannt bleibt null. Keine Rohkurven, Koordinaten oder zusätzlichen API-Aufrufe.
const CoachEvidence = (() => {
  const num = Number.isFinite;
  const mean = xs => xs.length ? workSum(xs) / xs.length : null;
  const median = xs => {
    const a = xs.filter(num).sort((a,b) => a-b), i = Math.floor(a.length / 2);
    return a.length ? (a[i] + a[a.length - 1 - i]) / 2 : null;
  };
  const show = (x, unit = "") => num(x) ? Math.round(x) + unit : "–";
  const decimal = x => x.toFixed(1).replace(".", ",");
  const seconds = w => w.duration_s || w.duration_min * 60;
  const all = () => typeof ALL !== "undefined" && Array.isArray(ALL) ? ALL : [];
  const profile = () => typeof athleteProfile === "undefined" ? {} : athleteProfile || {};
  const plans = () => typeof plannedWorkouts !== "undefined" && Array.isArray(plannedWorkouts) ? plannedWorkouts : [];
  const day = w => w._date ? localDateStr(w._date) : String(w.date || "").slice(0,10);
  const supported = w => ["Laufen","Rad","Schwimmen"].includes(w.sport);
  const entry = w => typeof getWorkoutNote === "function" ? getWorkoutNote(w.file) || {} : {};
  const weather = ["Sonnig", "Bewölkt", "Regen", "Wind", "Hitze", "Kälte", "Schnee", "Indoor"];
  const fields = [
    ["airC", "Lufttemperatur", "°C", -60, 60],
    ["carbsG", "Kohlenhydrate", "g", 0, 5000],
    ["drinkMl", "Getrunken", "ml", 0, 50000]
  ];
  function conditions(w) {
    const c = entry(w).conditions || {}, bits = [];
    if (weather.includes(c.weather)) bits.push(c.weather);
    if (num(c.airC)) bits.push(c.airC + " °C Luft");
    else if (num(w.avg_temp_c)) bits.push(w.avg_temp_c + " °C Sensor");
    const hours = seconds(w) / 3600;
    for (const [k,label,unit] of fields.slice(1)) {
      if (num(c[k])) bits.push(label + " " + c[k] + " " + unit +
        (hours > 0 ? " (" + show(c[k] / hours, " " + unit + "/h") + ")" : ""));
    }
    return bits.join(", ");
  }

  // Zeitgewichtete Mittel. Ein Messpunkt steht im FIT-Import für den
  // folgenden Zeitbereich. Große Lücken und überlappende Randwerte aussparen.
  function samples(w) {
    const s = w.stream, t = s?.t;
    if (!Array.isArray(t) || t.length < 2) return [];
    const step = median(t.slice(1).map((v,i) => v-t[i]));
    if (!(step > 0 && step <= 40)) return [];
    const out = [];
    t.forEach((start,i) => {
      const dt = (t[i+1] ?? start + step) - start;
      if (!(dt > 0 && dt <= Math.min(40, step * 2.5))) return;
      const hr = s.hr?.[i];
      out.push({start, end:start + dt, dur_s:dt, hr:hr >= 30 && hr <= 240 ? hr : null,
        speed:s.speed?.[i], power:s.power?.[i], cad:s.cad?.[i]});
    });
    return out;
  }

  function recovery(seg, next, pts, blocks, sport) {
    const a = seg.end_s, b = next.start_s, dur = b-a;
    if (!(dur > 0)) return null;
    const inside = pts.filter(p => p.start >= a && p.end <= b);
    const laps = blocks.filter(l => l.start_s >= a && l.end_s <= b);
    const covered = (list,key) => workSum(list.filter(l => num(l[key])).map(l => l.dur_s)) >= dur * .75;
    const avg = key => covered(laps,key) ? workAvg(laps,key) : covered(inside,key) ? workAvg(inside,key) : null;
    const speed = avg("speed"), power = avg("power"), cad = avg("cad");
    const effort = sport === "Rad" ? power ?? cad : speed;
    const kind = effort == null ? "unklar" : effort > (sport === "Rad" ? 5 : .2) ? "aktiv" : "passiv";
    // Nur echte Messfenster innerhalb der jeweiligen Phase. Nie max_hr
    // oder den Pausenmittelwert als Puls am Übergang verwenden.
    function near(list,t) {
      let value = null, best = 10;
      for (const p of list) {
        const d = Math.abs((p.start+p.end)/2-t);
        if (p.hr && p.dur_s <= 20 && d <= best) { best = d; value = p.hr; }
      }
      return value;
    }
    const end = seg.pulse ? seg.pulse[0] : near(pts.filter(p => p.start >= seg.start_s && p.end <= a),a);
    const last = laps.at(-1);
    const before = last?.pulse && Math.abs(last.end_s-b)<1 ? last.pulse[0] : near(inside,b);
    const drops = [30,60,120].map((sec,i) => {
      const hr = dur < sec ? null : seg.pulse ? seg.pulse[i+1] : near(inside,a+sec);
      return end && hr ? end-hr : null;
    });
    const dist = laps.length && laps.every(l => num(l.dist_m)) && covered(laps,"dist_m")
      ? workSum(laps.map(l => l.dist_m)) : null;
    return {dur,kind,end,before,drops,power,speed,dist,hr:avg("hr"),raw:!!seg.pulse};
  }

  function efficiency(w, work, pts) {
    if (!["Laufen","Rad"].includes(w.sport) || (work && work.segments.length !== 1)) return null;
    const seg = work?.segments[0], start = seg?.start_s ?? 0, end = seg?.end_s ?? seconds(w);
    const key = w.sport === "Rad" ? "power" : "speed";
    if (!(end - start >= 1200) || (!seg && w.laps?.some(l => WORK_REST_LABELS.includes(l.intensity) || l.intensity === "interval"))) return null;
    const mid = (start+end)/2;
    const halves = [[start,mid],[mid,end]].map(([a,b]) => {
      const rows = pts.filter(p => p.start >= a && p.end <= b && p.hr && p[key] > 0);
      if (rows.length < 10 || workSum(rows.map(p => p.dur_s)) < .85*(b-a)) return null;
      const effort = workAvg(rows,key), hr = workAvg(rows,"hr");
      const variance = workAvg(rows.map(p => ({dur_s:p.dur_s, sq:(p[key]-effort)**2})), "sq");
      if (Math.sqrt(variance)/effort > .15) return null;
      return { effort, ratio:effort * 60/hr };
    });
    const [x,y] = halves;
    if (!x || !y || Math.abs(y.effort/x.effort-1) > .05) return null;
    return { first:x.ratio, last:y.ratio, drift:100*(1-y.ratio/x.ratio), unit:key === "power" ? "J/Schlag" : "m/Schlag" };
  }

  function matchedPlan(w) {
    if (!supported(w) || !day(w)) return null;
    const options = plans().filter(p => p.date === day(w) && p.sport === w.sport && p.status !== "uebersprungen");
    if (options.length !== 1 || all().some(o => !o.is_summary && o !== w && o.file !== w.file && o.sport === w.sport && day(o) === day(w))) return null;
    return options[0];
  }

  function planSteps(p) {
    if (!p) return [];
    const steps = typeof plannedWorkoutSteps === "function" ? plannedWorkoutSteps(p) : p.steps;
    if (!Array.isArray(steps)) return [];
    const flat = steps.flatMap(s => s.type === "repeat" ? Array.from({length:Math.min(50,s.count)}, () => s.steps).flat() : [s]);
    return flat.flatMap((s,i) => s.type === "interval" ? [{step:s, rest:["rest","recovery"].includes(flat[i+1]?.type) ? flat[i+1] : null}] : []);
  }

  function zone(w, seg, target, hrTable) {
    if (!Number.isInteger(target?.zone) || target.zone < 1 || target.zone > 5) return null;
    const z = target.zone, prof = profile();
    let value, lo, hi, label;
    if (target.kind === "hr_zone") {
      const t = hrTable;
      const avg = num(seg.hr) && seg.hr > 0 ? Math.round(seg.hr) : null;
      const hit = t && avg != null ? hrZoneOf(avg, t.lows) === z : null;
      const range = !t ? "" : z === 5 ? "ab " + t.lows[4] : t.lows[z-1] + "–" + (t.lows[z]-1);
      const text = "HF Z" + z + " " + (hit == null ? "offen" : hit ? "erreicht" : "außerhalb")
        + " (Ø " + show(avg, " bpm") + (range ? ", Ziel " + range + " bpm" : ", Zonengrenzen fehlen") + ")";
      return { kind: target.kind, hit, text };
    } else if (target.kind === "power_zone" && w.sport === "Rad") {
      const t = prof.ftpWatts && computeBikePowerZones(prof.ftpWatts)[z-1];
      value = seg.power; lo = t?.lowW; hi = t?.highW; label = "Watt";
    } else if (target.kind === "pace_zone" && ["Laufen","Schwimmen"].includes(w.sport)) {
      const t = computePaceZonesFromThreshold(w.sport === "Schwimmen" ? prof.swimCss : prof.runThresholdPace)?.[z-1];
      value = seg.speed > 0 ? Math.round((w.sport === "Schwimmen" ? 100 : 1000)/seg.speed) : null;
      lo = t && paceToSeconds(t.fastPace); hi = t && paceToSeconds(t.slowPace); label = "Pace";
    } else return null;
    const hit = [value,lo,hi].every(num) ? value >= lo && value <= hi : null;
    return {kind: target.kind, hit,text:label+" Z"+z+" "+(hit == null ? "offen" : hit ? "erreicht" : "außerhalb")};
  }

  const amount = s => s?.duration_min ? show(s.duration_min*60," s") : s?.distance_km ? show(s.distance_km*1000," m") : "";
  function planCheck(w,rows) {
    const p = matchedPlan(w), steps = planSteps(p);
    if (!steps.length) return "";
    if (!rows.length) return "Keine sichere Phasentrennung · "+steps.length+" geplante Abschnitte, kein Zonenscore";
    const targetTime = steps.every(s => s.step.duration_min > 0) ? workSum(steps.map(({step}) => step.duration_min * 60)) : null;
    const targetDist = steps.every(s => s.step.distance_km > 0) ? workSum(steps.map(({step}) => step.distance_km * 1000)) : null;
    const parts = [p.steps?.length ? "Plan" : "Plan (automatisch abgeleitet)", rows.length + "/" + steps.length + " Abschnitte"];
    if (targetTime) parts.push("Soll gesamt "+show(targetTime," s"));
    if (targetDist) parts.push("Soll gesamt "+show(targetDist," m"));
    if (steps.length !== rows.length || w.laps?.length >= (w.parser_version >= 5 ? 500 : 100)) return parts.join(" · ") + " · Zuordnung unsicher, kein Zonenscore";
    let hits = 0, rated = 0;
    const differences = [];
    function delta(step, dur, dist) {
      const diff = step?.duration_min && num(dur) ? dur - step.duration_min * 60 :
        step?.distance_km && num(dist) ? dist - step.distance_km * 1000 : null;
      if (diff == null) return "";
      return " ("+(Math.round(diff)>0 ? "+" : "")+show(diff, step.duration_min ? " s" : " m")+")";
    }
    const hrTable = steps.some(s => s.step.target?.kind === "hr_zone")
      ? hrZoneTable(w.sport, { workout: w, profile: profile(), workouts: all() }) : null;
    rows.forEach((row,i) => {
      const {step,rest} = steps[i], z = zone(w,row.seg,step.target,hrTable);
      row.zone = z;
      if (z?.hit != null) { rated++; if (z.hit) hits++; }
      const gap = row.gap;
      if (gap && rest?.duration_min) differences.push(gap.dur - rest.duration_min*60);
      row.target = [amount(step)+delta(step,row.seg.dur_s,row.seg.dist_m), z?.text,
        amount(rest) ? "Pause "+amount(rest)+(gap ? delta(rest,gap.dur,gap.dist) : " (offen)") : ""].filter(Boolean).join(" · ");
    });
    if (differences.length) parts.push("Pausenabweichung Ø "+show(mean(differences)," s")+" (Ist minus Soll)");
    if (rated) parts.push(hits+"/"+rated+" messbare Abschnittsmittel im Zielbereich");
    if (rows.some(row => row.zone?.kind === "hr_zone")) {
      parts.push("HF-Ziel nach Abschnittsmittel. Maximalpuls separat, Dauer einer Überschreitung daraus unbekannt");
    }
    return parts.join(" · ");
  }

  const hour = 3600000;
  function prior(at, hours, list = all()) {
    return list.filter(w => !w.is_summary && w._date && at-w._date > 0 && at-w._date <= hours*hour);
  }
  function load(at = new Date()) {
    const history = prior(at,672), lines = [];
    for (const sport of new Set(history.map(w => w.sport))) {
      const sets = history.filter(w => w.sport === sport);
      const values = [24,48,72,168,672].map(h => {
        const part = prior(at,h,sets);
        if (!part.length) return "–";
        const sum = part.every(w => seconds(w)>0) ? show(workSum(part.map(seconds))/60) : "?";
        const points = part.every(w => num(w.training_load)) ? show(workSum(part.map(w => w.training_load))) : "?";
        return sum+"/"+points;
      });
      lines.push(sport+" "+values.join(" · "));
    }
    return lines.length ? "Vorbelastung (Min/Load, nach Start, 24h · 48h · 72h · 7T · 28T, ? unvollständig) — "+lines.join(" | ") : "";
  }

  // Vergleichsmerkmale aus bereits erkannten Abschnitten. Keine Angaben
  // über die letzte Pause aus dem anschließenden Auslaufen ableiten.
  function effort(w) {
    if (w.sport === "Rad") return w.avg_power_w;
    const pace = paceToSeconds(w.sport === "Schwimmen" ? w.pace_min_per_100m : w.pace_min_per_km);
    return pace > 0 ? (w.sport === "Schwimmen" ? 100 : 1000)/pace : null;
  }
  const temp = w => entry(w).conditions?.airC ?? w.avg_temp_c;
  const hill = w => {
    const m = typeof effectiveElevationGainM === "function" ? effectiveElevationGainM(w) : w.elevation_gain_m;
    return m != null && w.distance_km > 0 ? m/w.distance_km : null;
  };
  function comparable(a,b,ignoreTemp = false) {
    if (!supported(a)) return true;
    if (!sameComparisonGroup(a,b)) return false;
    const inside = w => w.is_indoor === true || /treadmill|laufband|indoor/i.test(w.sub_sport);
    if (a.sport === "Laufen" && inside(a) !== inside(b)) return false;
    if (a.sport === "Schwimmen" && a.dominant_stroke && b.dominant_stroke && a.dominant_stroke !== b.dominant_stroke) return false;
    if (!ignoreTemp && num(temp(a)) && num(temp(b)) && Math.abs(temp(a)-temp(b)) > 8) return false;
    if (a.sport !== "Schwimmen" && !isIndoorRide(a) && num(hill(a)) && num(hill(b)) && Math.abs(hill(a)-hill(b)) > 8) return false;
    const pa = matchedPlan(a), pb = matchedPlan(b);
    if (pa?.intensity && pb?.intensity && pa.intensity !== pb.intensity) return false;
    if (pa && pb && (pa.perfTest || "") !== (pb.perfTest || "")) return false;
    const x = workView(a), y = workView(b);
    if (!sameWorkKind(x,y)) return false;
    const ea = effort(x), eb = effort(y);
    if (ea && eb && !workSimilar(ea,eb,.15)) return false;
    const prof = profile();
    const threshold = a.sport === "Rad" ? prof.ftpWatts : (a.sport === "Schwimmen" ? 100 : 1000) /
      (paceToSeconds(a.sport === "Schwimmen" ? prof.swimCss : prof.runThresholdPace) || Infinity);
    if (threshold > 0 && ea && eb && Math.abs(ea-eb)/threshold > .12) return false;
    return true;
  }
  function transition(w,history) {
    if (w.sport !== "Laufen") return null;
    const rests = prior(w._date,24,history).filter(o => o.sport === "Rad" && seconds(o)>0)
      .map(o => (w._date-o._date)/60000 - seconds(o)/60).filter(m => m>=0);
    return rests.length ? Math.min(...rests) : null;
  }

  // Aus den gespeicherten Einheiten bei jedem Aufruf neu ableiten, damit
  // Korrekturen und Löschungen sofort gelten und Zukunftsdaten außen vor bleiben.
  function memory(at = new Date(), sport = null) {
    const history = prior(at,181*24).sort((a,b) => a._date-b._date);
    const result = [];
    for (const name of sport ? [sport] : ["Laufen","Rad","Schwimmen"]) {
      const rows = prior(at,180*24,history).filter(w => w.sport === name && supported(w) && seconds(w)>0);
      if (rows.length < 6) continue;
      const candidates = rows.map(w => ({w, e:effort(workView(w)), hr:workView(w).avg_hr}))
        .filter(x => x.hr > 0 && x.e > 0);
      // Ein einzelner Wettkampf soll ein häufiges Muster nicht verdrängen.
      let data = [], ref;
      for (const anchor of candidates.slice(-12).reverse()) {
        ref = anchor.w;
        data = candidates.filter(x => workSimilar(anchor.e,x.e,.05) &&
          workSimilar(seconds(ref),seconds(x.w),.2) && comparable(ref,x.w,true));
        if (data.length >= 6) break;
      }
      if (data.length < 6) continue;
      data = data.map(x => ({...x, temp:temp(x.w), bike:transition(x.w,history)}));
      const describe = (left,right,label) => {
        if (Math.min(left.length,right.length)<3) return;
        const both = [...left,...right], dates = both.map(x => day(x.w)).sort();
        const hr = part => show(median(part.map(x => x.hr)));
        const confidence = Math.min(left.length,right.length) >= 6 ? "wiederholt" : "vorläufig";
        const baseline = workSegments(ref)?.label || "durchgehend";
        result.push(name+" ("+baseline+") · "+label+" · Median HF "+hr(left)+" vs. "+hr(right)+" bpm (n="+left.length+"/"+right.length+
          ", "+dates[0]+" bis "+dates.at(-1)+", "+confidence+")");
      };
      if (name === "Laufen") {
        describe(data.filter(x => x.bike != null && x.bike <= 30),data.filter(x => x.bike == null),"≤30 min nach Rad vs. ohne Radstart in 24 h");
        describe(data.filter(x => x.bike > 30),data.filter(x => x.bike == null),"nach Rad (>30 min Abstand, Start binnen 24 h) vs. ohne Rad");
      }
      if (name !== "Schwimmen" && !isIndoorRide(ref)) {
        const air = data.filter(x => num(entry(x.w).conditions?.airC));
        const device = data.filter(x => !num(entry(x.w).conditions?.airC) && num(x.temp));
        describe(device.filter(x => x.temp >= 25),device.filter(x => x.temp < 18),"Sensor ab 25 °C vs. unter 18 °C (keine Luftmessung)");
        describe(air.filter(x => x.temp >= 25),air.filter(x => x.temp < 25),"Luft ab 25 °C vs. kühler");
      }
      const strength = x => prior(x.w._date,24,history).some(o => /kraft/i.test(o.sport));
      if (name !== "Schwimmen") describe(data.filter(strength), data.filter(x => !strength(x)), "nach Krafttraining binnen 24 h vs. ohne");
      const n = Math.floor(data.length/2);
      describe(data.slice(-n),data.slice(0,n),"jüngere vs. ältere Einheiten bei ähnlicher Leistung");
      const steady = data.map(x => ({...x, drift:efficiency(x.w,workSegments(x.w),samples(x.w))?.drift})).filter(x => num(x.drift));
      if (steady.length >= 6) {
        const half = Math.floor(steady.length/2);
        const pct = xs => decimal(median(xs.map(x => x.drift)))+" %";
        result.push(name+" · Entkopplung Median älter → jünger "+pct(steady.slice(0,half))+" → "+pct(steady.slice(-half))+
          " (je n="+half+", "+day(steady[0].w)+" bis "+day(steady.at(-1).w)+", "+(half<6?"vorläufig":"wiederholt")+")");
      }
    }
    return result.length ? "Persönliche Muster (ähnliches Tempo bzw. Watt ±5 %, rein beschreibend, keine Ursache ableiten) — "+result.join(" | ") : "";
  }

  function detail(w) {
    const k = workSegments(w), pts = samples(w), blocks = workLapBlocks(w);
    const rows = (k?.segments || []).map((seg,i,arr) => {
      // Eine ausdrücklich markierte letzte Erholung ausweisen, ohne
      // das anschließende Abwärmen zur Pause zu rechnen.
      const last = !arr[i+1] && blocks.find(b => ["rest","recovery"].includes(b.label) && Math.abs(b.start_s-seg.end_s)<1);
      const next = arr[i+1] || (last && {start_s:last.end_s});
      const gap = next ? recovery(seg,next,pts,blocks,w.sport) : null;
      if (gap && last) gap.final = true;
      return {seg,gap};
    });
    const drift = efficiency(w,k,pts), facts = [];
    if (drift) facts.push("Effizienz "+decimal(drift.first)+" → "+decimal(drift.last)+" "+drift.unit+
      " · Entkopplung "+decimal(drift.drift)+" % (positiv = Effizienz sinkt)");
    if (w.laps?.length >= (w.parser_version >= 5 ? 500 : 100))
      facts.push("Rundenlimit erreicht, letzte Abschnitte möglicherweise unvollständig");
    const v = workView(w);
    if (w.sport === "Rad" && v.avg_power_w > 0 && v.normalized_power_w > 0)
      facts.push("Variabilitätsindex "+(v.normalized_power_w/v.avg_power_w).toFixed(2));
    if (w.sport === "Schwimmen" && v.lengths?.length >= 6 && new Set(v.lengths.map(l => l.stroke_type)).size === 1) {
      const n = Math.floor(v.lengths.length/2);
      for (const [key,label] of [["swolf","SWOLF"],["strokes","Züge/Bahn"],["stroke_rate","Züge/min"]]) {
        const a = v.lengths.map(l => l[key]);
        if (a.every(x => x > 0)) facts.push(label+" erste → zweite Hälfte "+decimal(mean(a.slice(0,n)))+" → "+decimal(mean(a.slice(-n))));
      }
    }
    const check = planCheck(w,rows);
    if (check) facts.push(check);
    else if (supported(w) && plans().some(p => p.date === day(w) && p.sport === w.sport)) facts.push("Kein eindeutig zugeordneter Schrittplan");
    if (rows.length) {
      for (const kind of ["aktiv","passiv","unklar"]) {
        const gaps = rows.map(r => r.gap).filter(g => g?.kind === kind);
        if (!gaps.length) continue;
        const drops = [30,60,120].map((s,i) => {
          const vals = gaps.map(g => g.drops[i]).filter(num);
          return vals.length ? s+" s "+show(median(vals))+" bpm (n="+vals.length+")" : "";
        }).filter(Boolean);
        const series = gaps.filter(g => g.drops[1] != null && !g.final);
        if (kind !== "unklar" && series.length >= 3 && workCv(series.map(g => g.dur)) < .15) {
          const key = w.sport === "Rad" ? "power" : "speed";
          const efforts = series.map(g => g[key]);
          if (kind === "passiv" || (efforts.every(v => v>0) && workCv(efforts) < .15)) {
            facts.push("HF-Abfall nach 60 s ("+kind+", ähnliche Pausen, n="+series.length+") erste → letzte messbare Pause "+
              show(series[0].drops[1])+" → "+show(series.at(-1).drops[1])+" bpm");
          }
        }
        if (drops.length) facts.push("Pausen "+kind+" · HF-Abfall (Näherung), Median "+drops.join(", "));
      }
    }
    if (w._date) {
      const m = transition(w,all());
      if (m != null) facts.push("Lauf ca. "+show(m)+" min nach Rad"+(m<=30 ? " · möglicher Koppellauf" : ""));
    }
    return {rows, facts, drift, estimated:k?.source === "stream"};
  }

  const performance = (s,sport) => {
    const bits = [];
    if (s.speed > 0 && sport !== "Rad") bits.push(secondsToPace((sport === "Schwimmen"?100:1000)/s.speed)+(sport === "Schwimmen"?"/100m":"/km"));
    if (num(s.power)) bits.push((sport === "Laufen" ? "Laufleistung " : "") + show(s.power," W"));
    else if (sport === "Rad" && s.speed > 0) bits.push(decimal(s.speed*3.6)+" km/h");
    return bits.join(" · ") || "–";
  };
  function cells(row,i,sport) {
    const {seg:s,gap:g,target} = row;
    return [String(i+1), [show(s.dur_s," s"),num(s.dist_m)?show(s.dist_m," m"):""].filter(Boolean).join(" · "),
      performance(s,sport), show(s.hr)+"/"+show(s.max_hr), target || "–",
      g ? [show(g.dur," s"),num(g.dist)?show(g.dist," m"):"",g.final ? g.kind+" (letzte)" : g.kind,performance(g,sport)].filter(Boolean).join(" · ") : "–",
      g ? show(g.end)+" → "+show(g.before) : "–", g ? (g.raw ? "" : "≈ ")+g.drops.map(x => show(x)).join("/") : "–"];
  }
  const columns = ["Nr.","Ist","Pace / Leistung","HF Ø/Max","Soll · Zielprüfung","Pause danach","HF Ende → Pausenende","HF-Abfall 30/60/120 s"];
  function compact(w) {
    const info = supported(w) ? detail(w).facts : [];
    return [...info,conditions(w)].filter(Boolean).join(" · ");
  }
  function report(w) {
    const {rows,facts,estimated} = detail(w);
    const lines = [...facts, conditions(w)];
    for (const phase of workLapBlocks(w).filter(b => ["warmup","cooldown"].includes(b.label))) {
      lines.push([phase.label === "warmup" ? "Aufwärmen separat" : "Abwärmen separat",
        show(phase.dur_s," s"),performance(phase,w.sport),"HF "+show(phase.hr)].join(" · "));
    }
    if (rows.length) {
      lines.push("Übungen "+(estimated?"geschätzt":"aus Runden")+" · Zielzonen nach aktuellem Profil bzw. Uhr · HF in bpm, ≈ aus verdichteter Kurve, sonst Messung bis 3 s vor Zeitpunkt, – fehlt. Nur gleichartige Pausen vergleichen. "+columns.join(" | "));
      rows.forEach((r,i) => lines.push(cells(r,i,w.sport).join(" | ")));
    }
    if (w._date) lines.push(load(w._date),memory(w._date,w.sport));
    return lines.filter(Boolean).join("\n");
  }
  // Gleiche Prüfung für gespeicherte Texte und neue Antworten aller KI-Anbieter.
  function foreignThreshold(sport, text) {
    if (!sport || sport === "Allgemein") return false;
    return (sport !== "Rad" && /\b(?:rad|bike|lauf)?FTP(?:wert|anteil|grenze)?\b|fun[ck]tion(?:al|elle)\w* (?:threshold power|schwellenleistung)|\d\s*%\s*(?:(?:der|deiner|seiner)\s+)?(?:rad[- ]?)?schwellenleistung|intensitätsfaktor|\bIF\s*[:=]?\s*\d[.,]\d/i.test(text))
      || (sport !== "Schwimmen" && /\bCSS\b/i.test(text));
  }

  function conflicts(w, text) {
    if (foreignThreshold(w.sport, text)) return true;
    // Ein verfehltes Dauer- oder Distanzziel ist trotz passendem Puls möglich.
    const rejected = /(?:ziel|zone|z\d|prüfung)[^.!?\n]{0,80}(?:verfehlt|nicht (?:erreicht|getroffen|eingehalten|bestanden)|fehlgeschlagen|schlug[^.!?\n]{0,60}fehl)/i;
    if (!rejected.test(text) || !/spitze|maximalpuls|höchstpuls|hf.max|peak/i.test(text)) return false;
    const targets = detail(w).rows.map(r => r.zone).filter(Boolean);
    return targets.length > 0 && targets.every(t => t.kind === "hr_zone" && t.hit);
  }

  // Bei Widersprüchen nur die lokalen Messwerte anzeigen, ohne erneuten API-Aufruf.
  function localSummary(w) {
    const {rows, estimated} = detail(w);
    const v = workView(w);
    const metrics = [];
    if (v.pace_min_per_km) metrics.push(v.pace_min_per_km + " min/km");
    if (v.pace_min_per_100m) metrics.push(v.pace_min_per_100m + " min/100 m");
    if (v.avg_hr) metrics.push("Ø " + show(v.avg_hr, " bpm"));
    if (v.max_hr) metrics.push("Spitze " + show(v.max_hr, " bpm"));
    if (v.avg_power_w) metrics.push((w.sport === "Laufen" ? "Laufleistung " : "Leistung ") + show(v.avg_power_w, " W"));
    const lines = ["Lokale Auswertung · " + w.sport + ". Die KI-Antwort passte nicht zu den Trainingsdaten."];
    if (metrics.length) lines.push((rows.length ? (estimated ? "Geschätzter Hauptteil" : "Hauptteil") : "Gesamte Einheit") + " mit " + metrics.join(", ") + ".");
    const targets = rows.map(r => r.zone).filter(Boolean);
    const rated = targets.filter(t => t.hit != null);
    if (targets.length === 1) lines.push(targets[0].text + ".");
    else if (rated.length) lines.push(rated.filter(t => t.hit).length + " von " + rated.length + " messbaren Abschnittsmitteln im Zielbereich.");
    if (targets.some(t => t.kind === "hr_zone")) {
      lines.push("Für das Pulsziel zählt der Abschnittsdurchschnitt. Die Spitze allein sagt nichts über die Zeit oberhalb der Zone aus.");
    }
    return lines.join("\n\n");
  }
  return { detail,compact,report,conditions,weather,fields,columns,cells,load,memory,comparable,
    foreignThreshold, conflicts, localSummary };
})();
