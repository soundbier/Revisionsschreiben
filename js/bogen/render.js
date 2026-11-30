/**
 * Revisionsbogen — generischer Renderer
 * Erzeugt sämtliche Eingabemasken ausschließlich aus der Bogendefinition.
 * Jedes Eingabeelement trägt data-scope ("kopf" | "antwort") und data-key (ID).
 */

import { escapeHTML as esc } from '../ui.js';
import { icon } from '../icons.js';
import { pruefpunktId, bemerkungId, neinHeisstNichtVorhanden, felderSichtbar, feldMangel } from './schema.js';
import { istBeantwortet, zaehlt, sichtbareItems, itemEingeklappt } from './progress.js';

/** Zusatzfelder anzeigen? Fachlich wie felderSichtbar, zusätzlich rein visuell eingeklappt,
 *  solange die Hauptantwort fehlt (außer bei reinen Feld-Items, Freitext oder bereits erfassten Feldwerten). */
export function felderAnzeigen(item, antworten) {
    const v = antworten[item.id];
    if (!felderSichtbar(item, v)) return false;
    if (!zaehlt(item) || item.antwort === 'text' || istBeantwortet(item, antworten)) return true;
    return (item.felder || []).some(f => {
        const w = antworten[f.id];
        return w !== undefined && w !== null && w !== '' && !(Array.isArray(w) && !w.length);
    });
}

/** Prüfpunkte: „x/y“ abgehakt. */
export function pruefpunkteStand(item, antworten) {
    const n = item.pruefpunkte?.length || 0;
    const done = n ? item.pruefpunkte.filter((_, i) => antworten[pruefpunktId(item.id, i)]).length : 0;
    return { done, total: n };
}

/** Kopfzeilen-Meta einer Frage: Prüfpunkt-Zähler und Bemerkungs-Symbol. */
export function itemMeta(item, antworten) {
    const pp = pruefpunkteStand(item, antworten);
    const bem = String(antworten[bemerkungId(item.id)] ?? '').trim();
    return (pp.total ? `<span class="bg-pp-count${pp.done === pp.total ? ' is-full' : ''}" title="${pp.done} von ${pp.total} Prüfpunkten geprüft"><span class="visually-hidden">Prüfpunkte: </span>${pp.done}/${pp.total}<span class="bg-pp-count-l"> geprüft</span></span>` : '')
        + (bem ? `<span class="bg-bem-ind" title="Bemerkung vorhanden">${icon('messageSquare', 14)}<span class="visually-hidden">Bemerkung vorhanden</span></span>` : '');
}

const GRUPPEN_LABEL = { arbeitsschutz: 'Arbeitsschutz', umweltschutz: 'Umweltschutz', rundgang: 'Rundgang' };
export const gruppeLabel = g => GRUPPEN_LABEL[g] || g;

export const ANTWORT_LABEL = {
    ja: 'Ja', nein: 'Nein', entfaellt: 'entfällt', gruen: 'grün', gelb: 'gelb', rot: 'rot'
};

const OPT = {
    ja: { val: 'ja', label: 'Ja', tone: 'ok' },
    nein: { val: 'nein', label: 'Nein', tone: 'bad' },
    entfaellt: { val: 'entfaellt', label: 'entfällt', tone: 'na' },
    gruen: { val: 'gruen', label: 'grün', tone: 'ok' },
    gelb: { val: 'gelb', label: 'gelb', tone: 'warn' },
    rot: { val: 'rot', label: 'rot', tone: 'bad' }
};

let uid = 0;
const nextUid = () => `bgf${++uid}`;

/** Segmentierte Auswahl (große Touch-Ziele). Erneutes Antippen ändert nichts (Schutz vor Doppeltipp). */
function choiceGroup(scope, key, options, current, ariaLabel) {
    return `
    <div class="choice-group" role="group" aria-label="${esc(ariaLabel)}" data-cols="${options.length}">
        ${options.map(o => `
        <button type="button" class="choice" data-tone="${o.tone || ''}" data-scope="${scope}" data-key="${esc(key)}"
                data-val="${esc(o.val)}" aria-pressed="${current === o.val}">${esc(o.label)}</button>`).join('')}
    </div>`;
}

