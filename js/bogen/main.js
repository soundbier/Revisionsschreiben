/**
 * Revisionsbogen — App-Logik (Ansichten, Ereignisse, Autosave)
 */

import { showRecovery } from '../recovery.js';
import { installErrorGuard, pruefeSpeicher } from '../guard.js';
import { showToast, confirmDialog, downloadBlob, escapeHTML as esc } from '../ui.js';
import { icon, hydrateIcons } from '../icons.js';
import { applyAppearance, confirmDeleteEnabled, LEGAL_KEY } from '../appearance.js';
import { loadBogen, neinHeisstNichtVorhanden, felderSichtbar, pruefpunktId, pruefpunkteZerlegbar } from './schema.js';
import * as store from './store.js';
import * as reihenfolge from './reihenfolge.js';
import * as kv from '../kv.js';
import { abschnittFortschritt, gesamtFortschritt, abschnittEntfaellt, istBeantwortet, zaehlt, sichtbareItems } from './progress.js';
import { abschnittTemplate, kopfdatenTemplate, gruppeLabel, ANTWORT_LABEL, antwortKurz, istKritisch, PLATZHALTER, schnellJa, itemTitel, itemStatus, statusLabel, felderAnzeigen, itemMeta, tnNaechst, tnText, LS_PRIVACY,
    WAKE_OK, einzelGewuenscht, setEinzelGewuenscht, wakeGewuenscht, setWakeGewuenscht } from './render.js';
import {
    befunde, ensureFeststellung, getFeststellungen, entwurfAbgleich, entwurfSchreiben, GRUND_LABEL,
    abschlussPruefung, sachverhaltVorschlag,
    entwurfsPunkteZaehlen, entwurfsPunkteEntfernen,
    einheitById
} from './auswertung.js';
import { loadBausteine, findBaustein, zugeordnet, zuordnen, entfernen, vorbelegen, istStandard, weichtAb, zuruecksetzen, exportZuordnung } from './bausteine.js';

const $ = id => document.getElementById(id);
const DOM = {
    saveState: $('bgSaveState'),
    headTitle: $('bgHeadTitle'),
    headSub: $('bgHeadSub'),
    views: document.querySelectorAll('.bg-view'),
    navItems: document.querySelectorAll('.bg-nav-item'),
    revList: $('bgRevList'),
    retention: $('bgRetention'),
    newBtn: $('bgNewBtn'),
    sectionBar: $('bgSectionBar'),
    sections: $('bgSections'),
    sheetBackdrop: $('bgSheetBackdrop'),
    sheetOverall: $('bgSheetOverall'),
    overall: $('bgOverall'),
    form: $('bgForm'),
    formScroll: $('bgFormScroll'),
    prevBtn: $('bgPrevBtn'),
    nextBtn: $('bgNextBtn'),
    pagerLabel: $('bgPagerLabel'),
    errorBanner: $('bgErrorBanner'),
    auswertung: $('bgAuswertung'),
    auswertungMeta: $('bgAuswertungMeta'),
    rundgangToggle: $('bgRundgangNein'),
    toDraftBtn: $('bgToDraftBtn'),
    toDraftN: $('bgToDraftN'),
    auswFoot: document.querySelector('.bg-ausw-foot'),
    abschluss: $('bgAbschluss'),
    nav: document.querySelector('.bg-nav'),
    pager: document.querySelector('.bg-pager'),
    toastStack: $('toastStack'),
    saveBanner: $('bgSaveBanner'),
    zuordnung: $('bgZuordnung'),
    reihenfolge: $('bgReihenfolge'),
    pickModal: $('bgPickModal'),
    pickTitle: $('bgPickTitle'),
    pickSearch: $('bgPickSearch'),
    pickList: $('bgPickList')
};

const ui = {
    def: null,
    rev: null,
    page: 'kopf',         // 'kopf' oder Abschnitts-ID
    nurOffen: false,      // Erfassen: beantwortete Fragen ausblenden
    rundgangNein: false,  // Auswertung: „Nein“ im Rundgang (= nicht vorhanden) einbeziehen
    mangelFilter: 'alle', // Auswertung: 'alle' | 'rot' | 'gelb'
    route: null,          // aktuell angezeigte Ansicht
    fsOffen: null,        // Auswertung: ID der aufgeklappten Feststellung (immer höchstens eine)
    abschlussOffen: null, // Auswertung: Abschluss-Prüfung aufgeklappt (null = automatisch)
    pickItem: null,       // Zuordnung: Item, für das gerade ein Baustein gewählt wird
    bausteineOk: false
};

/* =========================================================================
   ROUTING
   ========================================================================= */

const VIEWS = ['#revisionen', '#erfassen', '#auswertung', '#zuordnung', '#reihenfolge'];
const OHNE_REVISION = ['#revisionen', '#zuordnung', '#reihenfolge'];

function navigate(hash) {
    let route = VIEWS.includes(hash) ? hash : '#revisionen';
    if (!OHNE_REVISION.includes(route) && !ui.rev) route = '#revisionen';

    DOM.views.forEach(v => v.classList.toggle('is-active', v.dataset.route === route));
    DOM.navItems.forEach(n => {
        n.classList.toggle('is-active', n.dataset.route === route);
        n.classList.toggle('is-disabled', n.dataset.route !== '#revisionen' && !ui.rev);
    });

    if (route === '#revisionen') renderRevList();
    if (route === '#erfassen') renderForm();
    if (route === '#auswertung') renderAuswertung();
    if (route === '#zuordnung') renderZuordnung();
    if (route === '#reihenfolge') renderReihenfolge();
    if (location.hash !== route) history.replaceState(null, '', route);
    if (ui.route !== route) { hideUndo(); closeSheet(); }
    ui.route = route;
    document.body.dataset.route = route;
    updateHeader();
    syncWakeLock();
    placeToasts();
}

/** Kopfzeile: in einer geöffneten Revision Betrieb und Fortschritt statt App-Name. */
function updateHeader(p = null) {
    if (!DOM.headTitle) return;
    const inRev = ui.rev && ui.def && !OHNE_REVISION.includes(ui.route);
    DOM.headTitle.textContent = inRev ? revTitel(ui.rev) : 'Revisionsbogen';
    if (!inRev) { DOM.headSub.hidden = true; return; }
    p ||= gesamtFortschritt(ui.def, ui.rev);
    DOM.headSub.hidden = false;
    DOM.headSub.textContent = `${p.done}/${p.total}`;
    DOM.headSub.setAttribute('aria-label', `${p.done} von ${p.total} Fragen beantwortet`);
}

/** Meldungen oberhalb der unten angedockten Leisten (Pager, Navigation) anzeigen, nie darüber. */
function placeToasts() {
    if (!DOM.toastStack) return;
    const docked = [DOM.nav, DOM.pager, DOM.auswFoot]
        .filter(el => el?.offsetParent && el.getBoundingClientRect().top > innerHeight / 2)
        .map(el => el.getBoundingClientRect().top);
    DOM.toastStack.style.bottom = docked.length ? `${Math.round(innerHeight - Math.min(...docked) + 12)}px` : '';
}

/* =========================================================================
   REVISIONEN (Liste)
   ========================================================================= */

const fmtDate = iso => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '');
const fmtDay = d => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('de-DE') : '');
export const revTitel = rev => rev.kopfdaten.firma?.trim() || 'Ohne Firmenangabe';

function renderRetention(expired, days) {
    DOM.retention.hidden = !expired.length;
    if (!expired.length) return;
    const n = expired.length;
    DOM.retention.innerHTML = `
        <p><strong>${n} Revision${n === 1 ? '' : 'en'}</strong> ${n === 1 ? 'wurde' : 'wurden'} seit mehr als ${days} Tagen nicht geändert.
           Bitte löschen Sie, was Sie nicht mehr benötigen.</p>
        <button type="button" class="btn btn--danger btn--sm js-rev-del-expired">${icon('trash', 15)} Abgelaufene löschen</button>`;
}

function renderRevList() {
    const list = store.listRevisionen();
    const days = store.retentionDays();
    const expired = list.filter(rev => store.istAbgelaufen(rev, days));
    renderRetention(expired, days);
    if (!list.length) {
        DOM.revList.innerHTML = `
            <div class="state-box">
                <div class="state-icon">${icon('inbox', 26)}</div>
                <p class="state-title">Noch keine Revision angelegt</p>
                <p class="state-text">Legen Sie eine neue Revision an, um den Bogen während der Begehung auszufüllen.</p>
            </div>`;
        return;
    }
    DOM.revList.innerHTML = list.map(rev => {
        const p = ui.def ? gesamtFortschritt(ui.def, rev) : { done: 0, total: 0 };
        const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
        const fremd = ui.def && rev.bogenVersion !== ui.def.meta.version;
        const stelle = positionTitel(rev);
        return `
        <article class="bg-rev${ui.rev?.id === rev.id ? ' is-current' : ''}">
            <button type="button" class="bg-rev-main js-rev-open" data-id="${esc(rev.id)}">
                ${rev.kopfdaten.datum ? `<span class="bg-rev-date">Revision am ${esc(fmtDay(rev.kopfdaten.datum))}</span>` : ''}
                <span class="bg-rev-title">${esc(revTitel(rev))}</span>
                ${expired.includes(rev) ? '<span class="chip bg-expired">Aufbewahrungsfrist abgelaufen</span>' : ''}
                <span class="bg-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}"
                      aria-label="Fortschritt"><span style="width:${pct}%"></span></span>
                <span class="bg-rev-meta">${p.done} von ${p.total} Fragen beantwortet · geändert ${esc(fmtDate(rev.geaendert))}${fremd ? ` · Bogenversion ${esc(rev.bogenVersion)}` : ''}</span>
            </button>
            <div class="bg-rev-actions">
                <button type="button" class="btn btn--primary js-rev-open js-rev-continue" data-id="${esc(rev.id)}">${icon('fileText', 16)} <span class="bg-cont-text"><span>Fortsetzen</span><span class="bg-cont-stelle">${esc(stelle)}</span></span></button>
                <details class="bg-rev-menu">
                    <summary class="btn btn--ghost" aria-label="Weitere Aktionen">Mehr ${icon('chevronDown', 14)}</summary>
                    <div class="bg-rev-menu-list">
                        <button type="button" class="btn btn--ghost btn--sm js-rev-open" data-id="${esc(rev.id)}" data-route="#auswertung">${icon('checkSquare', 15)} Auswertung</button>
                        <button type="button" class="btn btn--ghost btn--sm js-rev-dup" data-id="${esc(rev.id)}">${icon('clipboard', 15)} Duplizieren</button>
                        <button type="button" class="btn btn--danger btn--sm js-rev-del" data-id="${esc(rev.id)}">${icon('trash', 15)} Löschen</button>
                    </div>
                </details>
            </div>
        </article>`;
    }).join('');
}

/** Titel der zuletzt bearbeiteten Stelle (für „Fortsetzen“). */
function positionTitel(rev) {
    const a = ui.def && rev.position?.page && abschnittById(rev.position.page);
    return a ? a.titel : 'Kopfdaten';
}

function openRevision(id, route = '#erfassen') {
    const rev = store.getRevision(id);
    if (!rev) { showToast('Revision nicht gefunden', 'error'); return; }
    if (!ui.def) { showToast('Bogen nicht geladen', 'error'); return; }
    ui.rev = rev;
    ui.page = startSeite(rev);
    ui.fsOffen = null;
    lastRendered = null;
    store.setActiveId(id);
    location.hash = route;
    navigate(route);
    if (route === '#erfassen') restorePosition();
}

/** Zuletzt bearbeiteter Abschnitt der Revision (sonst Kopfdaten). */
function startSeite(rev) {
    const page = rev?.position?.page;
    return ui.def && page && pages().includes(page) ? page : 'kopf';
}

/** Zur zuletzt bearbeiteten Frage springen (der Abschnitt ist über startSeite bereits gewählt). */
function restorePosition() {
    const pos = ui.rev?.position;
    if (!pos?.item || pos.page !== ui.page) return;
    const el = document.getElementById(`item-${pos.item}`);
    if (el) requestAnimationFrame(() => openItem(el));
}

