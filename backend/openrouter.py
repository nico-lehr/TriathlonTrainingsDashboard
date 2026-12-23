"""One private OpenRouter account. Only the server chooses models and endpoints."""
import http.client
import json
import math
import os
import re
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from . import claude_api

HAIKU = "anthropic/claude-haiku-5.5"
SONNET = "anthropic/claude-sonnet-5.6"
OPUS = "anthropic/claude-opus-5.6"
TASKS = {
    "plan": "Plan erstellen", "planbatch": "Wochenplan im Voraus", "replan": "Umplanung",
    "dailycheck": "Plan-Check", "alternative": "Einheit tauschen", "analysis": "Trainingsanalyse",
    "lessons": "Erkenntnisse", "focus": "Belastung", "perfSummary": "Leistung",
    "recommendation": "Ziel & Empfehlung", "morning": "Morgenbericht", "mobility": "Mobilität",
    "chat": "Coach-Chat", "complex": "Komplexe Fragen", "season": "Saisonplanung",
    "strategy": "Wettkampfstrategie", "return": "Wiedereinstieg", "deep": "Detailanalyse",
    "week": "Wochenrückblick", "month": "Monatsanalyse",
}
BATCH = {"planbatch", "week", "month", "season", "strategy"}
LIMIT = {"plan": 16000, "planbatch": 16000, "replan": 16000, "mobility": 8000, "morning": 800,
         "chat": 3200, "alternative": 2600, "dailycheck": 3600, "lessons": 2000, "analysis": 3600}
DEFAULTS = dict(shared=False, enabled=True, profile="balanced", monthly=5, per_user=3,
                per_call=0.75, overrides={}, providers=[], batch=True, fallback=True)
_guard = threading.RLock()


class Problem(Exception):
    def __init__(self, msg, status=400, remote=0):
        super().__init__(msg)
        self.status = status
        self.remote = remote


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_api(path, key="", payload=None, method=None):
    """Fixed HTTPS origin, system proxy support, no credential forwarding on redirects."""
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if key:
        headers["Authorization"] = "Bearer " + key
    req = urllib.request.Request("https://openrouter.ai/api/v1/" + path,
                                 data=json.dumps(payload).encode() if payload else None,
                                 headers=headers, method=method)
    try:
        with urllib.request.build_opener(_NoRedirect()).open(
                req, timeout=175 if path == "chat/completions" else 22) as res:
            if method == "DELETE":
                return {}
            result = json.loads(res.read(12_000_000))
            if not isinstance(result, dict):
                raise ValueError()
            return result
    except urllib.error.HTTPError as error:
        error.close()
        reason = {401: "API-Schlüssel prüfen.", 403: "Freigabe und Datenschutz prüfen.",
                  402: "Guthaben oder Schlüssellimit prüfen.", 429: "Anfragelimit erreicht.",
                  404: "Kein passender Anbieter für diese Auswahl."}
        raise Problem("OpenRouter – " + reason.get(error.code, f"HTTP {error.code}. Bitte später versuchen."),
                      502, error.code) from None
    except (OSError, ValueError, http.client.HTTPException):
        raise Problem("Keine gültige Antwort von OpenRouter. Verbindung prüfen.", 502) from None


def _path(name):
    return Path(claude_api.KEY_DIR) / name


def _write(name, data):
    path = _path(name)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        json.dump(data, f)
    os.replace(f.name, path)


def _read(name):
    try:
        return json.loads(_path(name).read_text())
    except FileNotFoundError:
        return {}


def config():
    return {**DEFAULTS, **_read("openrouter.json")}


def allowed(cfg, admin):
    return bool(cfg.get("key") and cfg["enabled"] and (admin or cfg["shared"]))


