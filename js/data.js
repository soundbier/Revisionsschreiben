import * as kv from './kv.js';
export const ENTWURF_KEY = 'arbeitsSafe_revisionsSchreiben';
// Globaler Speicher für unsere Anwendung
export const state = {
    gesetzeData: [],
    revisionsSchreibenListe: [],
    lastLoadedFileText: null,
    lastLoadedFileName: null,
    // Fallback-Daten
    rawCsvData: `gesetzKuerzel;gesetzName;paragraf;absatz;titel;inhalt;mangelVorgefunden;rechtsgrundlage;handlungsaufforderung\nArbSchG;Arbeitsschutzgesetz;§ 5;1;Beurteilung der Arbeitsbedingungen;"(1) Der Arbeitgeber hat durch eine Beurteilung der für die Beschäftigten mit ihrer Arbeit verbundenen Gefährdungen zu ermitteln, welche Maßnahmen des Arbeitsschutzes erforderlich sind.";"Zum Zeitpunkt der Besichtigung konnte von Ihnen keine Gefährdungsbeurteilungen vorgelegt werden.";"Laut § 5 Arbeitsschutzgesetzes (ArbSchG) hat der Arbeitgeber durch eine Beurteilung die für die Beschäftigten mit ihrer Arbeit verbundenen Gefährdungen zu ermitteln, bei Erfordernis notwendige Maßnahmen gegen diese Gefährdungen zu treffen und die Wirksamkeit dieser Maßnahmen fortlaufend zu prüfen.";"Bitte überarbeiten Sie eigenverantwortlich Ihre Gefährdungsbeurteilungen, dokumentieren Sie zukünftig die umgesetzten Maßnahmen und führen Sie Wirksamkeitskontrollen durch."\nArbSchG;Arbeitsschutzgesetz;§ 5;2;Beurteilung der Arbeitsbedingungen;"(2) Eine Beurteilung nach Absatz 1 ist unabhängig von der Zahl der Beschäftigten vorzunehmen.";;;`
};

/**
 * Speichert den Entwurf (IndexedDB über kv, Rückfall localStorage).
 * Mit Debounce-Mechanismus, um die Performance beim Tippen nicht zu beeinträchtigen.
 */
let saveTimeout = null;
export function saveState(immediate = false) {
    const doSave = () => {
        saveTimeout = null;
        try {
            kv.set(ENTWURF_KEY, JSON.stringify(state.revisionsSchreibenListe)).then(
                () => document.dispatchEvent(new CustomEvent('arbeitssafe:saved', { detail: { ok: true } })),
                () => document.dispatchEvent(new CustomEvent('arbeitssafe:saved', { detail: { ok: false } })));
        } catch (e) {
            console.error('Fehler beim Speichern des Zustands:', e);
            document.dispatchEvent(new CustomEvent('arbeitssafe:saved', { detail: { ok: false } }));
        }
    };

    clearTimeout(saveTimeout);
    if (immediate) {
        doSave();
    } else {
        saveTimeout = setTimeout(doSave, 1000); // 1 Sekunde Verzögerung
    }
}

/** Ausstehende (entprellte) Speicherung sofort ausführen, z. B. beim Verlassen der Seite. */
export function flushState() {
    if (saveTimeout) saveState(true);
}

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Entwurfsliste normalisieren: ungültige Einträge verwerfen, Textfelder als String erzwingen.
 * Schützt vor Attribut-Injection und vor TypeErrors durch beschädigte/importierte Daten.
 */
export function normalizeEntwurf(list) {
    if (!Array.isArray(list)) return [];
    return list
        .filter(i => isObj(i) && typeof i.id === 'string' && /^[\w-]+$/.test(i.id))
        .map(i => {
            const out = { ...i, titel: typeof i.titel === 'string' ? i.titel : String(i.titel ?? ''),
                editedText: typeof i.editedText === 'string' ? i.editedText : String(i.editedText ?? '') };
            for (const k of ['quellTitel', 'quellText']) if (k in out && typeof out[k] !== 'string') delete out[k];
            return out;
        });
}

/** Revisionsliste normalisieren: Einträge ohne ID verwerfen, Unterobjekte als Objekt erzwingen. */
export function normalizeRevisionen(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(r => isObj(r) && typeof r.id === 'string' && r.id).map(r => {
        for (const k of ['kopfdaten', 'antworten', 'abschnitteEntfallen', 'feststellungen']) if (!isObj(r[k])) r[k] = {};
        for (const k of ['firma', 'datum']) if (k in r.kopfdaten && typeof r.kopfdaten[k] !== 'string') delete r.kopfdaten[k];
        for (const [k, f] of Object.entries(r.feststellungen)) if (!isObj(f)) delete r.feststellungen[k];
        return r;
    });
}

export function loadState() {
    try {
        const saved = kv.get(ENTWURF_KEY);
        // Nur Einträge mit gültiger ID übernehmen (Schutz vor Attribut-Injection aus importierten Sicherungen).
        // Kein Wert (z. B. in einem anderen Tab gelöscht): leerer Entwurf.
        state.revisionsSchreibenListe = saved ? normalizeEntwurf(JSON.parse(saved)) : [];
    } catch (e) {
        console.error('Fehler beim Laden des Zustands:', e);
    }
}

