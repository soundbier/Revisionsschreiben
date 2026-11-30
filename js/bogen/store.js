import { normalizeRevisionen } from '../data.js';
import * as kv from '../kv.js';
/**
 * Revisionsbogen — Persistenz (offline-first, IndexedDB über js/kv.js; vor dem ersten Zugriff kv.init() abwarten)
 *
 * Revision = {
 *   id, bogenId, bogenVersion, erstellt, geaendert,   // ISO-Zeitstempel
 *   kopfdaten:  { [kopfdatenId]: Wert },
 *   antworten:  { [itemId | feldId | <item>_pN | <item>_bemerkung]: Wert },
 *   abschnitteEntfallen: { [abschnittId]: true },
 *   feststellungen: { [itemId]: Feststellung },       // siehe auswertung.js
 *   position: { page, item }                          // zuletzt bearbeitete Stelle
 * }
 */

const LS_KEY = 'arbeitsSafe_revisionen';
const LS_ACTIVE = 'arbeitsSafe_revision_aktiv';

/* --- Aufbewahrungsfrist (Einstellung in der Haupt-App) --- */

export const RETENTION_KEY = 'arbeitsSafe_aufbewahrung';
export const RETENTION_OPTIONS = [30, 90, 180, 365];
const RETENTION_DEFAULT = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export function retentionDays() {
    const days = Number(localStorage.getItem(RETENTION_KEY));
    return RETENTION_OPTIONS.includes(days) ? days : RETENTION_DEFAULT;
}

/** Länger als die Aufbewahrungsfrist nicht geändert? */
export function istAbgelaufen(rev, days = retentionDays(), now = Date.now()) {
    const stand = Date.parse(rev.geaendert || rev.erstellt);
    return Number.isFinite(stand) && now - stand > days * DAY_MS;
}

let cache = null;
// Zuletzt von diesem Tab gelesener bzw. geschriebener Stand (JSON). Solange der Speicher ihn noch enthält,
// hat kein anderer Tab etwas geändert: Zusammenführen (Parsen aller Revisionen) entfällt beim Autosave.
let lastJson = null;
// Seit dem letzten Schreiben geänderte bzw. gelöschte Revisionen dieses Tabs.
const dirty = new Set();
const deleted = new Set();
let onExternal = null;

/** Früher erfasste personenbezogene Felder (Namen, Kontaktdaten) – werden beim Laden entfernt. */
const ENTFERNTE_KOPF = ['tel', 'email', 'gp_sifa', 'gp_interessenvertretung', 'gp_umweltschutzbeauftragte',
    'gp_betriebsarzt', 'gp_sibe', 'gf_name', 'betreiber52_name', 'bg_vertreter'];
const ENTFERNTE_ANTWORTEN = ['c_gb_mitwirkende', 'bi_verantwortliche_person'];

function bereinigen(list) {
    let changed = false;
    for (const r of list) {
        for (const k of ENTFERNTE_KOPF) if (r.kopfdaten && k in r.kopfdaten) { delete r.kopfdaten[k]; changed = true; }
        for (const k of ENTFERNTE_ANTWORTEN) {
            if (r.antworten && typeof r.antworten[k] === 'string') { delete r.antworten[k]; changed = true; }
        }
    }
    return changed;
}

function readDisk() {
    const raw = kv.get(LS_KEY);
    const list = normalizeRevisionen(JSON.parse(raw || '[]'));
    lastJson = raw;
    return list;
}

function readAll() {
    if (cache) return cache;
    try {
        cache = readDisk();
        if (bereinigen(cache)) { cache.forEach(r => dirty.add(r.id)); writeAll(); }
    } catch (e) {
        console.error('Revisionen konnten nicht gelesen werden:', e);
        cache = [];
    }
    return cache;
}

/** Inhalt von `src` in `dst` übernehmen, ohne die Objektidentität zu ändern (offene Revision bleibt gültig). */
function assignInPlace(dst, src) {
    Object.keys(dst).forEach(k => { if (!(k in src)) delete dst[k]; });
    Object.assign(dst, src);
    return dst;
}

/**
 * Stand auf dem Datenträger mit diesem Tab zusammenführen:
 * eigene Änderungen (dirty/deleted) gewinnen, alles andere kommt vom Datenträger.
 * So überschreibt ein Tab nicht die Revisionen eines anderen.
 */
function merge(disk) {
    const mine = new Map((cache || []).map(r => [r.id, r]));
    const out = [];
    const seen = new Set();
    for (const r of disk) {
        if (!r?.id || deleted.has(r.id) || seen.has(r.id)) continue;
        seen.add(r.id);
        const m = mine.get(r.id);
        out.push(m ? (dirty.has(r.id) ? m : assignInPlace(m, r)) : r);
    }
    for (const id of dirty) if (!seen.has(id) && mine.has(id)) out.push(mine.get(id));
    if (cache) cache.splice(0, cache.length, ...out);
    else cache = out;
    return cache;
}

