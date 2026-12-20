/**
 * API Client for Triathlon Dashboard
 *
 * Das Dashboard laeuft unter derselben Adresse wie die API (backend/frontend.py),
 * deshalb sind alle Adressen relativ ("api/v1/...") - egal ob ueber localhost,
 * die PC-IP oder Tailscale aufgerufen.
 *
 * - apiCall(): zentrale Anfrage mit Login-Token; bei 401 geht es zur Login-Seite.
 * - Ablage pro Person (storeGet/storeSet): ersetzt localStorage fuer alle
 *   persoenlichen Dashboard-Daten, damit jede Person nur ihre eigenen sieht.
 * - TriathlonApiClient: aeltere Komfort-Methoden auf denselben Endpunkten.
 */

// Login-Token (siehe login.html / js/login.js). "Angemeldet bleiben": im
// localStorage - der Server schickt bei Benutzung regelmaessig einen frischen
// (X-Renewed-Token), so bleibt angemeldet, wer mindestens alle 90 Tage
// vorbeischaut. Ohne Haken: im sessionStorage, weg beim Schliessen des Browsers.
const AUTH_TOKEN_KEY = "triathlon_dashboard_token_v1";
const LOGIN_PAGE = "login.html";

function getAuthToken() {
  try { return localStorage.getItem(AUTH_TOKEN_KEY) || sessionStorage.getItem(AUTH_TOKEN_KEY); } catch (e) { return null; }
}

function setAuthToken(token, remember = true) {
  try {
    (remember ? localStorage : sessionStorage).setItem(AUTH_TOKEN_KEY, token);
    (remember ? sessionStorage : localStorage).removeItem(AUTH_TOKEN_KEY);
  } catch (e) { /* ignorieren */ }
}

// Erneuerten Token dort ablegen, wo der alte lag.
function renewAuthToken(token) {
  try {
    if (localStorage.getItem(AUTH_TOKEN_KEY)) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else if (sessionStorage.getItem(AUTH_TOKEN_KEY)) sessionStorage.setItem(AUTH_TOKEN_KEY, token);
  } catch (e) { /* ignorieren */ }
}

function clearAuthToken() {
  try { localStorage.removeItem(AUTH_TOKEN_KEY); sessionStorage.removeItem(AUTH_TOKEN_KEY); } catch (e) { /* ignorieren */ }
}

function goToLogin() {
  window.location.href = LOGIN_PAGE;
}

// Zentrale Anfrage an die API. Liefert die JSON-Antwort ({data, meta}) oder
// wirft einen Fehler mit der (deutschen) Meldung des Servers.
// Bremse des Servers (backend/auth.py: api_rate_wait): bei 429 "rate_limited"
// so lange warten, wie der Server sagt (Retry-After), und es dann noch
// einmal versuchen - z. B. beim Import vieler Einheiten auf einmal.
const API_RATE_RETRIES = 3;
const API_RATE_MAX_WAIT_S = 60;

async function apiCall(endpoint, method = "GET", body = null, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiCallOnce(endpoint, method, body, opts);
    } catch (e) {
      if (!(e && e.status === 429 && e.code === "rate_limited") || attempt >= API_RATE_RETRIES) throw e;
      const wait = Math.min(API_RATE_MAX_WAIT_S, Math.max(1, Number(e.retryAfter) || 5));
      await new Promise(r => setTimeout(r, wait * 1000));
    }
  }
}