/** Zusatz für die Löschabfrage, wenn Punkte im Entwurf mitgelöscht werden. */
function entwurfsHinweis(ids) {
    const n = entwurfsPunkteZaehlen(ids);
    if (!n) return '';
    return n === 1
        ? '\n\nDer daraus übernommene Punkt im Entwurf wird ebenfalls entfernt.'
        : `\n\nDie ${n} daraus übernommenen Punkte im Entwurf werden ebenfalls entfernt.`;
}

/** Revisionen samt der daraus in den Entwurf übernommenen Punkte löschen. */
function loeschen(ids) {
    store.deleteRevisions(ids);
    entwurfsPunkteEntfernen(ids);
    if (ids.includes(ui.rev?.id)) ui.rev = null;
    navigate('#revisionen');
}

/* =========================================================================
   ERFASSEN
   ========================================================================= */

const pages = () => ['kopf', ...ui.def.abschnitte.map(a => a.id)];
const abschnittById = id => ui.def.abschnitte.find(a => a.id === id);

/** Bearbeitungsstand eines Abschnitts für das Status-Symbol im Abschnittsblatt. */
function abschnittStatus(p) {
    if (p.entfallen) return 'entfallen';
    if (!p.total || p.done === p.total) return 'fertig';
    return p.done ? 'teilweise' : 'offen';
}
const ABSCHNITT_STATUS = { offen: 'offen', teilweise: 'teilweise beantwortet', fertig: 'fertig', entfallen: 'entfällt' };

function sectionChip(id) {
    if (id === 'kopf') {
        return `<button type="button" class="bg-chip js-page" data-page="kopf" aria-current="${ui.page === 'kopf'}">
                    <span class="bg-chip-status" data-status="kopf" aria-hidden="true">${icon('fileText', 14)}</span>
                    <span class="bg-chip-body">
                        <span class="bg-chip-title">Kopfdaten</span>
                        <span class="bg-chip-count">Angaben zum Betrieb, Teilnehmende</span>
                    </span></button>`;
    }
    const a = abschnittById(id);
    const p = abschnittFortschritt(a, ui.rev);
    const status = abschnittStatus(p);
    const sym = { fertig: icon('check', 14), entfallen: icon('minus', 14) }[status] || '';
    return `
    <button type="button" class="bg-chip js-page${p.entfallen ? ' is-entfallen' : ''}${status === 'fertig' && !p.entfallen ? ' is-complete' : ''}"
            data-page="${esc(id)}" data-status="${status}" aria-current="${ui.page === id}" title="${esc(a.titel)}">
        <span class="bg-chip-status" data-status="${status}" aria-hidden="true">${sym}</span>
        <span class="bg-chip-body">
            <span class="bg-chip-title">${esc(a.titel)}</span>
            <span class="bg-chip-count">${p.entfallen ? 'entfällt' : `${p.done}/${p.total}`}<span class="visually-hidden"> – ${ABSCHNITT_STATUS[status]}</span></span>
        </span>
    </button>`;
}

/** Abschnittsblatt nach Besichtigungsablauf (Gespräch / Rundgang, Reihenfolge einstellbar) → Abschluss. */
const ablaufSchritt = g => (g === 'rundgang' ? 'Rundgang' : 'Gespräch');
const ablaufKopf = (nr, titel) => `<h3 class="bg-sec-group"><span class="bg-sec-nr" aria-hidden="true">${nr}</span>${esc(titel)}</h3>`;

function sectionBarHTML() {
    const teile = [];
    const gruppen = reihenfolge.gruppenReihenfolge(ui.def);
    let nr = 0;
    let schritt = null;
    gruppen.forEach((g, gi) => {
        const liste = ui.def.abschnitte.filter(a => a.gruppe === g);
        if (!liste.length) return;
        if (ablaufSchritt(g) !== schritt) {
            schritt = ablaufSchritt(g);
            teile.push(ablaufKopf(++nr, schritt));
            if (nr === 1) teile.push(sectionChip('kopf'));
        }
        const mitKopf = schritt === 'Gespräch'
            && [gruppen[gi - 1], gruppen[gi + 1]].some(n => n && n !== 'rundgang' && ui.def.abschnitte.some(a => a.gruppe === n));
        if (mitKopf) {
            const aus = liste.every(a => abschnittEntfaellt(a, ui.rev));
            teile.push(`<p class="bg-sec-sub">${esc(gruppeLabel(g))}${g === 'umweltschutz' ? ` <button type="button" class="js-gruppe-entfaellt" data-gruppe="${g}" aria-pressed="${aus}">${aus ? 'wieder aktivieren' : 'gesamt abwählen'}</button>` : ''}</p>`);
        }
        teile.push(...liste.map(a => sectionChip(a.id)));
    });
    const offen = befunde(ui.def, ui.rev, { rundgangNein: ui.rundgangNein }).length;
    teile.push(ablaufKopf(nr + 1, 'Abschluss'));
    teile.push(`
    <a class="bg-chip bg-chip--link" href="#auswertung">
        <span class="bg-chip-status" data-status="kopf" aria-hidden="true">${icon('checkSquare', 14)}</span>
        <span class="bg-chip-body">
            <span class="bg-chip-title">Abschlussbesprechung</span>
            <span class="bg-chip-count">${offen} auffällige${offen === 1 ? 'r Punkt' : ' Punkte'} · Revisionsschreiben</span>
        </span>
    </a>`);
    return teile.join('');
}

function renderOverall() {
    const p = gesamtFortschritt(ui.def, ui.rev);
    const pct = p.total ? Math.round(p.done / p.total * 100) : 0;
    DOM.overall.innerHTML = `
        <span class="bg-overall-text"><strong>${pct} %</strong> beantwortet · ${p.done} von ${p.total} Fragen</span>
        <span class="bg-progress" role="progressbar" aria-label="Gesamtfortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></span>`;
    if (DOM.sheetOverall) DOM.sheetOverall.textContent = `${pct} % beantwortet · ${p.done} von ${p.total} Fragen`;
    updateHeader(p);
}

function centerCurrentChip() {
    const cur = DOM.sectionBar.querySelector('[aria-current="true"]');
    if (!cur) return;
    if (DOM.sectionBar.scrollWidth > DOM.sectionBar.clientWidth) {
        DOM.sectionBar.scrollLeft = cur.offsetLeft - (DOM.sectionBar.clientWidth - cur.offsetWidth) / 2;
    } else {
        DOM.sectionBar.scrollTop = cur.offsetTop - (DOM.sectionBar.clientHeight - cur.offsetHeight) / 2;
    }
}

function renderSectionBar() {
    DOM.sectionBar.innerHTML = sectionBarHTML();
    renderOverall();
    centerCurrentChip();
}

function updateSectionChip(id) {
    const el = DOM.sectionBar.querySelector(`[data-page="${CSS.escape(id)}"]`);
    if (!el) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = sectionChip(id);
    el.replaceWith(tmp.firstElementChild);
    renderOverall();
}

function renderForm({ useCache = false } = {}) {
    if (!ui.def || !ui.rev) return;
    stopDiktat();
    const samePage = lastRendered === ui.page;
    const keepScroll = DOM.formScroll.scrollTop;
    if (lastRendered && !samePage) scrollPos.set(`${ui.rev.id}|${lastRendered}`, keepScroll);
    const list = pages();
    if (!list.includes(ui.page)) ui.page = 'kopf';
    renderSectionBar();

    // Seitenwechsel: aktuellen Abschnitt unverändert beiseitelegen statt verwerfen.
    // Beschäftigtenzahl gehört dazu: Sie blendet Fragen ein/aus (minAN) bzw. klappt sie ein.
    const sig = `${ui.rev.id}|${list.join(',')}|${ui.nurOffen}|${einzelGewuenscht()}|${ui.rev.kopfdaten.an_gesamt ?? ''}`;
    if (useCache && lastRendered && !samePage && DOM.form.firstChild) {
        const frag = document.createDocumentFragment();
        while (DOM.form.firstChild) frag.appendChild(DOM.form.firstChild);
        formCache.set(lastRendered, { sig, frag });
    }
    if (!useCache) formCache.clear();
    const cached = useCache && !samePage ? formCache.get(ui.page) : null;
    formCache.delete(ui.page);

    if (cached && cached.sig === sig && !ui.nurOffen) {
        DOM.form.replaceChildren(cached.frag);
        if (ui.page !== 'kopf') refreshItemStates();
    } else if (ui.page === 'kopf') {
        DOM.form.innerHTML = kopfdatenTemplate(ui.def, ui.rev);
    } else {
        const a = abschnittById(ui.page);
        const nextId = list[list.indexOf(ui.page) + 1];
        DOM.form.innerHTML = abschnittTemplate(ui.def, a, ui.rev, abschnittEntfaellt(a, ui.rev), nextId ? abschnittById(nextId) : null, ui.nurOffen);
        refreshItemStates();
        fillVorschlaege();
    }

    const idx = list.indexOf(ui.page);
    const titel = ui.page === 'kopf' ? 'Kopfdaten' : abschnittById(ui.page).titel;
    DOM.pagerLabel.innerHTML = `<span class="bg-pager-count">${idx + 1} / ${list.length}<span class="bg-pager-caret">${icon('chevronDown', 12)}</span></span><span class="bg-pager-title">${esc(titel)}</span>`;
    DOM.pagerLabel.setAttribute('aria-label', `Abschnitt ${idx + 1} von ${list.length}: ${titel} – Abschnitt wählen`);
    // Gleicher Abschnitt (z. B. nach „Alle offenen mit Ja“): Position halten; sonst gemerkte Position.
    DOM.formScroll.scrollTop = samePage ? keepScroll : (scrollPos.get(`${ui.rev.id}|${ui.page}`) || 0);
    lastRendered = ui.page;
    einzelInit();
    updatePager();
}

/** Pager-Schaltflächen: im Einzelfrage-Modus erst Fragen, an den Rändern Abschnitte. */
function updatePager() {
    const list = pages();
    const idx = list.indexOf(ui.page);
    const sec = einzelSection();
    const items = sec ? einzelItems(sec) : [];
    const ci = items.indexOf(sec?.querySelector(':scope > .bg-item.is-current'));
    DOM.prevBtn.disabled = idx === 0 && ci <= 0;
    DOM.nextBtn.disabled = idx === list.length - 1 && (ci < 0 || ci === items.length - 1);
    DOM.prevBtn.setAttribute('aria-label', sec && ci > 0 ? 'Vorherige Frage' : 'Vorheriger Abschnitt');
    DOM.nextBtn.setAttribute('aria-label', sec && ci >= 0 && ci < items.length - 1 ? 'Nächste Frage' : 'Nächster Abschnitt');
}

/* --- Einzelfrage-Modus (Rundgang): eine Frage pro Bildschirm, Antwortleiste unten --- */

const einzelSection = () => DOM.form.querySelector('.bg-section.is-einzel');
const einzelItems = sec => [...sec.querySelectorAll(':scope > .bg-item[data-item]')];

/** Abschnitt im Einzelfrage-Modus vorbereiten: Antwortleiste ans Kartenende, aktuelle Frage wählen. */
function einzelInit() {
    const sec = einzelSection();
    if (!sec) return;
    const a = abschnittById(ui.page);
    const items = einzelItems(sec);
    items.forEach(el => {
        const cg = el.querySelector(':scope > .choice-group');
        if (cg && el.lastElementChild !== cg) el.append(cg);
        const item = a?.items.find(it => it.id === el.dataset.item);
        if (item) updateBemerkung(el, item, ui.rev.antworten[item.id]);
    });
    const pos = ui.rev.position?.page === ui.page ? ui.rev.position.item : null;
    const cur = sec.querySelector(':scope > .bg-item.is-current')
        || (pos && items.find(el => el.dataset.item === pos))
        || items.find(el => !el.classList.contains('is-answered'))
        || items[0];
    einzelSetzen(cur);
}