function writeAll() {
    try {
        let list = cache;
        if (!cache || kv.get(LS_KEY) !== lastJson) {
            let disk;
            // Beschädigt: eigener Stand gilt (auch nicht geänderte Revisionen bleiben erhalten).
            try { disk = readDisk(); } catch { disk = cache || []; }
            list = merge(disk);
        }
        const json = JSON.stringify(list);
        kv.set(LS_KEY, json).catch(() => { /* über kv.onError gemeldet */ });
        lastJson = json;
        dirty.clear();
        deleted.clear();
        return true;
    } catch (e) {
        console.error('Revisionen konnten nicht gespeichert werden:', e);
        return false;
    }
}

/** Änderungen aus anderen Tabs (oder Wiederherstellung einer Sicherung) übernehmen. */
export function setExternalChangeListener(fn) { onExternal = fn; }

kv.onChange(keys => {
    if (!keys.includes(LS_KEY) || !cache) return;
    try { merge(readDisk()); } catch { return; }
    onExternal?.();
});

// Asynchroner Schreibfehler (z. B. Speicher voll): alles erneut vormerken, Fehler anzeigen.
kv.onError(key => {
    if (key !== LS_KEY || !cache) return;
    cache.forEach(r => dirty.add(r.id));
    onSaved?.(false);
});

/** Browser bitten, die Daten nicht automatisch zu löschen (z. B. Safari nach 7 Tagen). */
export async function requestPersistence() {
    try {
        if (!navigator.storage?.persist) return null;
        if (await navigator.storage.persisted()) return true;
        return await navigator.storage.persist();
    } catch {
        return null;
    }
}

/** Alle Revisionen im Format der App-Sicherung (Notfall-Export, auch wenn der Speicher voll ist). */
export function sicherungsDaten() {
    return { [LS_KEY]: JSON.stringify(readAll()) };
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `rev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
const now = () => new Date().toISOString();
const lokalDatum = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function listRevisionen() {
    return [...readAll()].sort((a, b) => (b.geaendert || '').localeCompare(a.geaendert || ''));
}

export function getRevision(id) {
    return readAll().find(r => r.id === id) || null;
}

export function createRevision(def) {
    const rev = {
        id: newId(),
        bogenId: def.meta.id,
        bogenVersion: def.meta.version,
        erstellt: now(),
        geaendert: now(),
        // Datum und Beginn beim Anlegen vorbelegen (lokale Zeit).
        kopfdaten: { datum: lokalDatum(), uhrzeit_start: new Date().toTimeString().slice(0, 5) },
        antworten: {},
        abschnitteEntfallen: {},
        feststellungen: {}
    };
    readAll().push(rev);
    dirty.add(rev.id);
    writeAll();
    return rev;
}

export function duplicateRevision(id) {
    const src = getRevision(id);
    if (!src) return null;
    const copy = { ...structuredClone(src), id: newId(), erstellt: now(), geaendert: now() };
    delete copy.position;
    readAll().push(copy);
    dirty.add(copy.id);
    writeAll();
    return copy;
}

export function deleteRevisions(ids) {
    const drop = new Set(ids);
    const list = readAll();
    const rest = list.filter(r => !drop.has(r.id));
    if (rest.length === list.length) return false;
    list.splice(0, list.length, ...rest);
    ids.forEach(id => { deleted.add(id); dirty.delete(id); });
    if (drop.has(getActiveId())) setActiveId(null);
    return writeAll();
}

/* --- Autosave (entprellt) --- */

let timer = null;
let onSaved = null;

export function setSaveListener(fn) { onSaved = fn; }

/** Änderung vormerken. `inhalt = false` (z. B. nur Position): Änderungsdatum bleibt (Aufbewahrungsfrist). */
export function touch(rev, inhalt = true) {
    if (inhalt) rev.geaendert = now();
    dirty.add(rev.id);
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
}

/** Zuletzt bearbeitete Stelle merken (Abschnitt und Frage), ohne das Änderungsdatum zu setzen. */
export function setPosition(rev, page, item = null) {
    const p = rev.position || {};
    if (p.page === page && p.item === item) return;
    rev.position = { page, item };
    touch(rev, false);
}

export function flush() {
    clearTimeout(timer);
    timer = null;
    const ok = writeAll();
    onSaved?.(ok);
    return ok;
}

export const hasPendingSave = () => timer !== null || dirty.size > 0;

/* --- zuletzt geöffnete Revision --- */

export function getActiveId() {
    try { return localStorage.getItem(LS_ACTIVE); } catch { return null; }
}

export function setActiveId(id) {
    try {
        if (id) localStorage.setItem(LS_ACTIVE, id);
        else localStorage.removeItem(LS_ACTIVE);
    } catch { /* ignorieren */ }
}
