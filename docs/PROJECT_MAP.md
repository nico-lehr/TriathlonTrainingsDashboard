# PROJECT_MAP

Beschreibt, wo welche Funktionalität lebt. Bei größeren Architekturänderungen
mit aktualisieren (siehe AI_RULES.md, Abschnitt 26).

## Einstieg

Der Server (`start.bat` / `start.sh` → `backend/launcher.py` → `backend/app.py`, waitress) liefert
unter http://localhost:5000 bzw. http://\<PC-Name\>:5000 (Tailscale) sowohl
die Webseite als auch die API aus – gleiche Adresse, daher kein CORS.
Betrieb: `docs/DEPLOYMENT.md`.

- `login.html` + `js/login.js` — Anmeldung (Benutzer legt nur
  `backend/create_user.py` an). Ohne Login springt `index.html` hierher.
- `index.html` — das Dashboard. Enthält nur Struktur (Header, Tabs,
  Karten-Container, Modals, Formulare) — keine Business-Logik, kein
  Inline-CSS. Lädt `css/*.css` und `js/**/*.js` über normale Tags.
- `manifest.json` + `icons/` — „Zum Home-Bildschirm“ auf iPhone/Android
  (Name, Symbol, Farben); die passenden `<meta>`-Tags stehen in `index.html`
  und `login.html`.

Eine Ausnahme: ein kleines Inline-`<script>` im `<head>` (in `index.html`
und `login.html`) setzt das gespeicherte Theme, BEVOR irgendetwas gerendert
wird (verhindert kurzes Aufblitzen im falschen Theme). Das ist die einzige
absichtlich verbleibende Inline-Logik.

Doppelklick auf `index.html` funktioniert nicht mehr (die Daten kommen vom
Server). Die Einzeldatei-Demo von `build-demo.py` läuft weiterhin ohne
Server (sie ersetzt `apiCall()` durch eingebettete Demodaten).

## Reihenfolge der `<script>`-Tags (wichtig!)

Jede Datei darf beim Laden nur auf Dinge zugreifen, die bereits geladen
sind. Innerhalb von Funktionsrümpfen ist das unkritisch (die werden erst
später beim tatsächlichen Aufruf ausgeführt, wenn ohnehin schon alles
geladen ist) — kritisch ist nur Code, der direkt beim Laden ausgeführt wird
(z. B. `let RAW = EMBEDDED_DATA;` oder die `initXyz()`-Aufrufe ganz am
Ende). Deshalb diese Ladereihenfolge in `index.html`:

```
js/theme-init.js           (im <head>: Hell/Dunkel vor dem ersten Bild setzen –
                             eigene Datei, weil die Content-Security-Policy
                             keine eingebetteten <script>-Blöcke erlaubt)
js/data/api-client.js      (apiCall(), Login-Token, Ablage pro Person)
js/utils/*.js
js/data/*.js
js/analytics/*.js
js/ai/*.js
js/components/*.js
js/app.js                  (muss zuletzt laden: prüft den Login, lädt alle
                             Daten vom Server, ruft dann alle initXyz()
                             + renderAll() auf)
```

## CSS (`css/`)

| Datei | Inhalt |
|---|---|
| `variables.css` | Design-Tokens (`:root`, Light/Dark-Theme-Overrides). |
| `main.css` | Basis-Layout: Reset, `body`, Seiten-Hintergrund/Parallax, Header/Logo, Top-Navigation, globale `@keyframes`. |
| `components.css` | Alles Übrige: Buttons, Chips, Formulare, Karten, Tabellen, Modals, Charts, Kalender, Coach/Onboarding, Erholungs-Check usw. |
| `responsive.css` | Media Queries: `prefers-reduced-motion`, breite Bildschirme (`min-width: 2000px`), Tablet/Handy (`max-width: 980px`/`600px`/`480px`), Touch (`pointer: coarse`, `hover: none`). |

Breite: Inhalt höchstens ca. 1680 px (ab 2000 px Bildschirm 1920 px), Karten
im Raster `repeat(auto-fit, minmax(420px, 1fr))`, unter 900 px einspaltig.
Farben/Abstände nur über Variablen aus `variables.css` (u. a. `--accent-fill`,
`--c-*-text`, `--safe-*` für die iPhone-Ränder, `--touch-min` für
Tippflächen).

`main.css` vs. `components.css` ist eine pragmatische, keine perfekte
Trennung — bei Bedarf können einzelne Regeln aus `components.css` bei
Gelegenheit weiter in eigene Dateien (z. B. `coach.css`) aufgeteilt werden.

## JavaScript (`js/`)

### `js/utils/` — reine Hilfsfunktionen, keine App-Logik
- `dates.js` — Datum/Zeit-Formatierung, Wochenstart, Pace↔Sekunden, `goalTimeToSeconds()` (der eine Parser für Zielzeiten `H:MM(:SS)`).
- `user-active.js` — „Ist gerade jemand da?“ (`userIsActive`, `onUserBack`): Wochenplan, Plan-Check und Morgenbericht-Text fragen die KI nur bei sichtbarer App und Benutzung in den letzten 2 Stunden (`USER_IDLE_MS`); beim Zurückkommen wird nachgeholt.
- `formatting.js` — Text-/Zahlen-Formatierung (`fmtH`, `fmtNum`, `escapeHtml`, …).
- `calculations.js` — reine, DOM-freie Berechnungen (`niceMax`, Bestleistungen).

### `js/data/` — Datenhaltung (Laden/Speichern/Ableiten), keine UI

Alle persönlichen Daten liegen auf dem Server, je Person getrennt. Die
Module lesen synchron per `storeGet()` aus einem beim Start geladenen Stand
und speichern per `storeSet()` (beides `api-client.js`); localStorage hält
nur noch Login-Token, Theme und Geräte-Einstellungen (Ollama-Modell,
Claude-API-Key, Kartenreihenfolge).

