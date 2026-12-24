"""Build the same workout prompt as the browser, without an open tab or a second set of sport rules."""
import json
from datetime import timedelta
from pathlib import Path

from .dashboard_routes import workout_for_dashboard
from .models import AthleteStore, Wellness, Workout
from .routes import get_session

JS = Path(__file__).resolve().parents[1] / "js"
SCRIPTS = """
utils/dates utils/formatting utils/calculations
data/fit-parser data/workouts data/workout-notes data/lessons-learned data/goals
data/athlete data/garmin-wellness data/planned-workouts
analytics/training-load analytics/workout-comparison analytics/workout-profile
analytics/work-segments analytics/coach-evidence analytics/metric-insights analytics/zones
ai/context-extras ai/context-builder ai/prompts ai/ollama
""".split()
PREFIX = "triathlon_dashboard_"
LESSONS = PREFIX + "lessons_v1"
CACHE = PREFIX + "workout_analysis_v1"
KEYS = [LESSONS, PREFIX + "athlete_profile_v1", PREFIX + "planned_workouts_v1",
        PREFIX + "workout_notes_v1", PREFIX + "goals_v1"]


def inputs(owner, today):
    # Bound memory on the Pi. Keep the recent comparison history, not years of GPS tracks.
    since = today - timedelta(days=120)
    with get_session() as session:
        store = {row.key: row.value for row in session.query(AthleteStore).filter(
            AthleteStore.athlete_id == owner, AthleteStore.key.in_(KEYS))}
        daily = {r.date.isoformat(): r.garmin_wellness_data or {
            "sleep_min": r.sleep_min, "hrv_ms": r.hrv_ms, "resting_hr": r.resting_hr, "steps": r.steps}
            for r in session.query(Wellness).filter(Wellness.athlete_id == owner,
                                                      Wellness.date.between(since, today))}
        workouts = [workout_for_dashboard(w) for w in session.query(Workout).filter(
            Workout.athlete_id == owner, Workout.date.between(since, today)).order_by(
            Workout.date.desc(), Workout.id.desc()).limit(180)]
    return dict(store=store, daily=daily, workouts=workouts)


def builder(data):
    import quickjs
    # Fresh context per athlete. No host functions, network, filesystem or keys.
    ctx = quickjs.Context()
    ctx.set_memory_limit(96 * 1024 * 1024)
    ctx.set_max_stack_size(1024 * 1024)
    ctx.set_time_limit(10)
    for name in SCRIPTS:
        ctx.eval((JS / (name + ".js")).read_text(encoding="utf-8"))
    ctx.set("payload", json.dumps(data, ensure_ascii=False, allow_nan=False))
    ctx.eval("""
        const input = JSON.parse(payload);
        payload = null;
        const storeGet = key => input.store[key];
        // QuickJS has no Intl locale data. Avoid ambiguous US dates and unrounded values.
        Date.prototype.toLocaleDateString = function() { return localDateStr(this); };
        Number.prototype.toLocaleString = function(lang, opts) {
          return String(Number(this.toFixed(opts?.maximumFractionDigits ?? 2))).replace(".", ",");
        };
        WELLNESS = {daily:input.daily};
        loadGoals(); loadAthleteProfile(); loadWorkoutNotes(); loadLessons();
        plannedWorkouts = storeGet(PLANNED_WORKOUTS_KEY) || [];
        input.workouts.forEach(fixNumericSport);
        RAW = {...RAW, workouts:dedupeWorkouts(input.workouts)};
        postProcessWorkouts(RAW.workouts);
        RAW.workouts.sort((a,b) => (a.date || "").localeCompare(b.date || ""));
        recomputeDerived();
        function prepareAnalysis(file) {
          const w = DATA.find(x => x.file === file);
          return w ? workoutAnalysisPrompt(w) : null;
        }
    """)
    return ctx.get("prepareAnalysis")
