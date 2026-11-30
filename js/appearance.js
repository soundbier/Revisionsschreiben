/**
 * Gemeinsame Einstellungen aller Seiten (Darstellung, Rechtschreibprüfung, Sicherheitsabfragen).
 * Geändert werden die Werte in js/app.js.
 */

export const THEME_KEY = 'arbeitsSafe_theme';
export const FONTSIZE_KEY = 'arbeitsSafe_fontsize';
export const SPELLCHECK_KEY = 'arbeitsSafe_spellcheck';
export const CONFIRM_DELETE_KEY = 'arbeitsSafe_confirmdelete';
/** Nutzungshinweise bestätigt (Voraussetzung für den Revisionsbogen). */
export const LEGAL_KEY = 'arbeitsSafe_legal_accepted_v2';
/** Offline-Modus: keine Updates, keine Downloads – die App läuft nur mit der installierten Version. */
export const OFFLINE_KEY = 'arbeitsSafe_offline';
/** Merker für den Service Worker (kennt kein localStorage): Existiert dieser Cache, ist gesperrt. */
export const OFFLINE_CACHE = 'arbeitssafe-offline';

const lies = key => { try { return localStorage.getItem(key); } catch { return null; } };

export const themePref = () => lies(THEME_KEY) || 'system';
export const fontSizePref = () => lies(FONTSIZE_KEY) || 'normal';
export const spellcheckEnabled = () => lies(SPELLCHECK_KEY) !== 'false';
export const confirmDeleteEnabled = () => lies(CONFIRM_DELETE_KEY) !== 'false';
export const offlineEnabled = () => lies(OFFLINE_KEY) === 'true';
/** Offline-Modus lässt sich nur mit Service Worker durchsetzen. */
export const offlineSupported = () => 'serviceWorker' in navigator && typeof caches !== 'undefined';

/** Merker des Service Workers an die Einstellung angleichen (Einstellung ist maßgeblich). */
export async function syncOfflineMarker(enabled = offlineEnabled()) {
    if (typeof caches === 'undefined') return;
    if (enabled) await caches.open(OFFLINE_CACHE);
    else await caches.delete(OFFLINE_CACHE);
}

/** 'light' | 'dark'; „system“ (und Unbekanntes) folgt dem Betriebssystem. */
export const resolveTheme = pref => (pref === 'light' || pref === 'dark' ? pref
    : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

/**
 * Rechtschreibprüfung in Freitexten. Das Attribut vererbt sich auf alle Eingabefelder
 * ohne eigene Angabe; Felder für Namen und Kontaktdaten setzen spellcheck="false".
 */
export function applySpellcheck(enabled = spellcheckEnabled()) {
    document.documentElement.spellcheck = enabled;
}

/** Darstellung für Revisionsbogen und rechtliche Seiten übernehmen. */
export function applyAppearance() {
    document.documentElement.dataset.theme = resolveTheme(themePref());
    document.documentElement.dataset.fontsize = fontSizePref();
    applySpellcheck();
}
