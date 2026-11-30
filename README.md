# Aufsicht+ 🛡️ (v2.2.2)

PWA zum Erstellen von Revisionsschreiben im Arbeitsschutz: Normen und Textbausteine filtern, zu einem Entwurf zusammenstellen und exportieren. Alle Daten bleiben im Browser.

**→ [Kurzanleitung für Nutzer](ANLEITUNG.md)**

> **Hinweis:** Privates, inoffizielles Projekt – kein Werkzeug einer Behörde und ohne dienstliche Freigabe. Die Nutzung ist freiwillig und auf eigene Verantwortung; Inhalte ohne Gewähr, maßgeblich sind die amtlichen Gesetzestexte. Auf Dienstgeräten gelten die IT-Vorgaben der jeweiligen Dienststelle; auf privaten Geräten keine personen- oder betriebsbezogenen Daten erfassen.

## Funktionen

* **Generator** (`index.html`): Filter nach Gesetz, Paragraf und Absatz, Volltextsuche (`/` bzw. `Strg/Cmd + K`), Entwurf mit Inline-Bearbeitung und Sortierung per Ziehen, Export in die Zwischenablage oder als `.doc`, Sicherung als JSON.
* **Revisionsbogen** (`bogen.html`): Erfassungsmasken aus `src/data/revisionsbogen.json`, mehrere Revisionen mit Autosave, Fortschritt je Abschnitt. Mängel („Nein“, Ampel gelb/rot, Bemerkungen) werden als Feststellung mit Rechtsgrundlage und Maßnahme in den Entwurf übernommen.
* **Eigene Datenbank**: Einstellungen → Daten → *Datenbank herunterladen (CSV)*, z. B. in Excel anpassen und per *Bearbeitete CSV hochladen* wieder einspielen. Die Datei bleibt auf dem Gerät gespeichert und gilt auch im Revisionsbogen; *Eigene CSV verwerfen* stellt die Standard-Datenbank wieder her. Spalten und Trennzeichen (`;`) unverändert lassen; die Textbaustein-Zuordnung des Bogens hängt an Gesetz, Paragraf, Absatz und Titel.
* **Eigene Textbausteine**: An Normen ohne Baustein „Textbaustein anlegen“, vorhandene über „Bearbeiten“ anpassen. Einstellungen → Daten → *Eigene Textbausteine* listet alle eigenen Bausteine (bearbeiten, löschen) und legt über *Neuer Textbaustein* per Auswahl Gesetz/Paragraf/Absatz neue an. Nur auf diesem Gerät gespeichert, gilt auch im Revisionsbogen und ist in der Sicherung enthalten.
* **Oberfläche**: Responsiv (Mobil, Tablet, Desktop mit zweiter Spalte ab 1280 px), Hell-/Dunkel-Modus, touch- und tastaturbedienbar, barrierearm.
* **Datenschutz**: Keine Cookies, kein Tracking, keine Drittanbieter; einstellbare Aufbewahrungsfrist für Revisionen.
* **Offline**: Installierbar, Service Worker mit versioniertem Cache; größere Updates (x1/x2 in x1.x2.x3) erst nach Bestätigung, kleine (nur x3) still im Hintergrund ab dem nächsten Start. Größere Freigabe: `node scripts/bump-version.js --minor` (bzw. `--major`) vor dem Push auf `main`. Ein Startwächter (`js/boot.js`) repariert unvollständige Updates automatisch, statt eine leere Oberfläche zu zeigen.
* **Offline-Modus** (Einstellungen → Sicherheit): sperrt Updates und alle Downloads der App; sie läuft nur noch mit der installierten Version. Der Service Worker liefert ausschließlich aus dem Cache und lässt neue Versionen bei der Installation scheitern.

## Transparenz und Sicherheit

* Der gesamte Quellcode liegt öffentlich in diesem Repository; es gibt keinen Build-Schritt. Was hier auf `main` liegt, ist genau das, was die PWA ausliefert.
* Die installierte Version steht in den Einstellungen. Den Code einer Version findet man über die Commit-Historie (die Versionsnummer steht in `js/app.js` und `sw2.js`).
* Eine Content-Security-Policy in jeder HTML-Seite erlaubt nur Verbindungen zum eigenen Ursprung (`connect-src 'self'`); Daten können technisch nicht an Dritte gesendet werden.
* Sicherheitslücken bitte gemäß [SECURITY.md](SECURITY.md) melden.

## Beispiel

> **Unterweisung von Beschäftigten**
>
> **Mangel:** Es konnte nicht nachgewiesen werden, dass die Beschäftigten vor der Verwendung von Arbeitsmitteln unterwiesen wurden.
>
> **Rechtsgrundlage (§ 12 Abs. 1 BetrSichV):** Der Arbeitgeber hat die Beschäftigten vor Aufnahme der Verwendung von Arbeitsmitteln tätigkeitsbezogen zu unterweisen …
>
> **Maßnahme:** Unterweisen Sie Ihre Beschäftigten vor der erstmaligen Verwendung und danach mindestens jährlich.

## Entwicklung

Kein Build-Tooling, keine Abhängigkeiten – die Dateien werden direkt ausgeliefert (z. B. `npx serve .`).

```bash
npm run build   # prüft Bogendefinition und Daten
npm run check   # prüft CSV, Versionen, Precache-Liste und CSP
npm test        # Playwright-Rauchtest (optional)
```

## Struktur

```text
index.html, bogen.html     # Generator, Revisionsbogen
datenschutz.html, impressum.html
gesetze.csv                # Normen und Textbausteine
src/data/revisionsbogen.json
sw2.js, manifest.json      # PWA
css/style.css
js/                        # App-Logik (app, data, ui, icons, …)
js/bogen/                  # Revisionsbogen (schema, store, render, auswertung, …)
scripts/                   # Build-Prüfung, CI-Prüfungen, Rauchtest, Versionierung
.github/workflows/          # CI (PRs/Branches), Auto-Version-Bump (main)
```
