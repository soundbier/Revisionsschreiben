/**
 * Ablage der großen Datensätze (Revisionen, Entwurf, eigene CSV, eigene Textbausteine) in IndexedDB.
 *
 * - init() lädt alle Werte einmal in den Arbeitsspeicher; danach lesen get()/set() synchron
 *   wie bisher bei localStorage. set() schreibt sofort in IndexedDB (eine Transaktion je Aufruf).
 * - Beim ersten Start werden vorhandene localStorage-Daten übernommen und erst nach
 *   erfolgreichem Schreiben in IndexedDB aus localStorage entfernt.
 * - Andere Tabs erfahren Änderungen über BroadcastChannel (ersetzt das storage-Ereignis).
 * - Ohne IndexedDB (z. B. manche private Fenster) bleibt alles in localStorage. Hat IndexedDB auf
 *   dem Gerät schon funktioniert und antwortet jetzt nicht, scheitert init() (KvUnavailableError),
 *   statt mit leerem Stand zu starten.
 *
 * Kleine Einstellungen bleiben in localStorage (werden vor dem Laden synchron gebraucht).
 */

export const BIG_KEYS = ['arbeitsSafe_revisionen', 'arbeitsSafe_revisionsSchreiben', 'arbeitsSafe_customCsv', 'arbeitsSafe_bausteinTexte'];
const isBig = k => BIG_KEYS.includes(k);

const DB_NAME = 'arbeitssafe';
const STORE = 'kv';

const mem = new Map();
let db = null;          // null: Rückfall auf localStorage
let initPromise = null;
const changeListeners = new Set();
const errorListeners = new Set();
let pending = 0;
let idleWaiters = [];
const channel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('arbeitssafe-kv') : null;

const req = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const txDone = tx => new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new DOMException('Transaktion abgebrochen', 'AbortError'));
});

// Nach einem Update/Neuladen antwortet IndexedDB in WebKit gelegentlich nicht (weder Erfolg noch
// Fehler). Ohne Zeitlimit bliebe der Start dann endlos hängen.
const OPEN_TIMEOUT_MS = 4000;
const READ_TIMEOUT_MS = 4000;
const ATTEMPTS = 2;

/** Merker: IndexedDB hat auf diesem Gerät schon funktioniert (dann nie still leer starten). */
export const IDB_FLAG = 'arbeitssafe:idb';

/** IndexedDB hält vermutlich Daten, ist aber gerade nicht lesbar. */
export class KvUnavailableError extends Error {
    constructor(cause) {
        super('Gespeicherte Daten (IndexedDB) nicht lesbar');
        this.name = 'KvUnavailableError';
        this.cause = cause;
    }
}

const withTimeout = (promise, ms, msg) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(msg)), ms);
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
});

function openDb() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB nicht verfügbar')); return; }
        let settled = false;
        let timer = null;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(value);
        };
        const r = indexedDB.open(DB_NAME, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE);
        r.onsuccess = () => {
            if (settled) { r.result.close(); return; } // zu spät geantwortet: Verbindung nicht offen lassen
            finish(resolve, r.result);
        };
        r.onerror = () => finish(reject, r.error);
        r.onblocked = () => finish(reject, new Error('IndexedDB blockiert'));
        timer = setTimeout(() => finish(reject, new Error('IndexedDB antwortet nicht')), OPEN_TIMEOUT_MS);
    });
}

async function readAll(d) {
    const st = d.transaction(STORE, 'readonly').objectStore(STORE);
    const [keys, values] = await Promise.all([req(st.getAllKeys()), req(st.getAll())]);
    const out = new Map();
    keys.forEach((k, i) => { if (typeof values[i] === 'string') out.set(k, values[i]); });
    return out;
}

