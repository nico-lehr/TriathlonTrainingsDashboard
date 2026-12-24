const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const at = new Date("2026-10-25T10:00:00Z");
function setup() {
  const app = vm.createContext({ Date, console, ALL:[], plannedWorkouts:[], athleteProfile:{runThresholdPace:"4:00", ftpWatts:250},
    sportGroup:s=>s, sameComparisonGroup:(a,b)=>a.sport===b.sport, isIndoorRide:w=>!!w.indoor, storeSet:()=>{} });
  for (const f of ["utils/dates","utils/formatting","analytics/zones","analytics/work-segments","data/workout-notes",
    "analytics/coach-evidence","analytics/workout-comparison","ai/context-builder"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,"../../js/"+f+".js"),"utf8"),app,{filename:f});
  }
  return {app, c:vm.runInContext("CoachEvidence",app)};
}
const lap = (intensity,dur_s,dist_m,hr,extra={}) => ({intensity,dur_s,dist_m,hr,...extra});
function run(n=6,pause=120) {
  const laps = [lap("warmup",600,1500,130)];
  for (let i=0;i<n;i++) laps.push(lap("interval",96,400,165,{max_hr:180,pulse:[172,155,146,130]}),
    lap("recovery",pause,pause*2,142,{pulse:[130,null,null,null]}));
  laps.push(lap("cooldown",300,700,120));
  return {sport:"Laufen",file:"w",_date:at,duration_s:900+n*(96+pause),distance_km:2.2+n*(.4+pause*.002),avg_hr:145,laps};
}
function steady(sport="Laufen") {
  const t = Array.from({length:180},(_,i)=>10*i);
  return {sport,file:"continuous",_date:at,duration_s:1800,duration_min:30,avg_hr:145,distance_km:5.4,pace_min_per_km:"5:33",
    stream:{t,hr:t.map(x=>x<900?140:154),power:t.map(()=>200),speed:t.map(()=>3)}};
}
test("Lange Serie samt letzter Pause, Warm-up und Cool-down separat",()=>{
  const {c}=setup(), w=run(55);
  const text=c.report(w);
  assert.match(text,/55 \| 96 s · 400 m/);
  assert.match(text,/Aufwärmen separat/);
  assert.match(text,/Abwärmen separat/);
  const rows=c.detail(w).rows;
  assert.equal(rows[54].gap.dur,120);
  assert.equal(rows[54].gap.final,true);
  assert.equal(rows[0].gap.before,130);
  assert.deepEqual([...rows[0].gap.drops],[17,26,42]);
  assert.equal(rows[0].gap.kind,"aktiv");
});
test("Keine Angaben aus zu kurzen Pausen oder fehlenden Pulsdaten erfinden",()=>{
  const {c}=setup(), w=run(5,45);
  w.laps[1].pulse=[172,null,140,130];
  w.laps[2].dist_m=0;
  delete w.laps[5].pulse;
  const r=c.detail(w).rows;
  assert.equal(r[0].gap.kind,"passiv");
  assert.deepEqual([...r[0].gap.drops],[null,null,null]);
  assert.deepEqual([...r[1].gap.drops],[17,null,null]);
  assert.equal(r[2].gap.end,null);
});
test("Alte Zeitreihe nur mit nahen Werten verwenden",()=>{
  const {c}=setup(), w=run();
  delete w.laps[1].pulse;
  w.stream={t:[686,696,706,716,726,736,746,756],hr:[170,161,155,150,149,145,140,139]};
  assert.deepEqual([...c.detail(w).rows[0].gap.drops],[21,31,null]);
  w.stream.t=[0,50,100];
  assert.equal(c.detail(w).rows[0].gap.end,null);
});
test("Soll-Ist, abweichende Pausen, keine Trefferquote bei falscher Anzahl oder mehrdeutigem Plan",()=>{
  const {app,c}=setup(), w=run();
  const p={date:app.localDateStr(at),sport:w.sport,steps:[{type:"repeat",count:6,steps:[
    {type:"interval",distance_km:.4,target:{kind:"pace_zone",zone:4}},{type:"recovery",duration_min:1.5}]}]};
  app.plannedWorkouts.push(p);
  assert.match(c.compact(w),/6\/6 messbare/);
  assert.match(c.compact(w),/Pausenabweichung Ø 30 s/);
  assert.match(c.report(w),/Pause 90 s \(\+30 s\)/);
  assert.match(c.report(run(5)),/kein Zonenscore/);
  app.plannedWorkouts.push({...p});
  assert.doesNotMatch(c.report(w),/messbare Abschnittsmittel/);
});
test("Vergleich grenzt Pausen, Temperatur und Trainingsstruktur ein",()=>{
  const {app,c}=setup(), w=run();
  const b={...run(),file:"b"};
  assert.equal(c.comparable(w,b),true);
  assert.equal(c.comparable(w,run(6,60)),false);
  assert.equal(c.comparable(w,run(4)),false);
  assert.equal(c.comparable({...w,avg_temp_c:30},{...b,avg_temp_c:10}),false);
  assert.equal(app.findComparableWorkouts(w,[b,{...run(6,80),file:"c"}]).length,1);
});
test("Effizienz in m bzw. J pro Schlag bei stetiger Belastung und ausreichend Daten",()=>{
  const {c}=setup();
  for (const sport of ["Laufen","Rad"]) {
    const w=steady(sport), d=c.detail(w).drift;
    assert.ok(Math.abs(d.drift-100/11)<.01);
    assert.equal(d.unit,sport==="Rad"?"J/Schlag":"m/Schlag");
    w.stream.hr.fill(null,40,90);
    assert.equal(c.detail(w).drift,null);
  }
  const w=steady();
  w.stream.speed.fill(4,90);
  assert.equal(c.detail(w).drift,null);
  assert.equal(c.detail(run()).drift,null);
});
test("Vorbelastung ohne spätere Daten, fehlender Load, Koppellauf",()=>{
  const {app,c}=setup();
  app.ALL.push({...steady("Rad"),_date:new Date(+at-40*60000)}, {...steady(),_date:new Date(+at+50000),training_load:900});
  assert.match(c.load(at),/Rad 30\/\?/);
  assert.doesNotMatch(c.load(at),/900/);
  assert.match(c.report(steady()),/10 min nach Rad/);
});
test("Muster erst ab je drei vergleichbaren Beobachtungen und ohne Blick in die Zukunft",()=>{
  const {app,c}=setup();
  for(let i=1;i<=6;i++) app.ALL.push({...steady(),file:"day"+i,avg_hr:i>3?155:146,_date:new Date(+at-i*86400000)});
  assert.match(c.memory(at),/146 vs. 155 bpm .*n=3\/3/);
  assert.match(c.memory(at),/Entkopplung Median/);
  app.ALL[0]._date=new Date(+at+3000);
  assert.equal(c.memory(at),"");
});
test("Angaben für Wetter und Verpflegung, echte Null, Plausibilität und Löschung",()=>{
  const {app,c}=setup(), w=steady();
  app.setWorkoutRating(w.file,4);
  app.setWorkoutConditions(w.file,{weather:"Wind",drinkMl:400,carbsG:0,airC:0});
  assert.match(app.ctxTrainingLine(w),/Wind, 0 °C Luft, Kohlenhydrate 0 g .*800 ml\/h/);
  app.setWorkoutConditions(w.file,{weather:"<script>",drinkMl:-1,carbsG:NaN});
  assert.equal(c.conditions(w),"");
  assert.equal(app.getWorkoutNote(w.file).rating,4);
});
test("Eine langsame letzte Wiederholung bleibt in der Serie, die letzte Pause ist kein Neustart",()=>{
  const {c}=setup(), w=run();
  Object.assign(w.laps.at(-3),{dur_s:165,hr:135,max_hr:143});
  const result=c.detail(w);
  assert.equal(result.rows.length,6);
  assert.equal(result.rows[5].seg.dur_s,165);
  assert.match(result.facts.join(" "),/ähnliche Pausen, n=5/);
});
test("Watt- und HF-Ziele getrennt auswerten, bei fehlendem Watt keinen Treffer erfinden",()=>{
  const {app,c}=setup(), w={...run(3),sport:"Rad",hr_zones:{lows:[100,120,140,160,180]}};
  w.laps[1].power=251;
  app.plannedWorkouts.push({date:app.localDateStr(at),sport:"Rad",steps:["power_zone","hr_zone","power_zone"].map(kind=>({type:"interval",target:{kind,zone:4}}))});
  const text=c.report(w);
  assert.match(text,/Watt Z4 erreicht/);
  assert.match(text,/HF Z4 erreicht/);
  assert.match(text,/Watt Z4 offen/);
  assert.match(text,/2\/2 messbare/);
});
test("Schwimmen nur bei einheitlichem Stil, keine Entkopplung aus Bahnen",()=>{
  const {c}=setup();
  const lengths=Array.from({length:6},(_,i)=>({stroke_type:"Kraul",swolf:40+i,strokes:18,stroke_rate:27}));
  const w={sport:"Schwimmen",lengths,duration_min:24};
  assert.match(c.compact(w),/SWOLF.*41,0 → 44,0/);
  lengths[1].stroke_type="Brust";
  assert.doesNotMatch(c.compact(w),/SWOLF|Entkopplung/);
});

