"""Modell-Vergleich fuer den KI-Coach: dieselben Anfragen an Haiku, Sonnet und Opus.

Ziel: fuer jede Aufgabe der App das beste Preis/Leistungs-Verhaeltnis finden.

Die Anfragen in tools/benchmark/prompts.json sind echte Anfragen der App
(Trainingsplan, Tages-Check, Analysen, Morgenbericht, Chat, Mobility, ...)
mit Beispieldaten - erzeugt mit tools/benchmark/capture-prompts.js. Jede geht
mit denselben Einstellungen wie in der App (Antwortlaenge, Gruendlichkeit,
JSON-Schema) an jedes Modell; beim Trainingsplan zusaetzlich mit wenig und
mehr Nachdenken (die Einstellung "Nachdenken beim Trainingsplan").

Gemessen wird:
- Dauer, Tokens, Kosten je Antwort
- technische Pruefung (gueltiges JSON, Laenge, kein Markdown, erfundene Zahlen)
- Qualitaet: ein Modell (Standard Opus) bewertet die Antworten BLIND - es
  weiss nicht, welches Modell welche Antwort schrieb. Jede Runde wird zweimal
  bewertet, mit umgekehrter Reihenfolge (gleicht Reihenfolge-Vorlieben aus).

Der Schluessel kommt aus den Einstellungen des Dashboards
(~/.triathlon/claude_api.json) und geht nur an Anthropic. Aufruf im
Projektordner (dort, wo das Dashboard laeuft):

    Mac/Linux:  .venv/bin/python tools/benchmark/model_benchmark.py
                (ohne .venv: python3 tools/benchmark/model_benchmark.py)
    Windows:    py -3 tools\\benchmark\\model_benchmark.py

Optionen: --runs 3 (Durchlaeufe je Anfrage), --models haiku,sonnet,opus,
--only plan,chat_hard, --judge opus, --no-judge, --workers 4 (gleichzeitige
Anfragen), --resume <Ordner> (abgebrochenen Lauf fortsetzen, bezahlt nichts
doppelt), --yes (ohne Rueckfrage).
Ergebnis: benchmark-ergebnisse/<Zeitpunkt>/bericht.md und ergebnisse.json -
die JSON-Datei kann man zur Auswertung weitergeben (ohne Schluessel).
"""
import argparse
import json
import os
import random
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)

from backend import claude_api  # noqa: E402

MODELS = {"haiku": "claude-haiku-5-5", "sonnet": "claude-sonnet-5-5", "opus": "claude-opus-5-5"}
PROMPTS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "prompts.json")
# Grobe Antwortlaenge (Tokens inkl. Nachdenken) je Aufgabe - nur fuer die Kostenvorschau
EST_OUT = {"plan": 9000, "dailycheck": 2500, "alternative": 1500, "mobility": 3000, "chat": 1500,
           "analysis": 1500, "lessons": 800, "focus": 600, "perfSummary": 1200, "recommendation": 1500, "morning": 500}
# Gleich gut = hoechstens so viel schlechter als die beste Variante (Notenpunkte 1-10)
SAME_QUALITY = 0.5
# Laengen-Vorgaben der Prompts (Zeichen bzw. Woerter) fuer die technische Pruefung
MAX_CHARS = {"morning": 350}
MAX_WORDS = {"lessons": 150, "focus": 100}
FREE_TEXT_TASKS = {"analysis", "lessons", "focus", "perfSummary", "recommendation", "morning"}

JUDGE_SCHEMA = {
    "type": "object",
    "properties": {
        "bewertungen": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "antwort": {"type": "string"},
                    "fakten": {"type": "integer"},
                    "vorgaben": {"type": "integer"},
                    "nutzen": {"type": "integer"},
                    "verstaendlich": {"type": "integer"},
                    "gesamt": {"type": "integer"},
                    "kommentar": {"type": "string"},
                },
                "required": ["antwort", "fakten", "vorgaben", "nutzen", "verstaendlich", "gesamt", "kommentar"],
                "additionalProperties": False,
            },
        },
        "beste": {"type": "string"},
    },
    "required": ["bewertungen", "beste"],
    "additionalProperties": False,
}