function einzelSetzen(el) {
    const sec = einzelSection();
    if (!sec || !el) return;
    sec.querySelectorAll(':scope > .bg-item.is-current').forEach(x => { if (x !== el) x.classList.remove('is-current'); });
    el.classList.add('is-current');
    setCollapsed(el, false);
    setActive(el);
    const items = einzelItems(sec);
    const i = items.indexOf(el);
    const pos = sec.querySelector('.bg-einzel-pos');
    if (pos) {
        pos.textContent = `${i + 1}/${items.length}`;
        pos.setAttribute('aria-label', `Frage ${i + 1} von ${items.length}`);
    }
    sec.classList.toggle('is-einzel-letzte', i === items.length - 1);
    DOM.formScroll.scrollTop = 0;
    updatePager();
}

/** Im Einzelfrage-Modus zur vorherigen/nächsten Frage; an den Rändern in den Nachbarabschnitt. */
function einzelSchritt(dir) {
    const sec = einzelSection();
    const cur = sec?.querySelector(':scope > .bg-item.is-current');
    if (!cur) { stepPage(dir); return; }
    const list = einzelItems(sec).filter(el => el === cur || !ui.nurOffen || !el.classList.contains('is-answered'));
    const next = list[list.indexOf(cur) + dir];
    if (!next) { stepPage(dir); return; }
    // Kurz keine Antwort-Tipps annehmen (Doppeltipp auf „Weiter“ / Wischen).
    lockTaps();
    einzelSetzen(next);
    slide(dir);
}

/** Pager und Wischen: im Einzelfrage-Modus fragenweise, sonst abschnittsweise. */
const pagerSchritt = dir => (einzelSection() ? einzelSchritt(dir) : stepPage(dir));

const scrollPos = new Map();
let lastRendered = null;

/** Horizontales Wischen im Formular wechselt den Abschnitt (nur Touch). */
function wireSwipe() {
    let start = null;
    DOM.formScroll.addEventListener('touchstart', e => {
        if (e.touches.length !== 1 || e.target.closest('input[type="range"], textarea, .bg-section-bar')) { start = null; return; }
        start = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
    }, { passive: true });
    DOM.formScroll.addEventListener('touchend', e => {
        if (!start) return;
        const dx = e.changedTouches[0].clientX - start.x;
        const dy = e.changedTouches[0].clientY - start.y;
        const fast = Date.now() - start.t < 600;
        start = null;
        if (fast && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.8) pagerSchritt(dx < 0 ? 1 : -1);
    }, { passive: true });
}

// Bereits aufgebaute Abschnitte (DOM) je Seite; verfällt bei jeder expliziten Neuzeichnung.
const formCache = new Map();

function goToPage(page) {
    const list = pages();
    const dir = Math.sign(list.indexOf(page) - list.indexOf(ui.page));
    ui.page = page;
    if (ui.rev) store.setPosition(ui.rev, page, null);
    renderForm({ useCache: true });
    if (dir) slide(dir);
}

/** Kurze Wischbewegung, damit ein Abschnittswechsel (auch per Wischen) erkennbar ist. */
function slide(dir) {
    DOM.form.classList.remove('is-slide-next', 'is-slide-prev');
    void DOM.form.offsetWidth;
    DOM.form.classList.add(dir > 0 ? 'is-slide-next' : 'is-slide-prev');
}

function stepPage(dir) {
    const list = pages();
    const next = list[list.indexOf(ui.page) + dir];
    if (!next) return;
    goToPage(next);
    // Rückwärts in einen Einzelfrage-Abschnitt: bei dessen letzter Frage landen.
    const sec = dir < 0 && einzelSection();
    if (sec) einzelSetzen(einzelItems(sec).at(-1));
}

/* --- Abschnittsauswahl (Blatt auf Handy/Tablet) --- */

const SIDEBAR_QUERY = matchMedia('(min-width: 1024px)');
let sheetReturnFocus = null;

function openSheet() {
    if (SIDEBAR_QUERY.matches || !DOM.sections) return;
    sheetReturnFocus = document.activeElement;
    DOM.sections.classList.add('is-open');
    DOM.sheetBackdrop.hidden = false;
    centerCurrentChip();
    (DOM.sectionBar.querySelector('[aria-current="true"]') || DOM.sections.querySelector('button'))?.focus({ preventScroll: true });
}

function closeSheet() {
    if (!DOM.sections?.classList.contains('is-open')) return;
    DOM.sections.classList.remove('is-open');
    DOM.sheetBackdrop.hidden = true;
    sheetReturnFocus?.focus?.({ preventScroll: true });
    sheetReturnFocus = null;
}

/** Nächste unbeantwortete Frage ab der aktuellen Stelle, über Abschnitte hinweg (abgewählte übersprungen). */
function naechsteOffene() {
    closeSheet();
    const list = ui.def.abschnitte.filter(a => !abschnittEntfaellt(a, ui.rev));
    const offen = a => sichtbareItems(a, ui.rev).filter(it => zaehlt(it) && !istBeantwortet(it, ui.rev.antworten));
    const aktiv = DOM.form.querySelector('.bg-item.is-active')?.dataset.item;
    const startIdx = Math.max(0, list.findIndex(a => a.id === ui.page));
    for (let i = 0; i <= list.length; i++) {
        const a = list[(startIdx + i) % list.length];
        let kandidaten = offen(a);
        if (i === 0 && a.id === ui.page && aktiv) {
            const pos = a.items.findIndex(it => it.id === aktiv);
            const danach = kandidaten.filter(it => a.items.indexOf(it) > pos);
            kandidaten = danach.length ? danach : (list.length === 1 ? kandidaten : []);
        }
        if (!kandidaten.length) continue;
        if (a.id !== ui.page) goToPage(a.id);
        const el = document.getElementById(`item-${kandidaten[0].id}`);
        if (el) requestAnimationFrame(() => openItem(el));
        return;
    }
    showToast('Alle Fragen sind beantwortet', 'success');
}

/* --- Bildschirm anlassen (Screen Wake Lock) --- */

// Standardmäßig an, sobald „Erfassen“ geöffnet ist; abschaltbar im ⋯-Menü (pro Gerät).
let wakeLock = null;

async function syncWakeLock() {
    if (!WAKE_OK) return;
    const soll = wakeGewuenscht() && ui.route === '#erfassen' && document.visibilityState === 'visible';
    if (soll && !wakeLock) {
        try {
            wakeLock = await navigator.wakeLock.request('screen');
            wakeLock.addEventListener('release', () => { wakeLock = null; });
        } catch { wakeLock = null; }
    } else if (!soll && wakeLock) {
        const l = wakeLock;
        wakeLock = null;
        try { await l.release(); } catch { /* bereits freigegeben */ }
    }
}

/* --- Bildschirmtastatur: Leisten ausblenden --- */

function wireKeyboardDetect() {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
        const offen = window.innerHeight - vv.height > 150
            && !!document.activeElement?.matches?.('input:not([type="checkbox"]):not([type="radio"]), textarea, select');
        document.body.classList.toggle('kb-open', offen);
    };
    vv.addEventListener('resize', update);
    document.addEventListener('focusout', () => setTimeout(update, 100));
}

/* --- Zusatzfelder nur bei passender Antwort (item.felderBei) --- */

/* Zusatzfelder: fachlich nach felderBei, visuell erst nach der Hauptantwort. */
function updateFelder(itemEl, item) {
    const box = itemEl.querySelector(':scope > .bg-fields');
    if (box) box.hidden = !felderAnzeigen(item, ui.rev.antworten);
}

/** Teilnehmenden-Chip weiterschalten: offen → ja → nein → offen. */
function onTnChip(btn) {
    const { key } = btn.dataset;
    const next = tnNaechst(ui.rev.kopfdaten[key]);
    btn.dataset.state = next;
    const mark = btn.querySelector('.bg-tn-mark');
    if (mark) mark.innerHTML = icon(next === 'nein' ? 'x' : 'check', 14);
    const label = btn.querySelector('.bg-tn-text')?.textContent || key;
    btn.setAttribute('aria-label', `${label}: ${tnText(next)}`);
    setValue('kopf', key, next);
}

/* --- Werte schreiben --- */

function setValue(scope, key, value) {
    const target = scope === 'kopf' ? ui.rev.kopfdaten : ui.rev.antworten;
    const empty = value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length);
    if (empty) delete target[key];
    else target[key] = value;
    afterChange();
}

function afterChange() {
    store.touch(ui.rev);
    setSaveState('pending');
    if (ui.page !== 'kopf') {
        updateSectionChip(ui.page); // aktualisiert auch die Kopfzeile
        refreshItemStates();
    } else updateHeader();
}

function refreshItemStates() {
    const a = abschnittById(ui.page);
    if (!a) return;
    a.items.forEach(it => {
        const el = document.getElementById(`item-${it.id}`);
        if (!el) return;
        el.classList.toggle('is-answered', zaehlt(it) && istBeantwortet(it, ui.rev.antworten));
        const status = itemStatus(a, it, ui.rev.antworten);
        if (status) el.dataset.status = status;
        const toggle = el.querySelector('.js-item-toggle');
        if (toggle && status) toggle.setAttribute('aria-label', `${it.nr ? `${it.nr} ` : ''}auf- oder zuklappen – Status: ${statusLabel(status)}`);
        const sum = el.querySelector('.bg-item-sum');
        if (sum) {
            const html = antwortKurz(it, ui.rev.antworten);
            if (sum.innerHTML !== html) sum.innerHTML = html;
        }
        const meta = el.querySelector('.bg-item-meta');
        if (meta) {
            const html = itemMeta(it, ui.rev.antworten);
            if (meta.innerHTML !== html) meta.innerHTML = html;
        }
    });
    const offen = sichtbareItems(a, ui.rev).some(it => zaehlt(it) && !istBeantwortet(it, ui.rev.antworten));
    DOM.form.querySelector('.bg-section')?.classList.toggle('is-complete', !offen && !abschnittEntfaellt(a, ui.rev));
}

/* --- Geführte Eingabe: aktive Frage, Einklappen, automatisch weiter --- */

const scrollBehavior = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

function setCollapsed(el, collapsed) {
    el.classList.toggle('is-collapsed', collapsed);
    el.querySelector('.js-item-toggle')?.setAttribute('aria-expanded', String(!collapsed));
}

function setActive(el) {
    DOM.form.querySelectorAll('.bg-item.is-active').forEach(x => { if (x !== el) x.classList.remove('is-active'); });
    el?.classList.add('is-active');
    if (el?.dataset.item && ui.rev && ui.page !== 'kopf') store.setPosition(ui.rev, ui.page, el.dataset.item);
}

function openItem(el, { scroll = true } = {}) {
    if (el.closest('.bg-section.is-einzel')) { einzelSetzen(el); return; }
    setCollapsed(el, false);
    setActive(el);
    if (scroll) el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
}

function advanceFrom(itemEl) {
    const a = abschnittById(ui.page);
    if (!a) return;
    const idx = a.items.findIndex(it => it.id === itemEl.dataset.item);
    const next = a.items.slice(idx + 1).concat(a.items.slice(0, idx))
        .filter(it => sichtbareItems(a, ui.rev).includes(it)).find(it => zaehlt(it) && !istBeantwortet(it, ui.rev.antworten));
    if (next) {
        const el = document.getElementById(`item-${next.id}`);
        if (el) { lockTaps(); openItem(el); return; }
    }
    setActive(null);
    document.getElementById('bg-next')?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
}

/* Nach dem automatischen Weiterscrollen kurz keine Antwort-Tipps annehmen:
   Sonst kann der zweite Tipp eines Doppeltipps auf der nächsten Frage landen. */
const TAP_LOCK_MS = 450;
let tapLockUntil = 0;
const lockTaps = () => { tapLockUntil = performance.now() + TAP_LOCK_MS; };
const tapsLocked = () => performance.now() < tapLockUntil;

