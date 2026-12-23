// Welche KI antwortet? Ist Claude auf dem Dashboard-Server eingerichtet und
// für diese Person freigegeben (js/ai/claude.js), läuft jede Aufgabe über
// Claude - sonst über Ollama auf dem Dashboard-PC (js/ai/ollama.js).
// generateRecommendation/generateTrainingPlan/... rufen nur callAiText auf.
//
// task-Namen: "plan", "analysis", "recommendation", "lessons", "focus",
// "perfSummary", "mobility", "dailycheck", "morning", "alternative", "replan", "chat" - der Server wählt daran Antwortlänge und
// Gründlichkeit (backend/claude_api.py).

async function callAiText(prompt, { task = "recommendation", json = false, schema = null, message = "", automatic = false } = {}) {
  await ensureClaudeStatus();
  if (typeof routerActive === "function" && routerActive()) {
    const result = await routerAsk(claudePromptText(prompt, json, schema), { task, schema, json, message, automatic });
    if (!result.text) throw Error("Keine vollständige Antwort erhalten.");
    return result.text;
  }
  if (claudeAvailable()) return callClaudeApi(prompt, { json, task, schema });
  return callOllamaApi(prompt, { json });
}

function currentAiProviderLabel() {
  return claudeAvailable() ? "KI-Coach" : "Ollama (lokal)";
}

function describeAiError(e) {
  return claudeAvailable() ? describeClaudeError(e) : describeCoachError(e);
}
