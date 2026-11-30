# Eigene Textbausteine anlegen und verwalten

## Ziel
Kollegen sollen in der App selbst Textbausteine für Normen anlegen, die noch keinen haben (z. B. BImSchG: 9 von 327 Absätzen mit Baustein). Gespeichert wird nur lokal auf dem eigenen Gerät.

## Nicht enthalten
- Freie Bausteine ohne Bezug zu einer Norm.
- Eigener Import und Export nur für Bausteine. Weitergeben geht weiterhin über die JSON-Sicherung.

## Ansätze
- **Gewählt:** den vorhandenen Mechanismus für eigene Texte nutzen (`arbeitsSafe_bausteinTexte`, Überlagerung in `applyBausteinTexte`). Ein neuer Baustein ist dort ein eigener Text über leeren Standardfeldern. Bogen, Suche, Filter, Sicherung und das Überstehen von Updates funktionieren damit ohne weitere Änderungen.
- **Verworfen:** ein separater Speicher für freie Bausteine. Er bräuchte eigene Darstellung, Suche und Export, und der Bedarf hängt ohnehin immer an einer Norm.

## Design
1. **Normkarte:** Normen ohne Baustein bekommen den Knopf „Textbaustein anlegen“. Er öffnet den bestehenden Dialog, der dann „Textbaustein anlegen“ heißt.
2. **Dialog:** Hat eine Norm keinen Standardtext, heißt der Rücksetz-Knopf „Baustein löschen“ statt „Standard wiederherstellen“. Wer alle Felder leert und speichert, löscht den Baustein ebenfalls.
3. **Einstellungen → Daten → „Eigene Textbausteine“:** Der Eintrag öffnet eine Übersicht.
   - Die Übersicht listet alle Bausteine, die auf diesem Gerät angelegt oder geändert wurden. Jeder Eintrag zeigt Norm, Titel, die Kennzeichnung „Neu“ oder „Geändert“ und einen Textanfang, dazu die Knöpfe „Bearbeiten“ und „Löschen/Zurücksetzen“.
   - Der Knopf „Neuer Textbaustein“ blendet eine Auswahl Gesetz → Paragraf → Absatz ein. Danach öffnet sich der Dialog für die gewählte Norm, die bearbeitet wird, falls sie schon einen Baustein hat.
   - Nach dem Speichern oder Löschen kehrt die App zur Übersicht zurück, wenn der Dialog von dort aus geöffnet wurde.

## Eigene Entscheidungen (beim Bauen getroffen)
- Eigene Texte zu Normen, die in der geladenen Datenbank fehlen (etwa nach dem Einspielen einer eigenen CSV), erscheinen nicht in der Liste. „Eigene Textbausteine verwerfen“ entfernt sie weiterhin.
