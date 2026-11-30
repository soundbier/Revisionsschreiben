import * as kv from '../kv.js';
import { safeSet } from '../guard.js';
import { normalizeEntwurf, ENTWURF_KEY as LS_ENTWURF } from '../data.js';
/**
 * Revisionsbogen — Auswertung (Phase 2)
 *
 * Ermittelt auffällige Items und verwaltet die daraus übernommenen Feststellungen.
 * Schnittstelle zur Revisionsschreiben-Funktion: getFeststellungen().
 *
 * Feststellung (gespeichert in revision.feststellungen[itemId]) = {
 *   uebernehmen:     boolean,
 *   sachverhalt:     string,     // vorbelegt aus der Bemerkung
 *   feststellung:    string,
 *   rechtsgrundlageText: string, // Wortlaut, vorbelegt aus zugeordneten Textbausteinen
 *   massnahme:       string
 * }
 */

import { allItems, bemerkungId, pruefpunktId, PRUEFPUNKT_MANGEL_BEI, pruefpunkteZerlegbar, neinHeisstNichtVorhanden, felderSichtbar, feldMangel } from './schema.js';
import { abschnittEntfaellt, istBeantwortet, itemSichtbar, sichtbareItems, zaehlt } from './progress.js';
import { vorbelegen } from './bausteine.js';

export const GRUND_LABEL = { nein: 'Nein', gelb: 'Ampel gelb', rot: 'Ampel rot', bemerkung: 'Bemerkung', feld: 'Zusatzangabe' };

const JN = { ja: 'Ja', nein: 'Nein' };

/** Zusatzfelder, deren Antwort laut Bogen (feld.mangelBei) einen Mangel darstellt. */
export function feldMaengel(item, antworten) {
    if (!felderSichtbar(item, antworten[item.id])) return [];
    return (item.felder || [])
        .filter(f => feldMangel(f, antworten[f.id]))
        .map(f => ({ id: f.id, label: f.label || f.id, wert: f.typ === 'ampel' ? antworten[f.id] : JN[f.mangelBei] }));
}

/**
 * Ampel gelb/rot bzw. Ja/Nein „Nein“ mit angehakten Prüfpunkten: Haken = Mangel. Je angehaktem
 * Prüfpunkt ein eigener Punkt (id = Prüfpunkt-ID, elternId = Item-ID). Sonst null.
 * Bei Ja/Grün bedeutet der Haken „liegt vor“ und erzeugt nichts.
 */
export function mangelPunkte(item, antworten) {
    if (!pruefpunkteZerlegbar(item) || !PRUEFPUNKT_MANGEL_BEI[item.antwort].includes(antworten[item.id])) return null;
    const basis = (item.titel || item.frage || item.id).replace(/[:\s]+$/, '');
    const list = item.pruefpunkte
        .map((p, i) => ({ p, id: pruefpunktId(item.id, i) }))
        .filter(x => antworten[x.id])
        .map(({ p, id }) => ({ ...item, id, elternId: item.id, titel: `${basis}: ${p}`, frage: undefined, pruefpunkte: undefined }));
    return list.length ? list : null;
}

/** Item bzw. Prüfpunkt-Mangel als auswertbare Einheiten. */
export const einheiten = (item, antworten) => mangelPunkte(item, antworten) || [item];

/** Einheit (Item oder Prüfpunkt-Mangel) per ID. */
export function einheitById(def, antworten, id) {
    for (const { item } of allItems(def)) {
        if (item.id === id) return item;
        const m = id.startsWith(item.id + '_p') && mangelPunkte(item, antworten)?.find(x => x.id === id);
        if (m) return m;
    }
    return null;
}

const elternId = item => item.elternId || item.id;

export const feldMaengelText = list => list.map(m => `${m.label}: ${m.wert}`).join('; ');

/**
 * Auffällige Items: Antwort „Nein“, Ampel gelb/rot, Zusatzfeld mit Mangel
 * (feld.mangelBei) oder vorhandene Bemerkung.
 * In der Gruppe „rundgang“ bedeutet „Nein“ = nicht vorhanden (außer bei
 * item.bedeutung = 'konform'); diese Fälle sind nur enthalten, wenn opts.rundgangNein gesetzt ist.
 */