/** Bemerkungsfeld an kritische Antworten anpassen: bei Mangel inline öffnen (ohne Fokus, damit nichts springt). */
function updateBemerkung(itemEl, item, val) {
    const det = itemEl.querySelector('.bg-bemerkung');
    const ta = det?.querySelector('textarea');
    if (!ta) return false;
    const kritisch = istKritisch(abschnittById(ui.page), item, val);
    det.classList.toggle('is-kritisch', kritisch);
    ta.placeholder = kritisch ? PLATZHALTER.kritisch : PLATZHALTER.standard;
    if (kritisch) det.open = true;
    else if (!ta.value) det.open = false;
    // Bei Mangel direkt unter die Antwort, sonst ans Kartenende (DOM statt CSS-order: Fokusreihenfolge bleibt stimmig).
    if (itemEl.closest('.bg-section.is-einzel')) {
        // Einzelfrage: Bemerkung direkt über der Antwortleiste (bzw. den Aktionen) am Kartenende.
        const unten = itemEl.querySelector(':scope > .bg-item-actions') || itemEl.querySelector(':scope > .choice-group');
        if (unten) { if (unten.previousElementSibling !== det) unten.before(det); }
        return kritisch;
    }
    const anker = kritisch ? itemEl.querySelector(':scope > .choice-group') : null;
    if (anker) { if (anker.nextElementSibling !== det) anker.after(det); }
    else {
        const actions = itemEl.querySelector(':scope > .bg-item-actions');
        if (actions) { if (actions.previousElementSibling !== det) actions.before(det); }
        else if (itemEl.lastElementChild !== det) itemEl.append(det);
    }
    return kritisch;
}

/* --- Rückgängig --- */

let undoEl = null;
let undoTimer = 0;

function hideUndo() {
    clearTimeout(undoTimer);
    undoEl?.remove();
    undoEl = null;
}

/**
 * Rückgängig-Leiste – nur für Sammelaktionen (offene mit „Ja“, Abschnitt entfällt).
 * `restore` stellt den vorherigen Stand her; gilt nur für die Revision, in der die Aktion erfolgte.
 */
function showUndo(text, restore) {
    hideUndo();
    if (!DOM.toastStack) return;
    const revId = ui.rev?.id;
    undoEl = document.createElement('div');
    undoEl.className = 'toast bg-undo';
    undoEl.innerHTML = `${icon('check', 16)}<span>${esc(text)}</span><button type="button" class="bg-undo-btn">Rückgängig</button>`;
    undoEl.querySelector('button').addEventListener('click', () => {
        hideUndo();
        if (!ui.rev || ui.rev.id !== revId) return;
        restore();
        afterChange();
        renderForm();
    });
    placeToasts();
    DOM.toastStack.appendChild(undoEl);
    undoTimer = setTimeout(hideUndo, 6000);
}

const restoreAntworten = snapshot => () => snapshot.forEach(({ key, prev }) => {
    if (prev === undefined) delete ui.rev.antworten[key];
    else ui.rev.antworten[key] = prev;
});

/* --- Textbaustein-Vorschläge in der Bemerkung --- */

function fillVorschlaege() {
    if (!ui.bausteineOk) return;
    DOM.form.querySelectorAll('[data-vorschlaege]').forEach(box => {
        const list = zugeordnet(box.dataset.vorschlaege).map(findBaustein).filter(b => b?.mangelVorgefunden);
        box.innerHTML = list.map(b => `
            <button type="button" class="chip-btn js-vorschlag" data-key="${esc(b.key)}" title="${esc(b.mangelVorgefunden)}">
                ${icon('plus', 12)}<span class="chip-btn-text">${esc([b.gesetzKuerzel, b.paragraf].filter(Boolean).join(' '))}${b.titel ? ` – ${esc(b.titel)}` : ''}</span>
            </button>`).join('');
    });
}

function insertVorschlag(btn) {
    const b = findBaustein(btn.dataset.key);
    const ta = btn.closest('.bg-bemerkung')?.querySelector('textarea');
    if (!b || !ta) return;
    ta.value = ta.value.trim() ? `${ta.value.trim()}\n${b.mangelVorgefunden}` : b.mangelVorgefunden;
    onInput(ta);
    ta.focus();
}

/* --- Diktat (Web Speech API) --- */

const LS_DIKTAT = 'arbeitsSafe_diktat_ok';
let diktat = null;

function stopDiktat() {
    if (!diktat) return;
    diktat.rec.onend = null;
    try { diktat.rec.stop(); } catch { /* bereits beendet */ }
    diktat.btn.setAttribute('aria-pressed', 'false');
    diktat.btn.classList.remove('is-recording');
    diktat = null;
}

async function toggleDiktat(btn) {
    if (diktat) { const same = diktat.btn === btn; stopDiktat(); if (same) return; }
    let ok = false;
    try { ok = localStorage.getItem(LS_DIKTAT) === '1'; } catch { /* privat */ }
    if (!ok) {
        const zustimmung = await confirmDialog({
            title: 'Spracheingabe nutzen?',
            text: 'Die Spracherkennung des Browsers überträgt Ihre Aufnahme in der Regel an den Browser-Hersteller (z. B. Google, Apple, Microsoft). Bitte keine Namen oder personenbezogenen Daten diktieren.',
            okLabel: 'Verstanden, starten'
        });
        if (!zustimmung) return;
        try { localStorage.setItem(LS_DIKTAT, '1'); } catch { /* privat */ }
    }
    const ta = document.getElementById(btn.dataset.target);
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!ta || !SR) return;
    const rec = new SR();
    rec.lang = 'de-DE';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = e => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
            if (!e.results[i].isFinal) continue;
            const t = e.results[i][0].transcript.trim();
            if (!t) continue;
            ta.value = ta.value.trim() ? `${ta.value.trim()} ${t}` : t;
            onInput(ta);
        }
    };
    rec.onerror = e => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') showToast('Mikrofon nicht freigegeben', 'error');
        else if (e.error !== 'no-speech' && e.error !== 'aborted') showToast('Spracheingabe nicht verfügbar', 'error');
    };
    rec.onend = () => stopDiktat();
    try { rec.start(); } catch { showToast('Spracheingabe nicht verfügbar', 'error'); return; }
    diktat = { rec, btn };
    btn.setAttribute('aria-pressed', 'true');
    btn.classList.add('is-recording');
}

/** Rundgang: Einzelfrage ↔ Liste umschalten (pro Gerät gemerkt), aktuelle Frage beibehalten. */
function toggleEinzel() {
    setEinzelGewuenscht(!einzelGewuenscht());
    const aktiv = DOM.form.querySelector('.bg-item.is-active')?.dataset.item;
    renderForm();
    const el = aktiv && document.getElementById(`item-${aktiv}`);
    if (el) requestAnimationFrame(() => openItem(el));
}

/** Alle offenen Ja/Nein- bzw. Ampel-Fragen des Abschnitts positiv beantworten (mit Rückgängig per Bestätigung). */
async function alleOffenenJa() {
    const a = abschnittById(ui.page);
    if (!a) return;
    const offen = sichtbareItems(a, ui.rev).filter(it => schnellJa(it) && !istBeantwortet(it, ui.rev.antworten));
    if (!offen.length) { showToast('Keine offenen Ja/Nein-Fragen'); return; }
    const n = offen.length;
    const ok = await confirmDialog({
        title: n === 1 ? 'Offene Frage mit „Ja“ beantworten?' : `${n} offene Fragen mit „Ja“ beantworten?`,
        text: `Betrifft nur noch nicht beantwortete Fragen in „${a.titel}“ (Ampel: grün). Bitte nur verwenden, wenn alle tatsächlich geprüft wurden.`,
        okLabel: n === 1 ? 'Mit „Ja“ beantworten' : `${n} × „Ja“ setzen`
    });
    if (!ok || !ui.rev || ui.page !== a.id) return;
    const snapshot = offen.map(it => ({ key: it.id, prev: ui.rev.antworten[it.id] }));
    offen.forEach(it => { ui.rev.antworten[it.id] = schnellJa(it); });
    afterChange();
    renderForm();
    showUndo(`${n} Antwort${n === 1 ? '' : 'en'} gesetzt`, restoreAntworten(snapshot));
}

/** Tastatursteuerung im Erfassen-Formular. */
const TASTE = { j: 'ja', y: 'ja', n: 'nein', e: 'entfaellt', g: 'gruen', r: 'rot' };
function onFormKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || !DOM.form.offsetParent) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (!DOM.pickModal.hidden || document.querySelector('.confirm-dialog') || DOM.sections?.classList.contains('is-open')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        stepPage(e.key === 'ArrowRight' ? 1 : -1);
        return;
    }
    if (ui.page === 'kopf') return;
    const items = [...DOM.form.querySelectorAll('.bg-item[data-item]')].filter(el => el.offsetParent);
    if (!items.length) return;
    const active = DOM.form.querySelector('.bg-item.is-active');

    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && einzelSection()) {
        e.preventDefault();
        einzelSchritt(e.key === 'ArrowDown' ? 1 : -1);
        return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const idx = items.indexOf(active);
        const ziel = items[idx < 0 ? 0 : Math.max(0, Math.min(items.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (!ziel || ziel === active) return;
        e.preventDefault();
        if (active?.classList.contains('is-answered')) setCollapsed(active, true);
        openItem(ziel);
        return;
    }
    if (!active) return;
    const btns = [...active.querySelectorAll(`.choice[data-key="${CSS.escape(active.dataset.item)}"]`)];
    if (!btns.length) return;
    const k = e.key.toLowerCase();
    const btn = /^[1-9]$/.test(k) ? btns[Number(k) - 1] : btns.find(b => b.dataset.val === TASTE[k]);
    if (!btn) return;
    e.preventDefault();
    onChoice(btn);
}

function afterMainAnswer(itemEl, item, val) {
    const kritisch = updateBemerkung(itemEl, item, val);
    updateFelder(itemEl, item);
    if (!val) { setCollapsed(itemEl, false); return; }
    // Einzelfrage-Modus: kein automatisches Weiter – weiter per „Weiter“ oder Wischen.
    if (itemEl.closest('.bg-section.is-einzel')) return;
    // Bei kritischer Antwort oder weiteren Eingaben (Prüfpunkte/sichtbare Felder) bleibt die Frage offen.
    const felder = item.felder?.length && felderSichtbar(item, val);
    if (kritisch || item.pruefpunkte?.length || felder) return;
    setCollapsed(itemEl, true);
    advanceFrom(itemEl);
}

/** Antwort setzen. Erneutes Antippen der gewählten Antwort ändert nichts (Doppeltipp-Schutz). */
function onChoice(btn) {
    const { scope, key, val } = btn.dataset;
    const target = scope === 'kopf' ? ui.rev.kopfdaten : ui.rev.antworten;
    if (target[key] === val) return;
    btn.parentElement.querySelectorAll('.choice').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.val === val)));
    setValue(scope, key, val);
    if (scope === 'kopf') updateBedingteFelder(key);
    if (scope === 'kopf' && key === UMWELT_KEY) umweltZustaendigkeit(val);
    if (scope !== 'antwort') return;
    const itemEl = btn.closest('.bg-item');
    const item = itemEl && abschnittById(ui.page)?.items.find(it => it.id === key);
    if (!item) return;
    afterMainAnswer(itemEl, item, val);
    if (key === 'c_gb_vorhanden' && val === 'nein') alleGbNein();
}

const UMWELT_KEY = 'umwelt_zustaendig';

/** Keine Zuständigkeit im Umweltschutz: alle Umweltschutz-Abschnitte „Entfällt“ (bei „Ja“ wieder aktiv). */
function umweltZustaendigkeit(val) {
    const ids = ui.def.abschnitte.filter(a => a.gruppe === 'umweltschutz').map(a => a.id);
    if (!ids.length || (val !== 'ja' && val !== 'nein')) return;
    ids.forEach(id => { if (val === 'nein') ui.rev.abschnitteEntfallen[id] = true; else delete ui.rev.abschnitteEntfallen[id]; });
    afterChange();
    renderSectionBar();
    showToast(val === 'nein' ? 'Umweltschutz: alle Abschnitte als „Entfällt“ gekennzeichnet' : 'Umweltschutz-Abschnitte wieder aktiviert');
}