function easyRun() {
  const {app,c} = setup();
  app.window = {};
  app.getPrimaryGoal = () => null;
  app.renderWorkoutAnalysisBlock = () => {};
  app.comparisonGroupLabel = w => w.sport;
  for (const f of ["analytics/workout-profile","analytics/metric-insights","data/lessons-learned",
    "ai/prompts","ai/ollama","ai/claude","ai/openrouter","ai/provider","ai/coach-chat","components/router-reports"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,"../../js/"+f+".js"),"utf8"),app,{filename:f});
  }
  Object.assign(app.athleteProfile, {ftpWatts:250, swimCss:"1:55", maxHr:190});
  const w = {sport:"Laufen", sport_raw:"running", file:"easy.fit", _date:at,
    duration_s:1800, duration_min:1800/60, distance_km:3.5, avg_hr:136, avg_power_w:220,
    pace_min_per_km:"8:34", hr_zones:{lows:[105,130,151,167,180]},
    laps:[lap("warmup",600,1000,120),lap("interval",900,2000,146,{max_hr:158,power:225,cad:160}),
      lap("cooldown",300,500,130)]};
  const p = {date:app.localDateStr(at),sport:"Laufen",intensity:"leicht",
    steps:[{type:"interval",duration_min:900/60,target:{kind:"hr_zone",zone:2}}]};
  app.plannedWorkouts.push(p);
  app.ALL.push(w);
  app.DATA = app.ALL;
  return {app,c,w,p};
}

