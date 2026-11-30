/**
 * Absicherung im laufenden Betrieb:
 * - safeSet: speichern (localStorage bzw. IndexedDB für große Datensätze), ohne dass ein voller/gesperrter Speicher die Aktion abbricht
 * - installErrorGuard: unerwartete Fehler nach dem Start abfangen, Daten sichern, Hinweis zeigen
 */
import { showToast } from './ui.js';
import * as kv from './kv.js';

const SPEICHER_FEHLER = 'Speichern fehlgeschlagen – Gerätespeicher voll oder gesperrt. Bitte Sicherung exportieren.';

let lastToast = 0;
function notify(msg) {
    const t = Date.now();
    if (t - lastToast < 10000) return; // keine Meldungsflut
    lastToast = t;
    try { showToast(msg, 'error', { duration: 6000 }); } catch { /* DOM noch nicht bereit */ }
}

/** @returns {boolean} true, wenn gespeichert */
export function safeSet(key, value) {
    try {
        // Große Datensätze gehen über kv (IndexedDB); asynchrone Fehler meldet kv.onError.
        kv.set(key, value).catch(() => {});
        return true;
    } catch (e) {
        console.error(`Speichern von "${key}" fehlgeschlagen:`, e);
        notify(SPEICHER_FEHLER);
        return false;
    }
}

kv.onError(() => notify(SPEICHER_FEHLER));

// Fremde Skripte (Browser-Erweiterungen) und harmlose Browser-Meldungen ignorieren.
const harmlos = msg => /ResizeObserver loop|Script error\.?$/i.test(msg || '');
const eigeneDatei = file => !file || file.startsWith(location.origin);

/** @param {() => void} onError z. B. ausstehende Änderungen sofort speichern */
export function installErrorGuard(onError) {
    const handle = (err, file) => {
        const msg = err?.message || String(err ?? '');
        if (harmlos(msg) || !eigeneDatei(file)) return;
        console.error('Unerwarteter Fehler:', err);
        try { onError?.(); } catch (e) { console.error('Sichern nach Fehler fehlgeschlagen:', e); }
        notify('Ein unerwarteter Fehler ist aufgetreten. Ihre Eingaben wurden gesichert – bei Problemen die Seite neu laden.');
    };
    window.addEventListener('error', e => handle(e.error || e.message, e.filename));
    window.addEventListener('unhandledrejection', e => handle(e.reason));
}

/* --- Speicherplatz --- */

// localStorage fasst je nach Browser ca. 5 MB. Safari zählt UTF-16 (2 Byte je Zeichen),
// daher konservativ 2,5 Mio. Zeichen (Schlüssel + Werte) als Obergrenze annehmen.
// Die großen Datensätze liegen in IndexedDB; deren Belegung meldet der Browser selbst.
export const SPEICHER_LIMIT = 2_500_000;
const WARN_AB = 0.8;
const KRITISCH_AB = 0.95;
const WARN_KEY = 'arbeitsSafe_speicherwarnung';

function lsZeichen() {
    let used = 0;
    for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        used += k.length + (localStorage.getItem(k)?.length || 0);
    }
    return used;
}

/**
 * Belegung: der knappere der beiden Speicher bestimmt den Anteil.
 * @returns {Promise<{ratio:number, text:string}|null>}
 */
export async function speicherNutzung() {
    let ls;
    try { ls = lsZeichen(); } catch { return null; }
    const lsRatio = Math.min(ls / SPEICHER_LIMIT, 1);
    const est = kv.usesIndexedDb() ? await kv.schaetzung() : null;
    const idbRatio = est ? Math.min(est.usage / est.quota, 1) : 0;
    const ratio = Math.max(lsRatio, idbRatio);
    const mb = n => (n / 1e6).toLocaleString('de-DE', { maximumFractionDigits: n < 1e7 ? 1 : 0 });
    const text = est
        ? `${Math.round(ratio * 100)} % belegt (${mb(est.usage)} von ${mb(est.quota)} MB)`
        : `${Math.round(ratio * 100)} % belegt (${mb(ls)} von ${mb(SPEICHER_LIMIT)} Mio. Zeichen)`;
    return { ratio, text };
}

export const speicherText = n => (n ? n.text : 'Speicherbelegung unbekannt');

let lastCheck = 0;
/**
 * Warnt ab 80 % (einmal je Sitzung und Stufe), damit vor dem Vollaufen exportiert/gelöscht wird.
 * @param {boolean} force Drosselung (30 s) umgehen
 */
export async function pruefeSpeicher(force = false) {
    const t = Date.now();
    if (!force && t - lastCheck < 30000) return null;
    lastCheck = t;
    const n = await speicherNutzung();
    if (!n || n.ratio < WARN_AB) return n;
    const stufe = n.ratio >= KRITISCH_AB ? 'kritisch' : 'warn';
    let gewarnt = null;
    try { gewarnt = sessionStorage.getItem(WARN_KEY); } catch { /* privat */ }
    if (gewarnt === stufe || (gewarnt === 'kritisch' && stufe === 'warn')) return n;
    try { sessionStorage.setItem(WARN_KEY, stufe); } catch { /* privat */ }
    const msg = stufe === 'kritisch'
        ? `Gerätespeicher fast voll (${Math.round(n.ratio * 100)} %) – neue Eingaben können verloren gehen. Jetzt Sicherung exportieren und alte Revisionen löschen.`
        : `Gerätespeicher zu ${Math.round(n.ratio * 100)} % belegt – bitte Sicherung exportieren und nicht mehr benötigte Revisionen löschen.`;
    try { showToast(msg, 'error', { duration: 8000 }); } catch { /* DOM noch nicht bereit */ }
    return n;
}