const textOpts = optionen => optionen.map(o => ({ val: o, label: o, tone: o === 'entfällt' ? 'na' : '' }));

/** Einzelnes Feld (Kopfdaten oder Zusatzfeld eines Items). */
export const feldSichtbar = (f, werte) => !f.zeigeWenn || werte?.[f.zeigeWenn.feld] === f.zeigeWenn.wert;

export function feldTemplate(f, value, scope, werte) {
    const id = nextUid();
    const label = `${esc(f.label || f.id)}${f.einheit ? ` <span class="bg-unit">(${esc(f.einheit)})</span>` : ''}`;
    const v = value ?? '';
    let control;

    switch (f.typ) {
        case 'jn':
            // mangelBei „ja“ (z. B. „Schlüssel steckt“): Farben umkehren.
            control = choiceGroup(scope, f.id, f.mangelBei === 'ja'
                ? [{ ...OPT.ja, tone: 'bad' }, { ...OPT.nein, tone: 'ok' }]
                : [OPT.ja, OPT.nein], v, f.label);
            break;
        case 'jne':
            control = choiceGroup(scope, f.id, f.mangelBei === 'ja'
                ? [{ ...OPT.ja, tone: 'bad' }, { ...OPT.nein, tone: 'ok' }, OPT.entfaellt]
                : [OPT.ja, OPT.nein, OPT.entfaellt], v, f.label);
            break;
        case 'ampel':
            control = choiceGroup(scope, f.id, [OPT.gruen, OPT.gelb, OPT.rot], v, f.label);
            break;
        case 'auswahl':
            control = f.optionen.length <= 4
                ? choiceGroup(scope, f.id, textOpts(f.optionen), v, f.label)
                : `<select class="select" id="${id}" data-scope="${scope}" data-key="${esc(f.id)}">
                       <option value="">– bitte wählen –</option>
                       ${(v && !f.optionen.includes(v) ? [...f.optionen, v] : f.optionen).map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}
                   </select>`;
            break;
        case 'mehrfach': {
            const sel = Array.isArray(value) ? value : [];
            control = `<div class="bg-checks">${f.optionen.map(o => `
                <label class="bg-check">
                    <input type="checkbox" data-scope="${scope}" data-key="${esc(f.id)}" data-multi="${esc(o)}"${sel.includes(o) ? ' checked' : ''}>
                    <span>${esc(o)}</span>
                </label>`).join('')}</div>`;
            break;
        }
        default: {
            const type = { datum: 'date', zeit: 'time', zahl: 'number' }[f.typ] || 'text';
            const extra = f.typ === 'zahl' ? ' inputmode="decimal" step="any"' : '';
            // Einzeilige Angaben (Namen, Kontaktdaten, Bezeichnungen) nie an eine
            // Online-Rechtschreibprüfung des Browsers geben.
            control = `<input class="input" id="${id}" type="${type}"${extra} data-scope="${scope}" data-key="${esc(f.id)}" value="${esc(v)}" autocomplete="off" spellcheck="false"${f.vorschlaege ? ` list="${id}-dl"` : ''}>`
                + (f.vorschlaege ? `<datalist id="${id}-dl">${f.vorschlaege.map(o => `<option value="${esc(o)}"></option>`).join('')}</datalist>` : '');
            if (f.typ === 'zeit') {
                control = `<div class="bg-inline">${control}<button type="button" class="btn btn--ghost bg-jetzt js-jetzt" data-target="${id}">Jetzt</button></div>`;
            }
        }
    }

    const isGroup = ['jn', 'jne', 'ampel', 'mehrfach'].includes(f.typ) || (f.typ === 'auswahl' && f.optionen.length <= 4);
    const labelTag = isGroup ? `<span class="field-label">${label}</span>` : `<label class="field-label" for="${id}">${label}</label>`;
    return `
    <div class="field bg-field" data-typ="${esc(f.typ)}" data-key-wrap="${esc(f.id)}"${f.zeigeWenn ? ` data-zeige-feld="${esc(f.zeigeWenn.feld)}" data-zeige-wert="${esc(f.zeigeWenn.wert)}"${feldSichtbar(f, werte) ? '' : ' hidden'}` : ''}>
        ${labelTag}
        ${control}
        ${f.hinweis ? `<p class="bg-hint">${esc(f.hinweis)}</p>` : ''}
    </div>`;
}

