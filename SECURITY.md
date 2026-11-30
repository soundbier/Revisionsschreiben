# Sicherheitsrichtlinie

Aufsicht+ ist ein privates, inoffizielles Projekt. Prüfungen des Codes sind ausdrücklich erwünscht.

## Unterstützte Versionen

Nur die aktuelle Version auf `main` wird gepflegt.

## Sicherheitslücke melden

Bitte **nicht** als öffentliches Issue melden, sondern vertraulich über
[GitHub Security Advisories](https://github.com/soundbier/Revisionsschreiben/security/advisories/new)
(Reiter *Security* → *Report a vulnerability*).

Hilfreich sind:

* betroffene Datei bzw. Funktion und Version (Einstellungen → Version),
* Schritte zur Reproduktion,
* mögliche Auswirkungen.

Eine Rückmeldung erfolgt in der Regel innerhalb von 14 Tagen. Da es sich um ein Freizeitprojekt handelt, gibt es keine garantierten Fristen.

## Sicherheitsmodell

* Rein clientseitige App: keine Server-Logik, kein Login, keine Datenübertragung an den Betreiber.
* Daten liegen nur im Browser (IndexedDB/localStorage) des jeweiligen Geräts.
* Content-Security-Policy: Skripte, Styles und Verbindungen nur vom eigenen Ursprung, keine Drittanbieter.
* Service Worker mit versioniertem Cache; im Offline-Modus werden keine Updates geladen.

Relevant sind daher vor allem: XSS über importierte CSV-/JSON-Dateien oder Eingaben, Umgehung der CSP, Manipulation des Update-Mechanismus und unbeabsichtigter Datenabfluss.