test("Lauf 7:30, 225 Watt, 146/158 bpm: Abschnittsmittel zählt, keine Rad-FTP in Analyse, Detail oder Anhang",()=>{
  const {app,c,w} = easyRun();
  const ride = {...steady("Rad"),_date:new Date(+at+86400000),title:"FTP-Test 250 W"};
  app.ALL.push(ride);
  for (const text of [app.buildWorkoutAnalysisPrompt(w,[ride]),app.routerReportPrompt("deep",w),app.chatWorkoutDetail(w)]) {
    assert.match(text,/Lauf-Schwelle 4:00/);
    assert.match(text,/BELASTUNG .*7:30 min\/km.*Laufleistung Ø 225 W.*Ø HF 146/);
    assert.match(text,/HF Z2 erreicht \(Ø 146 bpm, Ziel 130–150 bpm\)/);
    assert.match(text,/146\/158/);
    assert.match(text,/1\/1 messbare Abschnittsmittel im Zielbereich/);
    assert.doesNotMatch(text,/FTP|250 W|CSS|härter als geplant|Pulsspitze mehr/);
  }
  assert.equal(c.conflicts(w,"Das Ziel wurde nicht erreicht, weil die Pulsspitze bei 158 bpm lag."),true);
  assert.equal(c.conflicts(w,"Die Spitze lag bei 158 bpm. Im Mittel lagst du in Zone 2."),false);
  assert.equal(c.conflicts(w,"Dein Kraftplan passt zum Lauf."),false);
  assert.equal(c.conflicts(ride,"Die Radleistung lag bei 90 % der FTP."),false);
  assert.match(app.buildWorkoutAnalysisPrompt(ride,[]),/Rad-FTP 250 W/);
  assert.doesNotMatch(app.buildWorkoutAnalysisPrompt(ride,[]),/Lauf-Schwelle|CSS/);
});