/** Kopffelder mit „zeigeWenn“ ein-/ausblenden; beim Ausblenden wird der Wert gelöscht. */
function updateBedingteFelder(quelle) {
    DOM.form.querySelectorAll(`.bg-field[data-zeige-feld="${CSS.escape(quelle)}"]`).forEach(w => {
        const sichtbar = ui.rev.kopfdaten[quelle] === w.dataset.zeigeWert;
        w.hidden = !sichtbar;
        if (sichtbar) return;
        const key = w.dataset.keyWrap;
        if (ui.rev.kopfdaten[key] !== undefined) setValue('kopf', key, '');
        w.querySelectorAll('input:not([type=checkbox]), select').forEach(i => { i.value = ''; });
        w.querySelectorAll('input[type=checkbox]').forEach(i => { i.checked = false; });
        w.querySelectorAll('.choice').forEach(b => b.setAttribute('aria-pressed', 'false'));
    });
}

/** Keine GB mit Dokumentation: alle übrigen Fragen in Block C gelten als „Nein“ (Ampel: rot). */
function alleGbNein() {
    const rest = abschnittById(ui.page)?.items.filter(it => it.id !== 'c_gb_vorhanden' && ['ampel', 'jn', 'jne'].includes(it.antwort)) || [];
    for (const it of rest) {
        const v = it.antwort === 'ampel' ? 'rot' : 'nein';
        if (ui.rev.antworten[it.id] === v) continue;
        setValue('antwort', it.id, v);
        DOM.form.querySelectorAll(`.choice[data-key="${CSS.escape(it.id)}"]`)
            .forEach(b => b.setAttribute('aria-pressed', String(b.dataset.val === v)));
        const el = DOM.form.querySelector(`.bg-item[data-item="${CSS.escape(it.id)}"]`);
        if (el) afterMainAnswer(el, it, v);
    }
    showToast('Block C: alle Fragen mit „Nein“ beantwortet');
}

/** Hauptantwort einer Frage bewusst entfernen (eigene Schaltfläche statt erneutem Antippen). */
function resetAnswer(itemEl) {
    const item = abschnittById(ui.page)?.items.find(it => it.id === itemEl.dataset.item);
    if (!item || ui.rev.antworten[item.id] === undefined) return;
    itemEl.querySelectorAll(`.choice[data-key="${CSS.escape(item.id)}"]`).forEach(b => b.setAttribute('aria-pressed', 'false'));
    setValue('antwort', item.id, '');
    updateBemerkung(itemEl, item, '');
    updateFelder(itemEl, item);
    setCollapsed(itemEl, false);
    showToast(`${item.nr || itemTitel(item)}: Antwort zurückgesetzt`);
}

function onInput(el) {
    const { scope, key } = el.dataset;
    if (!scope || !key) return;
    if (el.type === 'checkbox') {
        if (el.dataset.multi !== undefined) {
            const target = scope === 'kopf' ? ui.rev.kopfdaten : ui.rev.antworten;
            const set = new Set(Array.isArray(target[key]) ? target[key] : []);
            el.checked ? set.add(el.dataset.multi) : set.delete(el.dataset.multi);
            setValue(scope, key, [...set]);
        } else {
            setValue(scope, key, el.checked);
        }
        return;
    }
    setValue(scope, key, el.type === 'number' && el.value !== '' ? Number(el.value) : el.value);
    if (scope === 'kopf' && ['an_maennlich', 'an_weiblich', 'an_unter18'].includes(key)) {
        const kd = ui.rev.kopfdaten;
        const summe = ['an_maennlich', 'an_weiblich', 'an_unter18'].reduce((a, k) => a + (Number(kd[k]) || 0), 0);
        setValue('kopf', 'an_gesamt', summe);
        const g = DOM.form.querySelector('[data-scope="kopf"][data-key="an_gesamt"]');
        if (g) g.value = summe;
    }
    if (scope === 'kopf' && ['an_gesamt', 'an_maennlich', 'an_weiblich', 'an_unter18'].includes(key)) autoAuswahlverfahren();
}

/** < 20 oder > 99 AN: risikoorientiert automatisch; 20–99 AN: Auswahl durch Bediener. */
function autoAuswahlverfahren() {
    const n = Number(ui.rev.kopfdaten.an_gesamt);
    if (!(n > 0) || (n >= 20 && n <= 99)) return;
    const f = ui.def.kopfdaten.find(x => x.id === 'auswahlverfahren');
    const val = f?.optionen.find(o => o.startsWith('risikoorientiert'));
    if (!val || ui.rev.kopfdaten.auswahlverfahren === val) return;
    setValue('kopf', 'auswahlverfahren', val);
    DOM.form.querySelectorAll('.choice[data-scope="kopf"][data-key="auswahlverfahren"]')
        .forEach(b => b.setAttribute('aria-pressed', String(b.dataset.val === val)));
    const sel = DOM.form.querySelector('select[data-key="auswahlverfahren"]');
    if (sel) sel.value = val;
}

function onEntfaellt(input) {
    const id = input.dataset.entfaellt;
    if (input.checked) ui.rev.abschnitteEntfallen[id] = true;
    else delete ui.rev.abschnitteEntfallen[id];
    afterChange();
    renderForm();
    if (input.checked) {
        showUndo('Abschnitt als „entfällt“ markiert', () => { delete ui.rev.abschnitteEntfallen[id]; });
    } else hideUndo();
}

/* =========================================================================
   AUSWERTUNG
   ========================================================================= */

function feststellungEditor(item, fs, abschnitt) {
    const id = esc(item.id);
    const area = (key, label, value, rows = 3, hint = '') => `
        <div class="field bg-field">
            <label class="field-label" for="fs-${id}-${key}">${label}</label>
            <textarea class="input bg-textarea" id="fs-${id}-${key}" rows="${rows}" data-fs-item="${id}" data-fs-key="${key}">${esc(value)}</textarea>
            ${hint}
        </div>`;
    /** Einklappbarer Block: ausgefüllt = zu (mit Vorschau), leer = offen. */
    const sec = (key, label, value, rows = 3, hint = '') => {
        const gefuellt = !!String(value).trim();
        const vorschau = gefuellt ? `<span class="bg-fs-sec-preview">${esc(String(value).replace(/\s*\n\s*/g, ' · '))}</span>` : '<span class="bg-fs-sec-preview is-empty">leer</span>';
        return `
        <details class="bg-fs-sec${gefuellt ? ' is-filled' : ''}"${gefuellt ? '' : ' open'}>
            <summary><span class="bg-fs-sec-label">${label}</span>${vorschau}</summary>
            ${area(key, label, value, rows, hint)}
        </details>`;
    };
    const zug = zugeordnet(item.id).map(findBaustein).filter(Boolean);
    const vorschlag = sachverhaltVorschlag(item, ui.rev.antworten);
    const abweichend = vorschlag && vorschlag !== (fs.sachverhalt || '').trim();
    const syncHint = abweichend ? `
            <div class="bg-fs-sync">
                <span class="bg-hint">Die Bemerkung im Bogen weicht vom Sachverhalt ab.</span>
                <button type="button" class="btn btn--ghost btn--sm js-fs-sync" data-item="${id}">${icon('rotate', 14)} Aus Bemerkung übernehmen</button>
            </div>` : '';
    return `
    <div class="bg-fs-editor">
        ${zug.length ? `
        <div class="bg-fs-bausteine">
            <span class="bg-hint">Zugeordnete Textbausteine: ${zug.map(b => esc(`${b.gesetzKuerzel} ${b.paragraf}${b.absatz ? ` Abs. ${b.absatz}` : ''}`)).join(', ')}</span>
            <button type="button" class="btn btn--ghost btn--sm js-fs-fill" data-item="${id}">${icon('sparkles', 15)} Leere Felder aus Textbausteinen füllen</button>
        </div>` : ''}
        ${area('sachverhalt', 'Sachverhalt', fs.sachverhalt, 3, syncHint)}
        ${sec('feststellung', 'Feststellung', fs.feststellung)}
        ${sec('rechtsgrundlageText', 'Rechtsgrundlage (Wortlaut)', fs.rechtsgrundlageText || '', 3)}
        ${sec('massnahme', 'Maßnahme', fs.massnahme)}
        <div class="bg-fs-foot">
            <button type="button" class="link-btn js-goto-item" data-abschnitt="${esc(abschnitt.id)}" data-item="${id}">Zur Frage im Bogen</button>
            <button type="button" class="btn btn--ghost btn--sm js-fs-toggle" data-item="${id}">${icon('check', 14)} Fertig</button>
        </div>
    </div>`;
}

/** Status einer übernommenen Feststellung als kurze Hinweise (fehlende Angaben, Frist). */
function feststellungStatus(item, fs) {
    const fehlt = [!fs.sachverhalt?.trim() && 'Sachverhalt', !fs.massnahme?.trim() && 'Maßnahme'].filter(Boolean);
    const vorschlag = sachverhaltVorschlag(item, ui.rev.antworten);
    return [
        ...fehlt.map(f => `<span class="bg-bf-tag is-warn">${esc(f)} fehlt</span>`),
        vorschlag && vorschlag !== (fs.sachverhalt || '').trim() ? '<span class="bg-bf-tag is-warn">Bemerkung geändert</span>' : ''
    ].join('');
}

/**
 * Auffälliger Punkt als kompakte Zeile: Haken = übernehmen, Tipp auf die Zeile = bearbeiten.
 * Es ist immer höchstens ein Editor offen.
 */
function befundTemplate(b) {
    const fs = ui.rev.feststellungen[b.item.id];
    const checked = !!fs?.uebernehmen;
    const offen = checked && ui.fsOffen === b.item.id;
    const id = esc(b.item.id);
    const titel = b.item.titel || b.item.frage;
    const rundgang = neinHeisstNichtVorhanden(b.abschnitt, b.item) && b.gruende.includes('nein');
    const gruende = [
        ...b.gruende.filter(g => g !== 'feld').map(g => `<span class="bg-bf-tag bg-grund" data-grund="${g}">${esc(GRUND_LABEL[g])}</span>`),
        ...b.felder.map(m => `<span class="bg-bf-tag bg-grund" data-grund="feld">${esc(`${m.label}: ${m.wert}`)}</span>`),
        b.antwort && !b.gruende.includes(b.antwort) ? `<span class="bg-bf-tag">${esc(ANTWORT_LABEL[b.antwort] || b.antwort)}</span>` : '',
        rundgang ? '<span class="bg-bf-tag">nicht vorhanden</span>' : ''
    ].join('');
    const text = (checked ? (fs.sachverhalt || fs.feststellung) : b.bemerkung || '').trim();
    const inhalt = `
            <span class="bg-bf-title">${b.item.nr ? `<span class="bg-bf-nr">${esc(b.item.nr)}</span> ` : ''}${esc(titel)}</span>
            <span class="bg-bf-tags">${gruende}${checked && !offen ? feststellungStatus(b.item, fs) : ''}</span>
            ${text && !offen ? `<span class="bg-bf-text">${esc(text)}</span>` : ''}`;
    return `
    <article class="bg-item bg-befund${checked ? ' is-selected' : ''}${offen ? ' is-open' : ''}" data-befund="${id}">
        <div class="bg-bf-row">
            <label class="bg-bf-take">
                <input type="checkbox" id="take-${id}" data-take="${id}"${checked ? ' checked' : ''} aria-label="Feststellung übernehmen: ${esc(titel)}">
            </label>
            ${checked
                ? `<button type="button" class="bg-bf-main js-fs-toggle" data-item="${id}" aria-expanded="${offen}">${inhalt}
                   <span class="bg-bf-chev">${icon(offen ? 'chevronUp' : 'chevronDown', 18)}</span></button>`
                : `<label class="bg-bf-main" for="take-${id}">${inhalt}</label>`}
        </div>
        ${offen ? feststellungEditor(b.item, fs, b.abschnitt) : ''}
    </article>`;
}

