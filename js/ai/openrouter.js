// Only a visible visit or actual interaction renews eligibility. Timers, result
// polling, store sync and Garmin never call the visit endpoint themselves.
let routerVisitAt = 0;
let routerVisitPending = null;

function routerActive() {
  return typeof claudeStatus !== "undefined" && !!claudeStatus?.router?.available;
}

function routerVisit() {
  const direct = typeof claudeStatus !== "undefined" && claudeStatus?.analysis_jobs && claudeStatus.available;
  if ((!routerActive() && !direct) || document.visibilityState === "hidden") return;
  if (routerVisitPending || Date.now() - routerVisitAt < 15 * 60000) return routerVisitPending;
  routerVisitPending = apiCall(routerActive() ? "ai/openrouter/visit" : "ai/analysis/visit", "POST", {})
    .then(() => { routerVisitAt = Date.now(); })
    .catch(() => {})
    .finally(() => { routerVisitPending = null; });
  return routerVisitPending;
}

if (typeof document !== "undefined") {
  for (const event of ["pointerdown", "keydown", "touchstart", "wheel", "visibilitychange"]) {
    document.addEventListener(event, e => { if (e.isTrusted) routerVisit(); }, { passive: true, capture: true });
  }
}

async function routerAsk(prompt, options) {
  await routerVisitPending;
  const { data } = await apiCall("ai/openrouter/chat", "POST", { ...options, prompt }, { timeoutMs: 370000 });
  return data;
}

async function routerJob(id) {
  try {
    return (await apiCall("ai/openrouter/job/" + encodeURIComponent(id))).data;
  } catch (e) {
    if ([403, 404, 409, 410].includes(e.status)) return { status: "failed", error: e.message };
    throw e;
  }
}
