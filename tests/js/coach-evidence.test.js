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