/** FNV-1a (32 Bit), Basis 36. */
export function fnv1a(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(36);
}

/** Inhaltlicher Schlüssel einer Norm (Zuordnungen des Revisionsbogens, eigene Textbausteine, ID). */
export const bausteinKey = e => [e.gesetzKuerzel, e.paragraf, e.absatz, e.titel].join('|');

/**
 * Entwurfspunkte älterer Versionen (ID = Zeilennummer „item_N“, verrutscht bei jeder Änderung der CSV)
 * der Norm mit gleichem Gesetz, Paragraf und Absatz zuordnen – bei Mehrdeutigkeit zusätzlich nach Titel.
 * @returns {boolean} true, wenn IDs geändert wurden
 */
export function migrateEntwurfIds(list, data) {
    const ids = new Set(list.map(i => i.id));
    let changed = false;
    for (const d of list) {
        if (!/^item_\d+$/.test(d.id) || typeof d.gesetzKuerzel !== 'string') continue;
        let treffer = data.filter(e => e.gesetzKuerzel === d.gesetzKuerzel && e.paragraf === d.paragraf && e.absatz === d.absatz);
        if (treffer.length > 1) treffer = treffer.filter(e => e.titel === d.titel);
        if (treffer.length !== 1 || ids.has(treffer[0].id)) continue;
        ids.delete(d.id);
        d.id = treffer[0].id;
        ids.add(d.id);
        changed = true;
    }
    return changed;
}

export function parseCSV(text) {
    // Leerzeilen erst beim Zusammensetzen verwerfen: Innerhalb eines Felds in Anführungszeichen
    // (z. B. Excel-Zelle mit Absätzen) gehören sie zum Inhalt.
    const linesText = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const headerLine = linesText.find(line => line.trim() !== '');
    if (headerLine === undefined) return [];

    const delimiter = (headerLine.match(/;/g) || []).length >= (headerLine.match(/,/g) || []).length ? ';' : ',';
    const lines = [];
    let row = [''], inQuotes = false;

    for (let lineIdx = 0; lineIdx < linesText.length; lineIdx++) {
        if (!inQuotes && linesText[lineIdx].trim() === '') continue;
        // Felder per slice statt Zeichen-für-Zeichen-Verkettung (deutlich schneller).
        const curr = linesText[lineIdx];
        const len = curr.length;
        let start = 0;
        for (let i = 0; i < len; i++) {
            const c = curr[i];
            if (c === '"') {
                if (inQuotes && curr[i + 1] === '"') { row[row.length - 1] += curr.slice(start, i + 1); i++; start = i + 1; }
                else { row[row.length - 1] += curr.slice(start, i); inQuotes = !inQuotes; start = i + 1; }
            } else if (c === delimiter && !inQuotes) {
                row[row.length - 1] += curr.slice(start, i); row.push(''); start = i + 1;
            }
        }
        row[row.length - 1] += curr.slice(start);
        if (!inQuotes) { lines.push(row); row = ['']; }
        else { row[row.length - 1] += '\n'; }
    }
    if (lines.length < 2) return [];

    const rawHeaders = lines[0].map(h => h.trim().replace(/^"|"$/g, '').replace(/^\uFEFF/, ''));
    const findCol = (names) => rawHeaders.findIndex(h => names.includes(h.toLowerCase().replace(/[\s_-]/g, '')));
    const cols = {
        k: findCol(['gesetzkuerzel','kuerzel','gesetz']), n: findCol(['gesetzname','name','langname']),
        p: findCol(['paragraf','paragraph','par','norm']), a: findCol(['absatz','abs']),
        t: findCol(['titel','ueberschrift']), i: findCol(['inhalt','text','baustein']),
        m: findCol(['mangelvorgefunden','mangel']), r: findCol(['rechtsgrundlage','grundlage']),
        h: findCol(['handlungsaufforderung','handlung'])
    };

    // ID aus dem Inhalt statt aus der Zeilennummer: bleibt stabil, wenn Zeilen hinzukommen oder wegfallen
    // (sonst zeigt der Entwurf nach einem Datenbank-Update auf fremde Normen).
    const res = [], used = new Set();
    for (let r = 1; r < lines.length; r++) {
        const cur = lines[r];
        if (cur && cur.some(cell => cell && cell.trim() !== '')) {
            const getV = (idx, fbIdx) => ((idx !== -1 && cur[idx] !== undefined) ? cur[idx] : (cur[fbIdx] || '')).replace(/^"|"$/g, '').trim().replace(/\\n/g, '\n');
            const gesetzKuerzel = getV(cols.k, 0), paragraf = getV(cols.p, 2);
            const e = {
                id: '', gesetzKuerzel, gesetzName: getV(cols.n, 1), paragraf, absatz: getV(cols.a, 3),
                titel: getV(cols.t, 4) || `${gesetzKuerzel} ${paragraf}`,
                inhalt: getV(cols.i, 5), mangelVorgefunden: getV(cols.m, 6), rechtsgrundlage: getV(cols.r, 7), handlungsaufforderung: getV(cols.h, 8)
            };
            const base = `n${fnv1a(bausteinKey(e))}`;
            e.id = base;
            for (let n = 2; used.has(e.id); n++) e.id = `${base}_${n}`;
            used.add(e.id);
            res.push(e);
        }
    }
    return res;
}
