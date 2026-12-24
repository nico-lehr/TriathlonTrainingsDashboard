# OpenRouter auf dem Raspberry Pi

## Einrichten

1. Im Betreiberkonto **Einstellungen → KI-Coach → OpenRouter** öffnen.
2. Unter [API-Schlüssel erstellen](https://openrouter.ai/settings/keys) einen eigenen Schlüssel für das Dashboard mit einem Ausgabenlimit anlegen. Ein normaler Modellschlüssel genügt. Für kostenpflichtige Modelle braucht das Konto Guthaben.
3. Den Schlüssel im Feld **OpenRouter API-Schlüssel** einsetzen und **Prüfen & aktivieren** drücken. Nur über eine geschützte Verbindung zum eigenen Dashboard eingeben. Die Prüfung kontrolliert den Schlüssel und lädt den öffentlichen Modellkatalog, ohne Trainingsdaten zu senden. Sie löst keine kostenpflichtige Textgenerierung aus.
4. Beim nächsten Coach-Aufruf verwendet der Server OpenRouter. Bereits geöffnete andere Geräte neu laden. Den Verbrauch zeigt **Mehr → Admin · Statistik → KI-Kosten** unter dem Präfix `OR:`. Im OpenRouter-Bereich stehen auch Monatsverbrauch, Reservierungen und Hochrechnung. Über **Automatik & Grenzen** kann der Betreiber die Preise und das Guthaben aktualisieren, sofern der Schlüssel das Auslesen erlaubt.

Die Standardeinstellungen gelten ausschließlich für das Betreiberkonto. Die Freigabe für weitere Konten ist separat. Das bisherige Claude-Konto und seine Freigaben bleiben erhalten. Zum Zurückwechseln OpenRouter deaktivieren und speichern. Es gibt keinen stillen Wechsel auf eine zweite Rechnung. Bei bestehender Claude-Freigabe bleibt diese für Konten ohne OpenRouter aktiv.

## Automatik

Ein OpenRouter-Schlüssel genügt für alle Modelle. Das Standardprofil „Ausgewogen“ verteilt neue Anfragen automatisch. Der Betreiber sieht die Auswahl unter **Automatik & Grenzen → Modelle je Aufgabe**. Eigene Modellzuordnungen haben Vorrang. Bei Chat und Umplanung beeinflusst die aktuelle Nachricht die Zuordnung.

| Aufgaben | Bevorzugtes Modell |
| --- | --- |
| Morgenbericht, einfache Chatfragen, Plan-Check, Einheit tauschen, Erkenntnisse, Belastung und Mobilität | Mistral 5 Flash |
| Trainingsanalyse, Detailanalyse, Leistungsübersicht und Wochenrückblick | Gemini 3.8 Flash |
| Wochenplan im Voraus, Umplanung, komplexe Fragen, Ziele und Empfehlungen, Wiedereinstieg und Monatsanalyse | GPT‑6.1 Terra |
| Kompletter Trainingsplan, Saisonplanung und Wettkampfstrategie | Claude Opus 5.6, bei fehlendem ZDR für Sofortanfragen zunächst GPT‑6.1 Terra |

Sofortanfragen erfordern Zero Data Retention (ZDR). Die Automatik prüft Verfügbarkeit, unterstützte Antwortformate und Preise anhand des täglich aktualisierten Katalogs. ZDR-Preise können vom allgemeinen Listenpreis abweichen. Bei aktivierten Ersatzmodellen berücksichtigt der Coach passende Alternativen. Bei Kostenlimits und ausdrücklicher Überlastung begrenzt die ursprüngliche Reservierung die Kosten des Ersatzmodells. Nach einem unklaren Verbindungsabbruch unterbleibt ein erneuter Versand. Die Anbieterliste begrenzt die ausführenden Anbieter bei jeder Anfrage. Namen der Modellhersteller und [Anbieter-Kürzel](https://openrouter.ai/docs/guides/routing/provider-selection) können sich unterscheiden.

- Bei **sechs Kalendertagen** Restplan übergibt die geöffnete App einen vorbereiteten Auftrag an den Pi. Ab 02:00 Uhr des Folgetags (Serverzeit) darf er ihn absenden. Bei **zwei bis fünf Tagen** beginnt die Hintergrundverarbeitung zeitnah. Für ausreichenden Vorlauf das Dashboard regelmäßig öffnen.
- Bei höchstens einem Tag Vorlauf, persönlich angestoßenen Planänderungen und Chat erfolgt die Antwort direkt. Ein noch ausstehender Batch kann trotz Dringlichkeit bereits Kosten verursacht haben.
- Die Warteschlange bleibt beim Neustart erhalten. Der Pi prüft Konto, Aktivität, Berechtigung, Ziel, Trainingstage und gespeicherten Planstand vor dem Versand. Ein anderes Gerät kann bestehende Aufträge wiederfinden. Ist der Plan inzwischen geändert, kann ein Ergebnis verworfen werden.
- **48 Stunden** nach der letzten sichtbaren Dashboard-Nutzung pausieren Hintergrundanfragen und Abrufe. Garmin-Import, Uhr und Statusabfragen zählen nicht als Besuch. Wartende, noch nicht abgeschickte Aufträge verfallen. Ein bereits an den Anbieter übermittelter Auftrag kann dort noch fertiggestellt und abgerechnet werden.
- Die App erstellt bei der Nutzung den benötigten Kontext. Sie prüft und übernimmt die Ergebnisse bei der Rückkehr mit den bisherigen Trainingsregeln. Der Pi kann vorbereitete Aufträge selbständig bearbeiten. Er erstellt bei geschlossener App keine neuen Trainingsdaten und schreibt keine ungeprüften Vorschläge in den Kalender.
- **Coach → Coach-Berichte** erstellt Wochen- und Monatsrückblick (7 bzw. 30 Tage), Saisonplanung, Strategie oder Detailanalyse auf Wunsch. Das Dashboard entscheidet über die Verarbeitung. Den fertigen Bericht erneut dort öffnen. Es gibt kein kostenpflichtiges Abo für ungelesene Berichte.
- Der Modellvergleich ist nur für Betreiber zugänglich. Er löst zwei reguläre Anfragen mit identischen Eingaben aus. Bewertungen und Vorschau ändern den Trainingsplan nicht.

## Kosten und Daten

Voreinstellung für OpenRouter in US-Dollar: 5 monatlich insgesamt, 3 monatlich pro Konto einschließlich Betreiber, 0,75 pro Anfrage. Vor dem Versand reserviert der Server vorsorglich nach Eingabelänge, Schema und maximaler Antwortlänge. Die Abrechnung verwendet die API-Kosten, ersatzweise eine Schätzung. Bei unklarer Abrechnung kann eine Reservierung bestehen bleiben. Die Budgetkontrolle ersetzt kein Limit beim Anbieter. Aufladegebühren, Steuern, andere API-Schlüssel und direkte Anthropic-Aufrufe sind separat. Einsparungen sind Vergleiche bei gleicher Tokenmenge zum regulären Listenpreis.

Der Schlüssel liegt nur auf dem Server in `~/.triathlon/openrouter.json`. Die private Auftragsdatenbank `~/.triathlon/router_jobs.sqlite` enthält vor dem Versand den Auftrag, nach der Abgabe nur noch Preisinformationen, Prüfsummen und Auftragsdaten. Zwischengespeicherte Antworten werden spätestens beim Bereinigungslauf sieben Tage nach Auftragseingang entfernt, Abrechnungszeilen nach 93 Tagen. Die regulär im Dashboard gespeicherten Berichte bleiben erhalten. Diese Dateien privat halten.

Trainings- und Gesundheitsdaten einschließlich Freitext können an OpenRouter und den ausführenden Anbieter gehen. Bei [Sammelaufträgen](https://openrouter.ai/docs/guides/features/batch-api) gilt kein ZDR. Daten können bis zu 30 Tage gespeichert werden. Nach Abruf fordert der Pi die Löschung bei OpenRouter an. Bei inaktiven Konten, fehlendem Schlüssel oder unerreichbarer API kann sich das verzögern. Für ausschließlich direkte ZDR-Aufrufe über OpenRouter **Hintergrundaufträge erlauben** ausschalten. Vor dem Entfernen des Schlüssels offene Aufträge abschließen lassen. [Hinweise zu ZDR](https://openrouter.ai/docs/guides/features/zdr)