async function load() {
    let lastError = null;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        let d = null;
        try {
            d = await openDb();
            const werte = await withTimeout(readAll(d), READ_TIMEOUT_MS, 'IndexedDB liest nicht');
            mem.clear();
            werte.forEach((v, k) => mem.set(k, v));
            await withTimeout(migrate(d), READ_TIMEOUT_MS, 'IndexedDB schreibt nicht');
            db = d;
            db.onversionchange = () => { db.close(); db = null; };
            try { localStorage.setItem(IDB_FLAG, '1'); } catch { /* privat */ }
            return;
        } catch (e) {
            lastError = e;
            mem.clear();
            try { d?.close(); } catch { /* bereits geschlossen */ }
        }
    }
    let warGenutzt = false;
    try { warGenutzt = localStorage.getItem(IDB_FLAG) === '1'; } catch { /* privat */ }
    // Nicht mit leerem Stand starten: Änderungen landeten sonst im Rückfall-Speicher und gingen
    // beim nächsten Start (IndexedDB-Stand gewinnt) verloren.
    if (warGenutzt) throw new KvUnavailableError(lastError);
    console.warn('IndexedDB nicht nutzbar – Daten bleiben in localStorage:', lastError);
}

/** localStorage-Bestand übernehmen. IndexedDB-Stand gewinnt, falls beide existieren. */
async function migrate(d) {
    const move = {};
    for (const k of BIG_KEYS) {
        let v = null;
        try { v = localStorage.getItem(k); } catch { /* privat */ }
        if (v !== null && !mem.has(k)) move[k] = v;
    }
    const keys = Object.keys(move);
    if (keys.length) {
        const tx = d.transaction(STORE, 'readwrite');
        keys.forEach(k => tx.objectStore(STORE).put(move[k], k));
        await txDone(tx);
        keys.forEach(k => mem.set(k, move[k]));
    }
    // Erst nach bestätigtem Schreiben aus localStorage entfernen (auch Reste früherer Versuche).
    for (const k of BIG_KEYS) {
        try { if (mem.has(k)) localStorage.removeItem(k); } catch { /* privat */ }
    }
}

/** Einmalig vor dem ersten Lesen aufrufen. */
export function init() {
    if (!initPromise) initPromise = load();
    return initPromise;
}

export const usesIndexedDb = () => !!db;

export function get(key) {
    if (!isBig(key) || !db) {
        try { return localStorage.getItem(key); } catch { return null; }
    }
    return mem.has(key) ? mem.get(key) : null;
}

function reportError(key, e) {
    console.error(`Speichern von "${key}" in IndexedDB fehlgeschlagen:`, e);
    errorListeners.forEach(fn => { try { fn(key, e); } catch { /* ignorieren */ } });
}

function track(promise) {
    pending++;
    return promise.finally(() => {
        if (--pending === 0) { idleWaiters.forEach(fn => fn()); idleWaiters = []; }
    });
}

function write(ops) {
    const tx = db.transaction(STORE, 'readwrite');
    const st = tx.objectStore(STORE);
    ops.forEach(([k, v]) => (v === null ? st.delete(k) : st.put(v, k)));
    return txDone(tx);
}

function broadcast(keys) {
    try { channel?.postMessage({ keys }); } catch { /* ignorieren */ }
}

/**
 * Wert setzen (null löscht). Wirft wie localStorage, wenn der Rückfall-Speicher voll ist;
 * Fehler beim asynchronen Schreiben in IndexedDB melden die onError-Listener.
 * @returns {Promise<void>} erfüllt, sobald der Wert dauerhaft gespeichert ist
 */
export function set(key, value) {
    if (!isBig(key) || !db) {
        if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
        return Promise.resolve();
    }
    const prev = mem.has(key) ? mem.get(key) : null;
    if (value === null) mem.delete(key); else mem.set(key, value);
    return track(write([[key, value]]).then(() => broadcast([key]), e => {
        // Arbeitsspeicher nicht vom Datenträger abweichen lassen, sofern kein neuerer Wert vorliegt.
        if ((mem.has(key) ? mem.get(key) : null) === value) { if (prev === null) mem.delete(key); else mem.set(key, prev); }
        reportError(key, e);
        throw e;
    }));
}

export const remove = key => set(key, null);

/** Wartet, bis alle laufenden Schreibvorgänge abgeschlossen sind. */
export const whenIdle = () => (pending ? new Promise(r => idleWaiters.push(r)) : Promise.resolve());

/**
 * Vor dem Neuladen (z. B. nach einem Update): laufende Schreibvorgänge abwarten (höchstens ms)
 * und die Verbindung schließen, damit beim Entladen keine Transaktion offen bleibt, auf die
 * die neu geladene Seite warten müsste.
 */