export function befunde(def, rev, opts = {}) {
    const out = [];
    for (const { abschnitt, item } of allItems(def)) {
        if (abschnittEntfaellt(abschnitt, rev) || !itemSichtbar(item, rev)) continue;
        const antwort = rev.antworten[item.id];
        const bemerkung = (rev.antworten[bemerkungId(item.id)] || '').trim();
        const gruende = [];

        if (antwort === 'nein' && ['jn', 'jne'].includes(item.antwort)
            && (!neinHeisstNichtVorhanden(abschnitt, item) || opts.rundgangNein)) gruende.push('nein');
        if (item.antwort === 'ampel' && (antwort === 'gelb' || antwort === 'rot')) gruende.push(antwort);
        const felder = feldMaengel(item, rev.antworten);
        if (felder.length) gruende.push('feld');
        if (bemerkung) gruende.push('bemerkung');

        if (gruende.length) einheiten(item, rev.antworten).forEach(e => out.push({ abschnitt, item: e, antwort, bemerkung, gruende, felder }));
    }
    return out;
}

/** Sachverhalt aus der Bemerkung, ersatzweise aus den Zusatzfeld-Mängeln. */
export const sachverhaltVorschlag = (item, antworten) =>
    (antworten[bemerkungId(elternId(item))] || '').trim() || feldMaengelText(feldMaengel(item, antworten));

/**
 * Abschluss-Prüfung vor der Auswertung:
 * offene Fragen je Abschnitt (abgewählte Abschnitte ausgenommen).
 */
export function abschlussPruefung(def, rev, opts = {}) {
    const offen = def.abschnitte
        .filter(a => !abschnittEntfaellt(a, rev))
        .map(a => ({ abschnitt: a, items: sichtbareItems(a, rev).filter(it => zaehlt(it) && !istBeantwortet(it, rev.antworten)) }))
        .filter(x => x.items.length);
    return { offen, offenAnzahl: offen.reduce((n, x) => n + x.items.length, 0) };
}

/**
 * Legt eine Feststellung mit Vorbelegung an (falls noch nicht vorhanden).
 * Feststellung, Rechtsgrundlage (Wortlaut) und Maßnahme kommen aus den
 * zugeordneten Textbausteinen, sofern diese geladen sind (Prüfpunkt ohne
 * eigene Zuordnung: Textbausteine der Frage).
 */
export function ensureFeststellung(rev, item) {
    if (!rev.feststellungen[item.id]) {
        rev.feststellungen[item.id] = {
            uebernehmen: false,
            sachverhalt: sachverhaltVorschlag(item, rev.antworten),
            feststellung: '',
            rechtsgrundlageText: '',
            massnahme: ''
        };
        vorbelegen(rev.feststellungen[item.id], item.id, item.elternId);
    }
    return rev.feststellungen[item.id];
}

/**
 * Schnittstelle zum Revisionsschreiben-Generator:
 * alle zur Übernahme markierten Feststellungen in Bogenreihenfolge.
 * Abgewählte Abschnitte werden ausgeschlossen.
 */
export function getFeststellungen(def, rev) {
    const out = [];
    for (const { abschnitt, item: it } of allItems(def)) for (const item of einheiten(it, rev.antworten)) {
        const fs = rev.feststellungen[item.id];
        if (!fs?.uebernehmen || abschnittEntfaellt(abschnitt, rev)) continue;
        out.push({
            revisionId: rev.id,
            itemId: item.id,
            nr: item.nr || '',
            titel: item.titel || item.frage || item.id,
            abschnitt: abschnitt.titel,
            gruppe: abschnitt.gruppe,
            antwort: rev.antworten[elternId(item)] ?? null,
            bemerkung: (rev.antworten[bemerkungId(elternId(item))] || '').trim(),
            sachverhalt: fs.sachverhalt,
            feststellung: fs.feststellung,
            rechtsgrundlageText: fs.rechtsgrundlageText || '',
            massnahme: fs.massnahme
        });
    }
    return out;
}

/* =========================================================================
   ÜBERNAHME IN DEN ENTWURF (Revisionsschreiben)
   ========================================================================= */