def catalog(refresh=False):
    """Cache public text models and list prices per million tokens for one day."""
    saved = _read("router_models.json")
    if not refresh and saved.get("at", 0) > time.time() - 86400:
        return saved["models"]
    try:
        rows = request_api("models")["data"]
        # Model availability differs from ZDR availability. The request itself
        # always enforces ZDR, even when the public directory is stale.
        endpoints = request_api("endpoints/zdr")["data"]
        eligible = {ep["model_id"] for ep in endpoints if ep.get("model_id")}
        models = {}
        for row in rows:
            mid = row["id"]
            base = mid.removesuffix(":batch")
            if not re.fullmatch(r"[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+", base):
                continue
            params = row.get("supported_parameters") or []
            if not mid.endswith(":batch") and "structured_outputs" not in params:
                continue
            pricing = row.get("pricing") or {}
            try:
                price = [float(pricing[k]) * 1e6 for k in ("prompt", "completion")]
                if not all(0 < n <= 200 for n in price) or float(pricing.get("request", 0)) > 0:
                    continue
            except (TypeError, ValueError, KeyError):
                continue
            models.setdefault(base, {})["batch" if mid != base else "price"] = price
            if mid == base:
                models[base]["zdr"] = base in eligible
                models[base]["reasoning"] = "reasoning" in params
                models[base]["context"] = row.get("context_length") or 0
                models[base]["output"] = (row.get("top_provider") or {}).get("max_completion_tokens") or 0
        models = {k: v for k, v in models.items() if "price" in v}
        if not models:
            raise ValueError()
        _write("router_models.json", {"models": models, "at": time.time()})
        return models
    except (Problem, ValueError, TypeError, KeyError):
        if not refresh and saved.get("at", 0) > time.time() - 7 * 86400:
            return saved["models"]
        raise Problem("Modellliste konnte nicht geladen werden.", 502) from None


def classify(task, message):
    if task not in ("chat", "replan"):
        return task
    q = message.lower()
    if re.search(r"verletz|wiedereinstieg|krank|schmerz|infekt", q):
        return "return"
    if re.search(r"saison|periodisier|mehrere monate|wettkampf.{0,30}verschob|gesamte[nr]? plan", q):
        return "season"
    if re.search(r"wettkampfstrategie|renntaktik|race pacing", q):
        return "strategy"
    if re.search(r"stagnier|vergleiche|entwicklung|wochenrückblick|analysiere|mehrere wochen", q):
        return "complex"
    if task == "replan" and re.search(r"verschieb|tausch|nur heute|nur morgen", q):
        return "alternative"
    return task


def select(cfg, kind):
    if kind in cfg["overrides"]:
        return cfg["overrides"][kind]
    if kind in ("plan", "season", "strategy", "month"):
        return SONNET if cfg["profile"] == "eco" else OPUS
    if kind in ("complex", "deep", "planbatch", "replan", "return", "week", "perfSummary", "recommendation"):
        if cfg["profile"] == "quality" and kind in ("complex", "planbatch", "replan"):
            return OPUS
        return HAIKU if cfg["profile"] == "eco" and kind in ("week", "perfSummary", "recommendation") else SONNET
    if cfg["profile"] == "quality" and kind in ("analysis", "chat", "dailycheck"):
        return SONNET
    return HAIKU