JUDGE_PROMPT = """Du bist ein strenger, erfahrener Triathlon-Trainer und prüfst die Antworten eines KI-Coachs.
Unten steht die ANFRAGE, die die App an den KI-Coach geschickt hat (mit allen Daten und Vorgaben), und danach
{n} ANTWORTEN verschiedener Modelle, beschriftet mit Buchstaben. Du weißt nicht, welches Modell welche Antwort
geschrieben hat - bewerte nur den Inhalt. Lies jede Antwort vollständig und prüfe sie gegen die Daten und
Vorgaben der Anfrage. Bewerte jede Antwort für sich (absolute Maßstäbe, nicht nur im Vergleich).

Bewerte jede Antwort mit ganzen Zahlen von 1 (unbrauchbar) bis 10 (hervorragend, nichts zu verbessern):
- fakten: Stimmen alle Zahlen und Aussagen mit den Daten der Anfrage überein? Nichts erfunden? Fachlich richtig?
- vorgaben: Hält sie alle Vorgaben ein (Format, Länge, Regeln, Ruhetage, Zeitraum, Einschränkungen, Sprache)?
- nutzen: Wie hilfreich und klug ist sie für die Person (passt zur Erholung, zum Ziel, zu Verletzungen)?
- verstaendlich: Einfache, klare Sprache ohne Fachjargon, gut lesbar?
- gesamt: dein Gesamturteil. Kein Durchschnitt - ein schwerer Fehler (falsche Zahl, gebrochene Regel,
  riskanter Rat, kaputtes Format) senkt das Gesamturteil deutlich.
Richtwerte für gesamt: 9-10 = so würde ein sehr guter Trainer antworten; 7-8 = gut, kleine Schwächen;
5-6 = brauchbar, aber spürbare Mängel; 3-4 = deutliche Fehler; 1-2 = unbrauchbar.
kommentar: 1-2 Sätze auf Deutsch, die wichtigsten Stärken/Fehler konkret benennen.
beste: der Buchstabe der besten Antwort.

=== ANFRAGE ===
{prompt}

{answers}
"""

_lock = threading.Lock()


def log(msg=""):
    with _lock:
        print(msg, flush=True)


def fmt_usd(x):
    return f"{x:.3f} $" if x is not None else "?"


def est_tokens(text):
    return max(1, int(len(text) / 3.2))


def short(model):
    return claude_api.MODEL_SHORT.get(model, model).replace(" 5.5", "")


def variant_name(v):
    return short(v["model"]) + (f" ({'wenig' if v['effort'] == 'low' else 'mehr'} Nachdenken)" if v.get("effort_variant") else "")


def variants_for(task, models):
    """Welche Einstellungen je Aufgabe getestet werden."""
    out = []
    for m in models:
        if task in claude_api.PLAN_EFFORT_TASKS:
            for eff in claude_api.PLAN_EFFORTS:
                out.append({"key": f"{m}|{eff}", "model": m, "effort": eff, "effort_variant": True})
        else:
            out.append({"key": m, "model": m, "effort": None, "effort_variant": False})
    return out


def call(client, anthropic, params):
    """Wie claude_api.chat, aber mit festem Modell. -> dict mit Text, Tokens, Dauer, Fehler."""
    t0 = time.time()
    out = {}
    try:
        if params["model"] in claude_api.FALLBACK_MODELS:
            r = client.beta.messages.create(betas=[claude_api.FALLBACK_BETA], fallbacks="default", **params)
        else:
            r = client.messages.create(**params)
    except anthropic.AnthropicError as e:
        out.update(seconds=round(time.time() - t0, 1), error=f"{type(e).__name__}: {str(e)[:300]}")
        return out
    usage = {}
    claude_api._usage(r, params["model"], usage)
    text = "".join(b.text for b in r.content if getattr(b, "type", "") == "text").strip()
    cost = claude_api.cost_micro_usd(usage.get("model") or params["model"], usage.get("in", 0), usage.get("out", 0))
    out.update(seconds=round(time.time() - t0, 1), stop_reason=r.stop_reason, served_model=usage.get("model"),
               tokens_in=usage.get("in"), tokens_out=usage.get("out"),
               cost_usd=round(cost / 1e6, 6) if cost is not None else None, text=text)
    return out


# ------------------------------------------------------------ technische Pruefung