- `api-client.js` — `apiCall()` (relative Adresse `api/v1/…`, Bearer-Token, bei 401 → `login.html`, bei 429 `rate_limited` warten laut Retry-After und bis zu 3× erneut), `requireLogin()`, `logout()` (meldet das Gerät für Mitteilungen ab und leert den Browser bis aufs Theme; `logout({everywhere: true})` beendet vorher alle Anmeldungen), `showApiError()` (Hinweisbanner), Ablage pro Person `loadUserStore()`/`storeGet()`/`storeSet()` (GET/PUT `/api/v1/store`; mehrere schnelle Änderungen werden zu einer Anfrage zusammengefasst), dazu die älteren `TriathlonApiClient`-Komfortmethoden.
- `fit-parser.js` — Binärparser für Garmin `.fit`-Dateien (kein Netzwerk, keine Abhängigkeiten). Liest auch Bahnen-Nachrichten (Schwimmen, SWOLF) und generische Developer-Felder mit ein — Fundament für künftige Garmin-Connect-/Strava-Daten, siehe `docs/DATA_MODEL.md`.
- `garmin-wellness.js` — Zugriffsschicht auf die Garmin-Gesundheitsdaten (`loadWellness()` → `GET /api/v1/wellness/daily`, je Benutzer vom Garmin-Sync in die Datenbank geschrieben): `latestWellness()`, `wellnessSeries()`, `wellnessBaseline()`, `wellnessDeviation()` (Abweichung vom eigenen 30-Tage-Mittel — nur so ist ein HRV-Wert interpretierbar) und `syncGarminWeightIntoLog()`. Startet mit leerem Bestand, wenn nie synchronisiert wurde.
- `workouts.js` — Rohdaten (`ALL`/`DATA`), Laden vom Server (`loadPersistedWorkouts()` → `GET /api/v1/workouts/full`), Speichern neu eingelesener Workouts (`saveImportedWorkouts()` → `POST /api/v1/workouts`, Doppelte ignoriert der Server), Zeitraum-/Sportart-Filter. Enthält außerdem die zentralen Gruppierungs-Primitive, an denen JEDE Referenzgruppe hängt: `sportGroup()`, `rideEnvironment()` (Indoor/Outdoor beim Rad, als `_rideEnv` materialisiert), `comparisonGroupLabel()`, `isIndoorRide()`, `rideEnvBadgeHtml()` und vor allem `sameComparisonGroup()` — wer mit wem verglichen werden darf, wird nur dort entschieden (siehe `docs/DATA_MODEL.md`, Abschnitt "Indoor/Outdoor-Erkennung beim Rad").
- `goals.js` — Ziel-Events (Laden/Speichern/Anlegen/Löschen).
- `athlete.js` — Athletenprofil (Laden/Speichern), Trainingstage-Konstanten.
- `health.js` — Erholungs-Check-Zustand inkl. täglichem Reset + Logbuch-Archivierung.
- `swim-drills.js` — Technikübungen fürs Kraulschwimmen (18 Stück: Schwerpunkt, Niveau, Hilfsmittel, Hinweis für die Uhr, „So geht's“), Hilfsmittel der Person (`swimGear`, `athleteProfile.swimEquipment`).
- `strength-exercises.js` — Kraft-Sammlung (15 Übungen) mit Sätzen, Wiederholungen, Pausen, Startgewicht und Strichfigur (Hilfsmittel-Namen in `mobility-exercises.js`).
- `planned-workouts.js` — geplante/KI-vorgeschlagene Trainingseinheiten (Laden/Speichern/Anlegen/Verschieben), getrennt von den echten Workouts (`ALL`/`DATA`); setzt die Phase je Einheit (`getPhase`), prüft Verschiebungen gegen die Planregeln (`planRuleViolations`, `applyPlanSuggestion`), nimmt KI-Pläne nur geprüft an (`checkedPlanFromAi`) und hält die Schritte einer Einheit (`validateWorkoutSteps`, `defaultWorkoutSteps`); gewünschte Meter pro Schwimmeinheit (`swimMeterRange`, `fitSwimToRange` beim Anlegen), siehe `docs/DATA_MODEL.md`.
- `plan-wishes.js` — Terminwünsche für den Trainingsplan („Do 60 min Schwimmen“), werden bei der nächsten KI-Planung fest eingeplant.
- `garmin-push.js` — Trainings auf die Uhr im Browser: rechnet Schritte/Übungen der nächsten 7 Tage aus, stößt den Abgleich an (beim Öffnen und nach jeder Plan-Änderung), Stand je Einheit (`garminWatchStatus`).
- `fit-workout-writer.js` — schreibt eine geplante Einheit als importierbare `.fit`-Workout-Datei für Garmin Connect (Gegenrichtung zu `fit-parser.js`) und schickt sie auf Wunsch direkt an Garmin (`sendPlannedWorkoutToGarmin` → `backend/garmin_workouts.py`), siehe `docs/DATA_MODEL.md`.
- `weather.js` — Wetter für den Kalender: holt über den eigenen Server die 7-Tage-Vorhersage für den Heimatort (`athleteProfile.homeLocation`), Ortssuche, WMO-Code → Symbol.
- `equipment.js` — Material (Schuhe, Rad, Verschleißteile) über `/api/v1/equipment`, Kilometer und Fälligkeit; übernimmt einmalig die alte Liste aus der Ablage.
- `weight-log.js` — Gewichtsverlauf (Laden/Speichern/Eintragen), hält `athleteProfile.weightKg` synchron, siehe `docs/DATA_MODEL.md`.
- `achievements.js` — Laden/Speichern der bereits freigeschalteten Erfolge (`achievementsState`) + Erfolgs-Schnappschuss (z. B. letzte bekannte Bestzeit je Distanz). Die eigentliche Erkennung/Freischaltung passiert in `js/analytics/achievements.js`, siehe `docs/DATA_MODEL.md`.
- `lessons-learned.js` — Lessons Learned und Erkenntnis-Buch (`triathlon_dashboard_lessons_v1`): Fakten je Einheit ohne KI (`buildLessonFacts`, `refreshLessonFacts`), Erkenntnisse mit Belegen, Vertrauen und Status (`learningState`: Vermutung/gesichert/wackelt/verworfen/veraltet), Einarbeiten der KI-Urteile aus Auswertung und Chat (`recordLessonsFromAnalysis`, `applyChatLearnings`), Kontext für Coach und Plan (`lessonsContextLines`, `lessonsOpenQuestions`), automatische Auswertung neuer Trainings (`runLessonsAuto`), Export (`lessonsMarkdown`). Anzeige: `js/components/lessons.js`.
- `group.js` — Feed mit den anderen Nutzern (`groupState`, `loadGroup`): teilt neue Abzeichen (nur ab dem Beitritt, höchstens 7 Tage alt, je Art nur die höchste Stufe; schon geteilte IDs in `triathlon_dashboard_group_shared_v1`), Emoji-Reaktionen, Challenges anlegen/mitmachen. Nie Trainingsdetails. Server: `backend/group.py`.

### `js/analytics/` — reine Berechnungen, kein UI
- `perf-tests.js` — Leistungstests alle 8 Wochen (FTP, 5 km, CSS): welche fällig sind und an welchem Tag, Sicherheitsnetz für den KI-Plan, Auswertung erledigter Tests mit Vorschlag für neue Schwellen.
- `mobility-plan.js` — stellt eine Mobility-Einheit aus der Sammlung zusammen (Regeln) bzw. baut den Claude-Auftrag samt JSON-Schema und prüft die Antwort; Umwandlung in/aus geplanten Einheiten.
- `swim-technique.js` — Schwimmtechnik aus den Bahn-Daten der Uhr (Züge pro 25 m, Zugfrequenz, Brust-Anteil, Nachlassen bei Müdigkeit, Freiwasser-Wettkampf) → Schwerpunkte mit Begründung (`swimTechniqueAnalysis`), Auswahl der Übungen je Einheit (`pickSwimDrills`) und Kurztext für den KI-Coach. Die Schritte für die Uhr baut `swimSteps()` in `planned-workouts.js`.
- `strength-plan.js` — stellt eine Kraft-Einheit aus der Kraft-Sammlung zusammen (je Bewegungsmuster eine Übung), merkt Gewichte und Verlauf (`triathlon_dashboard_strength_v1`), macht geplante Kraft-Einheiten abspielbar.
- `training-load.js` — CTL/ATL/TSB (PMC), ACWR-Zeitreihen, Trainingsmonotonie/-Strain nach Foster (1998, `computeMonotonyStrainSeries`) und der Monatsvergleich (`computeMonthComparison`, aktueller vs. vorheriger Kalendermonat).
- `performance.js` — kompakte Bestzeiten-Zusammenfassung für den KI-Kontext, sowie die getrennte VO2max-Schätzung + Trend für Laufen und Rad (`computeVo2MaxEstimate`, primär per Pace/Watt-Puls-Regression) für die zwei Kennzahlen-Kacheln ganz oben im Überblick.
- `workout-comparison.js` — findet vergleichbare frühere Einheiten (gleiche Sportart, Distanz/Dauer ±20%) für die KI-Auswertung je Einheit.
- `race-readiness.js` — Race Readiness Score (0-100, rein rechnerisch, kein LLM) für Ziele mit Event-Datum: kombiniert Form/TSB, ACWR, Trainingskonstanz und Taper-Phase, siehe `docs/DATA_MODEL.md`.
- `hr-distribution.js` — Puls-Zeitanteil je Sportart aus den Sekunden-Pulswerten (`workout.stream.hr`), geglättetes Histogramm für das Ridgeline-Chart "Herzfrequenzverteilung nach Aktivität". Stellt `hrDensityFromValues()` bereit, die auch `workout-profile.js` nutzt.
- `metric-overlay.js` — Aufbereitung für „Messwerte vergleichen“: welche Messwerte einer Einheit einen echten Verlauf haben (`overlaySeries`), eigene Skala je Messwert ohne Ausreißer (`metricScale`), Durchschnitt im Ausschnitt.
- `workout-profile.js` — Trainingsbelastung (TRIMP/Stress-Score), Herzfrequenzprofil und Belastungsprofil (Radar) einer einzelnen Einheit für die Detailansicht, siehe `docs/DATA_MODEL.md`.
- `work-segments.js` — Belastungsabschnitte einer Einheit (`workSegments`) und die Einheit mit Ø-Werten nur daraus (`workView`): Intervalle/Schwellenblock ohne Ein-/Auslaufen und Erholung, Schwimmen ohne Pausen am Beckenrand. Siehe `docs/DATA_MODEL.md`.
- `zones.js` — Trainingszonen. Pulszonen aus EINER Quelle (`hrZoneTable()`): die Zonen der Garmin-Uhr aus der Trainingsdatei (`hr_zones`), sonst Garmins Standard (% der max. Herzfrequenz). Dazu `hrZoneOf()`, `hrZoneMinutes()` (Zeit je Zone) und `hrZoneSegments()` für Diagramme; genutzt von Puls-Intensität, Herzfrequenzprofil/-verteilung, Karte „Herzfrequenz-Zonen“ und KI-Kontext. Außerdem Pace- und Leistungszonen.
- `training-plan.js` — rein deterministischer Teil des automatischen Trainingsplans: Phase als Text (aus `periodization.js`), rollierendes Planungsfenster, Auto-Nachplan-Check (`computeTrainingPhase`/`computePlanningWindow`/`shouldAutoReplan`), siehe `docs/DATA_MODEL.md`.
- `plan-rules.js` — Regelwerk für Trainingspläne (`validatePlan`, 7 Regeln, „block“/„warn“ mit konkretem Vorschlag). Entscheidet allein, ob ein Plan zu hart ist — die KI schlägt nur vor. Selbst gewünschte Einheiten (`requested: true` – eigener Eintrag oder Nachricht an den Coach – bzw. `protectIds`) streicht die Ruhetag-Regel nie; bleibt kein anderer Tag, ist es nur ein Hinweis.
- `plan-adherence.js` — Wurde eine Planeinheit gemacht? Gleicht mit den echten Einheiten desselben Tages ab (`planOutcomes`/`planOutcome`): gemacht, kürzer (< 70 %), anders trainiert (andere Sportart), übersprungen, nicht gemacht, offen. Der Status „erledigt“ muss dafür nicht von Hand gesetzt sein. Genutzt von Kalender, Startseite, Plan-Fenster, Plan-Check, Leistungstests und KI-Kontext (Soll-Ist, Gedächtnis, Plan-Erstellung).
- `periodization.js` — Trainingsphase eines Tages vor dem Hauptevent (`getPhase`, `getPhaseTimeline`) und Zielumfang je Woche (`getWeeklyTargets`). Einzige Quelle für Phasen. Mit verfügbaren Stunden im Profil (`weeklyHours`) sind diese die Obergrenze; darunter steigt das Ziel um 10 % je Belastungswoche (sonst 3–5 %), ohne bisheriges Training Start bei 60 %.
- `race-plan.js` — Rennplan je Ziel: Tempo je Disziplin aus Distanz + Zielzeit, Tage der Rennwoche, Standard-Checklisten.
- `triathlon.js` — Analyse-Tab: Sport-Balance, Schwimm-CSS + Trend, Rad-FTP-Schätzung + Leistungszonen, Koppeltraining.
- `energy.js` — Energie & Bedarf: Kalorienverbrauch je Tag (Garmin oder Schätzung), Ø-Bedarf, Monatsverlauf, Energiebilanz aus dem Gewichtstrend, Kennzahlen (PAL, BMI, kcal/kg), siehe `docs/DATA_MODEL.md`.
- `nutrition.js` — Tagesziel-Makros, Pre-Workout-Timing und Wettkampf-Verpflegungsplan für den "Ernährung"-Tab, rein rechnerisch aus Körpergewicht + Trainingsplan + Hauptevent-Ziel, siehe `docs/DATA_MODEL.md`.
- `streak.js` — Trainingsplan-Treue-Streak (`computeAdherenceStreak`): rein deterministisch, misst Einhaltung des per Profil eigenen Wochenplans (`athleteProfile.trainingDays`), nicht "täglich trainiert". Ruhetage laut Plan zählen automatisch als eingehalten, ein Erholungs-Check-Grund (Verletzung/wenig Energie/starker Muskelkater) friert den Tag statt ihn zu brechen, siehe `docs/DATA_MODEL.md`.
- `achievements.js` — Erfolge/Abzeichen (`checkAndUnlockAchievements`): rein deterministisch aus bereits vorhandenen Werten abgeleitet (Trainingsanzahl, Bestzeiten aus `calculations.js`, Streak aus `streak.js`) — keine erfundenen Punkte/XP (AI_RULES §9). Idempotent, gefahrlos bei jedem `renderAll()` aufrufbar, siehe `docs/DATA_MODEL.md`.

Hinweis: Einige Render-Funktionen in `js/components/dashboard.js` (z. B.
`renderPMC`, `renderACWR`) rufen diese Analytics-Funktionen auf, zeichnen
das Ergebnis aber noch selbst als SVG — Berechnung und Rendering sind hier
noch nicht vollständig getrennt. Das ist ein bewusster, pragmatischer
Zwischenstand (siehe AI_RULES Regel 1: nicht over-engineeren) und kann bei
Bedarf schrittweise weiter aufgeteilt werden, sobald es sich lohnt.

### `js/ai/` — KI-Anbindung
- `context-builder.js` — baut den kompakten Text-Kontext für das LLM (siehe `docs/AI_CONTEXT.md`).
- `context-extras.js` — fertig berechnete Zusatzfakten für die KI (3.0): echte Intensität aus dem Puls, Soll-Ist, 7-Tage-Trends, besondere Tage und Zyklus von der Uhr, Kennwerte der Uhr, gefühlte Anstrengung (RPE) mit Puls-Abgleich, Wetter im Planungsfenster, „Gedächtnis“ (Muster aus 90 Tagen) und Runden einer Einheit.
- `prompts.js` — baut den fertigen Prompt-Text aus dem Kontext.
- `ollama.js` — Ollama-Einstellungen, Verbindungstest, Empfehlung generieren, Trainingsplan erstellen (Empfehlung Heute / Diese Woche / Nächste Woche; jeder KI-Plan läuft durch `validatePlan`, mit Auto-Korrektur oder höchstens 2 Nachfragen). Fragt nie Ollama direkt, sondern den eigenen Server (`POST /api/v1/ai/chat`, `GET /api/v1/ai/models`); die Ollama-Adresse steht in `.env` (`OLLAMA_URL`).
- `plan-batch.js` — automatischer Wochenplan: mit Claude 5 Tage vorher als günstiger Sammelauftrag (halber Preis), Ergebnis abholen und einbauen, Notfall bei 1 Tag sofort; ohne Claude wie bisher (siehe `docs/AI_CONTEXT.md`).

### `js/components/` — UI-Komponenten (Rendering + Interaktion)
- `chart.js` — wiederverwendbare SVG-Bausteine (Tooltip, `svgEl`, Mini-Liniencharts, Animationen).
- `app-shell.js` — Theme-Umschalter, Parallax-Effekt, Top-Navigation, Filterleiste (Zeitraum-Chips + freies Von/Bis-Datum, Sportart), generische Drag-&-Drop-Kachel-Sortierung (`initDragGrid`, von Übersicht UND Coach-Tab genutzt).
- `card-search.js` — Kachel-Suche im Topnav: filtert/hebt beim Tippen die `.card`-Elemente im gerade aktiven Tab hervor (Titel + Untertext), kein Tab-übergreifender Sprung.
- `dashboard.js` — Übersicht-Tab: Kennzahlen-Kacheln (inkl. Trainingsplan-Treue-Streak-Kachel 🔥, sichtbar sobald `athleteProfile.trainingDays` gepflegt ist), Monatsvergleich, Wochenumfang, HF-Trend, Sportverteilung, Fitness & Form, ACWR, Trainingsmonotonie, HF-Zonen, Herzfrequenzverteilung nach Aktivität (Ridgeline), Trainingsbelastungsfokus, Pace-Entwicklung.
- `achievements.js` — Übersicht-Tab: "Erfolge"-Karte (`renderAchievements`, liest `achievementsState.unlocked`) + Feier-Toast beim Freischalten neuer Erfolge (`showAchievementToast`), siehe `docs/DATA_MODEL.md`.
- `calendar.js` — Kalender-Tab (mit Wetter je Tag, falls ein Heimatort gesetzt ist): Monats-, Wochen- und Tagesansicht (`calViewMode`). Tagesansicht nutzt die aus `workout-card.js` ausgelagerten `buildWorkoutDetailHtml()`/`renderWorkoutDetailCharts()`, um Trainings einzeln (mehrere gleichzeitig) aufklappbar mit vollem Detail-Chart darzustellen. Zeigt zusätzlich geplante Einheiten (`plannedWorkouts`) als gestrichelte Chips in allen drei Ansichten, per HTML5-Drag&Drop auf einen anderen Tag verschiebbar (`wireCalPlannedDrag`/`wireCalDropTarget`), Klick öffnet das Bearbeiten-Overlay aus `training-plan.js`. Steuerleiste hat zusätzlich einen "+ Workout"-Button, der dasselbe Overlay im Neuanlage-Modus für den gerade fokussierten Tag öffnet (`openPlanEdit(null, {date, goalId})`). Wochenansicht hat zusätzlich einen "Woche für Garmin exportieren"-Button für alle noch geplanten Einheiten der sichtbaren Woche, siehe `docs/DATA_MODEL.md`.
- `records.js` — Rekorde-Tab.
- `health-status.js` — Erholungs-Check-UI (Chips + Status-Badge) im Coach-Tab.
- `coach.js` — Coach-Tab: Onboarding-Assistent (6 Schritte, inkl. Trainingsplan-Präferenzen Kraft/Mobility + Hauptevent-Auswahl) mit Onboarding-Gate, Athletenprofil-Sync, Ziel-Liste (inkl. ★-Hauptevent-Markierung), Ollama-Einstellungsmenü.
- `training-plan.js` — Trainingsplan-Kachel im Coach-Tab (nächste geplante Einheiten + manuelles Nachplanen + Terminwünsche + Regel-Hinweise + Garmin-Export einzeln/gesammelt + „An Garmin senden“) und das Bearbeiten-/Neuanlage-Overlay für eine geplante Einheit (`openPlanEdit(id, defaults)`, `id === null` = manuelle Neuanlage; auch aus `calendar.js` aufrufbar), siehe `docs/DATA_MODEL.md`.
- `energy.js` — Ernährung-Tab oben: Kacheln „Energie heute“, „Dein Energiebedarf“, „Verlauf“, „Gewicht & Energiebilanz“, „Kennzahlen“ (Rendering, Berechnung in `js/analytics/energy.js`).
- `nutrition.js` — Ernährung-Tab (darunter, vorerst „Coming soon“): Gewichtsverlauf-Eingabe, Tagesziel-Makros, Pre-Workout-Timing, Wettkampf-Verpflegungsplan (reines Rendering, Berechnung in `js/analytics/nutrition.js`), siehe `docs/DATA_MODEL.md`.
- `metric-overlay.js` — „Messwerte vergleichen“ in der Detailansicht: bis zu vier Verläufe einer Einheit übereinander oder untereinander, gemeinsame Markierung, Zoom-Regler. Auswahl je Gerät in `triathlon_dashboard_metric_overlay_v1`.
- `workout-card.js` — Workout-Tabelle + Detailansicht-Modal. Detail-Markup/Charts sind in `buildWorkoutDetailHtml(w)` (HTML-String, Chart-Container per Klasse `.wd-*` statt fixer ID) und `renderWorkoutDetailCharts(w, rootEl)` (zeichnet gescoped auf `rootEl`) ausgelagert — so lässt sich dieselbe Detailansicht in mehreren Containern gleichzeitig zeigen (Modal + Kalender-Tagesansicht), ohne ID-Kollisionen. Enthält außerdem die "Trainingsbelastung"-Kachel sowie die Herzfrequenzprofil-/Belastungsprofil-Diagramme je Einheit (Berechnung in `js/analytics/workout-profile.js`). „Deine Bewertung“: Sterne speichern beim Tippen, die Notiz speichert sich selbst (800 ms nach dem letzten Tastendruck, beim Verlassen des Felds und wenn die App in den Hintergrund geht – `flushPendingNoteSaves`).
- `race-countdown.js` — Wettkampf-Countdown im Coach-Tab: Tage bis zum Hauptevent, aktuelle Phase mit Erklärung, Wochenumfang Ziel/Ist, nächster Phasenwechsel.
- `race-plan.js` — „Rennplan“ je Ziel im Coach-Tab (Pacing, Checklisten Wechselzone/Ausrüstung und Verpflegung, Rennwoche).
- `analysis.js` — Analyse-Tab (Triathlon-Auswertungen, Berechnung in `js/analytics/triathlon.js`).
- `weather.js` — Einstellungen: „Wetter im Kalender“ (Heimatort suchen und speichern).
- `equipment.js` — Material-Bereich in den Einstellungen + Hinweis, wenn etwas fällig ist.
- `data-import.js` — neue `.fit`-Dateien einlesen (Ordner-Scan-Menü + Drag & Drop) und auf dem Server speichern.
- `account.js` — „Konto“-Karte in den Einstellungen: angemeldeter Benutzer, Abmelden.
- `update.js` — Hinweis „Neue Version verfügbar“ oben und Karte „Programm-Updates“ in den Einstellungen (nur für den Betreiber; Freunde sehen nur die Versionsnummer).
- `garmin-push-settings.js` — Karte „Trainings auf die Uhr“ (Einstellungen → Garmin): einmal mit Garmin anmelden (ggf. Zwei-Faktor-Code), Automatik an/aus, Stand der nächsten 7 Tage, „Jetzt abgleichen“, offizielle Verbindung (sobald freigeschaltet).
- `garmin-settings.js` — „Daten von Garmin“-Karte in den Einstellungen: eigenen Personal-API-Schlüssel eintragen/entfernen, Ablaufwarnung, „Jetzt von Garmin holen“.
- `garmin-datacheck.js` — „Datencheck“ in der Garmin-Karte: `POST /api/v1/garmin/datacheck` (tools/garmin_datacheck.py) fragt jede Garmin-Quelle einmal ab; Anzeige ✅ geliefert / ⚪ leer / ⛔ nicht freigegeben. Nur lesen.
- `garmin-import.js` — Garmin verbinden im Onboarding (Werte werden automatisch übernommen) und „Dein Profil“ in den Einstellungen: Garmin-Werte nur anzeigen, täglicher Abgleich, eigene Änderungen bleiben (`garminValues`/`garminOverrides`).
- `invites.js` — „Freunde einladen“: Einladungen an/aus, Code teilen/erneuern, Kontenliste (nur Betreiber).
- `security-settings.js` — Einstellungen → „Sicherheit“: „Überall abmelden“ für alle, „Nur über Tailscale erreichbar“ nur für den Betreiber (`backend/access_guard.py`).
- `ai-settings.js` — „KI-Coach“-Karte: Stand der Claude-Verbindung; Schlüssel, Modell, Freigabe und Tagesgrenze je Person nur für den Betreiber (Server: `backend/claude_api.py`); andere sehen „heute noch X von N Anfragen“. Ollama darunter aufklappbar.
- `training-profile.js` — „Dein Trainingsprofil“: Ziele, Beschwerden, Ausschlüsse, Hilfsmittel, Mobility-Wunsch, Zusatzwünsche (Daten: `js/data/training-profile.js`).
- `mobility.js` — Tab „Mobility“: Einheit für heute, Dauer/Schwerpunkt, Ablauf mit Austauschen, „Mit Claude persönlich anpassen“, Übungs-Sammlung, Anleitung (Bottom-Sheet), Verlauf.
- `mobility-player.js` — Mitmach-Modus im Vollbild: Timer, Seitenwechsel, Ton/Ansage, Wake Lock, Rückmeldung am Ende.
- `mobility-figure.js` — bewegte Strichfigur als SVG (Skelett mit festen Knochenlängen, Zwei-Knochen-IK, ein gemeinsamer Animationstakt; Gliedmaßen, die zur Seite aus dem Bild zeigen, lassen sich mit `aNs`/`lNs` verkürzt zeichnen).
- `m-app.js` — Die Oberfläche „Graphit“ (seit 2.4.30 die einzige, auf allen Bildschirmen; die alte klassische Ansicht ist im Branch `archiv/klassische-ansicht` archiviert – die klassischen Seiten dienen nur noch als Unterseiten, z. B. Analyse, Insights, Einstellungen): Übersicht (Erholung/Woche/Schlaf-Ringe, Heute, Woche, Form, Ziel), Kalender (`m-calendar.js`), Coach, Training (Mobility | Kraft), Feed (`m-group.js`), Mehr (öffnet die bisherigen Seiten). Stil: `css/m-graphit.css`.
- `settings-hub.js` — Einstellungen als Liste (Profil, Training & Planung, Garmin, KI-Coach, Kalender-Abo, Wetter, Equipment, App); ein Tipp zeigt nur den Bereich (Karten mit `data-sp` in index.html). `openSettingsPanel(id)` für Direkt-Sprünge.
- `m-admin.js` — Nutzungszähler `mTrack()` (nur feste Namen, gesammelt an `/usage`) und die Seite „Admin · Statistik“ unter Mehr (nur Betreiber, `/admin/stats`): nur Zahlen je Person, keine Inhalte.
- `m-chat.js` — Chat „Frag den Coach“ (Karte auf der Coach-Seite + Vollbild-/Fenster-Ansicht): mehrere Gespräche, Anhänge (ein Training, 3 Monate, Erholung 30 Tage, Plan 6 Wochen), Vorschläge zur Planänderung nur per „Übernehmen“. Logik und Speichern: `js/ai/coach-chat.js` (Ablage `triathlon_dashboard_coach_chats_v1`, KI-Aufgabe `chat`). Stil: `css/m-chat.css`.
- `stat-detail.js` — Insights: Antippen einer Kachel oben öffnet Verlauf + Bewertung + Erklärung (`#stat-detail-overlay`); dazu die kurzen Bewertungen unter Fitness & Form, ACWR, Monotonie und Erholung (`renderInsightRatings`). Berechnung: `js/analytics/insight-ratings.js` (VO2max nach Alter/Geschlecht – Cooper-Institute-Tabelle wie bei Garmin –, Form/ACWR/Monotonie-Bereiche, HRV/Ruhepuls gegen den eigenen Normalwert, Umfang gegen Wochenziel, Regelmäßigkeit je Sportart). Optik: `metricInsightsHtml()` aus `workout-card.js`.
- `m-calendar.js` — Seite „Kalender“: am Computer Monat/Woche mit Kalenderwoche, Wochensumme und Wetter, am Handy kleiner Monat + nächste 7 Tage. Geplante Einheiten per Ziehen verschieben (eigene Zeiger-Ereignisse, am Handy nach kurzem Halten; über `commitCheckedPlanChange`, mit Rückgängig). Ersetzt den früheren „Großen Kalender“ (`calendar.js` zeichnet nur noch im Hintergrund). Stil: `css/m-calendar.css`.
- `m-group.js` — Seite „Feed“ (Unterseiten Feed | Challenges): Beitritt mit Anzeigename, Highlight-Karten mit Medaille und Spruch, Emoji-Reaktionen (Tapback), Challenge-Karten (Gruppenziel, persönlich, Rangliste), Formular „Neue Challenge“, Einstellungen/Austreten. Stil: `css/m-group.css`.

### `js/app.js` — Einstiegspunkt
Definiert `renderAll()` (ruft die Render-Funktionen aller Tabs auf) und
startet am Ende die App: prüft den Login (`requireLogin()`), lädt Ablage,
Trainings, Gesundheitsdaten und Material vom Server (bei Fehler: Hinweis
und Abbruch), dann `initTopNav(); initFilterBar(); initCalendarControls();
initCoach(); renderAll();`. Muss als letztes Skript laden.

## Daten (Server, `training.db`)

Alle Daten liegen in der SQLite-Datenbank `training.db` (per `.gitignore`
ausgeschlossen), jede Zeile mit `athlete_id`:

- `workouts` — Trainings. Das komplette Parser-Ergebnis (inkl. Kurven) steht in
  `fit_data`; Doppelte verhindert `backend/workout_store.py` (gleicher Tag +
  Startzeit + Sportart) bzw. `UNIQUE(athlete_id, garmin_activity_id)`.
- `wellness` — Garmin-Gesundheitsdaten je Tag (alle Werte in `garmin_wellness_data`).
- `athlete_store` — Ablage pro Person: Profil, Ziele, Plan, Erholung, Gewicht,
  Material, Notizen, Erfolge, KI-Auswertungen – genau das JSON, das der Browser
  kennt (Schlüssel wie früher in localStorage).
- `athlete_logins` — Benutzername + Passwort-Hash.
- `equipment`, `equipment_workouts` — Material je Person und die ausdrückliche
  Zuordnung Training → Material.
- `group_members`, `group_highlights`, `group_reactions`, `challenges`,
  `challenge_members` — Feed: wer mitmacht (Anzeigename), geteilte Highlights,
  Emoji-Reaktionen und Challenges. Nur Ergebnisse, keine Trainingsdetails.
- Die älteren Tabellen (`goals`, `planned_workouts`, `recovery_checks`) und ihre
  Endpunkte bestehen unverändert weiter, das Dashboard nutzt sie nicht.

`data/workouts-data.js` und `data/wellness-data.js` lädt das Dashboard nicht
mehr (der Server liefert `data/` bewusst nicht aus). Bisherige Daten übernimmt
einmalig `backend/import_workouts_json.py`, siehe `docs/DEPLOYMENT.md`.

## Backend (`backend/`)

| Datei | Zweck |
|---|---|
| `app.py` | Start mit waitress (Host 0.0.0.0, Port 5000, änderbar in `.env`); sichert vorher `training.db` (`backup.py`). |
| `__init__.py` | `create_app()` (verweigert den Start ohne `SECRET_KEY`), `get_current_athlete_id()` liest den Bearer-Token. |
| `config.py` | Einstellungen, lädt `.env` (`SECRET_KEY`, `OLLAMA_URL`). |
| `auth.py` | Passwort-Hash, signierte Token (30 Tage), geheimer Kalender-Schlüssel, Bremse 5 Fehlversuche/Minute/IP, API-Bremse je Person (`api_rate_wait`, `API_RATE_PER_MINUTE`, Standard 300/min, Prüfung in `routes.require_login`), Stand der Anmeldungen je Person (Tabelle `login_versions`, Nummer im Token; `end_all_logins` bei „Überall abmelden“ = `POST /auth/logout-all` und bei neuem Passwort). |
| `routes.py` | Bestehende Endpunkte + `require_login()` (401 außer `/health`, `/auth/login`) + `/auth/login`, `/auth/me`. |
| `dashboard_routes.py` | `/store`, `/workouts/full`, `/wellness/daily`, `/ical-link`. |
| `ai_routes.py` | `/ai/chat`, `/ai/models` – Weiterleitung an Ollama; `/ai/claude` (Stand/Schlüssel, nur Betreiber ändert), `/ai/claude/chat` und `/ai/claude/batch` (Sammelauftrag abgeben/abholen, nur eigene Aufträge). |
| `invites.py` / `invite_routes.py` | Einladungscode für „Konto erstellen“ (`~/.triathlon/invite.json`), Verwaltung nur Betreiber (`/invites`). |
| `usage.py` | Admin-Statistik: Tageszähler je Person in `usage_daily` (Öffnen, Bereiche, Funktionen, Login, Claude, Garmin-Abruf); `POST /usage` (feste Namensliste), `GET /admin/stats` nur Betreiber. Keine Inhalte. Dazu der Tageszähler `quota/claude` für die Claude-Tagesgrenze (`take_claude_call`, `give_back_claude_call`). |
| `group.py` | Feed: `/group` (Stand für Mitglieder), `/group/me` (beitreten/umbenennen/austreten), `/group/highlights` (Abzeichen teilen, nur feste Arten), Reaktionen, `/group/challenges` (anlegen, mitmachen, löschen). Fortschritt = nur Summen (km/Stunden/Einheiten) im Zeitraum. |
| `claude_api.py` | Claude über das Anthropic-SDK: Schlüssel in `~/.triathlon/claude_api.json` (0600), Prüfen, Modelle, verständliche Fehler, Tagesgrenze je Person (`daily_limit`, Standard 30, Betreiber ausgenommen). |
| `access_guard.py` | „Nur über Tailscale erreichbar“ (Schalter des Betreibers, `~/.triathlon/zugriff.json`, Notausgang `NUR_TAILSCALE` in `.env`): `guard()` läuft vor jeder Anfrage (create_app) und lässt nur localhost, Tailscale-Adressen und `tailscale serve/funnel` durch; `GET/PUT /admin/access`. |
| `file_perms.py` | `secure_files()` beim Start (app.py): umask 077, `.env`, `training.db`, `backups/`, `~/.triathlon/` nur für den eigenen Benutzer. |
| `equipment_routes.py` | `/equipment…` – Material anlegen/ändern/löschen, Zuordnungen, einmaliger Import. |
| `updater.py` | Programm-Updates: neueste GitHub-Release prüfen (einmal am Tag), Paket prüfen, sichern, installieren (ZIP oder `git`), Neustart anstoßen. Nutzerdaten sind geschützt. |
| `update_routes.py` | `/update`, `/update/check`, `/update/install` – Details und Installieren nur für den Betreiber (`auth.is_admin`). |
| `launcher.py` | Starter aus `start.bat`/`start.sh`: startet `app.py` und nach einem Update (Code 3) neu. |
| `garmin_api_routes.py` | `/garmin/personal-api` (eigenen Garmin-Schlüssel prüfen, speichern, entfernen – der Schlüssel kommt nie zurück) und `/garmin/sync` (Abruf für die angemeldete Person im Hintergrund). |
| `garmin_workouts.py` | Baut Garmin-Workouts aus geplanten Einheiten (Ausdauer mit Zielbereichen und Hinweisen, Kraft/Mobility mit Garmins Übungskatalog) und `/planned-workouts/<id>/send-to-garmin` (sofort senden, nutzt `garmin_push`). |
| `garmin_push.py` | Trainings auf die Uhr: gleicht die nächsten 7 Tage mit Garmin ab (neu/ändern/verschieben/löschen, nie doppelt; Tabelle `garmin_workout_links`), Anmeldung im Dashboard (`/garmin/workouts/login`, Passwort nie gespeichert), Automatik (`garmin_push_state`), morgens über `tools/garmin_sync.py`. |
| `garmin_official.py` | Offizielle Garmin Training API – vorbereitet, aus bis zur Freischaltung (`.env`: `GARMIN_TRAINING_*`), OAuth 2.0 mit PKCE; siehe `docs/GARMIN_TRAINING_API.md`. |
| `weather_routes.py` | `/weather`, `/weather/geocode` – Open-Meteo-Vorhersage und Ortssuche, 1 Stunde zwischengespeichert. |
| `frontend.py` | Liefert nur die Erlaubt-Liste aus (`index.html`, `login.html`, `manifest.json`, `css/`, `js/`, `icons/`). |
| `workout_store.py` | Gemeinsame Duplikat-Regel + Workout-Zeile aus Parser-Ergebnis (POST, Import, Garmin-Sync). |
| `models.py` | Tabellen. |
| `create_user.py` | Benutzer anlegen / `--reset` Passwort neu. |
| `import_workouts_json.py` | Einmal-Import `workouts.json` und Browser-Export für einen Benutzer. |
| `setup_env.py` | Legt beim ersten Start `.env` mit Zufallsschlüssel an. |
| `test_*.py` | Tests: `python -m unittest discover -s backend -t .` |

## Garmin-Connect-Sync (`tools/`)

Schreibt für jeden Benutzer mit Garmin-Zugang (offizieller Schlüssel oder
altes Token) Trainings und Gesundheitsdaten in die Datenbank – am PC
gestartet oder per „Jetzt von Garmin holen“ im Dashboard. Anleitung:
`docs/GARMIN_SYNC_GUIDE.md`.

| Datei | Zweck |
|---|---|
| `tools/garmin_sync.py` | `--athlete <id>` / alle mit Schlüssel oder Token (Schlüssel hat Vorrang); `--login --athlete <id>` meldet bei Garmin an (Token unter `~/.triathlon/garmin_<id>.token`, Passwort wird nie gespeichert). Original-.fit-Archiv je Benutzer unter `fit-files/athlete_<id>/`. Eine Log-Zeile je Benutzer in `~/.triathlon/garmin-sync.log`. |
| `tools/garmin_personal_api.py` | Offizielle Garmin-Schnittstelle (Personal API, nur lesen): Schlüssel je Person, 24-h-Token, dieselben Abfragen wie der alte Weg. Ohne Zusatz-Bibliothek. |
| `tools/benchmark/model_benchmark.py` | Modell-Vergleich für den KI-Coach (nur von Hand gestartet): schickt die echten App-Anfragen aus `tools/benchmark/prompts.json` mit den App-Einstellungen (`claude_api._params`) an Haiku/Sonnet/Opus, beim Trainingsplan mit wenig/mehr Nachdenken, je 3 Durchläufe; technische Prüfung (JSON, Länge, Markdown, fremde Zahlen) und Blind-Bewertung (2× je Runde, Reihenfolge umgekehrt). Ergebnis mit Preis/Leistungs-Empfehlung je Bereich in `benchmark-ergebnisse/<Zeit>/` (nicht im Repo). `--resume` setzt fort, ohne doppelt zu zahlen. Test: `backend/test_model_benchmark.py`. |
| `tools/benchmark/capture-prompts.js` | Erzeugt `prompts.json` neu: baut mit Playwright gegen ein Test-Dashboard die echten Prompts der App (16 Aufgaben, Beispieldaten). |
| `tools/__init__.py` | Macht `tools/` importierbar (der Server nutzt `garmin_sync.py` für „An Garmin senden“ und „Jetzt von Garmin holen“). |
| `tools/export-browser-data.html` | Einmal-Export der Daten des alten Doppelklick-Dashboards aus dem Browser (nur per Doppelklick, wird nicht ausgeliefert). |
| `sync-garmin.command`, `tools/install-url-scheme.command` | Alter Mac-Einzelplatz-Ablauf (Sync → `parse_fit.py` → `build_dashboard.py`); bringt keine Daten mehr ins Server-Dashboard. |

## Build/Entwicklungs-Skripte (nicht Teil der App selbst)

| Datei | Zweck |
|---|---|
| `start.bat` / `start.sh` | Startet den Server über `backend/launcher.py` (installiert beim ersten Mal die Bibliotheken, legt `.env` an, startet nach einem Update neu). |
| `deploy/raspberry-pi/install.sh` | Richtet das Dashboard auf einem Raspberry Pi/Linux als systemd-Dienst ein (.venv, .env, Dienst, tägliche Sicherung und Garmin-Abruf). |
| `deploy/raspberry-pi/daten-zum-pi.sh` | Kopiert Datenbank, `.env`, `fit-files/` und Garmin-Schlüssel vom alten Rechner auf den Pi. |
| `deploy/raspberry-pi/oeffentlich.sh` | Feste https-Adresse von überall über Tailscale Funnel (an / `status` / `aus`). |
| `deploy/raspberry-pi/benutzer.sh` | Konto für eine weitere Person anlegen bzw. Passwort neu setzen. |
| `docs/RASPBERRY_PI_ANLEITUNG.md` | Einsteiger-Anleitung: Pi finden, verbinden, installieren, umziehen, öffentliche Adresse, Freunde. |
| `VERSION` | Programmversion; muss zum Tag der GitHub-Release passen (`docs/DEPLOYMENT.md`, Abschnitt 7). |
| `CHANGELOG.md` | „Was ist neu“ je Version (`## <Version>`) – Text der GitHub-Release und des Update-Hinweises. |
| `.github/workflows/release.yml` | GitHub Action: legt Tag und Release automatisch an, sobald auf `main` eine neue Nummer in `VERSION` steht. |
| `backup.py` / `backup.bat` | Sichert `training.db` nach `backups/` (eine Datei pro Tag, die letzten 14). |
| `parse_fit.py` | Python-Referenzimplementierung, liest `.fit`-Dateien (Standard: `fit-files/`) in `workouts.json`. Quellordner/Ziel per Argument überschreibbar. |
| `build_dashboard.py` | Erzeugt `data/workouts-data.js` aus `workouts.json`. |
| `verify_parser.py` | Vergleicht den JS-FIT-Parser Feld für Feld gegen die Python-Referenz. |
| `tests/js/*.test.js` | Tests der Rechenlogik ohne Browser (Planregeln, Periodisierung, Rennplan, Wetter, Triathlon-Auswertungen, Material, Schritte): `node --test tests/js/` |
| `.github/workflows/tests.yml` | Alle Tests (JS + Server) bei jedem Push auf Arbeitszweige und vor jeder Release – ist einer rot, legt `release.yml` keine Version an. |
| `PROGRESS.md` | Fortschritt und offene Fragen des Arbeitspakets. |