function listDetails(title, entries, cls = '') {
    if (!entries?.length) return '';
    return `
    <details class="bg-details ${cls}">
        <summary>${esc(title)} <span class="chip">${entries.length}</span></summary>
        <ul>${entries.map(e => `<li>${esc(e)}</li>`).join('')}</ul>
    </details>`;
}

function referenzTemplate(def, key) {
    const list = def.referenzdaten?.[key];
    if (!list?.length) return '';
    const titel = key === 'pruefungen' ? 'Übersicht Prüfungen' : `Referenz: ${key}`;
    return `
    <details class="bg-details bg-ref">
        <summary>${esc(titel)} <span class="chip">${list.length}</span></summary>
        <div class="bg-ref-list">
            ${list.map(r => `
            <div class="bg-ref-row">
                <strong>${esc(r.objekt)}</strong>
                <dl>
                    ${r.intervall ? `<dt>Intervall</dt><dd>${esc(r.intervall)}</dd>` : ''}
                    ${r.rechtsgrundlage?.length ? `<dt>Rechtsgrundlage</dt><dd>${r.rechtsgrundlage.map(esc).join('; ')}</dd>` : ''}
                    ${r.pruefer ? `<dt>Prüfer</dt><dd>${esc(r.pruefer)}</dd>` : ''}
                    ${r.felder?.length ? `<dt>Angaben</dt><dd>${r.felder.map(esc).join(', ')}</dd>` : ''}
                    ${r.hinweis ? `<dt>Hinweis</dt><dd>${esc(r.hinweis)}</dd>` : ''}
                </dl>
            </div>`).join('')}
        </div>
    </details>`;
}

function antwortTemplate(item, antworten) {
    const v = antworten[item.id];
    const withNA = opts => (item.entfaelltMoeglich ? [...opts, OPT.entfaellt] : opts);
    switch (item.antwort) {
        case 'jn': return choiceGroup('antwort', item.id, withNA([OPT.ja, OPT.nein]), v, 'Antwort');
        case 'jne': return choiceGroup('antwort', item.id, [OPT.ja, OPT.nein, OPT.entfaellt], v, 'Antwort');
        case 'ampel': return choiceGroup('antwort', item.id, withNA([OPT.gruen, OPT.gelb, OPT.rot]), v, 'Bewertung');
        case 'auswahl': return choiceGroup('antwort', item.id, withNA(textOpts(item.optionen)), v, 'Antwort');
        case 'text': return `<textarea class="input bg-textarea" rows="3" data-scope="antwort" data-key="${esc(item.id)}"
                                aria-label="Antwort" placeholder="Sachlich, ohne Namen oder Kontaktdaten" spellcheck="false">${esc(v ?? '')}</textarea>`;
        default: return '';
    }
}

export const itemTitel = item => item.titel || item.frage || item.id;

/** Antworten, bei denen eine Bemerkung erwartet wird. */
export const KRITISCH = new Set(['nein', 'rot']);
/** Kritisch? Im Rundgang ist „Nein“ (= nicht vorhanden) kein Mangel, außer bei bedeutung „konform“. */
export const istKritisch = (abschnitt, item, val) =>
    KRITISCH.has(val) && !(val === 'nein' && neinHeisstNichtVorhanden(abschnitt, item));
export const PH_KRITISCH = 'Was wurde festgestellt? (ohne Namen oder Kontaktdaten)';
const PH_STANDARD = 'Sachlich, ohne Namen oder Kontaktdaten';

/** Kurzanzeige der gewählten Antwort im Kopf einer eingeklappten Frage. */
export function antwortKurz(item, antworten) {
    const v = antworten[item.id];
    if (v === undefined || v === '' || item.antwort === 'keine') return '';
    if (item.antwort === 'text') return `<span class="bg-item-answer">${esc(String(v).slice(0, 40))}${String(v).length > 40 ? '…' : ''}</span>`;
    const o = Object.values(OPT).find(x => x.val === v);
    return `<span class="bg-item-answer" data-tone="${o?.tone || ''}">${esc(o?.label || v)}</span>`;
}

