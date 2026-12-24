// Only the operator sees billing and model controls. The API never returns a secret.
function routerUsd(value) {
  return Number(value).toLocaleString("de-DE", { style: "currency", currency: "USD", maximumFractionDigits: 5 });
}

function routerRender(st) {
  const box = document.getElementById("router-admin");
  if (!box) return;
  const r = st.router;
  const link = document.getElementById("router-reports-link");
  if (link) link.hidden = !r?.available;
  document.getElementById("direct-claude").hidden = !st.admin;
  box.hidden = !st.admin || !r;
  box.replaceChildren();
  if (box.hidden) return;
  const esc = escapeHtml;
  const checked = k => r[k] ? "checked" : "";
  const number = (k, label) => `<label class="or-line">${label}<input class="coach-input" type="number" step="0.01" min="0.01" max="10000" name="${k}" value="${r[k]}" required></label>`;
  const toggle = (k, label) => `<label class="or-line">${label}<input class="switch" type="checkbox" name="${k}" ${checked(k)}></label>`;
  box.innerHTML = `<form class="or-panel">
    <div class="or-head"><strong>OpenRouter</strong><a href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener noreferrer">API-Schlüssel erstellen</a></div>
    <p class="card-sub">${r.configured ? "Schlüssel auf dem Server gespeichert. Das Feld nur zum Ersetzen ausfüllen." : "Ein Schlüssel für Mistral, Google, OpenAI und Anthropic. Der Coach wählt das Modell automatisch."}</p>
    <label class="or-key">OpenRouter API-Schlüssel
      <input id="router-key" class="coach-input" type="password" autocomplete="off" spellcheck="false" placeholder="${r.configured ? "•••••••• · hinterlegt" : "sk-or-v1-…"}" ${r.configured ? "" : "required"}></label>
    <div class="or-bill" role="status" hidden></div>
    <p class="card-sub">Trainings- und Gesundheitsdaten gehen an OpenRouter und den jeweiligen Anbieter. Sofortanfragen nutzen nur Anbieter ohne Inhaltsspeicherung (ZDR). Für Hintergrundaufträge gilt eine Speicherfrist von bis zu 30 Tagen. Nach Abruf fordert das Dashboard die Löschung an.</p>
    <p class="card-sub">${r.shared ? "Für alle Konten" : "Nur für dich"} · ${routerUsd(r.monthly)} im Monat · ${r.batch ? "Hintergrundaufträge aktiv" : "Nur Sofortanfragen"}</p>
    <details class="settings-disclosure"><summary>Automatik &amp; Grenzen</summary>
      ${toggle("enabled", "OpenRouter verwenden")}
      ${toggle("shared", "Auch für andere Konten freigeben")}
      ${toggle("batch", "Hintergrundaufträge erlauben")}
      ${toggle("fallback", "Bei Engpässen, Datenschutz- oder Kostenlimits ein Ersatzmodell zulassen")}
      <label class="or-line">Profil<select name="profile" class="coach-input"><option value="balanced">Ausgewogen</option><option value="eco">Sparsam</option><option value="quality">Qualität</option></select></label>
      ${number("monthly", "Pro Monat · USD")}${number("per_user", "Je Konto im Monat · USD")}${number("per_call", "Pro Anfrage · USD")}
      <p class="card-sub">Nur OpenRouter. Vorab wird der mögliche Verbrauch reserviert. Für ein verbindliches Limit zusätzlich den Schlüssel bei OpenRouter begrenzen.</p>
      <label class="or-key">Erlaubte Anbieter (optional)<input class="coach-input" name="providers" placeholder="z. B. anthropic, mistral" value="${esc(r.providers.join(", "))}"></label>
      <details class="settings-disclosure" data-catalog><summary>Modelle je Aufgabe</summary>
        <p class="card-sub">Preise pro Million Tokens für Eingabe und Ausgabe. Die Automatik berücksichtigt die Verfügbarkeit ohne Inhaltsspeicherung (ZDR) und die gespeicherten Einstellungen.</p>
        <div data-models></div>
      </details>
      <button type="button" class="reset-link" data-refresh>Preise und Guthaben aktualisieren</button>
    </details>
    <div class="or-head"><button type="submit" class="update-btn">${r.configured ? "Speichern" : "Prüfen & aktivieren"}</button>
      ${r.configured ? '<button type="button" class="reset-link" data-remove>Schlüssel entfernen</button>' : ""}</div>
    <p data-result role="status"></p></form>`;
  const $ = sel => box.querySelector(sel);
  const form = $("form");
  form.elements.profile.value = r.profile;
  let catalog;
  const selections = {...r.overrides};
  function showModels() {
    if (!catalog || !$("[data-catalog]").open || $("[data-models]").children.length) return;
    const items = Object.entries(catalog).sort(([a],[b]) => a.localeCompare(b));
    const opts = items.filter(([,m]) => m.zdr || m.batch).map(([id,m]) => `<option value="${esc(id)}">${esc(id)} · ${m.price.map(routerUsd).join(" / ")}${m.zdr ? " · ZDR" : ""}${m.batch ? " · Batch" : ""}</option>`).join("");
    $("[data-models]").innerHTML = Object.entries(r.tasks).map(([id,label]) => `<label class="or-key">${esc(label)}
      <select class="coach-input" data-task="${esc(id)}"><option value="">Automatisch · ${esc(r.defaults[id])}</option>${opts}</select></label>`).join("");
    form.querySelectorAll("[data-task]").forEach(s => {
      const current = selections[s.dataset.task] || "";
      if (current && !Array.from(s.options).some(option => option.value === current)) {
        s.add(new Option(current + " · nicht verfügbar", current));
      }
      s.value = current;
      s.onchange = () => { selections[s.dataset.task] = s.value; };
    });
    form.elements.profile.onchange();
  }
  async function load(refresh) {
    try {
      const {data} = await apiCall("ai/openrouter" + (refresh ? "?refresh=1" : ""), "GET", null, {timeoutMs: 75000});
      if (!form.isConnected) return;
      catalog = data.models;
      r.defaults = data.defaults || r.defaults;
      $("[data-models]").replaceChildren();
      const b = $(".or-bill");
      const used = data.spent + data.pending;
      const now = new Date();
      const forecast = data.spent / now.getDate() * new Date(now.getFullYear(), now.getMonth()+1, 0).getDate();
      b.hidden = false;
      b.textContent = [
        used >= r.monthly * 0.8 ? "Mindestens 80 % des Monatsbudgets verplant." : "",
        "Diesen Monat " + routerUsd(data.spent) + " von " + routerUsd(r.monthly) + " · reserviert " + routerUsd(data.pending),
        "Hochrechnung " + routerUsd(forecast) + " · mit Batch ca. " + routerUsd(data.saved) + " gespart",
        data.delta ? "Preisdifferenz zu Opus für dieselben Tokens " + routerUsd(data.delta) : "",
        data.estimated ? "Enthält geschätzte Beträge." : "",
        ...data.providers.map(p => p.provider + " " + routerUsd(p.cost)),
        data.balance != null ? "Guthaben " + routerUsd(data.balance) : refresh ? "Kontoguthaben mit diesem Schlüssel nicht abrufbar." : "",
        data.remaining != null ? "Schlüssellimit übrig " + routerUsd(data.remaining) : ""
      ].filter(Boolean).join("\n");
      showModels();
    } catch (e) { if (form.isConnected) $("[data-result]").textContent = e.message; }
  }
  form.elements.profile.onchange = () => {
    form.querySelectorAll("[data-task]").forEach(s => {
      s.options[0].textContent = form.elements.profile.value === r.profile ?
        "Automatisch · " + r.defaults[s.dataset.task] : "Automatisch · neues Profil";
    });
  };
  $("[data-catalog]").ontoggle = () => { if (!catalog) load(false); else showModels(); };
  $("[data-refresh]").onclick = () => load(true);
  if (r.configured && r.enabled) load(false);
  async function save(remove) {
    const data = {};
    if (!remove) {
      for (const [k,v] of new FormData(form)) data[k] = v;
      for (const input of form.querySelectorAll("input[type=checkbox]")) data[input.name] = input.checked;
      for (const k of ["monthly", "per_user", "per_call"]) data[k] = Number(data[k]);
      data.key = $("#router-key").value.trim();
      data.providers = data.providers.split(",").map(x => x.trim()).filter(Boolean);
      data.overrides = {...r.overrides};
      form.querySelectorAll("[data-task]").forEach(s => {
        if (s.value) data.overrides[s.dataset.task] = s.value;
        else delete data.overrides[s.dataset.task];
      });
    }
    const btn = $("button[type=submit]");
    btn.disabled = true;
    $("[data-result]").textContent = remove ? "Entferne Schlüssel …" : "Prüfe Zugang …";
    try {
      const res = await apiCall("ai/openrouter", remove ? "DELETE" : "PUT", remove ? null : data, {timeoutMs:55000});
      $("#router-key").value = "";
      claudeStatus = res.data;
      document.dispatchEvent(new Event("router-settings"));
      routerVisit();
      $("[data-result]").textContent = remove ? "Schlüssel entfernt." : "Gespeichert.";
      if (typeof mScheduleRender === "function") mScheduleRender();
    } catch (e) { $("[data-result]").textContent = e.message; }
    finally { btn.disabled = false; }
  }
  form.onsubmit = e => { e.preventDefault(); save(false); };
  if ($("[data-remove]")) $("[data-remove]").onclick = async () => {
    if (await confirmDialog("OpenRouter-Schlüssel entfernen? Ausstehende Aufträge können dann nicht mehr abgeholt werden.", {okLabel:"Entfernen"})) save(true);
  };
}