def parse_json(text):
    t = (text or "").strip()
    if t.startswith("```"):
        t = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", t)
    try:
        return json.loads(t)
    except ValueError:
        pass
    # Text drumherum: den ersten {...}-Block nehmen - wie die App (parsePlanResponse)
    a, b = t.find("{"), t.rfind("}")
    if a != -1 and b > a:
        try:
            return json.loads(t[a:b + 1])
        except ValueError:
            pass
    return None


NUM_RE = re.compile(r"\d+(?:[.,]\d+)*")


def _num(tok):
    """'1,15' und '1.15' sind gleich; '2.500' (mehrere Trenner) -> None."""
    if tok.count(",") + tok.count(".") > 1:
        return None
    return float(tok.replace(",", "."))


def foreign_numbers(text, prompt):
    """Zahlen der Antwort, die so nicht in der Anfrage stehen (wie keepPromptNumbers in der App)."""
    allowed = set()
    for tok in NUM_RE.findall(prompt):
        allowed.add(_num(tok))
        allowed.update(float(part) for part in re.split(r"[.,]", tok) if part)
    found = []
    for tok in NUM_RE.findall(text or ""):
        v = _num(tok)
        # kleine Zahlen (Aufzaehlungen, "2 Saetze") und Teile bekannter Zahlen zaehlen nicht
        if v is None or v in allowed or v <= 10:
            continue
        found.append(tok)
    return found


def plan_entries(data):
    """Einheiten eines Plans - die App erwartet {"workouts": [...]}."""
    if isinstance(data, dict) and isinstance(data.get("workouts"), list):
        return data["workouts"]
    return data if isinstance(data, list) else None


def check(p, r, plan_meta):
    """-> (status, hinweise). status "ok" oder kurzer Fehlertext; hinweise = weiche Auffaelligkeiten."""
    text = r.get("text")
    if r.get("error"):
        return "Fehler: " + r["error"][:80], []
    if r.get("stop_reason") == "max_tokens":
        return "abgeschnitten (zu lang)", []
    if r.get("stop_reason") == "refusal":
        return "abgelehnt", []
    if not text:
        return "leere Antwort", []
    notes = []
    task = p["task"]
    if p.get("json") or p.get("schema"):
        data = parse_json(text)
        if data is None:
            return "kein gültiges JSON", []
        if p["id"] == "plan":
            entries = plan_entries(data)
            if entries is None:
                return "Plan ohne \"workouts\"-Liste", []
            entries = [e for e in entries if isinstance(e, dict)]
            if not entries:
                return "Plan ohne Einheiten", []
            window = set((plan_meta or {}).get("windowDates") or [])
            outside = sorted({e.get("date") for e in entries if e.get("date") and window and e.get("date") not in window})
            if outside:
                notes.append(f"Tage außerhalb des Zeitraums: {', '.join(outside[:3])}")
    elif task in FREE_TEXT_TASKS and re.search(r"(^|\n)\s*(#{1,6}\s|\*\*|[-*•]\s|\d+\.\s)", text):
        notes.append("Markdown/Aufzählung trotz Verbot")
    if task in MAX_CHARS and len(text) > MAX_CHARS[task] * 1.15:
        notes.append(f"zu lang ({len(text)} statt max. {MAX_CHARS[task]} Zeichen)")
    if p["id"] in MAX_WORDS and len(text.split()) > MAX_WORDS[p["id"]] * 1.3:
        notes.append(f"zu lang ({len(text.split())} statt ca. {MAX_WORDS[p['id']]} Wörter)")
    if task in FREE_TEXT_TASKS:
        nums = foreign_numbers(text, p["prompt"])
        if nums:
            notes.append(f"Zahlen nicht aus den Daten: {', '.join(nums[:5])}")
    return "ok", notes


# ------------------------------------------------------------ Blind-Bewertung

LETTERS = "ABCDEFGHIJKLMNOP"


