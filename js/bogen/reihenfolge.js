/**
 * Revisionsbogen — benutzerdefinierte Reihenfolge der Bereiche (Gruppen) und Abschnitte.
 * Gespeichert nur auf diesem Gerät: { gruppen: [gruppe…], abschnitte: [abschnittId…] }.
 */

import { GRUPPEN } from './schema.js';

export const REIHENFOLGE_KEY = 'arbeitsSafe_bogen_reihenfolge';

export function ladeReihenfolge() {
    try {
        const r = JSON.parse(localStorage.getItem(REIHENFOLGE_KEY) || 'null');
        return r && typeof r === 'object' ? r : null;
    } catch { return null; }
}

export function speichereReihenfolge(r) {
    try {
        if (r) localStorage.setItem(REIHENFOLGE_KEY, JSON.stringify(r));
        else localStorage.removeItem(REIHENFOLGE_KEY);
    } catch { /* privat */ }
}

/** Standardreihenfolge der Definition (vor dem ersten Umsortieren merken). */
export function standardMerken(def) {
    def._standard ||= def.abschnitte.map(a => a.id);
}

/** Gruppen in Bogenreihenfolge (gespeicherte zuerst, unbekannte/neue hinten). */
export function gruppenReihenfolge(def, r = ladeReihenfolge()) {
    const vorhanden = [...new Set(def.abschnitte.map(a => a.gruppe))];
    const gespeichert = (Array.isArray(r?.gruppen) ? r.gruppen : []).filter(g => vorhanden.includes(g));
    const basis = GRUPPEN.filter(g => vorhanden.includes(g));
    return [...new Set([...gespeichert, ...basis, ...vorhanden])];
}

/** def.abschnitte gemäß gespeicherter Reihenfolge sortieren (Gruppen als Blöcke, darin Abschnitte). */
export function anwenden(def, r = ladeReihenfolge()) {
    standardMerken(def);
    const gruppen = gruppenReihenfolge(def, r);
    const pos = new Map((Array.isArray(r?.abschnitte) ? r.abschnitte : []).map((id, i) => [id, i]));
    const std = new Map(def._standard.map((id, i) => [id, i]));
    const rang = a => (pos.has(a.id) ? pos.get(a.id) : 1e6 + (std.get(a.id) ?? 0));
    def.abschnitte.sort((a, b) => gruppen.indexOf(a.gruppe) - gruppen.indexOf(b.gruppe) || rang(a) - rang(b));
}

export const istStandardReihenfolge = def => {
    standardMerken(def);
    const sortiert = def.abschnitte.map(a => a.id).join();
    const kopie = { ...def, abschnitte: [...def.abschnitte] };
    kopie.abschnitte.sort((a, b) => def._standard.indexOf(a.id) - def._standard.indexOf(b.id));
    anwenden(kopie, null);
    return sortiert === kopie.abschnitte.map(a => a.id).join();
};

/** Aktuelle Reihenfolge von def als Speicherobjekt. */
export const ausDef = def => ({ gruppen: gruppenReihenfolge(def, { gruppen: [...new Set(def.abschnitte.map(a => a.gruppe))] }), abschnitte: def.abschnitte.map(a => a.id) });