/** Wandelt eine Feststellung in einen Punkt des bestehenden Entwurfs um. */
export function entwurfsPunkt(f) {
    const editedText = [
        f.feststellung,
        f.rechtsgrundlageText,
        f.massnahme
    ].filter(Boolean).join('\n\n');
    // quellTitel/quellText: Stand bei der Übernahme – erkennt spätere Änderungen im Bogen bzw. von Hand im Entwurf.
    return { id: `bogen_${f.revisionId}_${f.itemId}`, quelle: 'revisionsbogen', titel: f.titel, editedText, quellTitel: f.titel, quellText: editedText };
}

function entwurfLesen() {
    try {
        return normalizeEntwurf(JSON.parse(kv.get(LS_ENTWURF) || '[]'));
    } catch {
        return [];
    }
}

const stammtAus = (punkt, revisionIds) => revisionIds.some(id => String(punkt?.id).startsWith(`bogen_${id}_`));

/** Anzahl der Entwurfspunkte, die aus diesen Revisionen übernommen wurden. */
export const entwurfsPunkteZaehlen = revisionIds => entwurfLesen().filter(p => stammtAus(p, revisionIds)).length;

/**
 * Entfernt die aus diesen Revisionen übernommenen Punkte aus dem Entwurf
 * (Löschen einer Revision soll keine Kopien ihrer Daten zurücklassen).
 * @returns {number} Anzahl entfernter Punkte
 */
export function entwurfsPunkteEntfernen(revisionIds) {
    const liste = entwurfLesen();
    const rest = liste.filter(p => !stammtAus(p, revisionIds));
    if (rest.length !== liste.length && !safeSet(LS_ENTWURF, JSON.stringify(rest))) return 0;
    return liste.length - rest.length;
}

/**
 * Vergleicht die Feststellungen mit dem gespeicherten Entwurf.
 * - neu:       noch nicht im Entwurf
 * - geaendert: im Bogen seit der Übernahme geändert; handBearbeitet = im Entwurf von Hand verändert
 * - gleich:    unverändert (auch wenn nur im Entwurf von Hand bearbeitet)
 */
export function entwurfAbgleich(feststellungen) {
    const liste = entwurfLesen();
    const byId = new Map(liste.map(p => [p.id, p]));
    const out = { neu: [], geaendert: [], gleich: 0 };
    for (const f of feststellungen) {
        const punkt = entwurfsPunkt(f);
        const alt = byId.get(punkt.id);
        if (!alt) { out.neu.push(punkt); continue; }
        const basisText = alt.quellText ?? alt.editedText;
        const basisTitel = alt.quellTitel ?? alt.titel;
        if (punkt.editedText === basisText && punkt.titel === basisTitel) { out.gleich++; continue; }
        const handBearbeitet = alt.quellText === undefined
            ? alt.editedText !== punkt.editedText
            : alt.editedText !== alt.quellText || (alt.quellTitel !== undefined && alt.titel !== alt.quellTitel);
        out.geaendert.push({ punkt, handBearbeitet });
    }
    return out;
}

/**
 * Schreibt das Ergebnis von entwurfAbgleich: neue Punkte anhängen,
 * geänderte (falls `ersetzen`) an ihrer Stelle im Entwurf aktualisieren.
 * Erfüllt sich erst, wenn der Entwurf dauerhaft gespeichert ist (sonst Fehler).
 * @returns {Promise<{ neu: number, aktualisiert: number }>}
 */
export async function entwurfSchreiben(abgleich, ersetzen = false) {
    const liste = entwurfLesen();
    let aktualisiert = 0;
    if (ersetzen) {
        for (const { punkt } of abgleich.geaendert) {
            const i = liste.findIndex(p => p.id === punkt.id);
            if (i > -1) { liste[i] = { ...liste[i], ...punkt }; aktualisiert++; }
        }
    }
    const ids = new Set(liste.map(p => p.id));
    const neu = abgleich.neu.filter(p => !ids.has(p.id));
    liste.push(...neu);
    await kv.set(LS_ENTWURF, JSON.stringify(liste));
    return { neu: neu.length, aktualisiert };
}