/** Vollständigkeit vor dem Abschluss: kompakte Zeile, aufklappbar mit Sprüngen in den Bogen. */
function abschlussTemplate(pr) {
    const ok = !pr.offenAnzahl;
    if (ok) {
        return `<div class="bg-abschluss is-ok">${icon('check', 18)}<span><strong>Bogen vollständig:</strong> alle Fragen beantwortet.</span></div>`;
    }
    const sprung = (a, it) => `<button type="button" class="bg-abschluss-row js-goto-item" data-abschnitt="${esc(a.id)}" data-item="${esc(it.id)}">
            <span>${it.nr ? `<strong>${esc(it.nr)}</strong> ` : ''}${esc(itemTitel(it))}</span>${icon('arrowUp', 14)}</button>`;
    return `
    <details class="bg-abschluss"${ui.abschlussOffen ? ' open' : ''}>
        <summary>
            ${icon('info', 18)}
            <span class="bg-abschluss-sum">
                ${pr.offenAnzahl} offene Frage${pr.offenAnzahl === 1 ? '' : 'n'}
            </span>
            <span class="bg-abschluss-more">anzeigen</span>
        </summary>
        ${pr.offen.length ? `
        <div class="bg-abschluss-group">
            <p class="bg-abschluss-head">Offene Fragen je Abschnitt</p>
            ${pr.offen.map(x => `<button type="button" class="bg-abschluss-row js-goto-item" data-abschnitt="${esc(x.abschnitt.id)}" data-item="${esc(x.items[0].id)}">
                <span>${esc(x.abschnitt.titel)} <strong class="bg-abschluss-n">${x.items.length} offen</strong></span>${icon('arrowUp', 14)}</button>`).join('')}
        </div>` : ''}
    </details>`;
}

/** Auffällige Punkte nach Abschnitt gruppiert (Reihenfolge des Bogens). */
function befundeNachAbschnitt(list) {
    let aktuell = null;
    return list.map(b => {
        const kopf = b.abschnitt !== aktuell
            ? `<h3 class="bg-ausw-group"><span>${esc(gruppeLabel(b.abschnitt.gruppe))}</span> ${esc(b.abschnitt.titel)}</h3>`
            : '';
        aktuell = b.abschnitt;
        return kopf + befundTemplate(b);
    }).join('');
}

const FILTER_GRUENDE = { rot: ['nein', 'rot', 'feld'], gelb: ['gelb'] };

/** Auffällige Punkte gemäß gewähltem Mängel-Filter (rot = Nein/Ampel rot/Zusatzangabe, gelb = Ampel gelb). */
function gefilterteBefunde(opts) {
    const list = befunde(ui.def, ui.rev, opts);
    const g = FILTER_GRUENDE[ui.mangelFilter];
    return g ? list.filter(b => b.gruende.some(x => g.includes(x))) : list;
}

function renderAuswertung() {
    if (!ui.def || !ui.rev) return;
    DOM.rundgangToggle.checked = ui.rundgangNein;
    const opts = { rundgangNein: ui.rundgangNein };
    const list = gefilterteBefunde(opts);
    DOM.abschluss.innerHTML = abschlussTemplate(abschlussPruefung(ui.def, ui.rev, opts));
    updateAuswertungMeta(list);
    document.body.classList.toggle('fs-open', !!ui.fsOffen);
    DOM.auswertung.innerHTML = list.length
        ? befundeNachAbschnitt(list)
        : ui.mangelFilter !== 'alle'
            ? `<div class="state-box">
               <div class="state-icon">${icon('check', 26)}</div>
               <p class="state-title">Keine ${ui.mangelFilter === 'rot' ? 'roten' : 'gelben'} Mängel</p>
               <p class="state-text">Wähle oben „Alle“, um sämtliche Auffälligkeiten zu sehen.</p>
           </div>`
            : `<div class="state-box">
               <div class="state-icon">${icon('check', 26)}</div>
               <p class="state-title">Keine Auffälligkeiten</p>
               <p class="state-text">Es gibt keine Antworten „Nein“, keine Ampel gelb/rot, keine Mängel in Zusatzangaben und keine Bemerkungen.</p>
           </div>`;
}

function updateAuswertungMeta(list) {
    const n = getFeststellungen(ui.def, ui.rev).length;
    const alle = list.length && list.every(b => ui.rev.feststellungen[b.item.id]?.uebernehmen);
    DOM.toDraftBtn.disabled = n === 0;
    if (DOM.toDraftN) DOM.toDraftN.textContent = `(${n})`;
    const filter = [['alle', 'Alle'], ['rot', 'Rot'], ['gelb', 'Gelb']].map(([k, l]) =>
        `<button type="button" class="chip-btn bg-filter js-mangel-filter" data-filter="${k}" aria-pressed="${ui.mangelFilter === k}">${l}</button>`).join('');
    DOM.auswertungMeta.innerHTML = `
        <div class="bg-filter-row" role="group" aria-label="Mängel anzeigen">${filter}</div>
        <span class="chip">${list.length} auffällige${list.length === 1 ? 'r Punkt' : ' Punkte'}</span>
        <span class="chip${n ? ' chip--accent' : ''}">${n} Feststellung${n === 1 ? '' : 'en'} übernommen</span>
        ${list.length ? `<button type="button" class="chip-btn js-take-all" data-all="${alle ? '0' : '1'}">${icon(alle ? 'minus' : 'checkSquare', 14)} ${alle ? 'Alle abwählen' : 'Alle übernehmen'}</button>` : ''}`;
}

/** Auswertung neu zeichnen, Scrollposition halten. */
function rerenderAuswertung() {
    const scroller = DOM.auswertung.closest('.scroll-area');
    const top = scroller.scrollTop;
    renderAuswertung();
    scroller.scrollTop = top;
}

const itemById = id => einheitById(ui.def, ui.rev.antworten, id);

function onTake(input) {
    const item = itemById(input.dataset.take);
    if (!item) return;
    ensureFeststellung(ui.rev, item).uebernehmen = input.checked;
    // Nur übernehmen, Editor bleibt zu (Aufklappen per Tipp auf die Zeile).
    if (!input.checked && ui.fsOffen === item.id) ui.fsOffen = null;
    afterChange();
    rerenderAuswertung();
}

/** Geöffnete Feststellung oben zeigen (ein zuvor offener Editor darüber schließt sich ggf.). */
function scrollToBefund(itemId) {
    document.querySelector(`[data-befund="${CSS.escape(itemId)}"]`)?.scrollIntoView({ block: 'start' });
}

function takeAll(on) {
    const list = gefilterteBefunde({ rundgangNein: ui.rundgangNein });
    list.forEach(b => { ensureFeststellung(ui.rev, b.item).uebernehmen = on; });
    if (!on) ui.fsOffen = null;
    afterChange();
    rerenderAuswertung();
    showToast(on ? `${list.length} Feststellung${list.length === 1 ? '' : 'en'} übernommen` : 'Alle Feststellungen abgewählt');
}

function toggleEditor(itemId) {
    ui.fsOffen = ui.fsOffen === itemId ? null : itemId;
    rerenderAuswertung();
    if (ui.fsOffen) scrollToBefund(itemId);
}

function syncSachverhalt(itemId) {
    const fs = ui.rev.feststellungen[itemId];
    const item = itemById(itemId);
    if (!fs || !item) return;
    fs.sachverhalt = sachverhaltVorschlag(item, ui.rev.antworten);
    afterChange();
    rerenderAuswertung();
}

function onFeststellungInput(el) {
    const fs = ui.rev.feststellungen[el.dataset.fsItem];
    if (!fs) return;
    const key = el.dataset.fsKey;
    fs[key] = el.value;
    afterChange();
}

function fillFromBausteine(itemId) {
    const fs = ui.rev.feststellungen[itemId];
    if (!fs) return;
    if (!vorbelegen(fs, itemId, itemById(itemId)?.elternId)) { showToast('Keine Textbausteine verfügbar', 'error'); return; }
    afterChange();
    rerenderAuswertung();
}

async function toDraft() {
    const list = getFeststellungen(ui.def, ui.rev);
    if (!list.length) return;
    store.flush();
    try {
        const abgleich = entwurfAbgleich(list);
        let ersetzen = false;
        if (abgleich.geaendert.length) {
            const n = abgleich.geaendert.length;
            const hand = abgleich.geaendert.filter(g => g.handBearbeitet).length;
            ersetzen = await confirmDialog({
                title: n === 1 ? 'Geänderte Feststellung aktualisieren?' : `${n} geänderte Feststellungen aktualisieren?`,
                text: `${n === 1 ? 'Eine bereits übernommene Feststellung wurde' : `${n} bereits übernommene Feststellungen wurden`} seit der Übernahme im Bogen geändert.`
                    + (hand ? `\n\n${hand === 1 ? 'Ein Punkt wurde' : `${hand} Punkte wurden`} im Entwurf von Hand bearbeitet – diese Bearbeitung wird beim Aktualisieren ersetzt.` : '')
                    + (abgleich.neu.length ? `\n\nNeue Feststellungen (${abgleich.neu.length}) werden in jedem Fall angehängt.` : ''),
                okLabel: 'Im Entwurf aktualisieren',
                cancelLabel: 'Entwurf so lassen',
                danger: hand > 0
            });
        }
        const { neu, aktualisiert } = await entwurfSchreiben(abgleich, ersetzen);
        if (!neu && !aktualisiert) { showToast('Der Entwurf ist bereits auf dem aktuellen Stand'); return; }
        const teile = [
            neu && `${neu} Punkt${neu === 1 ? '' : 'e'} übernommen`,
            aktualisiert && `${aktualisiert} aktualisiert`
        ].filter(Boolean);
        const msg = `Revisionsbogen: ${teile.join(', ')}`;
        try { sessionStorage.setItem('arbeitsSafe_flash', JSON.stringify({ msg, neu })); } catch { /* privat */ }
        await kv.whenIdle(); // Entwurf dauerhaft gespeichert, bevor die Haupt-App ihn liest
        location.href = 'index.html#document';
    } catch (e) {
        console.error(e);
        showToast('Übernahme fehlgeschlagen', 'error');
    }
}

/* =========================================================================
   ZUORDNUNG TEXTBAUSTEINE (aus den Einstellungen erreichbar)
   ========================================================================= */

const bausteinLabel = b => `${b.gesetzKuerzel} ${b.paragraf}${b.absatz ? ` Abs. ${b.absatz}` : ''}`;

function renderZuordnung() {
    if (!ui.def) return;
    if (!ui.bausteineOk) {
        DOM.zuordnung.innerHTML = '<p class="bg-empty">Die Textbausteine (gesetze.csv) konnten nicht geladen werden.</p>';
        return;
    }
    const kopf = `
        <div class="bg-zuo-actions">
            ${weichtAb() ? `<button type="button" class="btn btn--ghost btn--sm js-zuo-reset-all">${icon('x', 15)} Alle eigenen Änderungen verwerfen</button>` : ''}
            <button type="button" class="btn btn--ghost btn--sm js-zuo-export">${icon('download', 15)} Zuordnung exportieren (JSON)</button>
        </div>`;
    DOM.zuordnung.innerHTML = kopf + ui.def.abschnitte.map(a => `
        <section class="bg-section">
            <header class="bg-section-head">
                <div class="bg-section-tags"><span class="chip">${esc(gruppeLabel(a.gruppe))}</span></div>
                <h2>${esc(a.titel)}</h2>
            </header>
            ${a.items.map(it => zuoBlock(it.id, it.nr, it.titel || it.frage)
                + (pruefpunkteZerlegbar(it)
                    ? it.pruefpunkte.map((p, i) => zuoBlock(pruefpunktId(it.id, i), it.nr, `Prüfpunkt (Mangel bei ${it.antwort === 'ampel' ? 'Gelb/Rot' : 'Nein'}): ${p}`, true)).join('')
                    : '')).join('')}
        </section>`).join('');
}

let bausteinCache = [];

/** Frage bzw. Prüfpunkt einer Zuordnung: { titel, rechtsgrundlagen } (Prüfpunkt erbt die Rechtsgrundlagen der Frage). */
function zuoZiel(id) {
    for (const it of ui.def.abschnitte.flatMap(a => a.items)) {
        if (it.id === id) return { titel: it.titel || it.frage, rechtsgrundlagen: it.rechtsgrundlagen };
        const i = (it.pruefpunkte || []).findIndex((_, n) => pruefpunktId(it.id, n) === id);
        if (i >= 0) return { titel: `${(it.titel || it.frage || '').replace(/[:\s]+$/, '')}: ${it.pruefpunkte[i]}`, rechtsgrundlagen: it.rechtsgrundlagen };
    }
    return null;
}

/* =========================================================================
   REIHENFOLGE (über Einstellungen erreichbar)
   ========================================================================= */