async function apiCallOnce(endpoint, method = "GET", body = null, { timeoutMs = 20000, redirectOn401 = true } = {}) {
  const headers = { "Accept": "application/json" };
  if (body !== null) headers["Content-Type"] = "application/json";
  const token = getAuthToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(`api/v1/${endpoint}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const err = new Error("Server nicht erreichbar - läuft das Dashboard auf dem PC?");
    err.timeout = !!e && e.name === "TimeoutError"; // Anfrage evtl. trotzdem ausgeführt (z. B. An Garmin senden)
    throw err;
  }

  const renewed = response.headers && response.headers.get("X-Renewed-Token");
  if (renewed) renewAuthToken(renewed);
  if (response.status === 401 && redirectOn401) {
    clearAuthToken();
    goToLogin();
    throw new Error("Nicht angemeldet");
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(json.error || `HTTP ${response.status}`);
    err.status = response.status;
    err.code = json.code;
    err.body = json;
    if (response.status === 429) err.retryAfter = response.headers && response.headers.get("Retry-After");
    throw err;
  }
  return json;
}

// Ohne Token gar nicht erst starten, sondern direkt zur Login-Seite.
function requireLogin() {
  if (getAuthToken()) return true;
  goToLogin();
  return false;
}

// Mitteilungen auf diesem Gerät abmelden - sonst käme der Morgenbericht
// (Schlaf, HRV, Ruhepuls) der abgemeldeten Person weiter auf den
// Sperrbildschirm, auch wenn danach jemand anderes das Gerät nutzt.
// Höchstens 4 Sekunden; Abmelden klappt auch, wenn das nicht geht.
async function stopPushOnThisDevice() {
  const work = (async () => {
    if (typeof navigator === "undefined" || !navigator.serviceWorker) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    await apiCallOnce("push/unsubscribe", "POST", { endpoint: sub.endpoint }, { timeoutMs: 3000, redirectOn401: false }).catch(() => null);
    await sub.unsubscribe();
  })().catch(() => null);
  await Promise.race([work, new Promise(r => setTimeout(r, 4000))]);
}

// Abmelden: alles Persoenliche aus diesem Browser entfernen (Token, KI-Schluessel,
// Einstellungen) - nur die Darstellung auf diesem Gerät bleibt.
// logout({ everywhere: true }): vorher auf dem Server ALLE Anmeldungen dieser
// Person beenden (alle Geraete, POST auth/logout-all). Schlaegt das fehl,
// bleibt man angemeldet und bekommt den Fehler.
async function logout(opts) {
  const everywhere = !!(opts && opts.everywhere === true);
  // Noch Unterwegs-Gebliebenes vorher abschicken (hoechstens 3 Sekunden warten).
  retryFailedStore();
  const until = Date.now() + 3000;
  while ((storeSending.size || storeDirty.size) && Date.now() < until) await new Promise(r => setTimeout(r, 100));
  await stopPushOnThisDevice();
  if (everywhere) await apiCallOnce("auth/logout-all", "POST", {}, { redirectOn401: false });
  let theme = null;
  try {
    theme = localStorage.getItem("triathlon_dashboard_theme_v1");
    const design = localStorage.getItem("triathlon_dashboard_design_v1");
    localStorage.clear();
    sessionStorage.clear();
    if (theme) localStorage.setItem("triathlon_dashboard_theme_v1", theme);
    if (design === "modern") localStorage.setItem("triathlon_dashboard_design_v1", design);
  } catch (e) { /* ignorieren */ }
  goToLogin();
}

// Sichtbarer Hinweis oben im Dashboard (index.html: #api-error-banner), wenn
// Laden/Speichern scheitert - ein still verschluckter Fehler wuerde sonst
// unbemerkt Aenderungen verlieren. null blendet ihn aus - ausser es gilt noch
// etwas Wichtigeres aus der Ablage (siehe unten): ein ungesicherter Wert oder
// die Warnung "auf einem anderen Geraet geaendert". Ein anderer Erfolg (z. B.
// Equipment gespeichert) erledigt beides nicht.
function showApiError(message) {
  if (!message && storeStale) return showStoreStaleNotice();
  if (!message && storeFailed.size) message = storeFailedText;
  const el = document.getElementById("api-error-banner");
  if (!el) return;
  el.textContent = message || "";
  el.hidden = !message;
  if (message && document.documentElement) document.documentElement.classList.remove("m-boot"); // Fehler nicht hinter dem Ladeschirm verstecken
}

/* ----------------------------------------------------------------------
   Ablage pro Person (GET/PUT /api/v1/store). loadUserStore() holt beim Start
   EINMAL alles; danach lesen die js/data-Module synchron per storeGet() und
   speichern per storeSet(). Die Schluessel sind dieselben wie frueher im
   localStorage (z.B. "triathlon_dashboard_goals_v1").
   ---------------------------------------------------------------------- */

let userStore = {};
let storeBase = {};             // letzter bekannter Server-Stand je Schluessel (fuer "base", siehe unten)
const storeSending = new Set(); // Schluessel, die gerade zum Server unterwegs sind
const storeDirty = new Set();   // Schluessel mit noch nicht gesendeter Aenderung
const storeFailed = new Set();  // Schluessel, deren letztes Speichern scheiterte (der Browser hat den neueren Stand)
let storeFailedText = "";
let storeLoaded = false;
let storeStale = false;         // auf einem anderen Geraet wurde inzwischen etwas geaendert
let storeCheckedAt = 0;
let storeChangeCount = 0;       // zaehlt eigene Aenderungen (siehe checkStoreStale)
let storeOwner = null;          // athlete_id - der Zwischenspeicher gilt nur fuer diese Person
let storeMerged = false;        // mit Aenderungen eines anderen Geraets zusammengefuehrt -> neu laden
let storeRetryTimer = null;
let storeRetryDelay = 0;
const storeReadKeys = new Set(); // Schluessel, die seit dem Laden gelesen wurden (storeGet)

const deepCopy = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const sameJson = (a, b) => stableJson(a === undefined ? null : a) === stableJson(b === undefined ? null : b);

/* Zwischenspeicher im Geraet ("Ausgang"): Jede Aenderung liegt hier, bis der
   Server sie bestaetigt. Faellt das Netz weg, wird die App geschlossen oder
   stuerzt der Browser ab, geht sie nicht verloren - beim naechsten Oeffnen
   wird sie nachgeschickt (loadUserStore). */
const STORE_OUTBOX_KEY = "triathlon_dashboard_outbox_v1";

function readOutbox() {
  try {
    const box = JSON.parse(localStorage.getItem(STORE_OUTBOX_KEY) || "null");
    return box && typeof box === "object" && box.items ? box : null;
  } catch (e) { return null; }
}

function writeOutbox(mutate) {
  try {
    const box = readOutbox();
    const items = box && box.owner === storeOwner ? box.items : {};
    mutate(items);
    if (Object.keys(items).length) localStorage.setItem(STORE_OUTBOX_KEY, JSON.stringify({ owner: storeOwner, items }));
    else localStorage.removeItem(STORE_OUTBOX_KEY);
  } catch (e) { /* voller Speicher: dann eben ohne Zwischenspeicher */ }
}

/* Drei-Wege-Zusammenfuehrung: base = Stand, von dem dieses Geraet ausging,
   mine = eigener Stand, theirs = jetziger Server-Stand (anderes Geraet).
   Was nur eine Seite geaendert hat, wird uebernommen; Objekte Feld fuer Feld,
   Listen mit "id" Eintrag fuer Eintrag. Haben beide dasselbe Feld geaendert,
   gewinnt die eigene (neueste) Eingabe. */
function storeMerge3(base, mine, theirs) {
  if (sameJson(mine, base)) return deepCopy(theirs);
  if (sameJson(theirs, base) || sameJson(mine, theirs)) return deepCopy(mine);
  const isObj = v => v && typeof v === "object" && !Array.isArray(v);
  if (isObj(mine) && isObj(theirs)) {
    const b = isObj(base) ? base : {};
    const out = {};
    new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(b)]).forEach(k => {
      const v = storeMerge3(b[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    });
    return out;
  }
  // Listen: Eintraege ueber "id" zuordnen - oder ueber "date", wenn jeder Tag
  // nur einmal vorkommt (z. B. Gewichtsverlauf).
  const lists = [mine, theirs, ...(base == null ? [] : [base])];
  const keyField = ["id", "date"].find(f => lists.every(l => Array.isArray(l) && l.every(x => isObj(x) && x[f] != null)
    && new Set(l.map(x => String(x[f]))).size === l.length));
  if (keyField) {
    const byId = list => new Map((list || []).map(x => [String(x[keyField]), x]));
    const b = byId(base), m = byId(mine), t = byId(theirs);
    const order = [...theirs.map(x => String(x[keyField])), ...mine.map(x => String(x[keyField])).filter(id => !t.has(id))];
    return order.map(id => storeMerge3(b.get(id), m.get(id), t.get(id))).filter(v => v !== undefined);
  }
  return deepCopy(mine);
}

async function loadUserStore() {
  const [store, me] = await Promise.all([apiCall("store"), apiCall("auth/me").catch(() => null)]);
  userStore = store.data || {};
  storeBase = deepCopy(userStore);
  storeOwner = me && me.data ? (me.data.username || me.data.id || null) : null;
  storeReadKeys.clear();
  storeLoaded = true;
  // Nicht angekommene Aenderungen vom letzten Mal nachschicken.
  const box = readOutbox();
  if (box && storeOwner != null && box.owner === storeOwner) {
    Object.entries(box.items).forEach(([key, item]) => {
      const merged = storeMerge3(item.base, item.value, userStore[key]);
      if (sameJson(merged, userStore[key])) return;
      userStore[key] = merged;
      storeDirty.add(key);
    });
    writeOutbox(items => Object.keys(items).forEach(k => { if (!storeDirty.has(k)) delete items[k]; }));
    [...storeDirty].forEach(key => { writeOutbox(items => { items[key] = { value: userStore[key], base: storeBase[key] ?? null }; }); sendStoreKey(key); });
  } else if (box && storeOwner != null) {
    try { localStorage.removeItem(STORE_OUTBOX_KEY); } catch (e) { /* ignorieren */ }
  }
}

// Kopie statt Referenz - verhaelt sich wie frueher JSON.parse(localStorage...).
function storeGet(key) {
  storeReadKeys.add(key);
  return key in userStore ? JSON.parse(JSON.stringify(userStore[key])) : null;
}

// Abgelegt wird eine Kopie: sonst waere z. B. plannedWorkouts dasselbe Objekt
// wie der Ablage-Eintrag, und eine noch nicht gespeicherte Aenderung (etwa ein
// Lade-Merker der KI) saehe beim Vergleich wie eine Aenderung von aussen aus.
function storeSet(key, value) {
  let next = value === undefined ? null : JSON.parse(JSON.stringify(value));
  // Schutz: Wird ein Bereich gespeichert, den der Code seit dem Laden nie
  // gelesen hat, kennt er den gespeicherten Stand nicht (z. B. leeres
  // Standard-Profil beim Start). Dann nicht ersetzen, sondern ergaenzen:
  // Vorhandenes bleibt, nur die neuen Angaben kommen dazu.
  if (storeLoaded && !storeReadKeys.has(key) && userStore[key] != null) {
    const empty = Array.isArray(next) ? [] : {};
    next = storeMerge3(empty, next, userStore[key]);
    if (typeof console !== "undefined") console.warn(`Ablage: "${key}" vor dem Laden gespeichert - ergänzt statt ersetzt.`);
  }
  storeReadKeys.add(key);
  userStore[key] = next;
  storeChangeCount++;
  storeDirty.add(key);
  writeOutbox(items => { items[key] = { value: userStore[key], base: storeBase[key] ?? null }; });
  if (!storeSending.has(key)) sendStoreKey(key);
}

// Sendet nacheinander; mehrere schnelle Aenderungen desselben Schluessels
// werden zu einer Anfrage mit dem neuesten Stand zusammengefasst. "base" ist
// der Server-Stand, von dem dieses Geraet ausging - hat ein anderes Geraet
// inzwischen etwas geaendert, antwortet der Server mit 409 und dem neuen
// Stand, und beide Aenderungen werden zusammengefuehrt statt ueberschrieben.
async function sendStoreKey(key) {
  storeSending.add(key);
  let conflicts = 0;
  while (storeDirty.has(key)) {
    storeDirty.delete(key);
    const value = userStore[key];
    try {
      await apiCall(`store/${key}`, "PUT", { value, base: storeBase[key] ?? null });
      storeBase[key] = deepCopy(value);
      storeFailed.delete(key);
      if (!storeDirty.has(key)) writeOutbox(items => { delete items[key]; });
      storeRetryDelay = 0;
      showApiError(null);
    } catch (e) {
      if (e.status === 409 && e.code === "store_conflict" && conflicts++ < 3) {
        const current = e.body ? e.body.current : null;
        userStore[key] = storeMerge3(storeBase[key], userStore[key], current);
        storeBase[key] = deepCopy(current);
        storeMerged = true;
        storeDirty.add(key);
        writeOutbox(items => { items[key] = { value: userStore[key], base: storeBase[key] ?? null }; });
        continue;
      }
      storeFailed.add(key);
      storeFailedText = `Speichern fehlgeschlagen (${e.message}). Die Änderung ist im Gerät gesichert und wird automatisch nachgeschickt.`;
      showApiError(storeFailedText);
      if (!e.status || e.status >= 500 || e.status === 409) scheduleStoreRetry();
    }
  }
  storeSending.delete(key);
  if (storeMerged && !storeSending.size && !storeDirty.size) reloadAfterMerge();
}

// Gescheitertes Speichern von selbst wiederholen: nach 3 s, dann immer
// laenger (bis 1 Minute) - und sofort, wenn das Netz zurueck ist.
function scheduleStoreRetry() {
  clearTimeout(storeRetryTimer);
  storeRetryDelay = Math.min(60000, storeRetryDelay ? storeRetryDelay * 2 : 3000);
  storeRetryTimer = setTimeout(retryFailedStore, storeRetryDelay);
}

function retryFailedStore() {
  clearTimeout(storeRetryTimer);
  [...storeFailed].forEach(key => {
    if (storeSending.has(key)) return;
    storeDirty.add(key);
    sendStoreKey(key);
  });
}
window.addEventListener("online", retryFailedStore);

// Nach dem Zusammenfuehren kennen die geoeffneten Seiten nur den eigenen
// Stand - neu laden, damit auch die Aenderungen vom anderen Geraet sichtbar
// sind (alles ist zu diesem Zeitpunkt gespeichert). Nicht mitten in einer
// Eingabe: dann erst, wenn die Seite das naechste Mal in den Hintergrund geht.
function reloadAfterMerge() {
  const el = document.activeElement;
  const typing = el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  if (typing) return;
  storeMerged = false;
  window.location.reload();
}

// Wird die Seite geschlossen oder die App weggewischt, die noch offenen
// Aenderungen schnell noch abschicken (keepalive: laeuft auch nach dem
// Schliessen weiter). Was dabei nicht ankommt, liegt im Zwischenspeicher.
function flushStoreOnExit() {
  // Ein Feld, in dem gerade getippt wurde, verlassen: das loest dessen
  // "change" aus, und damit wird die Eingabe noch gespeichert.
  const el = document.activeElement;
  if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && typeof el.blur === "function") el.blur();
  const keys = new Set([...storeDirty, ...storeSending, ...storeFailed]);
  if (!keys.size || typeof fetch !== "function") return;
  const token = getAuthToken();
  keys.forEach(key => {
    const body = JSON.stringify({ value: userStore[key], base: storeBase[key] ?? null });
    if (body.length > 60000) return; // zu gross fuer keepalive - bleibt im Zwischenspeicher
    try {
      fetch(`api/v1/store/${key}`, { method: "PUT", keepalive: true, body,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } }).catch(() => {});
    } catch (e) { /* ignorieren */ }
  });
}
window.addEventListener("pagehide", flushStoreOnExit);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { flushStoreOnExit(); if (storeMerged && !storeSending.size && !storeDirty.size) { storeMerged = false; window.location.reload(); } }
  else retryFailedStore();
});

// Wartet, bis die letzte Aenderung dieses Schluessels beim Server angekommen
// ist - fuer Server-Funktionen, die selbst aus der Ablage lesen (An Garmin senden).
async function storeSaved(key) {
  while (storeSending.has(key)) await new Promise(resolve => setTimeout(resolve, 100));
}

// Ein lange offener Tab kennt nur den Stand vom Start, und jedes Speichern
// ersetzt den ganzen Wert auf dem Server. Wurde auf einem anderen Geraet
// (Handy/PC) inzwischen etwas geaendert, wuerde der naechste Haken hier das
// stillschweigend ueberschreiben. Deshalb: kommt der Tab wieder nach vorn,
// wird der Serverstand verglichen und bei Abweichung gewarnt (nicht einfach neu
// geladen - sonst ginge eine halb ausgefuellte Eingabe verloren).
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function storeChangedElsewhere(server) {
  const keys = new Set([...Object.keys(server), ...Object.keys(userStore)]);
  return [...keys].some(k => stableJson(server[k]) !== stableJson(userStore[k]));
}

function showStoreStaleNotice() {
  const el = document.getElementById("api-error-banner");
  if (!el) return;
  el.textContent = "Auf einem anderen Gerät wurde inzwischen etwas geändert. Bitte neu laden, sonst überschreibst du es beim nächsten Speichern. ";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "cal-today-btn";
  btn.textContent = "Neu laden";
  btn.addEventListener("click", () => window.location.reload());
  el.appendChild(btn);
  el.hidden = false;
}

// Ein ungesicherter eigener Wert ist keine Aenderung "von aussen" - solange es
// einen gibt, wird nicht verglichen (sonst riete der Hinweis zum Neuladen,
// und die eigene Aenderung waere weg).
async function checkStoreStale() {
  const idle = () => !storeSending.size && !storeDirty.size && !storeFailed.size;
  if (!storeLoaded || document.visibilityState !== "visible" || storeStale || !idle() || Date.now() - storeCheckedAt < 30000) return;
  storeCheckedAt = Date.now();
  const changesBefore = storeChangeCount;
  let server;
  try { server = (await apiCall("store")).data || {}; } catch (e) { return; }
  // Waehrenddessen selbst etwas geaendert (auch wenn es schon gespeichert ist):
  // die Server-Antwort ist dann aelter als der eigene Stand - nicht vergleichen.
  if (!idle() || storeChangeCount !== changesBefore) return;
  if (!storeChangedElsewhere(server)) return;
  // Hier ist nichts ungesichert - also einfach den neuen Stand laden, statt
  // nur zu warnen (eine Warnung wird leicht uebersehen, und die naechste
  // Aenderung haette dann mit veraltetem Stand gearbeitet). Nur mitten in
  // einer Eingabe bleibt es beim Hinweis mit "Neu laden".
  const el = document.activeElement;
  if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) { storeStale = true; showStoreStaleNotice(); }
  else window.location.reload();
}
document.addEventListener("visibilitychange", checkStoreStale);
window.addEventListener("focus", checkStoreStale); // zwei Fenster nebeneinander: Wechsel per Klick

// Warnen, wenn die Seite geschlossen wird, waehrend noch gespeichert wird
// oder eine Aenderung nicht gesichert werden konnte.
window.addEventListener("beforeunload", (e) => {
  if (storeSending.size || storeFailed.size) { e.preventDefault(); e.returnValue = ""; }
});

class TriathlonApiClient {
  constructor() {
    this.timeout = 5000;
    this.isAvailable = null; // null = unknown, true/false = cached status
  }

  /**
   * Check if API is available (with caching for 30 seconds)
   */
  async checkAvailability() {
    if (this.isAvailable !== null) return this.isAvailable;

    try {
      const response = await this.request("health", "GET", null, { noFallback: true });
      this.isAvailable = response?.data?.status === "ok";

      // Re-check after 30 seconds
      setTimeout(() => { this.isAvailable = null; }, 30000);

      return this.isAvailable;
    } catch (e) {
      console.warn(`✗ API unavailable: ${e.message}`);
      this.isAvailable = false;
      return false;
    }
  }

  /**
   * Make HTTP request to API (ueber apiCall, also mit Login-Token)
   */
  async request(endpoint, method = "GET", body = null, options = {}) {
    try {
      return await apiCall(endpoint, method, body, { timeoutMs: this.timeout });
    } catch (error) {
      if (!options.noFallback) console.warn(`API request failed: ${endpoint}`, error);
      throw error;
    }
  }

  /**
   * Get current athlete profile
   */
  async getAthlete() {
    try {
      const response = await this.request("athlete", "GET");
      return response.data;
    } catch (e) {
      console.error("Failed to fetch athlete", e);
      return null;
    }
  }

  /**
   * Update athlete profile
   */
  async updateAthlete(athleteData) {
    try {
      const response = await this.request("athlete", "PUT", athleteData);
      return response.data;
    } catch (e) {
      console.error("Failed to update athlete", e);
      return null;
    }
  }

  /**
   * Get workouts with optional filtering
   */
  async getWorkouts(filters = {}) {
    try {
      let endpoint = "workouts";
      const params = new URLSearchParams();

      if (filters.startDate) params.append("start_date", filters.startDate);
      if (filters.endDate) params.append("end_date", filters.endDate);
      if (filters.sport) params.append("sport", filters.sport);

      if (params.size > 0) endpoint += `?${params.toString()}`;

      const response = await this.request(endpoint, "GET");
      return response.data || [];
    } catch (e) {
      console.error("Failed to fetch workouts", e);
      return [];
    }
  }

  /**
   * Create or update a workout
   */
  async createWorkout(workoutData) {
    try {
      const response = await this.request("workouts", "POST", workoutData);
      return response.data;
    } catch (e) {
      console.error("Failed to create workout", e);
      return null;
    }
  }

  /**
   * Get wellness data with optional filtering
   */
  async getWellness(filters = {}) {
    try {
      let endpoint = "wellness";
      const params = new URLSearchParams();

      if (filters.startDate) params.append("start_date", filters.startDate);
      if (filters.endDate) params.append("end_date", filters.endDate);

      if (params.size > 0) endpoint += `?${params.toString()}`;

      const response = await this.request(endpoint, "GET");
      return response.data || [];
    } catch (e) {
      console.error("Failed to fetch wellness", e);
      return [];
    }
  }

  /**
   * Create or update wellness data
   */
  async createWellness(wellnessData) {
    try {
      const response = await this.request("wellness", "POST", wellnessData);
      return response.data;
    } catch (e) {
      console.error("Failed to create wellness", e);
      return null;
    }
  }

  /**
   * Get recovery checks with optional filtering
   */
  async getRecoveryChecks(filters = {}) {
    try {
      let endpoint = "recovery-checks";
      const params = new URLSearchParams();

      if (filters.startDate) params.append("start_date", filters.startDate);
      if (filters.endDate) params.append("end_date", filters.endDate);

      if (params.size > 0) endpoint += `?${params.toString()}`;

      const response = await this.request(endpoint, "GET");
      return response.data || [];
    } catch (e) {
      console.error("Failed to fetch recovery checks", e);
      return [];
    }
  }

  /**
   * Create recovery check
   */
  async createRecoveryCheck(checkData) {
    try {
      const response = await this.request("recovery-checks", "POST", checkData);
      return response.data;
    } catch (e) {
      console.error("Failed to create recovery check", e);
      return null;
    }
  }

  /**
   * Get goals
   */
  async getGoals() {
    try {
      const response = await this.request("goals", "GET");
      return response.data || [];
    } catch (e) {
      console.error("Failed to fetch goals", e);
      return [];
    }
  }

  /**
   * Create goal
   */
  async createGoal(goalData) {
    try {
      const response = await this.request("goals", "POST", goalData);
      return response.data;
    } catch (e) {
      console.error("Failed to create goal", e);
      return null;
    }
  }

  /**
   * Get planned workouts with optional filtering
   */
  async getPlannedWorkouts(filters = {}) {
    try {
      let endpoint = "planned-workouts";
      const params = new URLSearchParams();

      if (filters.startDate) params.append("start_date", filters.startDate);
      if (filters.endDate) params.append("end_date", filters.endDate);

      if (params.size > 0) endpoint += `?${params.toString()}`;

      const response = await this.request(endpoint, "GET");
      return response.data || [];
    } catch (e) {
      console.error("Failed to fetch planned workouts", e);
      return [];
    }
  }

  /**
   * Create planned workout
   */
  async createPlannedWorkout(workoutData) {
    try {
      const response = await this.request("planned-workouts", "POST", workoutData);
      return response.data;
    } catch (e) {
      console.error("Failed to create planned workout", e);
      return null;
    }
  }
}

// Global API client instance
const apiClient = new TriathlonApiClient();
