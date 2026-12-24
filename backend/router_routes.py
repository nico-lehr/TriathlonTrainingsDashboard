"""Authenticated endpoints. The API key is write-only, even for admins."""
from flask import request

from . import get_current_athlete_id, openrouter as router, router_jobs as jobs
from .ai_routes import _is_admin, _status
from .routes import api_bp, response_error, response_success


@api_bp.route("/ai/openrouter", methods=["PUT", "DELETE", "GET"])
def router_config():
    if not _is_admin():
        return response_error("Nur für den Betreiber.", "forbidden", 403)
    try:
        if request.method == "GET":
            cfg = router.config()
            data = {"models": router.catalog(request.args.get("refresh") == "1"), **jobs.stats()}
            data["defaults"] = router.automatic_models(cfg, data["models"])
            if cfg.get("key") and request.args.get("refresh") == "1":
                info = router.request_api("key", cfg["key"]).get("data") or {}
                data["remaining"] = info.get("limit_remaining")
                try:
                    balance = router.request_api("credits", cfg["key"])["data"]
                    data["balance"] = balance["total_credits"] - balance["total_usage"]
                except (router.Problem, KeyError, TypeError):
                    pass  # Some inference keys cannot read account-wide credit information.
            return response_success(data)
        if request.method == "DELETE":
            router._path("openrouter.json").unlink(missing_ok=True)
        else:
            data = request.get_json(silent=True)
            if not isinstance(data, dict):
                raise router.Problem("Einstellungen fehlen.")
            router.save(data)
        return response_success(_status(True))
    except router.Problem as exc:
        return response_error(str(exc), "router_config", exc.status)


@api_bp.route("/ai/openrouter/visit", methods=["POST"])
@api_bp.route("/ai/openrouter/chat", methods=["POST"])
@api_bp.route("/ai/openrouter/job/<jid>", methods=["GET"])
def router_call(jid=None):
    owner, admin = get_current_athlete_id(), _is_admin()
    cfg = router.config()
    if not router.allowed(cfg, admin):
        return response_error("OpenRouter ist nicht freigegeben.", "forbidden", 403)
    try:
        if jid:
            return response_success(jobs.get(owner, jid))
        if request.path.endswith("/visit"):
            jobs.visit(owner)
            return response_success({"active": True})
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise router.Problem("Die Anfrage fehlt.")
        return response_success(jobs.start(owner, cfg, data, admin))
    except router.Problem as exc:
        return response_error(str(exc), "router_error", exc.status)