def judge_once(client, anthropic, judge_model, p, answers):
    """answers: Liste von (variant_key, text) in der Reihenfolge der Buchstaben.
    -> ({variant_key: bewertung}, kosten, fehler)"""
    blocks = "\n\n".join(f"=== ANTWORT {LETTERS[i]} ===\n{t}" for i, (_, t) in enumerate(answers))
    params = {"model": judge_model, "max_tokens": 16000,
              "output_config": {"effort": "medium", "format": {"type": "json_schema", "schema": JUDGE_SCHEMA}},
              "messages": [{"role": "user", "content": JUDGE_PROMPT.format(n=len(answers), prompt=p["prompt"], answers=blocks)}]}
    res = call(client, anthropic, params)
    verdict = parse_json(res.get("text")) if res.get("text") else None
    if not isinstance(verdict, dict):
        return {}, res.get("cost_usd"), res.get("error") or res.get("stop_reason") or "keine Bewertung"
    best = str(verdict.get("beste", "")).strip().upper().replace("ANTWORT", "").strip()[:1]
    out = {}
    for b in verdict.get("bewertungen", []):
        letter = str(b.get("antwort", "")).strip().upper().replace("ANTWORT", "").strip()[:1]
        idx = LETTERS.find(letter) if letter else -1
        if 0 <= idx < len(answers):
            vals = {k: b.get(k) for k in ("fakten", "vorgaben", "nutzen", "verstaendlich", "gesamt")}
            if all(isinstance(v, int) for v in vals.values()):
                out[answers[idx][0]] = {**vals, "kommentar": b.get("kommentar", ""), "beste": letter == best}
    return out, res.get("cost_usd"), None if out else "Bewertung unvollständig"


# ------------------------------------------------------------ Auswertung

def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


SUBS = ("fakten", "vorgaben", "nutzen", "verstaendlich")


def summarize(rows, judgements, prompts, variants_by_prompt):
    """Je Anfrage und Variante: Note, Kosten, Dauer, Fehlerquote."""
    stats = {}
    for p in prompts:
        for v in variants_by_prompt[p["id"]]:
            mine = [r for r in rows if r["prompt"] == p["id"] and r["variant"] == v["key"]]
            if not mine:
                continue
            grades, subs, best = [], {k: [] for k in SUBS}, 0
            for r in mine:
                if r["status"] != "ok":
                    grades.append(1.0)  # unbrauchbar: zaehlt als schlechteste Note
                    continue
                js = [j[v["key"]] for j in judgements.get(f"{p['id']}#{r['run']}", []) if v["key"] in j]
                if js:
                    grades.append(mean([j["gesamt"] for j in js]))
                    for k in SUBS:
                        subs[k].append(mean([j[k] for j in js]))
                    best += sum(1 for j in js if j.get("beste"))
            stats[(p["id"], v["key"])] = {
                "note": mean(grades), "sub": {k: mean(x) for k, x in subs.items()}, "beste": best,
                "kosten": mean([r.get("cost_usd") for r in mine]), "dauer": mean([r.get("seconds") for r in mine]),
                "fehler": sum(1 for r in mine if r["status"] != "ok"), "n": len(mine),
                "hinweise": sorted({n for r in mine for n in r.get("hinweise", [])}),
            }
    return stats


def pick(cands):
    """cands: [(name, note, kosten, fehlerquote)] -> (beste, empfehlung). Empfehlung =
    die guenstigste Variante, die fast so gut ist wie die beste und nicht oefter scheitert."""
    cands = [c for c in cands if c[1] is not None and c[2] is not None]
    if not cands:
        return None, None
    top = max(cands, key=lambda c: (c[1], -c[2]))
    good = [c for c in cands if c[1] >= top[1] - SAME_QUALITY and c[3] <= top[3]]
    return top, min(good, key=lambda c: c[2])


def usd100(x):
    """Kosten fuer 100 Anfragen, kleine Betraege genauer."""
    x = (x or 0) * 100
    return f"{x:.3f} $" if x < 0.1 else f"{x:.2f} $"


