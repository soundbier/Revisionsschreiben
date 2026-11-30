/**
 * Revisionsbogen — Zuordnung von Textbausteinen (gesetze.csv) zu Fragen
 *
 * Zwei Ebenen:
 *  1. Standard-Zuordnung, ausgeliefert mit der App (src/data/bausteine-zuordnung.json)
 *  2. Lokale Abweichungen des Nutzers in localStorage: { [itemId]: { add: key[], remove: key[] } }
 *     (im Arbeitsspeicher zwischengespeichert; eine Zuordnungsansicht fragt sie hundertfach ab)
 * Wirksam ist: (Standard − remove) ∪ add. So kommen neue Standard-Zuordnungen mit jedem
 * Update an, ohne eigene Anpassungen zu überschreiben.
 *
 * Der Schlüssel ist inhaltlich (Gesetz|Paragraf|Absatz|Titel), damit die
 * Zuordnung auch nach Änderungen an der Reihenfolge der CSV bestehen bleibt.
 */

import { loadGesetze, bausteinKey } from '../gesetze.js';

export { bausteinKey };

export const STANDARD_URL = 'src/data/bausteine-zuordnung.json';
const LS_KEY = 'arbeitsSafe_bogen_bausteine';

const hatBaustein = e => !!(e.mangelVorgefunden || e.rechtsgrundlage || e.handlungsaufforderung);

let bausteine = null;
let byKey = new Map();
let standard = {};

const isStrArray = v => Array.isArray(v) && v.every(s => typeof s === 'string');

/** Prüft die Standard-Zuordnung (auch im Build-Check genutzt). */
export function parseStandard(json) {
    const map = json?.zuordnung;
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('"zuordnung" fehlt oder ist kein Objekt.');
    for (const [id, keys] of Object.entries(map)) {
        if (!isStrArray(keys)) throw new Error(`"${id}": Liste von Schlüsseln erwartet.`);
    }
    return map;
}

async function loadStandard() {
    try {
        const res = await fetch(STANDARD_URL);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        standard = parseStandard(await res.json());
    } catch (e) {
        console.warn('Standard-Zuordnung der Textbausteine nicht geladen:', e);
        standard = {};
    }
}

/** Lädt alle Einträge der Standard-Datenbank, die einen Textbaustein besitzen, sowie die Standard-Zuordnung. */
export async function loadBausteine() {
    if (bausteine) return bausteine;
    const [{ data }] = await Promise.all([loadGesetze(), loadStandard()]);
    bausteine = data.filter(hatBaustein).map(e => ({ ...e, key: bausteinKey(e) }));
    byKey = new Map(bausteine.map(b => [b.key, b]));
    return bausteine;
}

export const findBaustein = key => byKey.get(key) || null;

/* --- Lokale Abweichungen --- */

let lokalCache = null;
if (typeof window !== 'undefined') window.addEventListener('storage', e => { if (e.key === LS_KEY || e.key === null) lokalCache = null; });

/** Nur lesen; zum Ändern editLokal() verwenden. */
function getLokal() {
    if (!lokalCache) lokalCache = leseLokal();
    return lokalCache;
}

/** Ändert eine Kopie und speichert sie. */
function editLokal(fn) {
    const map = structuredClone(getLokal());
    fn(map);
    saveLokal(map);
}

function leseLokal() {
    let parsed;
    try { parsed = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; }
    if (!parsed || typeof parsed !== 'object') return {};
    const out = {};
    for (const [id, v] of Object.entries(parsed)) {
        // Altes Format (vor der Standard-Zuordnung): { itemId: key[] } → eigene Ergänzungen
        if (Array.isArray(v)) out[id] = { add: v.filter(k => typeof k === 'string'), remove: [] };
        else if (v && typeof v === 'object') out[id] = { add: isStrArray(v.add) ? v.add : [], remove: isStrArray(v.remove) ? v.remove : [] };
    }
    return out;
}

function saveLokal(map) {
    for (const [id, v] of Object.entries(map)) if (!v.add.length && !v.remove.length) delete map[id];
    lokalCache = null;
    try { localStorage.setItem(LS_KEY, JSON.stringify(map)); } catch (e) { console.error('Zuordnung nicht gespeichert:', e); }
}

const std = itemId => standard[itemId] || [];

/** Wirksame Zuordnung einer Frage. */
export function zugeordnet(itemId) {
    const l = getLokal()[itemId];
    if (!l) return [...std(itemId)];
    const list = std(itemId).filter(k => !l.remove.includes(k));
    for (const k of l.add) if (!list.includes(k)) list.push(k);
    return list;
}

export const istStandard = (itemId, key) => std(itemId).includes(key);

/** Weicht die Zuordnung dieser Frage (oder irgendeiner, ohne itemId) vom Standard ab? */
export function weichtAb(itemId) {
    const lokal = getLokal();
    return itemId ? !!lokal[itemId] : Object.keys(lokal).length > 0;
}

export function zuordnen(itemId, key) {
    editLokal(map => {
        const l = map[itemId] || (map[itemId] = { add: [], remove: [] });
        if (l.remove.includes(key)) l.remove = l.remove.filter(k => k !== key);
        else if (!istStandard(itemId, key) && !l.add.includes(key)) l.add.push(key);
    });
}

export function entfernen(itemId, key) {
    editLokal(map => {
        const l = map[itemId] || (map[itemId] = { add: [], remove: [] });
        l.add = l.add.filter(k => k !== key);
        if (istStandard(itemId, key) && !l.remove.includes(key)) l.remove.push(key);
    });
}

/** Setzt eine Frage (oder alle, ohne itemId) auf die Standard-Zuordnung zurück. */
export function zuruecksetzen(itemId) {
    if (!itemId) { saveLokal({}); return; }
    editLokal(map => { delete map[itemId]; });
}

/** Wirksame Zuordnung aller Fragen im Format der Standard-Datei (zum Übernehmen als neuer Standard). */
export function exportZuordnung(itemIds) {
    const zuordnung = {};
    for (const id of itemIds) {
        const list = zugeordnet(id);
        if (list.length) zuordnung[id] = list;
    }
    return { version: 1, zuordnung };
}

/**
 * Vorbelegung einer Feststellung aus den zugeordneten Bausteinen.
 * Nur leere Felder werden gefüllt; Zuordnungen auf nicht mehr vorhandene Bausteine werden ignoriert.
 * Prüfpunkt ohne eigene Zuordnung (elternId gesetzt): Bausteine der Frage.
 */
export function vorbelegen(fs, itemId, elternId) {
    let keys = zugeordnet(itemId);
    if (!keys.length && elternId) keys = zugeordnet(elternId);
    const list = keys.map(findBaustein).filter(Boolean);
    if (!list.length) return false;
    const join = k => list.map(b => b[k]).filter(Boolean).join('\n\n');
    if (!fs.feststellung) fs.feststellung = join('mangelVorgefunden');
    if (!fs.rechtsgrundlageText) fs.rechtsgrundlageText = join('rechtsgrundlage');
    if (!fs.massnahme) fs.massnahme = join('handlungsaufforderung');
    return true;
}