test("Zielprüfung und Anzeige nutzen dieselben früheren Laufzonen, keine Radzonen oder späteren Tests",()=>{
  const {app,c,w,p} = easyRun();
  const zones = w.hr_zones;
  delete w.hr_zones;
  app.ALL.push({...steady(),file:"older",_date:new Date(+at-2*86400000),hr_zones:zones},
    {...steady("Rad"),_date:new Date(+at-86400000),hr_zones:{lows:[90,110,130,150,170]}},
    {...steady(),file:"later",_date:new Date(+at+86400000),hr_zones:{lows:[95,115,135,160,175]}});
  assert.match(c.report(w),/HF Z2 erreicht/);
  assert.match(app.workoutMetricInsightLines(w).join(" "),/Ø 146 bpm · Zone 2/);
  const outside = {...w,laps:w.laps.map(l=>({...l,hr:151}))};
  assert.match(c.report(outside),/HF Z2 außerhalb/);
  app.ALL.splice(1,1);
  delete app.athleteProfile.maxHr;
  assert.match(c.report(w),/HF Z2 offen/);
  p.steps[0].target.kind="power_zone";
  assert.doesNotMatch(c.report(w),/Watt Z|messbare Abschnittsmittel/);
});

test("Anbieterwechsel: Fehler in Fließtext oder Lern-JSON abfangen, valide Antworten übernehmen",async ()=>{
  const {app,w} = easyRun();
  const responses = [
    "225 W entsprechen 90 % deiner FTP von 250 W.",
    'Gut gelaufen.\nLESSONS_JSON: {"erkenntnisse":["90 % FTP"],"learnings":[{"urteil":"neu","aussage":"Falsch"}]}',
    "Die Zielprüfung schlug wegen der Pulsspitze fehl.",
    "Dein mittlerer Puls von 146 bpm liegt im Zielbereich."
  ];
  const paths = [];
  app.apiCall = async (path,method,body) => {
    paths.push(path);
    assert.doesNotMatch(body.prompt,/FTP|250 W|CSS/);
    assert.equal(body.prompt.includes("Prüfe erneut für Laufen"), paths.length > 1);
    const text=responses.shift();
    return {data:{text,response:text}};
  };
  vm.runInContext('lessonsStore.learnings=[{sport:"Laufen",aussage:"90 % FTP",belege:[]}]',app);
  for (const status of [{router:{available:true}},{available:true},{available:false},{router:{available:true}}]) {
    vm.runInContext("claudeStatus = " + JSON.stringify(status),app);
    await app.generateWorkoutAnalysis(w.file);
    const entry = vm.runInContext('workoutAnalysisCache["easy.fit"]',app);
    assert.equal(entry.error,null);
    assert.doesNotMatch(entry.analysis,/FTP/);
    if (responses.length) {
      assert.match(entry.analysis,/Lokale Auswertung/);
      assert.match(entry.analysis,/HF Z2 erreicht/);
      assert.equal(app.getLessonSession(w.file),null);
    } else assert.match(entry.analysis,/Dein mittlerer Puls/);
  }
  assert.deepEqual(paths,["ai/openrouter/chat","ai/claude/chat","ai/chat","ai/openrouter/chat"]);
});

test("Getrennte Schwellen auch bei Dauerlauf, Schwimmen und fehlender Pulskurve",()=>{
  const {app,c,w} = easyRun();
  const continuous = {...steady(),avg_power_w:225,normalized_power_w:235};
  const text = app.buildWorkoutAnalysisPrompt(continuous,[]);
  assert.match(text,/Laufleistung Ø 225 W/);
  assert.doesNotMatch(text,/FTP|CSS|NP 235/);
  const swim = {...steady("Schwimmen"), pace_min_per_km:null, pace_min_per_100m:"1:54"};
  const pool = app.buildWorkoutAnalysisPrompt(swim,[]);
  assert.match(pool,/CSS 1:55/);
  assert.doesNotMatch(pool,/FTP|Lauf-Schwelle/);
  assert.equal(c.conflicts(swim,"Die Pace liegt nahe deiner CSS."),false);
  assert.equal(c.conflicts(w,"Du läufst mit 90 % deiner Schwellenleistung."),true);
  assert.equal(c.conflicts(w,"Die CSS liegt bei 1:55."),true);
  w.stream = {t:[0,1],hr:[null,null]};
  assert.doesNotMatch(app.workoutMetricInsightLines(w).join(" "),/Zeit: Z2 100 %/);
});

test("Alte fehlerhafte Auswertung bleibt gespeichert und fließt nicht als Erkenntnis ein",()=>{
  const {app,w} = easyRun();
  vm.runInContext('workoutAnalysisCache["easy.fit"]={analysis:"Das waren 90 % der FTP."}',app);
  vm.runInContext('lessonsStore.sessions["easy.fit"]={file:"easy.fit",sport:"Laufen",ai:{erkenntnisse:["Zu hart"]},facts:["Lockerer Lauf"]}',app);
  assert.equal(app.getLessonSession(w.file).ai,null);
  assert.doesNotMatch(app.lessonsForComparable([w]).join(" "),/Zu hart/);
  assert.equal(vm.runInContext('lessonsStore.sessions["easy.fit"].ai.erkenntnisse[0]',app),"Zu hart");
});