def report(meta, prompts, variants_by_prompt, stats):
    vname = {v["key"]: variant_name(v) for vs in variants_by_prompt.values() for v in vs}
    f1 = lambda x: f"{x:.1f}" if x is not None else "–"
    L = [f"# Modell-Vergleich KI-Coach ({meta['started'][:16].replace('T', ' ')})", "",
         f"Modelle: {', '.join(short(m) for m in meta['models'])} · {meta['runs']} Durchläufe je Anfrage · "
         f"{len(prompts)} Anfragen · Bewertung: {short(meta['judge']) + ' (blind, 2× je Runde)' if meta['judge'] else 'keine'}",
         f"Gesamtkosten: {fmt_usd(meta.get('total_cost'))} (davon Bewertung {fmt_usd(meta.get('judge_cost'))})", "",
         "**So liest du das:** *Note* = Qualität 1-10 (Durchschnitt der Bewertungen; eine kaputte Antwort zählt als 1). "
         "*Kosten/100* = was 100 solche Anfragen kosten. *Empfehlung* = das günstigste Modell, das höchstens "
         f"{SAME_QUALITY} Punkte schlechter ist als das beste und nicht öfter scheitert.", ""]

    # Empfehlung je Bereich der Einstellungen
    L += ["## Empfehlung je Bereich (Einstellungen → KI-Coach)", "",
          "| Bereich | Empfehlung | Note | Kosten/100 | bestes Modell | Note | Kosten/100 |", "|---|---|---|---|---|---|---|"]
    for _gid, label, _, tasks in claude_api.TASK_GROUPS:
        ps = [p for p in prompts if p["task"] in tasks]
        if not ps:
            continue
        keys = sorted({v["key"] for p in ps for v in variants_by_prompt[p["id"]]})
        cands = []
        for k in keys:
            # Aufgaben ohne Nachdenk-Varianten zaehlen mit der normalen Einstellung desselben Modells
            st = [s for s in (stats.get((p["id"], k)) or stats.get((p["id"], k.split("|")[0])) for p in ps) if s]
            if len(st) == len(ps):
                cands.append((vname[k], mean([s["note"] for s in st]), mean([s["kosten"] for s in st]),
                              sum(s["fehler"] for s in st) / sum(s["n"] for s in st)))
        top, rec = pick(cands)
        if top:
            L.append(f"| {label} | **{rec[0]}** | {rec[1]:.1f} | {usd100(rec[2])} | {top[0]} | {top[1]:.1f} | {usd100(top[2])} |")
    L.append("")

    # Je Anfrage
    L += ["## Ergebnisse je Aufgabe", ""]
    for p in prompts:
        rows = [(v, stats.get((p["id"], v["key"]))) for v in variants_by_prompt[p["id"]]]
        rows = [(v, s) for v, s in rows if s]
        if not rows:
            continue
        top, rec = pick([(vname[v["key"]], s["note"], s["kosten"], s["fehler"] / s["n"]) for v, s in rows])
        L += [f"### {p['label']}", ""]
        if rec:
            L += [f"Empfehlung: **{rec[0]}**" + ("" if rec[0] == top[0] else f" (bestes: {top[0]})"), ""]
        L += ["| Modell | Note | Fakten | Vorgaben | Nutzen | Verständlich | beste | Kosten/100 | Ø Dauer | Fehler | Auffälligkeiten |",
              "|---|---|---|---|---|---|---|---|---|---|---|"]
        for v, s in rows:
            L.append(f"| {vname[v['key']]} | **{f1(s['note'])}** | {f1(s['sub']['fakten'])} | {f1(s['sub']['vorgaben'])} | "
                     f"{f1(s['sub']['nutzen'])} | {f1(s['sub']['verstaendlich'])} | {s['beste']}× | "
                     f"{usd100(s['kosten'])} | {f1(s['dauer'])} s | {s['fehler']}/{s['n']} | "
                     f"{'; '.join(s['hinweise'])[:160].replace('|', '/')} |")
        L.append("")
    L += ["## Hinweise", "",
          "- Die Bewertung ist blind (Buchstaben statt Modellnamen, Reihenfolge zufällig und im 2. Durchgang umgekehrt). "
          "Ein Modell als Bewerter kann trotzdem den Stil eines verwandten Modells leicht bevorzugen.",
          "- Die Kommentare der Bewertung stehen in ergebnisse.json (Feld judgements).",
          "- Preise: Stand der App (backend/claude_api.py)."]
    return "\n".join(L) + "\n"


# ------------------------------------------------------------ Ablauf