/**
 * Bearbeitungsstand einer Frage für den farbigen Kartenrand:
 * offen | ok | bad (Mangel) | warn (gelb) | na (entfällt / im Rundgang nicht vorhanden) | '' (zählt nicht).
 */
export function itemStatus(abschnitt, item, antworten) {
    if (!zaehlt(item)) return '';
    if (!istBeantwortet(item, antworten)) return 'offen';
    const v = antworten[item.id];
    if (v === 'entfaellt' || v === 'entfällt') return 'na';
    if (istKritisch(abschnitt, item, v)) return 'bad';
    if (felderSichtbar(item, v) && (item.felder || []).some(f => feldMangel(f, antworten[f.id]))) return 'bad';
    if (v === 'gelb') return 'warn';
    if (v === 'nein' && neinHeisstNichtVorhanden(abschnitt, item)) return 'na';
    return 'ok';
}

const STATUS_LABEL = { offen: 'offen', ok: 'in Ordnung', bad: 'Mangel', warn: 'Hinweis (gelb)', na: 'entfällt / nicht vorhanden' };
export const statusLabel = s => STATUS_LABEL[s] || '';

export function itemTemplate(def, abschnitt, item, antworten, eingeklappt = false) {
    const answered = zaehlt(item) && istBeantwortet(item, antworten);
    const heading = item.titel || item.frage;
    const sub = item.titel && item.frage ? item.frage : '';
    const bemKey = bemerkungId(item.id);
    const kritisch = istKritisch(abschnitt, item, antworten[item.id]);
    const info = listDetails('Hinweise', item.hinweise)
        + listDetails('Rechtsgrundlagen', item.rechtsgrundlagen, 'bg-rg')
        + (item.referenz ? referenzTemplate(def, item.referenz) : '');
    const infoId = `info-${esc(item.id)}`;
    const status = itemStatus(abschnitt, item, antworten);
    const bemerkung = `
        <details class="bg-bemerkung${kritisch ? ' is-kritisch' : ''}"${antworten[bemKey] || kritisch ? ' open' : ''}>
            <summary>${icon('plus', 14)} Bemerkung / Stichprobe</summary>
            <textarea class="input bg-textarea" rows="2" id="${esc(bemKey)}" data-scope="antwort"
                      data-key="${esc(bemKey)}" aria-label="Bemerkung / Stichprobe"
                      placeholder="${kritisch ? PH_KRITISCH : PH_STANDARD}" spellcheck="false">${esc(antworten[bemKey] ?? '')}</textarea>
            <div class="bg-bem-tools">
                ${DIKTAT_OK ? `<button type="button" class="chip-btn js-diktat" data-target="${esc(bemKey)}" aria-pressed="false" title="Bemerkung diktieren">${icon('mic', 14)} Diktieren</button>` : ''}
                <div class="bg-vorschlaege" data-vorschlaege="${esc(item.id)}"></div>
            </div>
        </details>`;

    return `
    <article class="bg-item${answered || eingeklappt ? ' is-collapsed' : ''}${answered ? ' is-answered' : ''}" id="item-${esc(item.id)}" data-item="${esc(item.id)}"${status ? ` data-status="${status}"` : ''}>
        <header class="bg-item-head">
            <button type="button" class="bg-item-toggle js-item-toggle" aria-expanded="${!(answered || eingeklappt)}" aria-label="${esc(item.nr ? `${item.nr} ` : '')}auf- oder zuklappen${status ? ` – Status: ${statusLabel(status)}` : ''}"></button>
            ${item.nr ? `<span class="chip chip--accent">${esc(item.nr)}</span>` : ''}
            <h3>${esc(heading)}</h3>
            <span class="bg-item-sum">${antwortKurz(item, antworten)}</span>
            <span class="bg-item-meta">${itemMeta(item, antworten)}</span>
            ${info ? `<button type="button" class="bg-info-btn js-info" aria-expanded="false" aria-controls="${infoId}" title="Hinweise &amp; Rechtsgrundlagen" aria-label="Hinweise und Rechtsgrundlagen">${icon('info', 18)}</button>` : ''}
            <span class="bg-item-chevron" aria-hidden="true">${icon('chevronDown', 16)}</span>
        </header>
        ${info ? `<div class="bg-info" id="${infoId}" hidden>${info}</div>` : ''}
        ${sub ? `<p class="bg-frage">${esc(sub)}</p>` : ''}
        ${abschnitt.gruppe === 'rundgang' && !neinHeisstNichtVorhanden(abschnitt, item) ? '<p class="bg-hint bg-hint--konform">Bewertung: „Nein“ = Mangel</p>' : ''}

        ${antwortTemplate(item, antworten)}
        ${kritisch ? bemerkung : ''}

        ${item.pruefpunkte?.length ? `
        <div class="bg-pp" role="group" aria-label="Prüfpunkte">
            ${item.pruefpunkte.map((p, i) => {
                const key = pruefpunktId(item.id, i);
                return `
                <label class="bg-pp-chip">
                    <input type="checkbox" data-scope="antwort" data-key="${esc(key)}"${antworten[key] ? ' checked' : ''}>
                    <span class="bg-pp-tick" aria-hidden="true">${icon('check', 14)}</span>
                    <span class="bg-pp-text">${esc(p)}</span>
                </label>`;
            }).join('')}
        </div>` : ''}

        ${item.felder?.length ? `<div class="bg-fields"${felderAnzeigen(item, antworten) ? '' : ' hidden'}>${item.felder.map(f => feldTemplate(f, antworten[f.id], 'antwort')).join('')}</div>` : ''}

        ${kritisch ? '' : bemerkung}
        ${zaehlt(item) ? `
        <div class="bg-item-actions">
            ${item.antwort !== 'text' ? `<button type="button" class="btn btn--ghost btn--sm bg-item-reset js-item-reset">${icon('x', 14)} Zurücksetzen</button>` : ''}
            <button type="button" class="btn btn--ghost bg-item-done js-item-done">${icon('check', 14)} Fertig · nächste Frage</button>
        </div>` : ''}
    </article>`;
}