test("Öffnen startet sofort, auch bei älteren oder kurzen Einheiten, parallel nur einmal",async ()=>{
  const {app,w} = easyRun();
  app.clearTimeout=clearTimeout;
  app.setTimeout=setTimeout;
  vm.runInContext('claudeStatus={analysis_jobs:true,router:{available:true}}',app);
  const calls=[];
  app.apiCall = async (path,method,body) => {
    calls.push({path,method,body});
    return {data:{status:"done",text:"Der Puls liegt im Zielbereich."}};
  };
  w.duration_min=6;
  vm.runInContext("lessonsStore.auto=false",app);
  await app.analyseOnOpen(w);
  vm.runInContext("lessonsStore.auto=true",app);
  await app.analyseOnOpen({...w,is_summary:true});
  assert.equal(calls.length,0);
  await Promise.all([app.analyseOnOpen(w),app.analyseOnOpen(w)]);
  await app.analyseOnOpen(w);
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,"ai/analysis");
  assert.equal(calls[0].body.refresh,false);
  assert.equal(calls[0].body.file,w.file);
  assert.doesNotMatch(calls[0].body.prompt,/FTP|CSS/);
  await app.generateWorkoutAnalysis(w.file);
  assert.equal(calls.length,2);
  assert.equal(calls[1].body.refresh,true);
});

test("Nachtauftrag beim Öffnen abholen und fachlich prüfen, ohne weitere Modellanfrage",async ()=>{
  const {app,w} = easyRun();
  app.clearTimeout=clearTimeout;
  app.setTimeout=()=>1;
  vm.runInContext('claudeStatus={analysis_jobs:true,router:{available:true}}',app);
  const calls=[];
  app.apiCall = async (path,method,body) => {
    calls.push(method||"GET");
    return {data: method==="POST" ? {status:"pending"} :
      [{file:w.file,status:"done",text:"Das sind 90 % deiner FTP."}]};
  };
  await app.analyseOnOpen(w);
  assert.equal(vm.runInContext('workoutAnalysisCache["easy.fit"].pending',app),true);
  await app.analyseOnOpen(w);
  const stored=vm.runInContext('workoutAnalysisCache["easy.fit"]',app);
  assert.equal(stored.local,true);
  assert.match(stored.analysis,/HF Z2 erreicht/);
  assert.deepEqual(calls,["POST","GET"]);
  assert.equal(app.getLessonSession(w.file),null);
});

test("Dashboard-Start holt nur Ergebnisse, Fehler beim Öffnen lösen keine Anfrageschleife aus",async ()=>{
  const {app,w} = easyRun();
  app.clearTimeout=clearTimeout;
  app.setTimeout=()=>1;
  vm.runInContext('claudeStatus={analysis_jobs:true,available:true}',app);
  const calls=[];
  app.apiCall = async (path,method) => {
    calls.push(method||"GET");
    if (method==="POST") throw new Error("Budget erschöpft");
    return {data:[]};
  };
  await app.runLessonsAuto();
  assert.deepEqual(calls,["GET"]);
  await app.analyseOnOpen(w);
  await app.analyseOnOpen(w);
  assert.deepEqual(calls,["GET","POST"]);
  assert.match(vm.runInContext('workoutAnalysisCache["easy.fit"].error',app),/Budget/);
});

test("Alte Rad-FTP im Laufbericht beim ersten Öffnen ersetzen, lokale Korrektur behalten",async ()=>{
  const {app,w} = easyRun();
  vm.runInContext('claudeStatus={analysis_jobs:true,router:{available:true}}; workoutAnalysisCache["easy.fit"]={analysis:"90 % der FTP."}',app);
  let calls=0;
  app.apiCall=async (path,method,body)=>{
    calls++;
    assert.equal(body.refresh,false);
    return {data:{status:"done",text:"90 % der FTP."}};
  };
  await app.analyseOnOpen(w);
  await app.analyseOnOpen(w);
  assert.equal(calls,1);
  assert.equal(vm.runInContext('workoutAnalysisCache["easy.fit"].local',app),true);
});