def main(argv=None, client_factory=None, ask=input):
    ap = argparse.ArgumentParser(description="Modell-Vergleich für den KI-Coach")
    ap.add_argument("--runs", type=int, default=3, help="Durchläufe je Anfrage und Modell (Standard 3)")
    ap.add_argument("--models", default="haiku,sonnet,opus", help="z. B. haiku,sonnet")
    ap.add_argument("--only", default="", help="nur diese Anfragen, z. B. plan,chat_hard")
    ap.add_argument("--judge", default="opus", help="Bewerter-Modell (haiku/sonnet/opus)")
    ap.add_argument("--no-judge", action="store_true", help="ohne Blind-Bewertung")
    ap.add_argument("--workers", type=int, default=4, help="gleichzeitige Anfragen (Standard 4)")
    ap.add_argument("--resume", default="", help="Ordner eines abgebrochenen Laufs fortsetzen")
    ap.add_argument("--out", default=os.path.join(ROOT, "benchmark-ergebnisse"), help=argparse.SUPPRESS)
    ap.add_argument("--yes", action="store_true", help="ohne Rückfrage starten")
    ap.add_argument("--prompts", default=PROMPTS_FILE)
    ap.add_argument("--seed", type=int, default=None, help="Zufall der Reihenfolge festlegen")
    args = ap.parse_args(argv)
    rnd = random.Random(args.seed)

    if client_factory:
        anthropic, client = client_factory()
        data = {}
    else:
        data = claude_api._read()
        if not data.get("key"):
            log("Im Dashboard ist noch kein Claude-Schlüssel hinterlegt (Einstellungen → KI-Coach).")
            return 1
        try:
            anthropic, client = claude_api._client(data["key"])
        except claude_api.ClaudeError as e:
            log(str(e))
            return 1
        client = client.with_options(max_retries=6)  # bei "überlastet"/Ratenlimit geduldig wiederholen

    models = [MODELS.get(m.strip(), m.strip()) for m in args.models.split(",") if m.strip()]
    judge_model = None if args.no_judge else MODELS.get(args.judge, args.judge)
    with open(args.prompts, encoding="utf-8") as f:
        bundle = json.load(f)
    only = {x.strip() for x in args.only.split(",") if x.strip()}
    prompts = [p for p in bundle["prompts"] if not only or p["id"] in only]
    variants_by_prompt = {p["id"]: variants_for(p["task"], models) for p in prompts}

    # Fortsetzen?
    if args.resume:
        outdir = args.resume if os.path.isabs(args.resume) else os.path.join(ROOT, args.resume)
        with open(os.path.join(outdir, "ergebnisse.json"), encoding="utf-8") as f:
            old = json.load(f)
        rows = [r for r in old.get("rows", []) if r.get("final")]
        judgements = old.get("judgements", {})
        judge_cost = old.get("meta", {}).get("judge_cost", 0.0)
        started = old.get("meta", {}).get("started") or datetime.now().isoformat(timespec="seconds")
    else:
        started = datetime.now().isoformat(timespec="seconds")
        outdir = os.path.join(args.out, started.replace(":", "-"))
        rows, judgements, judge_cost = [], {}, 0.0
    done = {(r["prompt"], r["variant"], r["run"]) for r in rows}
    jobs = [(p, v, run) for run in range(1, args.runs + 1) for p in prompts for v in variants_by_prompt[p["id"]]
            if (p["id"], v["key"], run) not in done]

    # Kostenvorschau
    est = sum((claude_api.cost_micro_usd(v["model"], est_tokens(p["prompt"]), EST_OUT.get(p["task"], 1500)) or 0) / 1e6
              for p, v, _ in jobs)
    if judge_model:
        for p in prompts:
            n = len(variants_by_prompt[p["id"]])
            todo = sum(2 - min(2, len(judgements.get(f"{p['id']}#{run}", []))) for run in range(1, args.runs + 1))
            tin = est_tokens(p["prompt"]) + n * EST_OUT.get(p["task"], 1500) // 2
            est += todo * (claude_api.cost_micro_usd(judge_model, tin, 3000) or 0) / 1e6
    log(f"{len(prompts)} Anfragen × {len(models)} Modelle (Trainingsplan zusätzlich mit wenig/mehr Nachdenken) × "
        f"{args.runs} Durchläufe = {len(jobs)} Antworten"
        f"{' + Blind-Bewertung mit ' + short(judge_model) if judge_model else ''}.")
    log(f"Geschätzte Kosten: etwa {est:.0f}-{est * 1.6:.0f} $ · Dauer grob {max(5, len(jobs) * 40 // max(1, args.workers) // 60)} min.")
    if not args.yes and ask("Starten? (j/n) ").strip().lower() not in ("j", "ja", "y", "yes"):
        log("Abgebrochen.")
        return 0
    os.makedirs(outdir, exist_ok=True)
    log(f"Zwischenstände: {outdir}")
    state = {"judge_cost": judge_cost}

    def save():
        with _lock:
            cost = state["judge_cost"] + sum(r.get("cost_usd") or 0 for r in rows)
            meta = {"started": started, "models": models, "runs": args.runs, "judge": judge_model,
                    "prompt_ids": [p["id"] for p in prompts], "prompts_created": bundle.get("created"),
                    "plan_meta": bundle.get("planMeta"), "judge_cost": round(state["judge_cost"], 4), "total_cost": round(cost, 4)}
            tmp = os.path.join(outdir, "ergebnisse.json.tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"meta": meta, "rows": rows, "judgements": judgements}, f, ensure_ascii=False, indent=1)
            os.replace(tmp, os.path.join(outdir, "ergebnisse.json"))
            return meta

    # 1) Antworten erzeugen
    def work(job):
        p, v, run = job
        params = claude_api._params(data, p["prompt"], p["task"], p.get("schema"))
        params["model"] = v["model"]
        if v["effort"]:
            params["output_config"]["effort"] = v["effort"]
        r = call(client, anthropic, params)
        r.update(prompt=p["id"], task=p["task"], variant=v["key"], model=v["model"], effort=params["output_config"]["effort"], run=run)
        r["status"], r["hinweise"] = check(p, r, bundle.get("planMeta"))
        # Endgueltig ist jede echte Antwort (auch eine kaputte) - Verbindungs-/Serverfehler
        # werden beim Fortsetzen noch einmal versucht.
        r["final"] = not r.get("error")
        return p, v, r

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        for n, fut in enumerate(as_completed([ex.submit(work, j) for j in jobs]), 1):
            p, v, r = fut.result()
            with _lock:
                rows.append(r)
            log(f"[{n}/{len(jobs)}] {p['id']:14} {variant_name(v):28} #{r['run']}  {r.get('seconds', 0):6.1f} s  "
                f"{fmt_usd(r.get('cost_usd')):>9}  {r['status']}{'  · ' + '; '.join(r['hinweise']) if r['hinweise'] else ''}")
            save()

    # 2) Blind bewerten: je Anfrage und Durchlauf zweimal (Reihenfolge zufaellig, dann umgekehrt)
    if judge_model:
        jjobs = []
        for p in prompts:
            for run in range(1, args.runs + 1):
                key = f"{p['id']}#{run}"
                answers = [(r["variant"], r["text"]) for r in rows if r["prompt"] == p["id"] and r["run"] == run and r["status"] == "ok"]
                if len(answers) < 2:
                    continue
                rnd.shuffle(answers)
                for pas in range(len(judgements.get(key, [])), 2):
                    jjobs.append((p, key, answers if pas == 0 else answers[::-1]))
        log(f"\nBlind-Bewertung mit {short(judge_model)}: {len(jjobs)} Bewertungen …")

        def jwork(job):
            p, key, answers = job
            return p, key, judge_once(client, anthropic, judge_model, p, answers)

        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
            for i, fut in enumerate(as_completed([ex.submit(jwork, j) for j in jjobs]), 1):
                p, key, (verdict, cost, err) = fut.result()
                names = {v["key"]: variant_name(v) for v in variants_by_prompt[p["id"]]}
                with _lock:
                    state["judge_cost"] += cost or 0
                    if verdict:
                        judgements.setdefault(key, []).append(verdict)
                log(f"[{i}/{len(jjobs)}] Bewertung {key:18} " +
                    (f"Fehler: {err}" if err else " · ".join(f"{names[k]} {b['gesamt']}" for k, b in verdict.items())))
                save()

    meta = save()
    stats = summarize(rows, judgements, prompts, variants_by_prompt)
    text = report(meta, prompts, variants_by_prompt, stats)
    with open(os.path.join(outdir, "bericht.md"), "w", encoding="utf-8") as f:
        f.write(text)
    log("\n" + text.split("## Ergebnisse je Aufgabe")[0])
    log(f"Fertig. Gesamtkosten: {fmt_usd(meta['total_cost'])}")
    log(f"Bericht:     {os.path.join(outdir, 'bericht.md')}")
    log(f"Ergebnisse:  {os.path.join(outdir, 'ergebnisse.json')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