export const PLATZHALTER = { kritisch: PH_KRITISCH, standard: PH_STANDARD };

export const DIKTAT_OK = typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);

const SCHNELL_JA = { jn: 'ja', jne: 'ja', ampel: 'gruen' };
/** Wert, den „Alle offenen mit Ja“ für ein Item setzt (oder null). */
export const schnellJa = item => SCHNELL_JA[item.antwort] || null;

/* --- Einzelfrage-Modus (Rundgang) und „Bildschirm anlassen“: Einstellungen pro Gerät --- */
export const LS_EINZEL = 'arbeitsSafe_bogen_einzel';
export const LS_WAKE = 'arbeitsSafe_bogen_wach';
export const WAKE_OK = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
// Gerätespeicher nicht verfügbar (privates Fenster): Einstellung gilt bis zum Neuladen.
const ersatz = {};
const lesen = key => { if (key in ersatz) return ersatz[key]; try { return localStorage.getItem(key) !== '0'; } catch { return true; } };
const schreiben = (key, an) => { ersatz[key] = an; try { localStorage.setItem(key, an ? '1' : '0'); } catch { /* privat */ } };
/** Einzelfrage-Modus gewünscht? Standard: an. */
export const einzelGewuenscht = () => lesen(LS_EINZEL);
export const setEinzelGewuenscht = an => schreiben(LS_EINZEL, an);
/** Bildschirm anlassen gewünscht? Standard: an. */
export const wakeGewuenscht = () => lesen(LS_WAKE);
export const setWakeGewuenscht = an => schreiben(LS_WAKE, an);
/** Einzelfrage-Modus für diesen Abschnitt aktiv? Nur im Rundgang, Gesprächsabschnitte bleiben Liste. */
export const einzelModus = (abschnitt, entfallen) => abschnitt?.gruppe === 'rundgang' && !entfallen && einzelGewuenscht();

