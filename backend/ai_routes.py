"""KI ueber den Server: Das Dashboard ruft Ollama nicht mehr direkt auf,
sondern POST /api/v1/ai/chat - der Server leitet an Ollama auf diesem PC
weiter (OLLAMA_URL aus .env). So brauchen Freunde kein eigenes Ollama und
Ollama muss nicht fuer andere Geraete freigegeben werden.

Haengt am selben Blueprint wie routes.py, ist also nur mit Login erreichbar.
Die Ollama-Adresse kommt nur aus der Server-Konfiguration, nie vom Browser.
"""
import json
import re
import urllib.error
import urllib.request

from flask import request

from .config import config
from .routes import api_bp, response_error, response_success

OLLAMA_TIMEOUT_S = 600  # ein ganzer Trainingsplan braucht auf langsamen PCs Minuten
DEFAULT_MODEL = "llama3.1"


def ollama(path, payload=None, timeout=OLLAMA_TIMEOUT_S):
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(config.OLLAMA_URL + path, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def ollama_error(e):
    if isinstance(e, urllib.error.HTTPError):
        return response_error(f"Ollama meldet Fehler {e.code} - ist das Modell geladen (ollama pull ...)?", "ollama_error", 502)
    return response_error(f"Ollama ist auf dem Dashboard-PC nicht erreichbar ({config.OLLAMA_URL}). Läuft Ollama?",
                          "ollama_unreachable", 502)


@api_bp.route("/ai/chat", methods=["POST"])
def ai_chat():
    """POST /api/v1/ai/chat - {prompt, model?, json?} -> {response}."""
    data = request.get_json(silent=True) or {}
    prompt = data.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        return response_error("'prompt' fehlt", "VALIDATION_ERROR", 400)
    payload = {"model": data.get("model") or DEFAULT_MODEL, "prompt": prompt, "stream": False}
    if data.get("json"):
        payload["format"] = "json"
    try:
        answer = ollama("/api/generate", payload)
    except (urllib.error.URLError, OSError, ValueError) as e:  # HTTPError ist eine URLError
        return ollama_error(e)
    return response_success({"response": (answer.get("response") or "").strip()})


@api_bp.route("/ai/models", methods=["GET"])
def ai_models():
    """GET /api/v1/ai/models - installierte Ollama-Modelle (fuer "Verbindung testen")."""
    try:
        tags = ollama("/api/tags", timeout=10)
    except (urllib.error.URLError, OSError, ValueError) as e:
        return ollama_error(e)
    return response_success({"models": [m.get("name") or m.get("model") for m in tags.get("models", [])]})


# ------------------------------------------------------------ Claude API
# GET    /api/v1/ai/claude        Stand (Schluessel da? Modell? freigegeben? darf ich?)
# PUT    /api/v1/ai/claude        {key?, model?, shared?, task_models?, plan_effort?} - nur Betreiber; neuer Schluessel wird geprueft
# DELETE /api/v1/ai/claude        Schluessel entfernen - nur Betreiber
# POST   /api/v1/ai/claude/chat   {prompt, task?, schema?} -> {response}
# Logik und Ablage in claude_api.py; der Schluessel verlaesst den Server nie.

from . import claude_api, get_current_athlete_id  # noqa: E402
from .auth import is_admin  # noqa: E402
from .routes import get_session  # noqa: E402

TASK_NAMES = {"plan", "analysis", "recommendation", "lessons", "focus", "perfSummary", "mobility", "dailycheck", "morning", "alternative", "replan", "planbatch", "chat"}
# Aufgaben, die als Sammelauftrag (halber Preis, Ergebnis spaeter) laufen duerfen
BATCH_TASKS = {"planbatch"}


def _is_admin():
    session = get_session()
    try:
        return is_admin(session, get_current_athlete_id())
    finally:
        session.close()


def _claude_error(e):
    return response_error(str(e), e.code, e.status)


def _status(admin):
    """Stand fuer die Einstellungen, dazu die eigene Tagesgrenze:
    quota = {limit (0 = ohne), used (heute), exempt (Betreiber)}."""
    from .usage import claude_calls_today
    from . import openrouter
    st = claude_api.status(admin)
    st["analysis_jobs"] = True
    st["router"] = openrouter.public(admin)
    st["quota"] = {"limit": 0 if admin else st["daily_limit"],
                   "used": claude_calls_today(get_current_athlete_id()), "exempt": bool(admin)}
    if not admin:
        st.pop("daily_limit", None)  # die Einstellung selbst sieht nur der Betreiber
    return st


def _take_quota():
    """None, wenn die Anfrage laufen darf (sie ist dann mitgezaehlt), sonst
    die Fehlerantwort 429. Fuer den Betreiber gilt keine Grenze."""
    from .usage import take_claude_call
    admin = _is_admin()
    limit = 0 if admin else claude_api.settings()["daily_limit"]
    if take_claude_call(get_current_athlete_id(), limit):
        return None
    return response_error(
        f"Für heute sind deine {limit} Anfragen an den KI-Coach aufgebraucht. Ab morgen geht es weiter.",
        "claude_daily_limit", 429)


@api_bp.route("/ai/claude", methods=["GET"])
def get_claude():
    return response_success(_status(_is_admin()))


@api_bp.route("/ai/analysis/visit", methods=["POST"])
@api_bp.route("/ai/analysis", methods=["GET", "POST"])
def workout_analysis():
    from . import analysis_jobs, openrouter, router_jobs
    owner, admin = get_current_athlete_id(), _is_admin()
    try:
        if request.path.endswith("/visit"):
            analysis_jobs.provider(admin, openrouter.config())
            router_jobs.visit(owner)
            return response_success({"active": True})
        if request.method == "GET":
            return response_success(analysis_jobs.recent(owner))
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return response_error("Die Anfrage fehlt.", "VALIDATION_ERROR", 400)
        reply = analysis_jobs.start(owner, admin, data.get("file"), data.get("prompt"),
                                    refresh=data.get("refresh") is True)
        return response_success(reply)
    except openrouter.Problem as exc:
        return response_error(str(exc), "analysis_error", exc.status)
    except claude_api.ClaudeError as exc:
        return _claude_error(exc)


@api_bp.route("/ai/claude", methods=["PUT"])
def put_claude():
    admin = _is_admin()
    if not admin:
        return response_error("Den Claude-Schlüssel kann nur der Betreiber des Dashboards ändern.", "forbidden", 403)
    data = request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    key = data.get("key") if data.get("key") not in (None, "") else None
    model = data.get("model") if data.get("model") not in (None, "") else None
    shared = data.get("shared") if isinstance(data.get("shared"), bool) else None
    task_models = data.get("task_models") if isinstance(data.get("task_models"), dict) else None
    plan_effort = data.get("plan_effort") if isinstance(data.get("plan_effort"), str) else None
    daily_limit = data.get("daily_limit")
    if daily_limit is not None and (isinstance(daily_limit, bool) or not isinstance(daily_limit, int)):
        return response_error("Tagesgrenze: bitte eine ganze Zahl.", "VALIDATION_ERROR", 400)
    if key is None and model is None and shared is None and task_models is None and plan_effort is None and daily_limit is None:
        return response_error("Nichts zu speichern.", "VALIDATION_ERROR", 400)
    try:
        claude_api.save(key=key, model=model, shared=shared, task_models=task_models, plan_effort=plan_effort,
                        daily_limit=daily_limit)
    except ValueError as e:
        return response_error(str(e), "VALIDATION_ERROR", 400)
    except claude_api.ClaudeError as e:
        return _claude_error(e)
    return response_success(_status(admin))


@api_bp.route("/ai/claude", methods=["DELETE"])
def delete_claude():
    admin = _is_admin()
    if not admin:
        return response_error("Den Claude-Schlüssel kann nur der Betreiber des Dashboards entfernen.", "forbidden", 403)
    claude_api.delete()
    return response_success(_status(admin))


def _claude_request():
    """Gemeinsame Pruefung fuer direkte Anfrage und Sammelauftrag:
    (prompt, task, schema, None) oder (None, None, None, Fehlerantwort)."""
    data = request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    prompt = data.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        return None, None, None, response_error("'prompt' fehlt", "VALIDATION_ERROR", 400)
    if len(prompt) > claude_api.PROMPT_MAX_CHARS:
        return None, None, None, response_error("Die Anfrage ist zu lang.", "VALIDATION_ERROR", 400)
    task = data.get("task") if data.get("task") in TASK_NAMES else ""
    schema = data.get("schema") if isinstance(data.get("schema"), dict) else None
    from . import openrouter
    if openrouter.allowed(openrouter.config(), _is_admin()):
        return None, None, None, response_error("OpenRouter ist aktiv. Bitte Dashboard neu laden.", "provider_changed", 409)
    err = _claude_unavailable()
    if err:
        return None, None, None, err
    return prompt, task, schema, None


def _claude_unavailable():
    st = claude_api.status(_is_admin())
    if not st["configured"]:
        return response_error("Für den KI-Coach ist noch kein Schlüssel hinterlegt.", "claude_not_configured", 409)
    if not st["available"] and st["sdk"]:
        return response_error("Der Betreiber hat den KI-Coach für andere Personen nicht freigegeben.", "claude_not_shared", 403)
    return None


@api_bp.route("/ai/claude/chat", methods=["POST"])
def claude_chat():
    prompt, task, schema, err = _claude_request()
    if err:
        return err
    err = _take_quota()
    if err:
        return err
    from .usage import give_back_claude_call, record_ai_call
    athlete_id = get_current_athlete_id()
    tokens = {}
    try:
        text = claude_api.chat(prompt, task=task, schema=schema, usage_out=tokens)
    except claude_api.ClaudeError as e:
        # Auch abgelehnte/abgeschnittene Antworten kosten Tokens - mitzaehlen.
        record_ai_call(athlete_id, task, tokens, ok=False, error_code=e.code)
        if not tokens:  # nichts verbraucht -> zaehlt nicht fuer die Tagesgrenze
            give_back_claude_call(athlete_id)
        return _claude_error(e)
    record_ai_call(athlete_id, task, tokens)
    return response_success({"response": text})


# Sammelauftrag (halber Preis, Ergebnis meist nach Minuten, spaetestens 24 h):
# POST /api/v1/ai/claude/batch       {prompt, task, schema?} -> {id}
# GET  /api/v1/ai/claude/batch/<id>  -> {status: pending|done|failed, text?, error?}
# Nur der eigene Auftrag ist abrufbar; die Kosten zaehlen beim ersten Abholen.
@api_bp.route("/ai/claude/batch", methods=["POST"])
def claude_batch_submit():
    prompt, task, schema, err = _claude_request()
    if err:
        return err
    if task not in BATCH_TASKS:
        return response_error("Diese Aufgabe kann nicht als Sammelauftrag laufen.", "VALIDATION_ERROR", 400)
    err = _take_quota()
    if err:
        return err
    try:
        batch_id = claude_api.submit_batch(prompt, task, get_current_athlete_id(), schema=schema)
    except claude_api.ClaudeError as e:
        from .usage import give_back_claude_call
        give_back_claude_call(get_current_athlete_id())
        return _claude_error(e)
    return response_success({"id": batch_id})


@api_bp.route("/ai/claude/batch/<batch_id>", methods=["GET"])
def claude_batch_status(batch_id):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", batch_id or ""):
        return response_error("Ungültige Auftrags-ID.", "VALIDATION_ERROR", 400)
    err = _claude_unavailable()
    if err:
        return err
    from .usage import record_ai_call
    athlete_id = get_current_athlete_id()
    tokens = {}
    try:
        result = claude_api.batch_result(batch_id, athlete_id, usage_out=tokens)
    except claude_api.ClaudeError as e:
        return _claude_error(e)
    if tokens:
        task = "planbatch"
        if result["status"] == "done":
            record_ai_call(athlete_id, task, tokens)
        else:
            record_ai_call(athlete_id, task, tokens, ok=False, error_code="claude_batch")
    return response_success(result)