export async function schliessen(ms = 2000) {
    await Promise.race([whenIdle(), new Promise(r => setTimeout(r, ms))]);
    try { db?.close(); } catch { /* bereits geschlossen */ }
}

export const onChange = fn => changeListeners.add(fn);
export const onError = fn => errorListeners.add(fn);

if (channel) {
    channel.onmessage = async e => {
        const keys = (e.data?.keys || []).filter(isBig);
        if (!keys.length || !db) return;
        try {
            const tx = db.transaction(STORE, 'readonly');
            const vals = await Promise.all(keys.map(k => req(tx.objectStore(STORE).get(k))));
            keys.forEach((k, i) => (typeof vals[i] === 'string' ? mem.set(k, vals[i]) : mem.delete(k)));
        } catch { return; }
        changeListeners.forEach(fn => { try { fn(keys); } catch (err) { console.error(err); } });
    };
}

/* --- Gesamtbestand (Sicherung, Wiederherstellung, Löschen) --- */

const lsAppKeys = () => {
    try { return Object.keys(localStorage).filter(k => k.startsWith('arbeitsSafe_')); } catch { return []; }
};

/** Alle App-Daten (arbeitsSafe_*) aus beiden Speichern. */
export function alleDaten() {
    const data = {};
    lsAppKeys().forEach(k => { data[k] = localStorage.getItem(k); });
    if (db) mem.forEach((v, k) => { data[k] = v; });
    return data;
}

/**
 * Ersetzt alle App-Daten. Bei einem Fehler wird der vorherige Stand wiederhergestellt.
 * @returns {Promise<boolean>}
 */
export async function ersetzeAlle(neu) {
    await whenIdle();
    const vorher = alleDaten();
    const apply = async data => {
        lsAppKeys().forEach(k => localStorage.removeItem(k));
        const bigOps = [];
        for (const [k, v] of Object.entries(data)) {
            if (db && isBig(k)) bigOps.push([k, v]);
            else localStorage.setItem(k, v);
        }
        if (db) {
            const ops = [...BIG_KEYS.filter(k => !(k in data)).map(k => [k, null]), ...bigOps];
            await write(ops);
            mem.clear();
            bigOps.forEach(([k, v]) => mem.set(k, v));
            broadcast(BIG_KEYS);
        }
    };
    try {
        await apply(neu);
        return true;
    } catch (e) {
        console.error('Wiederherstellen fehlgeschlagen:', e);
        try { await apply(vorher); } catch { /* nichts mehr zu retten */ }
        return false;
    }
}

/** Löscht alle App-Daten aus beiden Speichern (auch wenn init() gescheitert ist). */
export async function loescheAlle() {
    lsAppKeys().forEach(k => { try { localStorage.removeItem(k); } catch { /* privat */ } });
    mem.clear();
    try {
        const d = db || await openDb();
        const tx = d.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).clear();
        await withTimeout(txDone(tx), READ_TIMEOUT_MS, 'IndexedDB schreibt nicht');
        broadcast(BIG_KEYS);
    } catch (e) {
        console.error('IndexedDB konnte nicht geleert werden:', e);
    }
}

/** Notfall: entfernt Schlüssel direkt aus IndexedDB, unabhängig von init(). */
export async function entferneDirekt(keys) {
    const d = db || await openDb();
    const tx = d.transaction(STORE, 'readwrite');
    keys.forEach(k => tx.objectStore(STORE).delete(k));
    await withTimeout(txDone(tx), READ_TIMEOUT_MS, 'IndexedDB schreibt nicht');
}

/** Notfall-Export: liest IndexedDB direkt, unabhängig von init(). */
export async function rohDaten() {
    const data = {};
    lsAppKeys().forEach(k => { data[k] = localStorage.getItem(k); });
    try {
        const d = db || await openDb();
        const werte = await withTimeout(readAll(d), READ_TIMEOUT_MS, 'IndexedDB liest nicht');
        werte.forEach((v, k) => { data[k] = v; });
    } catch { /* nur localStorage */ }
    return data;
}

/** Belegung von IndexedDB laut Browser (Bytes), falls verfügbar. */
export async function schaetzung() {
    try {
        const e = await navigator.storage?.estimate?.();
        if (e && e.quota) return { usage: e.usage || 0, quota: e.quota };
    } catch { /* nicht verfügbar */ }
    return null;
}