function wakeSwitch() {
    if (!WAKE_OK) return '';
    return `
            <label class="switch-row bg-menu-switch bg-wake">
                <span class="switch-text">
                    <span class="switch-title">Bildschirm anlassen</span>
                    <span class="switch-hint">Verhindert das automatische Abschalten während der Erfassung</span>
                </span>
                <span class="switch">
                    <input type="checkbox" data-wake="1"${wakeGewuenscht() ? ' checked' : ''}>
                    <span class="track" aria-hidden="true"></span>
                </span>
            </label>`;
}

function menuHuelle(inhalt) {
    if (!inhalt.trim()) return '';
    return `
    <details class="bg-sec-menu">
        <summary class="bg-sec-menu-btn" aria-label="Weitere Aktionen und Einstellungen" title="Weitere Aktionen">${icon('moreH', 20)}</summary>
        <div class="bg-sec-menu-list">${inhalt}
        </div>
    </details>`;
}

/** ⋯-Menü eines Abschnitts: Ansicht, Filter, Sammelaktion, „Abschnitt entfällt“, Bildschirm anlassen. */
function abschnittMenu(abschnitt, entfallen, nurOffen) {
    const bulk = !entfallen && abschnitt.items.some(schnellJa);
    const einzelWahl = abschnitt.gruppe === 'rundgang' && !entfallen;
    return menuHuelle(`
            ${einzelWahl ? `
            <button type="button" class="bg-menu-item js-einzel" aria-pressed="${einzelGewuenscht()}">
                <span class="bg-menu-check" aria-hidden="true">${icon('check', 14)}</span> Eine Frage pro Bildschirm
            </button>` : ''}
            ${entfallen ? '' : `
            <button type="button" class="bg-menu-item js-nur-offen" aria-pressed="${nurOffen}">
                <span class="bg-menu-check" aria-hidden="true">${icon('check', 14)}</span> Nur offene anzeigen
            </button>`}
            ${bulk ? `
            <button type="button" class="bg-menu-item js-alle-ja">
                <span class="bg-menu-check" aria-hidden="true"></span> Offene mit „Ja“ beantworten …
            </button>` : ''}
            ${abschnitt.entfaellt || entfallen ? `
            <label class="switch-row bg-menu-switch">
                <span class="switch-text">
                    <span class="switch-title">Abschnitt entfällt</span>
                    <span class="switch-hint">Zählt nicht für Fortschritt und Auswertung</span>
                </span>
                <span class="switch">
                    <input type="checkbox" data-entfaellt="${esc(abschnitt.id)}"${entfallen ? ' checked' : ''}>
                    <span class="track" aria-hidden="true"></span>
                </span>
            </label>` : ''}
            ${wakeSwitch()}
            ${entfallen ? '' : '<p class="bg-kbd-hint">Tastatur: <kbd>J</kbd>/<kbd>N</kbd>/<kbd>E</kbd> bzw. <kbd>1</kbd>–<kbd>4</kbd>, <kbd>↑</kbd>/<kbd>↓</kbd></p>'}`);
}

export function abschnittTemplate(def, abschnitt, rev, entfallen, next = null, nurOffen = false) {
    return `
    <section class="bg-section${nurOffen ? ' is-nur-offen' : ''}${einzelModus(abschnitt, entfallen) ? ' is-einzel' : ''}" data-abschnitt="${esc(abschnitt.id)}">
        <header class="bg-section-head">
            <div class="bg-section-bar">
                <h2 title="${esc(abschnitt.titel)}">${esc(abschnitt.titel)}</h2>
                ${einzelModus(abschnitt, entfallen) ? '<span class="bg-einzel-pos" aria-live="polite"></span>' : ''}
                ${abschnittMenu(abschnitt, entfallen, nurOffen)}
            </div>
            ${abschnitt.gruppe === 'rundgang' && !entfallen ? `<p class="bg-hint">In diesem Abschnitt bedeutet Ja/Nein: im Betrieb vorhanden${abschnitt.items.some(it => !neinHeisstNichtVorhanden(abschnitt, it)) ? ' – außer bei Fragen mit dem Hinweis „Nein = Mangel“' : ''}.</p>` : ''}
        </header>
        ${entfallen
            ? '<p class="bg-empty">Dieser Abschnitt ist als „entfällt“ markiert. Wieder einbeziehen über ⋯ oben rechts.</p>'
            : sichtbareItems(abschnitt, rev).map(it => itemTemplate(def, abschnitt, it, rev.antworten, itemEingeklappt(it, rev))).join('')}
        <div class="bg-next" id="bg-next">
            <p class="bg-next-msg">Abschnitt vollständig beantwortet.</p>
            ${next ? `<button type="button" class="btn btn--primary js-page" data-page="${esc(next.id)}">Weiter zu: ${esc(next.titel)} →</button>`
                   : '<a class="btn btn--primary" href="#auswertung">Zur Auswertung und Abschluss-Prüfung →</a>'}
            <button type="button" class="btn btn--ghost js-naechste-offene">Nächste offene Frage im Bogen</button>
        </div>
    </section>`;
}