function renderReihenfolge() {
    if (!ui.def) return;
    const gruppen = reihenfolge.gruppenReihenfolge(ui.def);
    const pfeile = (attr, i, n, label) => `
        <span class="bg-rf-btns">
            <button type="button" class="icon-btn js-rf-move" ${attr} data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="${esc(label)} nach oben">${icon('arrowUp', 16)}</button>
            <button type="button" class="icon-btn js-rf-move" ${attr} data-dir="1" ${i === n - 1 ? 'disabled' : ''} aria-label="${esc(label)} nach unten">${icon('arrowDown', 16)}</button>
        </span>`;
    DOM.reihenfolge.innerHTML = `
        ${reihenfolge.istStandardReihenfolge(ui.def) ? '' : `<div class="bg-zuo-actions"><button type="button" class="btn btn--ghost btn--sm js-rf-reset">${icon('rotate', 15)} Standardreihenfolge wiederherstellen</button></div>`}
        ${gruppen.map((g, gi) => {
            const liste = ui.def.abschnitte.filter(a => a.gruppe === g);
            return `
            <section class="bg-section">
                <header class="bg-section-head bg-rf-row">
                    <h2>${esc(gruppeLabel(g))}</h2>
                    ${pfeile(`data-gruppe="${esc(g)}"`, gi, gruppen.length, `Bereich ${gruppeLabel(g)}`)}
                </header>
                ${liste.map((a, ai) => `
                <div class="bg-rf-row bg-rf-item">
                    <span>${esc(a.titel)}</span>
                    ${pfeile(`data-abschnitt="${esc(a.id)}"`, ai, liste.length, a.titel)}
                </div>`).join('')}
            </section>`;
        }).join('')}`;
}

function rfMove(btn) {
    const dir = Number(btn.dataset.dir);
    const r = reihenfolge.ausDef(ui.def);
    if (btn.dataset.gruppe) {
        const i = r.gruppen.indexOf(btn.dataset.gruppe);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= r.gruppen.length) return;
        [r.gruppen[i], r.gruppen[j]] = [r.gruppen[j], r.gruppen[i]];
    } else {
        const a = abschnittById(btn.dataset.abschnitt);
        const geschw = r.abschnitte.filter(id => abschnittById(id).gruppe === a.gruppe);
        const k = geschw.indexOf(a.id) + dir;
        if (k < 0 || k >= geschw.length) return;
        const i = r.abschnitte.indexOf(a.id);
        const j = r.abschnitte.indexOf(geschw[k]);
        [r.abschnitte[i], r.abschnitte[j]] = [r.abschnitte[j], r.abschnitte[i]];
    }
    reihenfolgeSetzen(r);
    const sel = btn.dataset.gruppe ? `[data-gruppe="${CSS.escape(btn.dataset.gruppe)}"]` : `[data-abschnitt="${CSS.escape(btn.dataset.abschnitt)}"]`;
    (DOM.reihenfolge.querySelector(`.js-rf-move${sel}[data-dir="${dir}"]:not(:disabled)`)
        || DOM.reihenfolge.querySelector(`.js-rf-move${sel}:not(:disabled)`))?.focus();
}

function reihenfolgeSetzen(r) {
    reihenfolge.speichereReihenfolge(r);
    reihenfolge.anwenden(ui.def, r);
    formCache.clear();
    lastRendered = null;
    renderReihenfolge();
}

function openPicker(itemId) {
    const item = zuoZiel(itemId);
    if (!item) return;
    ui.pickItem = itemId;
    DOM.pickTitle.textContent = item.titel;
    DOM.pickSearch.value = '';
    renderPickList();
    DOM.pickModal.hidden = false;
    DOM.pickSearch.focus();
}

function closePicker() {
    DOM.pickModal.hidden = true;
    ui.pickItem = null;
}

const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');

/** Passt ein Baustein zu den Rechtsgrundlagen der Frage? 0 = nein, 1 = Gesetz, 2 = Gesetz + Paragraf. */
function passung(b, refs) {
    const kz = norm(b.gesetzKuerzel);
    const par = norm(b.paragraf);
    let best = 0;
    for (const r of refs) {
        if (!kz || !r.includes(kz)) continue;
        // „§1“ darf nicht in „§13“ passen: Zeichen nach dem Treffer darf keine Ziffer sein.
        const i = par ? r.indexOf(par) : -1;
        best = Math.max(best, i >= 0 && !/\d/.test(r[i + par.length] || '') ? 2 : 1);
    }
    return best;
}

function renderPickList() {
    const q = DOM.pickSearch.value.trim().toLowerCase();
    const taken = new Set(zugeordnet(ui.pickItem));
    const refs = (zuoZiel(ui.pickItem)?.rechtsgrundlagen || []).map(norm);
    const list = bausteinCache.filter(b => !taken.has(b.key) && (!q ||
        `${b.gesetzKuerzel} ${b.paragraf} ${b.absatz} ${b.titel} ${b.mangelVorgefunden}`.toLowerCase().includes(q)))
        .map(b => ({ b, p: passung(b, refs) }))
        .sort((x, y) => y.p - x.p); // stabil: CSV-Reihenfolge bleibt innerhalb gleicher Passung erhalten
    DOM.pickList.innerHTML = list.length
        ? list.map(({ b, p }) => `
            <button type="button" class="bg-pick-row js-assign${p ? ' bg-pick-match' : ''}" data-key="${esc(b.key)}">
                <strong>${p ? `<span class="chip chip--accent">${p === 2 ? 'passend' : 'gleiches Gesetz'}</span> ` : ''}${esc(bausteinLabel(b))} — ${esc(b.titel)}</strong>
                <span>${esc((b.mangelVorgefunden || b.handlungsaufforderung || '').slice(0, 160))}</span>
            </button>`).join('')
        : '<p class="bg-empty">Keine passenden Textbausteine.</p>';
}

function gotoItem(abschnittId, itemId) {
    ui.page = abschnittId;
    location.hash = '#erfassen';
    navigate('#erfassen');
    requestAnimationFrame(() => {
        const el = document.getElementById(`item-${itemId}`);
        if (el) openItem(el, { scroll: true });
    });
}

/* --- Speicheranzeige --- */

function setSaveState(s) {
    if (DOM.saveState) {
        DOM.saveState.dataset.state = s;
        DOM.saveState.textContent = { pending: 'Speichert …', ok: 'Gespeichert', error: 'Speichern fehlgeschlagen' }[s] || '';
        DOM.saveState.title = s === 'ok' ? 'Gespeichert' : '';
    }
    if (s === 'error') DOM.saveBanner.hidden = false;
    if (s === 'ok') DOM.saveBanner.hidden = true;
}

function zuoBlock(id, nr, titel, sub = false) {
    const keys = zugeordnet(id);
    return `
                <div class="bg-item bg-zuo-item${sub ? ' bg-zuo-sub' : ''}">
                    <header class="bg-item-head">
                        ${nr ? `<span class="chip chip--accent">${esc(nr)}</span>` : ''}
                        <h3>${esc(titel)}</h3>
                    </header>
                    ${keys.length ? `<div class="bg-zuo-chips">${keys.map(k => {
                        const b = findBaustein(k);
                        const eigen = !istStandard(id, k);
                        return `<span class="chip${b ? '' : ' bg-zuo-missing'}${eigen ? ' bg-zuo-eigen' : ''}" title="${esc((b ? b.titel : 'Baustein nicht mehr in der Datenbank') + (eigen ? ' (eigene Zuordnung)' : ''))}">
                            ${esc(b ? bausteinLabel(b) : k.split('|').slice(0, 2).join(' '))}
                            <button type="button" class="bg-zuo-x js-unassign" data-item="${esc(id)}" data-key="${esc(k)}" aria-label="Zuordnung entfernen">${icon('x', 14)}</button>
                        </span>`;
                    }).join('')}</div>` : sub ? '<p class="bg-hint">Ohne eigene Zuordnung: Textbausteine der Frage.</p>' : ''}
                    <div class="bg-zuo-row">
                        <button type="button" class="btn btn--ghost btn--sm js-pick" data-item="${esc(id)}">${icon('plus', 15)} Textbaustein zuordnen</button>
                        ${weichtAb(id) ? `<button type="button" class="btn btn--ghost btn--sm js-zuo-reset" data-item="${esc(id)}">Standard wiederherstellen</button>` : ''}
                    </div>
                </div>`;
}

/** Notfall-Export aller Revisionen aus dem Arbeitsspeicher (Format der App-Sicherung, dort wiederherstellbar). */
function exportNotfall() {
    const payload = { app: 'Aufsicht+', exportiert: new Date().toISOString(), data: store.sicherungsDaten() };
    downloadJSON(payload, `aufsicht-plus-revisionen-${new Date().toISOString().slice(0, 10)}.json`);
}

/** Wirksame Zuordnung als Datei (ersetzt src/data/bausteine-zuordnung.json als neuen Standard für alle). */
function exportStandard() {
    const ids = ui.def.abschnitte.flatMap(a => a.items.flatMap(i => [i.id, ...(i.pruefpunkte || []).map((_, n) => pruefpunktId(i.id, n))]));
    downloadJSON(exportZuordnung(ids), 'bausteine-zuordnung.json');
}