def save(data):
    with _guard:
        cfg = config()
        key = data.get("key") or cfg.get("key")
        if not isinstance(key, str) or not re.fullmatch(r"sk-or-[A-Za-z0-9._-]{12,500}", key):
            raise Problem("Bitte einen OpenRouter-Schlüssel (sk-or-…) eingeben.")
        for k, default in DEFAULTS.items():
            value = data.get(k, cfg[k])
            if k in ("monthly", "per_user", "per_call"):
                if type(value) not in (int, float) or not 0 < value <= 10000:
                    raise Problem("Beträge müssen über 0 und höchstens 10.000 USD sein.")
            elif type(value) is not type(default):
                raise Problem("Ungültige Einstellungen.")
            cfg[k] = value
        if cfg["profile"] not in ("eco", "balanced", "quality"):
            raise Problem("Unbekanntes Profil.")
        if len(cfg["providers"]) > 20 or not all(isinstance(s, str) and re.fullmatch(
                r"[a-zA-Z0-9._/-]{1,70}", s) for s in cfg["providers"]):
            raise Problem("Anbieter bitte als OpenRouter-Kürzel eintragen.")
        if data.get("key") or cfg["enabled"]:
            info = request_api("key", key).get("data")
            if not isinstance(info, dict):
                raise Problem("Schlüssel konnte nicht geprüft werden.", 502)
            cfg["remaining"] = info.get("limit_remaining")
        models = catalog() if cfg["enabled"] else _read("router_models.json").get("models", {})
        if any(k not in TASKS or not isinstance(v, str) or (cfg["enabled"] and v not in models)
               for k, v in cfg["overrides"].items()):
            raise Problem("Modell oder Aufgabe nicht verfügbar.")
        if cfg["enabled"] and any(select(cfg, t) not in models for t in TASKS):
            raise Problem("Ein benötigtes Standardmodell fehlt. Bitte Modellliste aktualisieren.")
        if cfg["enabled"]:
            for task in TASKS:
                model = select(cfg, task)
                if task in BATCH and cfg["batch"] and "batch" in models[model]:
                    continue
                if not any(models.get(m, {}).get("zdr") for m in candidates(cfg, model)):
                    raise Problem(f"{TASKS[task]} benötigt ein ZDR-Modell oder ein erlaubtes Ersatzmodell.")
        cfg.update(key=key, revision=os.urandom(12).hex())
        _write("openrouter.json", cfg)


def public(admin):
    cfg = config()
    cached = _read("router_models.json").get("models", {}) if cfg.get("key") else {}
    supports = "batch" in cached.get(select(cfg, "planbatch"), {})
    state = {"available": allowed(cfg, admin), "supports_batch": supports and cfg["batch"]}
    if admin:
        state.update({k: cfg[k] for k in DEFAULTS}, configured=bool(cfg.get("key")),
                     remaining=cfg.get("remaining"), tasks=TASKS, defaults={
                         t: select({**cfg, "overrides": {}}, t) for t in TASKS})
    return state


def candidates(cfg, model):
    yield model
    if cfg["fallback"] and model in (OPUS, SONNET):
        yield SONNET if model == OPUS else HAIKU


def prepare(cfg, models, model, task, prompt, schema, batch, json_mode):
    meta = models.get(model, {})
    rates = meta.get("batch" if batch else "price")
    if not rates:
        raise Problem("Dieses Modell unterstützt die gewählte Verarbeitung nicht.")
    if not batch and not meta.get("zdr"):
        raise Problem("Dieses Modell hat gerade keinen Anbieter ohne Inhaltsspeicherung.", 409)
    if batch and not cfg["batch"]:
        raise Problem("Sammelaufträge sind deaktiviert.")
    limit = LIMIT.get(task, 6000)
    if meta.get("output"):
        limit = min(limit, meta["output"])
    # Conservative reservation, including schema and chat envelope. Actual usage settles it.
    upper = len(prompt.encode()) + len(json.dumps(schema).encode()) + 500
    if meta.get("context") and meta["context"] < upper + limit:
        raise Problem("Kontext zu lang. Bitte ein größeres Modell auswählen.")
    if model == HAIKU and upper > 100000:
        rates = [n * 5 for n in rates]
    reserve = math.ceil(upper * rates[0] + limit * rates[1])
    body = {"messages": [{"role": "user", "content": prompt}], "max_tokens": limit}
    if schema:
        body["response_format"] = {"type": "json_schema", "json_schema": {
            "name": "dashboard", "strict": True, "schema": schema}}
    elif json_mode:
        body["response_format"] = {"type": "json_object"}
    if meta.get("reasoning"):
        body["reasoning"] = {"effort": "medium" if task in ("plan", "planbatch", "replan") else "low",
                             "exclude": True}
    routing = {"only": cfg["providers"]} if cfg["providers"] else {}
    if batch:
        body = {"endpoint": "/v1/chat/completions", "model": model, "provider": routing,
                "requests": [{"custom_id": "coach", "body": body}]}
    else:
        body.update(model=model, provider={**routing, "zdr": True, "require_parameters": True,
                                          "max_price": {"prompt": rates[0], "completion": rates[1]}})
    return body, reserve, rates