const TN_NAECHST = { '': 'ja', ja: 'nein', nein: '' };
const TN_TEXT = { ja: 'anwesend', nein: 'nicht anwesend', '': 'offen' };
export const tnNaechst = v => TN_NAECHST[v || ''];
export const tnText = v => TN_TEXT[v || ''];

/** Ja/Nein-Kopffeld als Drei-Zustand-Chip: offen → anwesend (ja) → nicht anwesend (nein) → offen. */
export function tnChip(f, value) {
    const v = value === 'ja' || value === 'nein' ? value : '';
    return `
    <button type="button" class="bg-tn js-tn" data-scope="kopf" data-key="${esc(f.id)}" data-state="${v}"
            aria-label="${esc(f.label || f.id)}: ${tnText(v)}">
        <span class="bg-tn-mark" aria-hidden="true">${v === 'nein' ? icon('x', 14) : icon('check', 14)}</span>
        <span class="bg-tn-text">${esc(f.label || f.id)}</span>
    </button>`;
}

/** Ab so vielen Ja/Nein-Feldern in einer Kopfdaten-Gruppe werden sie als Chips dargestellt (Teilnehmende). */
const TN_MIN = 3;

function kopfBlock(b, rev) {
    const jn = b.felder.filter(f => f.typ === 'jn' && !f.mangelBei);
    const chips = jn.length >= TN_MIN;
    const felder = chips ? b.felder.filter(f => !jn.includes(f)) : b.felder;
    return `
        <div class="bg-item">
            ${b.gruppe ? `<header class="bg-item-head"><h3>${esc(b.gruppe)}</h3></header>` : ''}
            ${chips ? `
            <div class="bg-tn-group" role="group" aria-label="${esc(b.gruppe || 'Teilnehmende')}">
                ${jn.map(f => tnChip(f, rev.kopfdaten[f.id])).join('')}
            </div>
            <p class="bg-hint">Antippen: anwesend · erneut: nicht anwesend · erneut: offen</p>` : ''}
            ${felder.length ? `<div class="bg-fields">${felder.map(f => feldTemplate(f, rev.kopfdaten[f.id], 'kopf', rev.kopfdaten)).join('')}</div>` : ''}
        </div>`;
}

export const LS_PRIVACY = 'arbeitsSafe_bogen_privacy_open';
const privacyOffen = () => { try { return localStorage.getItem(LS_PRIVACY) !== '0'; } catch { return true; } };

export function kopfdatenTemplate(def, rev) {
    const blocks = [];
    let current = null;
    for (const f of def.kopfdaten) {
        const g = f.gruppe || '';
        if (!current || current.gruppe !== g) { current = { gruppe: g, felder: [] }; blocks.push(current); }
        current.felder.push(f);
    }
    return `
    <section class="bg-section">
        <header class="bg-section-head">
            <div class="bg-section-bar">
                <h2>Kopfdaten</h2>
                ${menuHuelle(wakeSwitch())}
            </div>
            <details class="bg-note bg-note--privacy js-privacy"${privacyOffen() ? ' open' : ''}>
                <summary>${icon('info', 14)}<strong>Datensparsam erfassen</strong></summary>
                <p>Keine Namen, Telefonnummern oder E-Mail-Adressen von Personen – Teilnehmende nur nach Funktion. Alle Daten bleiben lokal auf diesem Gerät.</p>
            </details>
        </header>
        ${blocks.map(b => kopfBlock(b, rev)).join('')}
    </section>`;
}
