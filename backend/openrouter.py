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
MISTRAL = "mistralai/mistral-5-flash"
GEMINI = "google/gemini-3.8-flash"
TERRA = "openai/gpt-6.1-terra"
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


def _price(pricing):
    try:
        rates = [round(float(pricing[k]) * 1e6, 9) for k in ("prompt", "completion")]
        if all(0 < n <= 200 for n in rates) and float(pricing.get("request", 0)) == 0:
            return rates
    except (TypeError, ValueError, KeyError):
        pass
    return None


def _zdr_endpoints(endpoints):
    """Use regular ZDR prices. Priority and flex tiers have separate conditions."""
    eligible = {}
    for ep in endpoints:
        model = ep.get("model_id")
        if not model or ep.get("service_tier") not in (None, "standard", "default"):
            continue
        if ep.get("supported_parameters") and "structured_outputs" not in ep["supported_parameters"]:
            continue
        price = _price(ep["pricing"]) if ep.get("pricing") else None
        if ep.get("pricing") and not price:
            continue
        eligible.setdefault(model, []).append({"tag": ep.get("tag") or "", "price": price})
    return eligible


def direct_rates(meta, providers):
    if not meta.get("zdr"):
        return None
    if "endpoints" not in meta:
        return meta["price"]
    prices = []
    for endpoint in meta["endpoints"]:
        tag = endpoint["tag"]
        if providers and tag and not any(tag == p or tag.startswith(p + "/") for p in providers):
            continue
        prices.append(endpoint["price"] or meta["price"])
    return min(prices, key=lambda pair: pair[0] * 10 + pair[1], default=None)


def catalog(refresh=False):
    """Cache public text models and list prices per million tokens for one day."""
    saved = _read("router_models.json")
    if not refresh and saved.get("version") == 2 and saved.get("at", 0) > time.time() - 86400:
        return saved["models"]
    try:
        rows = request_api("models")["data"]
        # Model availability differs from ZDR availability. The request itself
        # always enforces ZDR, even when the public directory is stale.
        endpoints = request_api("endpoints/zdr")["data"]
        eligible = _zdr_endpoints(endpoints)
        models = {}
        for row in rows:
            mid = row["id"]
            base = mid.removesuffix(":batch")
            if not re.fullmatch(r"[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+", base):
                continue
            params = row.get("supported_parameters") or []
            if not mid.endswith(":batch") and "structured_outputs" not in params:
                continue
            price = _price(row.get("pricing"))
            if not price:
                continue
            models.setdefault(base, {})["batch" if mid != base else "price"] = price
            if mid == base:
                models[base]["zdr"] = base in eligible
                models[base]["endpoints"] = eligible.get(base, [])
                if base in eligible:
                    models[base]["price"] = direct_rates(models[base], [])
                models[base]["reasoning"] = "reasoning" in params
                models[base]["context"] = row.get("context_length") or 0
                models[base]["output"] = (row.get("top_provider") or {}).get("max_completion_tokens") or 0
        models = {k: v for k, v in models.items() if "price" in v}
        if not models:
            raise ValueError()
        _write("router_models.json", {"version": 2, "models": models, "at": time.time()})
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
    profile = cfg["profile"]
    if kind in ("plan", "season", "strategy"):
        return TERRA if profile == "eco" else OPUS
    if profile == "quality":
        if kind in ("complex", "planbatch", "replan", "month"):
            return OPUS
        if kind in ("morning", "dailycheck", "alternative", "lessons", "focus", "mobility"):
            return MISTRAL
        return SONNET
    if kind in ("planbatch", "replan", "complex", "recommendation", "return", "month"):
        return GEMINI if profile == "eco" else TERRA
    if kind in ("analysis", "deep", "week", "perfSummary"):
        return MISTRAL if profile == "eco" and kind == "analysis" else GEMINI
    return MISTRAL


def candidates(cfg, kind):
    model = select(cfg, kind)
    yield model
    if not cfg["fallback"]:
        return
    if kind in cfg["overrides"]:
        # Preserve the existing fallback policy for manually pinned Claude models.
        if model in (OPUS, SONNET):
            yield SONNET if model == OPUS else HAIKU
        return
    alternatives = {
        MISTRAL: (HAIKU,),
        GEMINI: (TERRA, SONNET, HAIKU),
        TERRA: (GEMINI, SONNET),
        OPUS: (TERRA, SONNET, GEMINI),
        SONNET: (TERRA, GEMINI, HAIKU),
    }
    yield from alternatives.get(model, ())


def routes(cfg, models, kind, task):
    """A chat about season planning still needs a synchronous answer."""
    choices = list(candidates(cfg, kind))
    if cfg["batch"] and task in BATCH:
        batch = [model for model in choices if "batch" in models.get(model, {})]
        if batch and (task == "planbatch" or batch[0] == choices[0]):
            return batch, True
    direct = [model for model in choices if direct_rates(models.get(model, {}), cfg["providers"])]
    return direct, False


def automatic_models(cfg, models):
    automatic = {**cfg, "overrides": {}}
    defaults = {}
    for task in TASKS:
        choices, _ = routes(automatic, models, task, task)
        defaults[task] = choices[0] if choices else select(automatic, task)
    return defaults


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
        if cfg["enabled"]:
            for task in TASKS:
                choices, _ = routes(cfg, models, task, task)
                if not choices:
                    raise Problem(f"{TASKS[task]} benötigt ein verfügbares Modell. Anbieter und ZDR prüfen.")
        cfg.update(key=key, revision=os.urandom(12).hex())
        _write("openrouter.json", cfg)


def public(admin):
    cfg = config()
    cached = _read("router_models.json").get("models", {}) if cfg.get("key") else {}
    _, supports = routes(cfg, cached, "planbatch", "planbatch")
    state = {"available": allowed(cfg, admin), "supports_batch": supports and cfg["batch"]}
    if admin:
        state.update({k: cfg[k] for k in DEFAULTS}, configured=bool(cfg.get("key")),
                     remaining=cfg.get("remaining"), tasks=TASKS, defaults=automatic_models(cfg, cached))
    return state


def prepare(cfg, models, model, task, prompt, schema, batch, json_mode):
    meta = models.get(model, {})
    rates = meta.get("batch") if batch else direct_rates(meta, cfg["providers"])
    if not batch and meta and not rates:
        raise Problem("Dieses Modell hat gerade keinen erlaubten Anbieter ohne Inhaltsspeicherung.", 409)
    if not rates:
        raise Problem("Dieses Modell unterstützt die gewählte Verarbeitung nicht.")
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
    if model == TERRA and upper >= 272000:
        rates = [rates[0] * 2, rates[1] * 1.5]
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
