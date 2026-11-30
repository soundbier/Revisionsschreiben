/**
 * Gemeinsamer Loader für gesetze.csv (Hauptseite und Revisionsbogen).
 * Die Standard-Datenbank kommt vorab geparst als gesetze.json.
 * Eigene CSVs werden geparst; das Ergebnis wird je Tab in sessionStorage zwischengespeichert
 * (Schlüssel: Prüfsumme des CSV-Texts), damit ein Seitenwechsel nicht erneut parst.
 */
import { parseCSV, fnv1a, bausteinKey } from './data.js';
import * as kv from './kv.js';

const CACHE_KEY = 'arbeitsSafe_gesetzeCache';
// Erhöhen, sobald parseCSV andere Daten liefert (z. B. andere IDs) – sonst gilt der alte Sitzungs-Cache weiter.
const CACHE_VERSION = 2;
/** Vom Nutzer hochgeladene (bearbeitete) CSV – ersetzt dauerhaft die ausgelieferte gesetze.csv. */
export const CUSTOM_KEY = 'arbeitsSafe_customCsv';

const checksum = text => `${text.length}:${fnv1a(text)}`;

/** Parst CSV-Text; nutzt den Sitzungs-Cache, falls der Text unverändert ist. */
export function parseGesetze(text) {
    const sum = checksum(text);
    try {
        const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
        if (cached?.v === CACHE_VERSION && cached.sum === sum && Array.isArray(cached.data)) return cached.data;
    } catch { /* privat / kaputt */ }
    const data = parseCSV(text);
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ v: CACHE_VERSION, sum, data })); } catch { /* Quota */ }
    return data;
}

/** Liefert die gespeicherte eigene CSV ({ name, text }) oder null. */
export function getCustomCsv() {
    try {
        const c = JSON.parse(kv.get(CUSTOM_KEY) || 'null');
        if (c && typeof c.text === 'string' && c.text.trim()) return { name: c.name || 'gesetze.csv', text: c.text };
    } catch { /* privat / kaputt */ }
    return null;
}

/** Speichert eine eigene CSV dauerhaft. Wird bei Speichermangel abgelehnt. */
export function saveCustomCsv(name, text) {
    return kv.set(CUSTOM_KEY, JSON.stringify({ name, text, gespeichert: new Date().toISOString() }));
}

export function clearCustomCsv() {
    kv.remove(CUSTOM_KEY).catch(() => { /* gemeldet */ });
}

/* --- Eigene Textbausteine (nur auf diesem Gerät) --- */

/** Bearbeitete Textbausteine: { [bausteinKey]: { texte: {feld: text}, std: {feld: text} } } (std = Standard beim Bearbeiten). */
export const TEXTE_KEY = 'arbeitsSafe_bausteinTexte';
export const BAUSTEIN_FELDER = ['mangelVorgefunden', 'rechtsgrundlage', 'handlungsaufforderung'];
export { bausteinKey };

export function getBausteinTexte() {
    try {
        const m = JSON.parse(kv.get(TEXTE_KEY) || '{}');
        return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
    } catch { return {}; }
}

/** Wirft synchron bei vollem Rückfall-Speicher; das Promise meldet Fehler beim Schreiben in IndexedDB. */
function saveBausteinTexte(map) {
    return kv.set(TEXTE_KEY, Object.keys(map).length ? JSON.stringify(map) : null);
}

/** Standardtexte eines (ggf. überlagerten) Eintrags. */
export const standardTexte = e => e._std || Object.fromEntries(BAUSTEIN_FELDER.map(f => [f, e[f] || '']));

/** Überlagert die Datenbank mit den eigenen Texten (idempotent). Markiert e._eigen und e._stdGeaendert. */
export function applyBausteinTexte(data) {
    const map = getBausteinTexte();
    for (const e of data) {
        const std = standardTexte(e);
        const o = map[bausteinKey(e)];
        Object.assign(e, std);
        delete e._std; delete e._eigen; delete e._stdGeaendert;
        if (!o?.texte) continue;
        e._std = std;
        e._eigen = true;
        for (const f of BAUSTEIN_FELDER) if (typeof o.texte[f] === 'string') e[f] = o.texte[f];
        e._stdGeaendert = !!o.std && BAUSTEIN_FELDER.some(f => (o.std[f] || '') !== (std[f] || ''));
    }
    return data;
}

/** Speichert eigene Texte eines Eintrags; identisch mit dem Standard → eigene Fassung wird entfernt. */
export function setBausteinText(e, texte) {
    const std = standardTexte(e);
    const map = getBausteinTexte();
    const key = bausteinKey(e);
    if (BAUSTEIN_FELDER.every(f => (texte[f] || '') === (std[f] || ''))) delete map[key];
    else map[key] = { texte: Object.fromEntries(BAUSTEIN_FELDER.map(f => [f, texte[f] || ''])), std, geaendert: new Date().toISOString() };
    return saveBausteinTexte(map);
}

export function resetBausteinText(e) {
    const map = getBausteinTexte();
    delete map[bausteinKey(e)];
    return saveBausteinTexte(map);
}

export function resetAlleBausteinTexte() {
    return kv.remove(TEXTE_KEY);
}

/** Prüft, ob geparste Daten wie eine Gesetze-CSV aussehen. */
export const isValidGesetze = data => Array.isArray(data) && data.some(e => e.gesetzKuerzel && (e.inhalt || e.mangelVorgefunden));

/**
 * Lädt die Datenbank: bevorzugt die eigene CSV des Nutzers, sonst gesetze.csv.
 * Liefert { text, data, custom, name }.
 */
export async function loadGesetze(fetchOpts = {}) {
    const custom = getCustomCsv();
    if (custom) {
        const data = parseGesetze(custom.text);
        if (isValidGesetze(data)) return { text: custom.text, data: applyBausteinTexte(data), custom: true, name: custom.name };
    }
    // Standard-Datenbank: vorab geparst (gesetze.json) – kein CSV-Parsen, keine Prüfsumme.
    try {
        const res = await fetch('gesetze.json', fetchOpts);
        if (res.ok) {
            const data = await res.json();
            if (isValidGesetze(data)) return { text: null, data: applyBausteinTexte(data), custom: false, name: 'gesetze.csv' };
        }
    } catch { /* Rückfall auf CSV */ }
    const text = await fetchStandardCsv(fetchOpts);
    return { text, data: applyBausteinTexte(parseCSV(text)), custom: false, name: 'gesetze.csv' };
}

/** Lädt den Rohtext der ausgelieferten gesetze.csv (z. B. für den Download). */
export async function fetchStandardCsv(fetchOpts = {}) {
    const res = await fetch('gesetze.csv', fetchOpts);
    if (!res.ok) throw new Error(`gesetze.csv konnte nicht geladen werden (HTTP ${res.status}).`);
    return res.text();
}