function downloadJSON(payload, name) {
    downloadBlob(new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' }), name);
}

/** Änderungen aus einem anderen Tab: Ansicht auffrischen, gelöschte offene Revision schließen. */
function onExternalChange() {
    if (ui.rev && !store.getRevision(ui.rev.id)) {
        ui.rev = null;
        showToast('Die geöffnete Revision wurde in einem anderen Fenster gelöscht');
        navigate('#revisionen');
        return;
    }
    if (ui.route === '#revisionen') renderRevList();
    else if (ui.route === '#erfassen') { lastRendered = null; renderForm(); }
    else if (ui.route === '#auswertung') renderAuswertung();
}

/* =========================================================================
   EREIGNISSE
   ========================================================================= */

function wireEvents() {
    document.addEventListener('click', e => {
        const t = e.target;
        // Offene ⋯-Menüs schließen, sobald außerhalb oder auf eine Aktion darin getippt wird.
        document.querySelectorAll('.bg-sec-menu[open]').forEach(m => {
            if (!m.contains(t) || t.closest('.bg-menu-item')) m.open = false;
        });

        const nav = t.closest('.bg-nav-item');
        if (nav) {
            e.preventDefault();
            if (nav.classList.contains('is-disabled')) { showToast('Bitte zuerst eine Revision öffnen'); return; }
            location.hash = nav.dataset.route;
            return;
        }

        const choice = t.closest('.choice');
        if (choice) {
            // Tipp während des automatischen Weiterscrollens (z. B. zweiter Tipp eines Doppeltipps): verwerfen.
            if (tapsLocked()) return;
            onChoice(choice);
            return;
        }

        if (t.closest('.js-sections')) { openSheet(); return; }
        if (t.closest('.js-sheet-close') || t === DOM.sheetBackdrop) { closeSheet(); return; }
        if (t.closest('.js-naechste-offene')) { naechsteOffene(); return; }

        const tn = t.closest('.js-tn');
        if (tn) { onTnChip(tn); return; }

        const jetzt = t.closest('.js-jetzt');
        if (jetzt) {
            const input = document.getElementById(jetzt.dataset.target);
            if (input) {
                input.value = new Date().toTimeString().slice(0, 5);
                onInput(input);
            }
            return;
        }

        const reset = t.closest('.js-item-reset');
        if (reset) { resetAnswer(reset.closest('.bg-item')); return; }

        if (t.closest('.js-save-export')) { exportNotfall(); return; }
        if (t.closest('.js-save-retry')) { store.flush(); return; }

        const vorschlag = t.closest('.js-vorschlag');
        if (vorschlag) { insertVorschlag(vorschlag); return; }
        const mic = t.closest('.js-diktat');
        if (mic) { toggleDiktat(mic); return; }

        if (t.closest('.js-alle-ja')) { alleOffenenJa(); return; }
        if (t.closest('.js-einzel')) { toggleEinzel(); return; }
        if (t.closest('.js-nur-offen')) {
            ui.nurOffen = !ui.nurOffen;
            const sec = DOM.form.querySelector('.bg-section');
            sec?.classList.toggle('is-nur-offen', ui.nurOffen);
            t.closest('.js-nur-offen').setAttribute('aria-pressed', String(ui.nurOffen));
            return;
        }

        const done = t.closest('.js-item-done');
        if (done) {
            const el = done.closest('.bg-item');
            setCollapsed(el, true);
            advanceFrom(el);
            return;
        }

        const info = t.closest('.js-info');
        if (info) {
            const panel = document.getElementById(info.getAttribute('aria-controls'));
            if (panel) {
                panel.hidden = !panel.hidden;
                info.setAttribute('aria-expanded', String(!panel.hidden));
                const el = info.closest('.bg-item');
                if (!panel.hidden && el.classList.contains('is-collapsed')) openItem(el, { scroll: false });
            }
            return;
        }

        const head = t.closest('.bg-item-head');
        if (head && DOM.form.contains(head)) {
            const el = head.closest('.bg-item');
            if (el.dataset.item && !el.closest('.is-einzel') && (t.closest('.js-item-toggle') || el.classList.contains('is-collapsed'))) {
                el.classList.contains('is-collapsed') ? openItem(el, { scroll: false }) : setCollapsed(el, true);
                return;
            }
        }

        if (t.closest('.js-to-draft')) { toDraft(); return; }

        const filterBtn = t.closest('.js-mangel-filter');
        if (filterBtn) { ui.mangelFilter = filterBtn.dataset.filter; ui.fsOffen = null; rerenderAuswertung(); return; }
        const takeAllBtn = t.closest('.js-take-all');
        if (takeAllBtn) { takeAll(takeAllBtn.dataset.all === '1'); return; }
        const fsToggle = t.closest('.js-fs-toggle');
        if (fsToggle) { toggleEditor(fsToggle.dataset.item); return; }
        const fsSync = t.closest('.js-fs-sync');
        if (fsSync) { syncSachverhalt(fsSync.dataset.item); return; }

        const fill = t.closest('.js-fs-fill');
        if (fill) { fillFromBausteine(fill.dataset.item); return; }

        const pick = t.closest('.js-pick');
        if (pick) { openPicker(pick.dataset.item); return; }

        const assign = t.closest('.js-assign');
        if (assign) {
            zuordnen(ui.pickItem, assign.dataset.key);
            closePicker();
            renderZuordnung();
            showToast('Textbaustein zugeordnet', 'success');
            return;
        }

        const unassign = t.closest('.js-unassign');
        if (unassign) { entfernen(unassign.dataset.item, unassign.dataset.key); renderZuordnung(); return; }

        const zuoReset = t.closest('.js-zuo-reset');
        if (zuoReset) { zuruecksetzen(zuoReset.dataset.item); renderZuordnung(); showToast('Standard wiederhergestellt', 'success'); return; }

        if (t.closest('.js-zuo-reset-all')) {
            confirmDialog({
                title: 'Eigene Zuordnungen verwerfen?',
                text: 'Alle eigenen Zuordnungen werden verworfen und die Standard-Zuordnung verwendet.',
                okLabel: 'Verwerfen', danger: true
            }).then(ok => {
                if (!ok) return;
                zuruecksetzen();
                renderZuordnung();
                showToast('Standard-Zuordnung wiederhergestellt', 'success');
            });
            return;
        }

        if (t.closest('.js-zuo-export')) { exportStandard(); return; }

        if (t.closest('[data-close-pick]') || t === DOM.pickModal) { closePicker(); return; }

        const goto = t.closest('.js-goto-item');
        if (goto) { gotoItem(goto.dataset.abschnitt, goto.dataset.item); return; }

        const rfMoveBtn = t.closest('.js-rf-move');
        if (rfMoveBtn) { rfMove(rfMoveBtn); return; }
        if (t.closest('.js-rf-reset')) { reihenfolgeSetzen(null); showToast('Standardreihenfolge wiederhergestellt'); return; }

        const grp = t.closest('.js-gruppe-entfaellt');
        if (grp) {
            const ids = ui.def.abschnitte.filter(a => a.gruppe === grp.dataset.gruppe).map(a => a.id);
            const aus = grp.getAttribute('aria-pressed') !== 'true';
            ids.forEach(id => { if (aus) ui.rev.abschnitteEntfallen[id] = true; else delete ui.rev.abschnitteEntfallen[id]; });
            afterChange();
            renderForm();
            return;
        }

        const page = t.closest('.js-page');
        if (page) { closeSheet(); goToPage(page.dataset.page); return; }

        const open = t.closest('.js-rev-open');
        if (open) { openRevision(open.dataset.id, open.dataset.route || '#erfassen'); return; }

        // Offenes „Mehr“-Menü einer Revision bei Klick daneben schließen.
        document.querySelectorAll('.bg-rev-menu[open]').forEach(m => { if (!m.contains(t)) m.open = false; });

        const dup = t.closest('.js-rev-dup');
        if (dup) {
            store.flush();
            const copy = store.duplicateRevision(dup.dataset.id);
            if (copy) { showToast('Revision dupliziert', 'success'); renderRevList(); }
            return;
        }

        const del = t.closest('.js-rev-del');
        if (del) {
            const rev = store.getRevision(del.dataset.id);
            if (!rev) return;
            (async () => {
                if (confirmDeleteEnabled() && !await confirmDialog({
                    title: 'Revision löschen?',
                    text: `„${revTitel(rev)}“ wird unwiderruflich gelöscht.${entwurfsHinweis([rev.id])}`,
                    okLabel: 'Löschen', danger: true
                })) return;
                loeschen([rev.id]);
                showToast('Revision gelöscht');
            })();
            return;
        }

        if (t.closest('.js-rev-del-expired')) {
            const days = store.retentionDays();
            const ids = store.listRevisionen().filter(rev => store.istAbgelaufen(rev, days)).map(rev => rev.id);
            if (!ids.length) return;
            // Mehrere Revisionen auf einmal: immer nachfragen.
            const was = ids.length === 1 ? 'Die abgelaufene Revision wird' : `Die ${ids.length} abgelaufenen Revisionen werden`;
            confirmDialog({
                title: 'Abgelaufene Revisionen löschen?',
                text: `${was} unwiderruflich gelöscht.${entwurfsHinweis(ids)}`,
                okLabel: 'Löschen', danger: true
            }).then(ok => {
                if (!ok) return;
                loeschen(ids);
                showToast(`${ids.length} Revision${ids.length === 1 ? '' : 'en'} gelöscht`);
            });
        }
    });

    DOM.form.addEventListener('focusin', e => {
        const el = e.target.closest('.bg-item[data-item]');
        if (el) setActive(el);
    });
    DOM.form.addEventListener('input', e => {
        if (e.target.dataset.entfaellt || e.target.dataset.wake) return;
        onInput(e.target);
    });
    // Datenschutzhinweis: auf-/zugeklappt merken (pro Gerät).
    DOM.form.addEventListener('toggle', e => {
        if (!e.target.matches?.('.js-privacy')) return;
        try { localStorage.setItem(LS_PRIVACY, e.target.open ? '1' : '0'); } catch { /* privat */ }
    }, true);
    DOM.form.addEventListener('change', e => {
        if (e.target.dataset.entfaellt) onEntfaellt(e.target);
        if (e.target.dataset.wake) {
            setWakeGewuenscht(e.target.checked);
            formCache.clear();
            syncWakeLock();
        }
    });

    DOM.abschluss.addEventListener('toggle', e => {
        if (e.target.matches?.('.bg-abschluss')) ui.abschlussOffen = e.target.open;
    }, true);
    DOM.auswertung.addEventListener('input', e => {
        if (e.target.dataset.fsItem) onFeststellungInput(e.target);
    });
    DOM.auswertung.addEventListener('change', e => {
        if (e.target.dataset.take) onTake(e.target);
    });
    DOM.rundgangToggle.addEventListener('change', e => {
        ui.rundgangNein = e.target.checked;
        renderAuswertung();
    });

    DOM.pickSearch.addEventListener('input', renderPickList);
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        const menu = document.querySelector('.bg-sec-menu[open]');
        if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); return; }
        if (!DOM.pickModal.hidden) closePicker();
        else if (DOM.sections?.classList.contains('is-open')) closeSheet();
    });
    document.addEventListener('keydown', onFormKey);
    wireSwipe();

    // Tastatur offen im Feststellungs-Editor: zum nächsten Textfeld springen, ohne die Tastatur zu schließen.
    const kbNext = document.getElementById('bgKbNextBtn');
    kbNext?.addEventListener('pointerdown', e => e.preventDefault());
    kbNext?.addEventListener('click', () => {
        const felder = [...document.querySelectorAll('.bg-befund.is-open textarea[data-fs-key]')];
        const i = felder.indexOf(document.activeElement);
        const next = felder[i + 1];
        if (!next) { document.activeElement?.blur(); return; }
        next.closest('details')?.setAttribute('open', '');
        next.focus();
        next.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    });
    document.addEventListener('focusin', e => {
        if (!kbNext) return;
        const felder = [...document.querySelectorAll('.bg-befund.is-open textarea[data-fs-key]')];
        const i = felder.indexOf(e.target);
        if (i >= 0) kbNext.innerHTML = i < felder.length - 1 ? `Nächstes Feld ${icon('arrowDown', 16)}` : `Fertig ${icon('check', 16)}`;
    });

    DOM.newBtn.addEventListener('click', () => {
        if (!ui.def) { showToast('Bogen nicht geladen', 'error'); return; }
        const rev = store.createRevision(ui.def);
        openRevision(rev.id);
    });

    DOM.prevBtn.addEventListener('click', () => pagerSchritt(-1));
    DOM.nextBtn.addEventListener('click', () => pagerSchritt(1));

    // openRevision/gotoItem setzen den Hash und zeichnen sofort: das nachfolgende hashchange nicht erneut
    // rendern (sonst geht die wiederhergestellte Position bzw. die aufgeklappte Frage verloren).
    window.addEventListener('hashchange', () => { if (location.hash !== ui.route) navigate(location.hash); });

    // Sicherstellen, dass beim Verlassen nichts verloren geht.
    const flushIfPending = () => { if (store.hasPendingSave()) store.flush(); };
    window.addEventListener('pagehide', flushIfPending);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushIfPending(); });

    store.setSaveListener(ok => { setSaveState(ok ? 'ok' : 'error'); pruefeSpeicher(!ok); });
    store.setExternalChangeListener(onExternalChange);
    wireKeyboardDetect();
    if (WAKE_OK) document.addEventListener('visibilitychange', syncWakeLock);
    window.addEventListener('resize', placeToasts);
}

/* =========================================================================
   START
   ========================================================================= */

async function boot() {
    // Nutzungshinweise müssen in der Haupt-App bestätigt sein.
    if (!localStorage.getItem(LEGAL_KEY)) { location.replace('index.html'); return; }

    applyAppearance();
    hydrateIcons();
    await kv.init();
    wireEvents();

    try {
        const { def, errors } = await loadBogen();
        reihenfolge.anwenden(def);
        ui.def = def;
        if (errors.length) {
            DOM.errorBanner.hidden = false;
            DOM.errorBanner.textContent = `Die Bogendefinition enthält ${errors.length} Fehler (Details in der Browser-Konsole).`;
        }
    } catch (e) {
        console.error(e);
        DOM.errorBanner.hidden = false;
        DOM.errorBanner.textContent = 'Der Revisionsbogen konnte nicht geladen werden.';
        DOM.newBtn.disabled = true;
    }

    try {
        bausteinCache = await loadBausteine();
        ui.bausteineOk = true;
    } catch (e) {
        console.error(e);
    }

    store.requestPersistence();
    pruefeSpeicher(true);

    const active = store.getActiveId();
    if (active && ui.def) ui.rev = store.getRevision(active);
    ui.page = startSeite(ui.rev);
    navigate(location.hash);
    if (ui.route === '#erfassen') restorePosition();
}

// Alle Module sind geladen und ausgewertet: Startwächter (js/boot.js) entwarnen.
window.__arbeitssafeBoot?.();
installErrorGuard(() => { if (store.hasPendingSave()) store.flush(); });
boot().catch(showRecovery);
