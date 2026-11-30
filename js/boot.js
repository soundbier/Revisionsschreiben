/**
 * Startwächter (klassisches Skript, kein Modul – läuft auch, wenn die Module scheitern).
 *
 * Scheitert das Laden der App-Module (z. B. Dateien unterschiedlicher Versionen nach einem
 * Update, abgebrochener Download), bliebe sonst eine leere Oberfläche ohne Ausweg.
 * Die Module melden sich mit window.__arbeitssafeBoot(). Fehlt diese Meldung nach dem
 * Parsen der Seite (Module laufen vor DOMContentLoaded), wird einmal automatisch repariert:
 * Service Worker abmelden, App-Zwischenspeicher leeren, neu laden. Gespeicherte Daten
 * (Entwurf, Revisionen, Einstellungen) bleiben unberührt.
 */
(function () {
    'use strict';

    var REPAIR_KEY = 'arbeitsSafe_bootRepair';
    // Offline-Modus (js/appearance.js): Reparatur lädt aus dem Netz, daher nie automatisch.
    var OFFLINE_KEY = 'arbeitsSafe_offline';
    var REPAIR_PAUSE_MS = 10 * 60 * 1000; // höchstens eine automatische Reparatur je 10 Minuten
    var GRACE_MS = 4000;
    var state = 'waiting'; // waiting | ok | failed

    window.__arbeitssafeBoot = function () {
        state = 'ok';
        var box = document.getElementById('bootFail');
        if (box) box.remove();
    };

    function lastRepair() {
        try { return Number(localStorage.getItem(REPAIR_KEY)) || 0; } catch (e) { return 0; }
    }

    function offlineMode() {
        try { return localStorage.getItem(OFFLINE_KEY) === 'true'; } catch (e) { return false; }
    }

    // Ausdrückliche Reparatur hebt den Offline-Modus auf (dessen Merker-Cache wird unten mit gelöscht).
    function repair() {
        try {
            localStorage.setItem(REPAIR_KEY, String(Date.now()));
            localStorage.removeItem(OFFLINE_KEY);
        } catch (e) { /* privat */ }
        var tasks = [];
        if ('serviceWorker' in navigator) {
            tasks.push(navigator.serviceWorker.getRegistrations().then(function (regs) {
                return Promise.all(regs.map(function (r) { return r.unregister(); }));
            }));
        }
        if (window.caches) {
            tasks.push(caches.keys().then(function (keys) {
                return Promise.all(keys.filter(function (k) { return k.indexOf('arbeitssafe-') === 0; })
                    .map(function (k) { return caches.delete(k); }));
            }));
        }
        var reload = function () { location.reload(); };
        Promise.all(tasks).then(reload, reload);
        setTimeout(reload, 3000); // falls eine der Aufräumaktionen hängt
    }

    function button(label, cls, onClick) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn ' + cls;
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
    }

    function showFailure(offline, locked) {
        if (document.getElementById('bootFail') || !document.body) return;
        var box = document.createElement('div');
        box.id = 'bootFail';
        box.className = 'boot-overlay';
        box.setAttribute('role', 'alertdialog');
        box.setAttribute('aria-labelledby', 'bootFailTitle');
        var inner = document.createElement('div');
        inner.className = 'state-box';
        var title = document.createElement('p');
        title.id = 'bootFailTitle';
        title.className = 'state-title';
        title.textContent = 'ArbeitsSafe konnte nicht gestartet werden';
        var text = document.createElement('p');
        text.className = 'state-text';
        text.textContent = offline
            ? 'Die App-Dateien sind unvollständig und es besteht keine Internetverbindung. Bitte mit Internetverbindung erneut versuchen.'
            : locked
            ? 'Die App-Dateien sind unvollständig. Der Offline-Modus verhindert eine automatische Reparatur. „App reparieren“ hebt ihn auf und lädt die App neu herunter. Ihre gespeicherten Daten bleiben erhalten.'
            : 'Die App-Dateien sind unvollständig, vermutlich nach einem abgebrochenen Update. „App reparieren“ lädt sie neu herunter. Ihre gespeicherten Daten bleiben erhalten.';
        inner.append(title, text,
            button('App reparieren', 'btn--primary', repair),
            button('Neu laden', 'btn--ghost', function () { location.reload(); }));
        box.append(inner);
        document.body.append(box);
    }

    function fail() {
        if (state !== 'waiting') return;
        state = 'failed';
        var offline = navigator.onLine === false;
        var locked = offlineMode();
        if (!offline && !locked && Date.now() - lastRepair() > REPAIR_PAUSE_MS) repair();
        else showFailure(offline, locked);
    }

    // Ladefehler eines Moduls (Ereignis am <script>) oder Fehler beim Auswerten (eigene Datei).
    window.addEventListener('error', function (e) {
        if (state !== 'waiting') return;
        var t = e.target;
        var ownScript = t && t.tagName === 'SCRIPT' && String(t.src).indexOf(location.origin) === 0;
        var ownFile = e.filename && e.filename.indexOf(location.origin) === 0;
        if (ownScript || ownFile) fail();
    }, true);

    // Module laufen vor DOMContentLoaded; kurze Nachfrist für abweichende Browser.
    document.addEventListener('DOMContentLoaded', function () {
        if (state === 'waiting') setTimeout(fail, GRACE_MS);
    });
})();
