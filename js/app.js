import { showRecovery } from './recovery.js';
import * as kv from './kv.js';
import { safeSet, installErrorGuard, pruefeSpeicher, speicherNutzung, speicherText } from './guard.js';
import { state, parseCSV, saveState, flushState, loadState, migrateEntwurfIds, ENTWURF_KEY } from './data.js';
import { loadGesetze, fetchStandardCsv, parseGesetze, isValidGesetze, saveCustomCsv, clearCustomCsv, CUSTOM_KEY, TEXTE_KEY,
    applyBausteinTexte, setBausteinText, resetBausteinText, resetAlleBausteinTexte, getBausteinTexte, BAUSTEIN_FELDER, standardTexte, bausteinKey } from './gesetze.js';
import { SPELLCHECK_KEY, THEME_KEY, FONTSIZE_KEY, LEGAL_KEY, CONFIRM_DELETE_KEY, OFFLINE_KEY, spellcheckEnabled, applySpellcheck,
    themePref, resolveTheme, fontSizePref, confirmDeleteEnabled, offlineEnabled, offlineSupported, syncOfflineMarker } from './appearance.js';
import { RETENTION_KEY, retentionDays } from './bogen/store.js';
import {
    DOM, initIcons, confirmDialog, setThemeIcon, showToast, navigateTo,
    openFilterPanel, closeFilterPanel, isFilterPanelOpen, toggleDraftPanel,
    openModal, closeModal, closeTopMostOverlay,
    escapeHTML, updateDropdowns, renderResults, renderSkeletons, renderDraft, refreshNormCard,
    toggleClamp, autoSizeTextarea, copyText, copyDraft, downloadDraft, downloadBlob, resetSearchIndex,
    setDataStatus, syncSearchFieldState, isDesktop, isSplitView, DESKTOP_QUERY
} from './ui.js';

const APP_VERSION = '2.2.3';
// Alle Module sind geladen und ausgewertet: Startwächter (js/boot.js) entwarnen.
window.__arbeitssafeBoot?.();
const LS = {
    density: 'arbeitsSafe_compact',
    exportFormat: 'arbeitsSafe_exportformat',
    autoReload: 'arbeitsSafe_autoreload'
};

/* =========================================================================
   DESIGN & DARSTELLUNG
   ========================================================================= */

function applyTheme(pref) {
    const theme = resolveTheme(pref);
    document.documentElement.dataset.theme = theme;
    setThemeIcon(theme);
    document.querySelectorAll('[data-theme-choice]').forEach(btn => {
        btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === pref));
    });
}

function setTheme(pref) {
    safeSet(THEME_KEY, pref);
    applyTheme(pref);
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (themePref() === 'system') applyTheme('system');
});

function applyDensity(compact) {
    document.documentElement.dataset.density = compact ? 'compact' : 'normal';
    if (DOM.compactModeToggle) DOM.compactModeToggle.checked = compact;
}

function applyFontSize(pref) {
    document.documentElement.dataset.fontsize = pref;
    document.querySelectorAll('[data-fontsize-choice]').forEach(btn => {
        btn.setAttribute('aria-pressed', String(btn.dataset.fontsizeChoice === pref));
    });
}

function setFontSize(pref) {
    safeSet(FONTSIZE_KEY, pref);
    applyFontSize(pref);
}

function applyExportFormat(pref) {
    document.querySelectorAll('[data-exportformat-choice]').forEach(btn => {
        btn.setAttribute('aria-pressed', String(btn.dataset.exportformatChoice === pref));
    });
}

function setExportFormat(pref) {
    safeSet(LS.exportFormat, pref);
    applyExportFormat(pref);
}

function getExportFormatPref() {
    return localStorage.getItem(LS.exportFormat) || 'doc';
}

function getAutoReloadPref() {
    return localStorage.getItem(LS.autoReload) === 'true';
}

function setSpellcheck(enabled) {
    safeSet(SPELLCHECK_KEY, String(enabled));
    applySpellcheck(enabled);
}

/* Offline-Modus: keine Updates, keine Downloads (durchgesetzt im Service Worker). */
function applyOffline(on) {
    const toggle = document.getElementById('offlineToggle');
    const hint = document.getElementById('offlineHint');
    const supported = offlineSupported();
    if (toggle) { toggle.checked = on && supported; toggle.disabled = !supported; }
    if (hint) {
        hint.textContent = !supported ? 'In diesem Browser nicht verfügbar (kein Service Worker).'
            : on ? `Aktiv: Version ${APP_VERSION} bleibt installiert. Keine Updates, keine Downloads.`
                : 'Sperrt Updates und alle Downloads. Die App läuft dann nur mit der installierten Version.';
    }
    // „Automatisch aktualisieren“ lädt aus dem Netz – im Offline-Modus wirkungslos.
    if (DOM.autoReloadToggle) DOM.autoReloadToggle.disabled = on;
}

async function setOffline(on) {
    try {
        await syncOfflineMarker(on);
        if (!safeSet(OFFLINE_KEY, String(on))) throw new Error('Einstellung nicht gespeichert');
    } catch {
        await syncOfflineMarker(offlineEnabled()).catch(() => {});
        applyOffline(offlineEnabled());
        showToast('Offline-Modus konnte nicht geändert werden', 'error');
        return;
    }
    applyOffline(on);
    if (on) {
        DOM.updateBanner.hidden = true;
        showToast('Offline-Modus aktiv – keine Updates und Downloads', 'success');
    } else {
        showToast('Offline-Modus aus – Updates wieder erlaubt', 'success');
        offerPending();
        checkForUpdate();
    }
}

function applyRetention(days) {
    document.querySelectorAll('[data-retention-choice]').forEach(btn => {
        btn.setAttribute('aria-pressed', String(Number(btn.dataset.retentionChoice) === days));
    });
}

function setRetention(days) {
    safeSet(RETENTION_KEY, String(days));
    applyRetention(days);
}

/* =========================================================================
   DATEN
   ========================================================================= */

let currentFileName = 'gesetze.csv';

/** @param data geparste Datenbank, bereits mit eigenen Textbausteinen überlagert */
function initData(data, { text = null, label, status = 'ok', custom = false, fileName = 'gesetze.csv' }) {
    state.lastLoadedFileText = text;
    state.lastLoadedFileName = label;
    currentFileName = fileName;
    state.gesetzeData = data;
    if (migrateEntwurfIds(state.revisionsSchreibenListe, data)) { renderDraft(); saveState(true); }
    updateTexteResetBtn();

    const resetBtn = document.getElementById('settingsResetCsvBtn');
    if (resetBtn) resetBtn.hidden = !custom;

    setDataStatus(status, label, data.length);
    updateDropdowns();
    renderResults();
}

/* --- Eigene Textbausteine --- */

let editItem = null;

function updateTexteResetBtn() {
    const btn = document.getElementById('settingsResetTexteBtn');
    if (!btn) return;
    const n = Object.keys(getBausteinTexte()).length;
    btn.hidden = !n;
    const sub = document.getElementById('settingsResetTexteSub');
    if (sub) sub.textContent = `${n} bearbeitete${n === 1 ? 'r Textbaustein' : ' Textbausteine'} auf Standard zurücksetzen`;
    const eigeneSub = document.getElementById('settingsEigeneSub');
    if (eigeneSub) eigeneSub.textContent = n
        ? `${n} auf diesem Gerät angelegt oder bearbeitet`
        : 'Anlegen, bearbeiten und löschen – nur auf diesem Gerät';
}

const normLabel = item =>
    `${item.gesetzKuerzel} ${item.paragraf}${item.absatz ? ` Abs. ${item.absatz}` : ''}${item.titel ? ` — ${item.titel}` : ''}`;

/** Hat die Datenbank (ohne eigene Texte) für diese Norm einen Textbaustein? */
const hatStandard = item => BAUSTEIN_FELDER.some(f => standardTexte(item)[f]);

function openBausteinEditor(id) {
    const item = state.gesetzeData.find(i => i.id === id);
    if (!item) return;
    editItem = item;
    const modal = document.getElementById('bausteinModal');
    const form = document.getElementById('bausteinForm');
    const std = hatStandard(item);
    const leer = !BAUSTEIN_FELDER.some(f => item[f]);
    document.getElementById('bausteinTitle').textContent = leer ? 'Textbaustein anlegen' : 'Textbaustein bearbeiten';
    document.getElementById('bausteinSub').textContent = normLabel(item);
    document.getElementById('bausteinStdHinweis').hidden = !item._stdGeaendert;
    const resetBtn = document.getElementById('bausteinResetBtn');
    resetBtn.hidden = !item._eigen;
    resetBtn.textContent = std ? 'Standard wiederherstellen' : 'Baustein löschen';
    for (const f of BAUSTEIN_FELDER) form.elements[f].value = item[f] || '';
    openModal(modal);
    form.elements.mangelVorgefunden.focus();
}

/** Eigene Texte neu auf die Datenbank legen (Suche kennt sonst noch die alten Texte). */
function reapplyBausteinTexte() {
    applyBausteinTexte(state.gesetzeData);
    resetSearchIndex();
    updateTexteResetBtn();
}

function afterBausteinChange(msg) {
    reapplyBausteinTexte();
    // Neu angelegt oder gelöscht ändert die Treffer bei „nur mit Baustein“ – dann komplett neu zeichnen.
    if (editItem && !DOM.hasBausteinFilter?.checked) refreshNormCard(editItem.id); else renderResults();
    closeModal(document.getElementById('bausteinModal'));
    if (!eigeneModal()?.hidden) {
        document.getElementById('eigeneNeuForm').hidden = true;
        document.getElementById('eigeneNeuBtn').hidden = false;
    }
    renderEigeneListe();
    editItem = null;
    showToast(msg, 'success');
}

async function saveBausteinEditor(e) {
    e.preventDefault();
    if (!editItem) return;
    const form = e.target;
    try { await setBausteinText(editItem, Object.fromEntries(BAUSTEIN_FELDER.map(f => [f, form.elements[f].value.trim()]))); }
    catch { showToast('Speichern fehlgeschlagen – Speicher voll?', 'error'); return; }
    afterBausteinChange('Textbaustein gespeichert (nur auf diesem Gerät)');
}

async function resetBausteinEditor() {
    if (!editItem) return;
    const std = hatStandard(editItem);
    if (!std) {
        const ok = await confirmDialog({ title: 'Textbaustein löschen?', text: normLabel(editItem), okLabel: 'Löschen', danger: true });
        if (!ok) return;
    }
    try { await resetBausteinText(editItem); } catch { showToast('Zurücksetzen fehlgeschlagen', 'error'); return; }
    afterBausteinChange(std ? 'Standardtext wiederhergestellt' : 'Textbaustein gelöscht');
}

async function resetAlleTexte() {
    const ok = await confirmDialog({ title: 'Eigene Textbausteine verwerfen?', text: 'Alle auf diesem Gerät bearbeiteten Textbausteine werden auf den Standard zurückgesetzt.', okLabel: 'Verwerfen', danger: true });
    if (!ok) return;
    try { await resetAlleBausteinTexte(); } catch { showToast('Zurücksetzen fehlgeschlagen', 'error'); return; }
    editItem = null;
    reapplyBausteinTexte();
    renderResults();
    renderEigeneListe();
    showToast('Standardtexte wiederhergestellt', 'success');
}

/* --- Übersicht „Eigene Textbausteine“ (Einstellungen) --- */

const eigeneModal = () => document.getElementById('eigeneModal');

function openEigene() {
    closeModal(DOM.settingsModal);
    document.getElementById('eigeneNeuForm').hidden = true;
    document.getElementById('eigeneNeuBtn').hidden = false;
    openModal(eigeneModal());
    renderEigeneListe();
}

function renderEigeneListe() {
    const list = document.getElementById('eigeneListe');
    if (!list || eigeneModal()?.hidden) return;
    const map = getBausteinTexte();
    const items = state.gesetzeData
        .filter(i => i._eigen)
        .sort((a, b) => (map[bausteinKey(b)]?.geaendert || '').localeCompare(map[bausteinKey(a)]?.geaendert || ''));
    if (!items.length) {
        list.innerHTML = '<li class="eigene-leer">Noch keine eigenen Textbausteine. Legen Sie einen über „Neuer Textbaustein“ oder direkt an einer Norm an.</li>';
        return;
    }
    list.innerHTML = items.map(item => {
        const std = hatStandard(item);
        const text = BAUSTEIN_FELDER.map(f => item[f]).find(Boolean) || '(leer)';
        return `
        <li class="eigene-item">
            <div class="eigene-item-head">
                <span>${escapeHTML(normLabel(item))}</span>
                <span class="chip chip--accent baustein-eigen">${std ? 'Geändert' : 'Neu'}</span>
            </div>
            <p class="eigene-item-text">${escapeHTML(text)}</p>
            <div class="eigene-item-actions">
                <button type="button" class="btn btn--ghost btn--sm" data-eigen-del="${escapeHTML(item.id)}">${std ? 'Standard wiederherstellen' : 'Löschen'}</button>
                <button type="button" class="btn btn--ghost btn--sm" data-eigen-edit="${escapeHTML(item.id)}">Bearbeiten</button>
            </div>
        </li>`;
    }).join('');
}

async function deleteEigene(id) {
    const item = state.gesetzeData.find(i => i.id === id);
    if (!item) return;
    const std = hatStandard(item);
    const ok = await confirmDialog({
        title: std ? 'Standardtext wiederherstellen?' : 'Textbaustein löschen?',
        text: normLabel(item), okLabel: std ? 'Wiederherstellen' : 'Löschen', danger: true
    });
    if (!ok) return;
    try { await resetBausteinText(item); } catch { showToast('Zurücksetzen fehlgeschlagen', 'error'); return; }
    editItem = item;
    afterBausteinChange(std ? 'Standardtext wiederhergestellt' : 'Textbaustein gelöscht');
}

/* Auswahl Gesetz → Paragraf → Absatz für „Neuer Textbaustein“ */
const optionen = (pairs, leer) =>
    `<option value="">${leer}</option>` + pairs.map(([v, t]) => `<option value="${escapeHTML(v)}">${escapeHTML(t)}</option>`).join('');

function fillNeuGesetz() {
    const laws = new Map();
    for (const i of state.gesetzeData) if (i.gesetzKuerzel && !laws.has(i.gesetzKuerzel)) laws.set(i.gesetzKuerzel, `${i.gesetzKuerzel} — ${i.gesetzName || i.gesetzKuerzel}`);
    const sel = document.getElementById('eigeneGesetz');
    const prev = sel.value || DOM.lawFilter?.value || '';
    sel.innerHTML = optionen([...laws], 'Gesetz wählen …');
    sel.value = laws.has(prev) ? prev : '';
    fillNeuParagraf();
}

function fillNeuParagraf() {
    const law = document.getElementById('eigeneGesetz').value;
    const paras = new Map();
    for (const i of state.gesetzeData) {
        if (law && i.gesetzKuerzel === law && i.paragraf && !paras.has(i.paragraf))
            paras.set(i.paragraf, i.titel && !i.titel.startsWith(i.paragraf) ? `${i.paragraf} — ${i.titel}` : i.paragraf);
    }
    const sel = document.getElementById('eigeneParagraf');
    sel.innerHTML = optionen([...paras], law ? 'Paragraf wählen …' : '—');
    sel.disabled = !law;
    fillNeuAbsatz();
}

function fillNeuAbsatz() {
    const law = document.getElementById('eigeneGesetz').value;
    const para = document.getElementById('eigeneParagraf').value;
    const items = para ? state.gesetzeData.filter(i => i.gesetzKuerzel === law && i.paragraf === para) : [];
    items.sort((a, b) => (a.absatz || '').localeCompare(b.absatz || '', 'de', { numeric: true }));
    const sel = document.getElementById('eigeneAbsatz');
    sel.innerHTML = optionen(items.map(i => [i.id,
        `${i.absatz ? `Abs. ${i.absatz}` : 'ohne Absatz'}${BAUSTEIN_FELDER.some(f => i[f]) ? ' · hat Textbaustein' : ''}`]),
        para ? 'Absatz wählen …' : '—');
    sel.disabled = !para;
    if (items.length === 1) sel.value = items[0].id;
}

function initEigene() {
    document.getElementById('settingsEigeneBtn')?.addEventListener('click', openEigene);
    document.getElementById('eigeneNeuBtn')?.addEventListener('click', e => {
        e.currentTarget.hidden = true;
        const form = document.getElementById('eigeneNeuForm');
        form.hidden = false;
        fillNeuGesetz();
        form.elements.gesetz.focus();
    });
    document.getElementById('eigeneNeuAbbrechen')?.addEventListener('click', () => {
        document.getElementById('eigeneNeuForm').hidden = true;
        const btn = document.getElementById('eigeneNeuBtn');
        btn.hidden = false;
        btn.focus();
    });
    document.getElementById('eigeneGesetz')?.addEventListener('change', fillNeuParagraf);
    document.getElementById('eigeneParagraf')?.addEventListener('change', fillNeuAbsatz);
    document.getElementById('eigeneNeuForm')?.addEventListener('submit', e => {
        e.preventDefault();
        const id = e.target.elements.absatz.value;
        if (id) openBausteinEditor(id);
    });
    document.getElementById('eigeneListe')?.addEventListener('click', e => {
        const edit = e.target.closest('[data-eigen-edit]');
        if (edit) { openBausteinEditor(edit.dataset.eigenEdit); return; }
        const del = e.target.closest('[data-eigen-del]');
        if (del) deleteEigene(del.dataset.eigenDel);
    });
}

function loadDatabase() {
    renderSkeletons();
    const opts = getAutoReloadPref() && !offlineEnabled() ? { cache: 'no-store' } : {};
    return loadGesetze(opts)
        .then(({ text, data, custom, name }) => initData(data,
            { text, label: custom ? `Eigene CSV: ${name}` : 'Standard-Datenbank', custom, fileName: name }))
        .catch(() => {
            initData(applyBausteinTexte(parseCSV(state.rawCsvData)), { text: state.rawCsvData, label: 'Demo-Daten', status: 'demo' });
            showToast('Datenbank nicht erreichbar – Demo-Daten aktiv', 'error');
        });
}

/** UTF-8 (mit/ohne BOM); Excel-Exporte in Windows-1252 werden erkannt. */
function decodeCsv(buffer) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { return new TextDecoder('windows-1252').decode(buffer); }
}

async function downloadDatabase() {
    let text = state.lastLoadedFileText;
    if (!text && state.lastLoadedFileName === 'Standard-Datenbank') {
        try { text = state.lastLoadedFileText = await fetchStandardCsv(); } catch { /* s. u. */ }
    }
    if (!text) { showToast('Keine Datenbank geladen', 'error'); return; }
    // BOM, damit Excel die Umlaute korrekt als UTF-8 öffnet.
    downloadBlob(new Blob(['\uFEFF', text.replace(/^\uFEFF/, '')], { type: 'text/csv;charset=utf-8' }), currentFileName);
    showToast(`${currentFileName} heruntergeladen`, 'success');
}

async function importDatabase(file) {
    let text, data;
    try {
        text = decodeCsv(await file.arrayBuffer());
        data = parseGesetze(text);
    } catch {
        showToast('Datei konnte nicht gelesen werden', 'error');
        return;
    }
    if (!isValidGesetze(data)) {
        showToast('Keine gültige Datenbank-CSV – Spalten wie in der heruntergeladenen Datei erwartet', 'error');
        return;
    }
    let persisted = true;
    try { await saveCustomCsv(file.name, text); } catch { persisted = false; }
    initData(applyBausteinTexte(data), { text, label: `Eigene CSV: ${file.name}`, custom: persisted, fileName: file.name });
    showToast(persisted ? `${file.name} geladen und gespeichert` : `${file.name} geladen – Speicher voll, nur für diese Sitzung`,
        persisted ? 'success' : 'error');
}

async function resetCustomDatabase() {
    if (confirmDeleteEnabled()) {
        const ok = await confirmDialog({
            title: 'Eigene CSV verwerfen?',
            text: 'Die hochgeladene CSV wird von diesem Gerät entfernt und die Standard-Datenbank wieder verwendet. Der Entwurf bleibt erhalten.',
            okLabel: 'Verwerfen', danger: true
        });
        if (!ok) return;
    }
    clearCustomCsv();
    await loadDatabase();
    showToast('Standard-Datenbank aktiv', 'success');
}

/* =========================================================================
   ENTWURF
   ========================================================================= */

function toggleInDraft(itemId) {
    const item = state.gesetzeData.find(i => i.id === itemId);
    if (!item) return;

    const idx = state.revisionsSchreibenListe.findIndex(i => i.id === itemId);
    if (idx > -1) {
        state.revisionsSchreibenListe.splice(idx, 1);
        showToast('Aus dem Entwurf entfernt');
    } else {
        // Nur, was der Entwurf braucht – nicht den kompletten Gesetzestext samt internen Feldern (Speicher, Sicherung).
        const { id, gesetzKuerzel, paragraf, absatz, titel } = item;
        state.revisionsSchreibenListe.push({
            id, gesetzKuerzel, paragraf, absatz, titel,
            editedText: [item.mangelVorgefunden, item.rechtsgrundlage, item.handlungsaufforderung]
                .filter(Boolean).join('\n\n')
        });
        showToast('Zum Entwurf hinzugefügt', 'success');
    }

    refreshNormCard(itemId);
    renderDraft();
    saveState(true);
}

function removeFromDraft(itemId) {
    const idx = state.revisionsSchreibenListe.findIndex(i => i.id === itemId);
    if (idx === -1) return;
    state.revisionsSchreibenListe.splice(idx, 1);
    refreshNormCard(itemId);
    renderDraft();
    saveState(true);
}

function moveDraftItem(idx, dir) {
    const target = idx + dir;
    const list = state.revisionsSchreibenListe;
    if (target < 0 || target >= list.length) return;
    list.splice(target, 0, list.splice(idx, 1)[0]);
    renderDraft();
    saveState(true);
}

/** Sortieren per Ziehen am Nummern-Griff (Maus, Stift und Touch). */
function wireDraftDrag() {
    const list = DOM.draftList;
    if (!list) return;
    let drag = null;

    list.addEventListener('pointerdown', e => {
        const handle = e.target.closest('.js-draft-drag');
        if (!handle || e.button > 0) return;
        const item = handle.closest('.draft-item');
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        drag = { handle, item, from: Number(handle.dataset.idx), startY: e.clientY, moved: false };
    });

    list.addEventListener('pointermove', e => {
        if (!drag) return;
        if (!drag.moved && Math.abs(e.clientY - drag.startY) < 6) return;
        if (!drag.moved) { drag.moved = true; drag.item.classList.add('is-dragging'); list.classList.add('is-sorting'); }
        const siblings = [...list.querySelectorAll('.draft-item:not(.is-dragging)')];
        const after = siblings.find(el => {
            const r = el.getBoundingClientRect();
            return e.clientY < r.top + r.height / 2;
        });
        if (after) { if (after !== drag.item.nextElementSibling) list.insertBefore(drag.item, after); }
        else if (drag.item !== list.lastElementChild) list.appendChild(drag.item);
        // Am Rand automatisch mitscrollen.
        const scroller = list.closest('.scroll-area');
        if (scroller) {
            const r = scroller.getBoundingClientRect();
            if (e.clientY < r.top + 48) scroller.scrollTop -= 12;
            else if (e.clientY > r.bottom - 48) scroller.scrollTop += 12;
        }
    });

    const end = () => {
        if (!drag) return;
        const { item, from, moved } = drag;
        drag = null;
        list.classList.remove('is-sorting');
        item.classList.remove('is-dragging');
        if (!moved) return;
        const to = [...list.querySelectorAll('.draft-item')].indexOf(item);
        if (to < 0 || to === from) { renderDraft(); return; }
        const arr = state.revisionsSchreibenListe;
        arr.splice(to, 0, arr.splice(from, 1)[0]);
        renderDraft();
        saveState(true);
    };
    list.addEventListener('pointerup', end);
    list.addEventListener('pointercancel', end);

    // Tastatur am Griff: Pfeil hoch/runter verschiebt.
    list.addEventListener('keydown', e => {
        const handle = e.target.closest('.js-draft-drag');
        if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const idx = Number(handle.dataset.idx);
        const target = idx + (e.key === 'ArrowUp' ? -1 : 1);
        moveDraftItem(idx, e.key === 'ArrowUp' ? -1 : 1);
        list.querySelector(`.js-draft-drag[data-idx="${target}"]`)?.focus();
    });
}

/* Positivliste für den Sicherungs-Import: Schlüssel → Validator des gespeicherten Strings. */
const isJson = test => v => { try { return test(JSON.parse(v)); } catch { return false; } };
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const oneOf = (...vals) => v => vals.includes(v);
const BACKUP_SCHEMA = {
    arbeitsSafe_revisionsSchreiben: isJson(a => Array.isArray(a) && a.every(i => isObj(i) && typeof i.id === 'string' && /^[\w-]+$/.test(i.id))),
    arbeitsSafe_revisionen: isJson(a => Array.isArray(a) && a.every(r => isObj(r) && typeof r.id === 'string')),
    arbeitsSafe_bogen_bausteine: isJson(isObj),
    arbeitsSafe_bausteinTexte: isJson(isObj),
    arbeitsSafe_customCsv: v => v.length < 5e6,
    arbeitsSafe_revision_aktiv: v => /^[\w-]{1,100}$/.test(v),
    arbeitsSafe_aufbewahrung: v => /^\d{1,5}$/.test(v),
    arbeitsSafe_theme: oneOf('system', 'light', 'dark'),
    arbeitsSafe_fontsize: v => /^[a-z]{1,20}$/.test(v),
    arbeitsSafe_exportformat: v => /^[a-z]{1,20}$/.test(v),
    arbeitsSafe_compact: oneOf('true', 'false'),
    arbeitsSafe_autoreload: oneOf('true', 'false'),
    arbeitsSafe_confirmdelete: oneOf('true', 'false'),
    arbeitsSafe_offline: oneOf('true', 'false'),
    arbeitsSafe_spellcheck: oneOf('true', 'false'),
    arbeitsSafe_legal_accepted_v2: v => v.length < 100,
    arbeitsSafe_diktat_ok: oneOf('0', '1'),
    arbeitsSafe_bogen_einzel: v => v.length < 20,
    arbeitsSafe_bogen_wach: v => v.length < 20,
    arbeitsSafe_bogen_privacy_open: oneOf('0', '1'),
    arbeitsSafe_bogen_reihenfolge: isJson(isObj)
};

async function zeigeSpeicher() {
    const el = document.getElementById('storageUsage');
    if (!el) return;
    const n = await speicherNutzung();
    el.textContent = `Gerätespeicher: ${speicherText(n)}`;
    el.classList.toggle('is-warn', !!n && n.ratio >= 0.8);
}

/* Sicherung: alle App-Daten (arbeitsSafe_*) als JSON-Datei exportieren/importieren. */
function wireBackup() {
    // Gerätespeicher nur messen, während die Anzeige sichtbar ist (nicht beim Start, Schließen oder Tippen).
    const settingsOpen = () => !!DOM.settingsModal && !DOM.settingsModal.hidden;
    document.addEventListener('arbeitssafe:saved', () => { pruefeSpeicher(); if (settingsOpen()) zeigeSpeicher(); });
    if (DOM.settingsModal) new MutationObserver(() => { if (settingsOpen()) zeigeSpeicher(); }).observe(DOM.settingsModal, { attributes: true, attributeFilter: ['hidden'] });
    document.getElementById('exportBackupBtn')?.addEventListener('click', () => {
        flushState();
        const data = kv.alleDaten();
        const payload = { app: 'Aufsicht+', version: APP_VERSION, exportiert: new Date().toISOString(), data };
        downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
            `aufsicht-plus-sicherung-${new Date().toISOString().slice(0, 10)}.json`);
        showToast('Sicherung heruntergeladen', 'success');
    });

    const input = document.getElementById('backupFileInput');
    document.getElementById('importBackupBtn')?.addEventListener('click', () => input?.click());
    input?.addEventListener('change', async () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        let payload;
        try {
            payload = JSON.parse(await file.text());
            if (!['Aufsicht+', 'ArbeitsSafe'].includes(payload?.app) || !isObj(payload.data)) throw new Error('Format');
        } catch {
            showToast('Keine gültige Aufsicht+-Sicherung', 'error');
            return;
        }
        const all = Object.keys(payload.data);
        const keys = all.filter(k => Object.hasOwn(BACKUP_SCHEMA, k) && typeof payload.data[k] === 'string' && BACKUP_SCHEMA[k](payload.data[k]));
        const skipped = all.length - keys.length;
        if (!keys.length) { showToast('Sicherung enthält keine gültigen Daten', 'error'); return; }
        const datum = new Date(payload.exportiert);
        const hinweise = [
            keys.includes('arbeitsSafe_customCsv') ? '⚠ Enthält eine EIGENE Gesetzesdatenbank (CSV), die die mitgelieferten Gesetzestexte ersetzt. Nur aus vertrauenswürdiger Quelle importieren!' : '',
            skipped ? `${skipped} unbekannte oder ungültige Einträge werden ignoriert.` : ''
        ].filter(Boolean).join('\n');
        const ok = await confirmDialog({
            title: 'Sicherung wiederherstellen?',
            text: `Sicherung vom ${isNaN(datum) ? 'unbekannten Datum' : datum.toLocaleString('de-DE')} (${keys.length} Einträge).\nDie aktuellen Daten auf diesem Gerät werden dabei ersetzt.${hinweise ? '\n\n' + hinweise : ''}`,
            okLabel: 'Wiederherstellen', danger: true
        });
        if (!ok) return;
        flushState();
        const neu = Object.fromEntries(keys.map(k => [k, payload.data[k]]));
        if (!(await kv.ersetzeAlle(neu))) {
            showToast('Wiederherstellen fehlgeschlagen – bisherige Daten bleiben erhalten', 'error');
            return;
        }
        try { sessionStorage.setItem('arbeitsSafe_flash', JSON.stringify({ msg: 'Sicherung wiederhergestellt' })); } catch { /* privat */ }
        location.reload();
    });
}

function clearDraft() {
    if (!state.revisionsSchreibenListe.length) return;
    const backup = state.revisionsSchreibenListe;
    const ids = backup.map(i => i.id);
    state.revisionsSchreibenListe = [];
    ids.forEach(refreshNormCard);
    renderDraft();
    saveState(true);
    showToast('Entwurf geleert', 'default', {
        action: 'Rückgängig',
        duration: confirmDeleteEnabled() ? 8000 : 5000,
        onAction: () => {
            state.revisionsSchreibenListe = backup;
            ids.forEach(refreshNormCard);
            renderDraft();
            saveState(true);
            showToast('Entwurf wiederhergestellt', 'success');
        }
    });
}

function updateDraftField(id, key, value) {
    const item = state.revisionsSchreibenListe.find(i => i.id === id);
    if (!item) return;
    item[key] = value;
    saveState();
}

/* =========================================================================
   FILTER-INTERAKTION
   ========================================================================= */

function onFilterChange(rebuildDropdowns = true) {
    if (rebuildDropdowns) updateDropdowns();
    renderResults();
}

function resetFilters() {
    DOM.lawFilter.value = '';
    DOM.paragraphFilter.value = '';
    DOM.absatzFilter.value = '';
    DOM.hasBausteinFilter.checked = false;
    DOM.searchInput.value = '';
    syncSearchFieldState();
    onFilterChange();
}

/* =========================================================================
   EVENT-WIRING
   ========================================================================= */

function wireEvents() {
    // --- Globale Delegation (Klick) ---
    document.addEventListener('click', e => {
        const t = e.target;

        if (t.closest('[data-close-filter]')) { closeFilterPanel(); return; }

        const closeModalBtn = t.closest('[data-close-modal]');
        if (closeModalBtn) { closeModal(closeModalBtn.closest('.modal')); return; }

        // Modal-Hintergrund schließt (nicht das Legal-Gate; der Bestätigungsdialog schließt sich selbst)
        if (t.classList.contains('modal') && t.id !== 'legalModal' && !t.classList.contains('confirm-dialog')) { closeModal(t); return; }

        // Ergebnisliste
        const moreBtn = t.closest('.js-toggle-more');
        if (moreBtn) { toggleClamp(moreBtn); return; }

        const copyNorm = t.closest('.js-copy-norm');
        if (copyNorm) {
            const item = state.gesetzeData.find(i => i.id === copyNorm.dataset.id);
            if (item) copyText(item.inhalt, 'Gesetzestext kopiert');
            return;
        }

        const quickLaw = t.closest('.js-quick-law');
        if (quickLaw) { DOM.lawFilter.value = quickLaw.dataset.law; onFilterChange(); return; }
        if (t.closest('.js-quick-baustein')) { DOM.hasBausteinFilter.checked = true; onFilterChange(); return; }

        const dragBtn = t.closest('.js-draft-drag');
        if (dragBtn) return;

        const editBaustein = t.closest('.js-edit-baustein');
        if (editBaustein) { openBausteinEditor(editBaustein.dataset.id); return; }

        const toggleNorm = t.closest('.js-toggle-norm');
        if (toggleNorm) { toggleInDraft(toggleNorm.dataset.id); return; }

        // Entwurf
        const removeBtn = t.closest('.js-draft-remove');
        if (removeBtn) { removeFromDraft(removeBtn.dataset.id); return; }

        const moveBtn = t.closest('.js-draft-move');
        if (moveBtn) { moveDraftItem(Number(moveBtn.dataset.idx), Number(moveBtn.dataset.dir)); return; }

        // Theme-Auswahl
        const themeChoice = t.closest('[data-theme-choice]');
        if (themeChoice) { setTheme(themeChoice.dataset.themeChoice); return; }

        // Schriftgröße
        const fontSizeChoice = t.closest('[data-fontsize-choice]');
        if (fontSizeChoice) { setFontSize(fontSizeChoice.dataset.fontsizeChoice); return; }

        // Exportformat
        const exportFormatChoice = t.closest('[data-exportformat-choice]');
        if (exportFormatChoice) { setExportFormat(exportFormatChoice.dataset.exportformatChoice); return; }

        // Aufbewahrungsfrist
        const retentionChoice = t.closest('[data-retention-choice]');
        if (retentionChoice) { setRetention(Number(retentionChoice.dataset.retentionChoice)); return; }
    });

    // --- Header ---
    DOM.themeBtn?.addEventListener('click', () => {
        const next = resolveTheme(themePref()) === 'dark' ? 'light' : 'dark';
        setTheme(next);
    });

    DOM.settingsBtn?.addEventListener('click', () => openModal(DOM.settingsModal));
    DOM.statusBtn?.addEventListener('click', () => {
        showToast(`${state.lastLoadedFileName || 'Datenbank'} · ${state.gesetzeData.length} Einträge`);
    });

    DOM.uploadBtn?.addEventListener('click', () => DOM.csvFileInput.click());
    document.getElementById('settingsUploadBtn')?.addEventListener('click', () => {
        closeModal(DOM.settingsModal);
        DOM.csvFileInput.click();
    });
    document.getElementById('settingsReloadBtn')?.addEventListener('click', () => {
        closeModal(DOM.settingsModal);
        loadDatabase().then(() => showToast('Datenbank neu geladen', 'success'));
    });

    document.getElementById('settingsDownloadBtn')?.addEventListener('click', downloadDatabase);
    document.getElementById('bausteinForm')?.addEventListener('submit', saveBausteinEditor);
    document.getElementById('bausteinResetBtn')?.addEventListener('click', resetBausteinEditor);
    initEigene();
    document.getElementById('settingsResetTexteBtn')?.addEventListener('click', () => {
        closeModal(DOM.settingsModal);
        resetAlleTexte();
    });

    document.getElementById('settingsResetCsvBtn')?.addEventListener('click', () => {
        closeModal(DOM.settingsModal);
        resetCustomDatabase();
    });

    DOM.csvFileInput?.addEventListener('change', e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) importDatabase(file);
    });

    DOM.draftToggle?.addEventListener('click', () => {
        if (isSplitView()) { showToast('Der Entwurf ist bereits sichtbar'); return; }
        if (isDesktop()) toggleDraftPanel();
        else location.hash = '#document';
    });
    DOM.draftCloseBtn?.addEventListener('click', () => toggleDraftPanel(false));

    // --- Filter ---
    DOM.filterTrigger?.addEventListener('click', () => isFilterPanelOpen() ? closeFilterPanel() : openFilterPanel());
    DOM.filterCloseBtn?.addEventListener('click', closeFilterPanel);
    DOM.applyFilterBtn?.addEventListener('click', closeFilterPanel);
    DOM.resetFilterBtn?.addEventListener('click', resetFilters);
    DOM.metaResetBtn?.addEventListener('click', resetFilters);

    DOM.lawFilter?.addEventListener('change', () => onFilterChange());
    DOM.paragraphFilter?.addEventListener('change', () => onFilterChange());
    DOM.absatzFilter?.addEventListener('change', () => onFilterChange(false));
    DOM.hasBausteinFilter?.addEventListener('change', () => onFilterChange());

    // --- Suche (debounced) ---
    let searchTimer;
    DOM.searchInput?.addEventListener('input', () => {
        syncSearchFieldState();
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => renderResults(), 120);
    });
    DOM.searchInput?.addEventListener('search', () => { syncSearchFieldState(); renderResults(); });
    // Mobil: „Suchen“-Taste schließt die Tastatur, damit die Treffer sichtbar werden.
    DOM.searchInput?.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !isDesktop()) DOM.searchInput.blur();
    });
    DOM.searchClearBtn?.addEventListener('click', () => {
        DOM.searchInput.value = '';
        syncSearchFieldState();
        renderResults();
        DOM.searchInput.focus();
    });

    // --- Entwurfs-Eingaben ---
    DOM.draftList?.addEventListener('input', e => {
        const t = e.target;
        if (t.classList.contains('js-draft-title')) {
            // Titel bleibt einzeilig (Umbruch nur optisch); eingefügte Zeilenumbrüche werden zu Leerzeichen.
            if (/[\r\n]/.test(t.value)) t.value = t.value.replace(/\s*[\r\n]+\s*/g, ' ');
            updateDraftField(t.dataset.id, 'titel', t.value);
            autoSizeTextarea(t);
        }
        if (t.classList.contains('js-draft-text')) {
            updateDraftField(t.dataset.id, 'editedText', t.value);
            autoSizeTextarea(t);
        }
    });

    DOM.draftList?.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.classList.contains('js-draft-title')) { e.preventDefault(); e.target.blur(); }
    });

    DOM.copyDraftBtn?.addEventListener('click', copyDraft);
    DOM.downloadDraftBtn?.addEventListener('click', () => downloadDraft(getExportFormatPref()));
    DOM.clearDraftBtn?.addEventListener('click', clearDraft);

    // --- Einstellungen ---
    DOM.compactModeToggle?.addEventListener('change', e => {
        safeSet(LS.density, String(e.target.checked));
        applyDensity(e.target.checked);
    });

    DOM.autoReloadToggle?.addEventListener('change', e => {
        safeSet(LS.autoReload, String(e.target.checked));
    });

    document.getElementById('offlineToggle')?.addEventListener('change', e => setOffline(e.target.checked));

    DOM.confirmDeleteToggle?.addEventListener('change', e => {
        safeSet(CONFIRM_DELETE_KEY, String(e.target.checked));
    });

    document.getElementById('spellcheckToggle')?.addEventListener('change', e => setSpellcheck(e.target.checked));

    document.getElementById('showLegalBtn')?.addEventListener('click', () => {
        closeModal(DOM.settingsModal);
        document.getElementById('legalCloseBtn').hidden = false;
        openModal(DOM.legalModal);
    });

    document.getElementById('acceptLegalBtn')?.addEventListener('click', () => {
        safeSet(LEGAL_KEY, 'true');
        closeModal(DOM.legalModal);
    });

    document.getElementById('clearAllBtn')?.addEventListener('click', async () => {
        // Immer nachfragen – unabhängig von „Sicherheitsabfragen bei Löschen“.
        const ok = await confirmDialog({
            title: 'Alle Daten löschen?',
            text: 'Alle lokal gespeicherten Daten (Entwurf, Revisionen, eigene Textbausteine und CSV, Einstellungen) werden unwiderruflich gelöscht.',
            okLabel: 'Endgültig löschen',
            danger: true
        });
        if (!ok) return;
        flushState(); // keine verspätete Speicherung des Entwurfs nach dem Löschen
        await kv.whenIdle();
        // Nur Daten dieser App; andere Anwendungen derselben Domain bleiben unberührt.
        await kv.loescheAlle();
        location.reload();
    });

    wireDraftDrag();
    wireBackup();

    // --- Tastatur ---
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') { if (closeTopMostOverlay()) e.preventDefault(); return; }

        const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
        if (typing) return;

        if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
            e.preventDefault();
            if (!isDesktop() && location.hash === '#document') location.hash = '#search';
            DOM.searchInput?.focus();
            DOM.searchInput?.select();
        }
    });

    // --- Änderungen aus anderem Tab (z. B. Übernahme aus dem Revisionsbogen) ---
    // IndexedDB meldet sich über kv.onChange; das storage-Ereignis gilt nur noch im localStorage-Rückfall.
    const onExternal = keys => {
        if (keys.includes(ENTWURF_KEY)) {
            const vorher = state.revisionsSchreibenListe.map(i => i.id);
            loadState();
            renderDraft();
            new Set([...vorher, ...state.revisionsSchreibenListe.map(i => i.id)]).forEach(refreshNormCard);
        }
        if (keys.includes(CUSTOM_KEY)) loadDatabase();
        else if (keys.includes(TEXTE_KEY)) { reapplyBausteinTexte(); renderResults(); renderEigeneListe(); }
    };
    kv.onChange(onExternal);
    window.addEventListener('storage', e => { if (e.key) onExternal([e.key]); });

    // --- Beim Verlassen nichts verlieren (der Entwurf wird entprellt gespeichert) ---
    // Sichtbares Feedback „Gespeichert“ im Entwurf.
    let saveStatusTimer;
    document.addEventListener('arbeitssafe:saved', e => {
        const el = document.getElementById('saveStatus');
        if (!el) return;
        if (!e.detail.ok) { showToast('Speichern fehlgeschlagen – Speicher voll?', 'error'); return; }
        el.textContent = 'Gespeichert ✓';
        el.classList.add('is-visible');
        clearTimeout(saveStatusTimer);
        saveStatusTimer = setTimeout(() => el.classList.remove('is-visible'), 1800);
    });
    window.addEventListener('pagehide', flushState);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushState();
    });

    // --- Routing ---
    window.addEventListener('hashchange', () => navigateTo(location.hash));

    // Beim Wechsel auf Desktop offene Mobile-Overlays aufräumen
    DESKTOP_QUERY.addEventListener('change', () => {
        closeFilterPanel();
        if (isSplitView()) toggleDraftPanel(false);
        if (isDesktop()) navigateTo('#search');
        else navigateTo(location.hash);
    });
}

/* =========================================================================
   START
   ========================================================================= */

/** Darstellung sofort (vor dem Öffnen von IndexedDB), damit nichts im falschen Design aufblitzt. */
function bootAppearance() {
    initIcons();
    applyTheme(themePref());
    applyDensity(localStorage.getItem(LS.density) === 'true');
    applyFontSize(fontSizePref());
}

function boot() {
    applyExportFormat(getExportFormatPref());
    if (DOM.autoReloadToggle) DOM.autoReloadToggle.checked = getAutoReloadPref();
    applyOffline(offlineEnabled());
    // Einstellung ist maßgeblich (z. B. nach „Alle lokalen Daten löschen“ oder Sicherung).
    syncOfflineMarker().catch(() => {});
    if (DOM.confirmDeleteToggle) DOM.confirmDeleteToggle.checked = confirmDeleteEnabled();
    applySpellcheck();
    const spellcheckToggle = document.getElementById('spellcheckToggle');
    if (spellcheckToggle) spellcheckToggle.checked = spellcheckEnabled();
    applyRetention(retentionDays());

    loadState();
    renderDraft();
    navigateTo(isDesktop() ? '#search' : location.hash);
    syncSearchFieldState();
    wireEvents();

    if (!localStorage.getItem(LEGAL_KEY)) {
        document.getElementById('legalCloseBtn').hidden = true;
        openModal(DOM.legalModal);
    }

    if (!showUpdateDone()) showFlash();
    loadDatabase();
    pruefeSpeicher(true);
}

const UPDATE_FLAG = 'arbeitsSafe_updatedFrom';

/** Nach einem installierten Update (Neuladen durch reloadOnce) Erfolg bestätigen. */
function showUpdateDone() {
    let from = null;
    try {
        from = sessionStorage.getItem(UPDATE_FLAG);
        sessionStorage.removeItem(UPDATE_FLAG);
    } catch { /* privat */ }
    if (!from || !localStorage.getItem(LEGAL_KEY)) return false;
    const modal = document.getElementById('updateDoneModal');
    if (!modal) return false;
    document.getElementById('updateDoneText').textContent = from === APP_VERSION
        ? `Aufsicht+ ${APP_VERSION} wurde neu geladen.`
        : `Aufsicht+ wurde von Version ${from} auf ${APP_VERSION} aktualisiert.`;
    openModal(modal);
    return true;
}

/** Meldung, die eine andere Seite (Revisionsbogen) für die Ankunft hinterlegt hat. */
function showFlash() {
    let flash = null;
    try {
        flash = JSON.parse(sessionStorage.getItem('arbeitsSafe_flash') || 'null');
        sessionStorage.removeItem('arbeitsSafe_flash');
    } catch { /* privat */ }
    if (!flash?.msg) return;
    showToast(flash.msg, 'success', { duration: 4000 });
    if (isSplitView()) { /* Entwurf ist ohnehin sichtbar */ }
    else if (isDesktop()) toggleDraftPanel(true);
    else navigateTo('#document');
    // Neu übernommene Punkte kurz hervorheben und dorthin scrollen.
    requestAnimationFrame(() => {
        const items = [...(DOM.draftList?.querySelectorAll('.draft-item') || [])].slice(-(flash.neu || 0));
        items.forEach(el => { el.classList.add('pulse'); setTimeout(() => el.classList.remove('pulse'), 1600); });
        items[0]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
}

async function safeBoot() {
    installErrorGuard(() => flushState());
    try {
        bootAppearance();
        await kv.init();
        boot();
    } catch (e) { showRecovery(e); }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeBoot, { once: true });
} else {
    safeBoot();
}

/* =========================================================================
   SERVICE WORKER
   ========================================================================= */

// Download einer neuen Version erst nach Zustimmung, über einen von zwei Wegen:
// - wartender SW (Normalfall): herunterladen, aktivieren, bei controllerchange neu laden;
// - bereits aktiver SW (wurde beim Schließen der App aktiv und liefert bis zur
//   Zustimmung die alte Version aus): herunterladen, dann neu laden.
// Kleine Updates (nur x3 in x1.x2.x3 geändert) werden ohne Rückfrage im Hintergrund
// heruntergeladen und gelten ab dem nächsten Start; nur x1/x2 zeigen den Dialog.
// Offline-Modus: keine Suche nach Updates, kein Angebot, kein Download.
const update = { worker: null, active: false, requested: false, silent: false };
let swReg = null;

const minorOf = v => String(v).split('.').slice(0, 2).join('.');
const isPatch = version => !!version && minorOf(version) === minorOf(APP_VERSION);
let refreshing = false;

/** Neu laden, ohne dass beim Entladen ein Schreibvorgang in IndexedDB offen bleibt. */
async function reloadOnce() {
    if (refreshing) return;
    refreshing = true;
    try { sessionStorage.setItem(UPDATE_FLAG, APP_VERSION); } catch { /* privat */ }
    try {
        flushState();
        await kv.schliessen();
    } finally {
        location.reload();
    }
}

/** Nachricht an einen Service Worker; die Antwort kommt über einen eigenen Kanal. */
// Antwortet der Worker nicht (z. B. weil er durch eine noch neuere Version
// ersetzt wurde und "redundant" ist), wird nach timeoutMs mit null aufgelöst.
function askWorker(worker, message, timeoutMs = 10000) {
    return new Promise(resolve => {
        const channel = new MessageChannel();
        const done = data => {
            clearTimeout(timer);
            worker.removeEventListener?.('statechange', onState);
            resolve(data);
        };
        const onState = () => { if (worker.state === 'redundant') done({ type: 'REDUNDANT' }); };
        const timer = setTimeout(() => done(null), timeoutMs);
        channel.port1.onmessage = e => done(e.data);
        worker.addEventListener?.('statechange', onState);
        if (worker.state === 'redundant') { done({ type: 'REDUNDANT' }); return; }
        worker.postMessage(message, [channel.port2]);
    });
}

if ('serviceWorker' in navigator) {
    const sw = navigator.serviceWorker;
    const hadController = !!sw.controller;

    window.addEventListener('load', () => {
        // updateViaCache 'none': sw2.js nie aus dem HTTP-Cache prüfen.
        sw.register('./sw2.js', { updateViaCache: 'none' }).then(reg => {
            swReg = reg;
            offerPending();
            reg.addEventListener('updatefound', () => {
                const installing = reg.installing || reg.waiting;
                const onState = () => {
                    if (installing?.state === 'installed' && sw.controller) offerUpdate(installing);
                };
                installing?.addEventListener('statechange', onState);
                onState(); // Ohne Download ist die Installation evtl. schon abgeschlossen.
            });
            // Beim Start und bei Rückkehr in die App aktiv nach neuer Version suchen.
            checkForUpdate();
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') checkForUpdate();
            });
        }).catch(() => { /* SW optional */ });
    });

    // Update wurde in einem anderen Fenster installiert: alten Code nicht weiterlaufen lassen –
    // außer bei kleinen Updates, die ohnehin erst beim nächsten Start gelten.
    const offerReloadUnlessPatch = () => {
        if (update.requested || update.silent) return;
        if (!sw.controller) { offerReload(); return; }
        askWorker(sw.controller, 'GET_VERSION').then(info => {
            if (!isPatch(info?.version) && !update.requested && !update.silent) offerReload();
        });
    };

    sw.addEventListener('controllerchange', () => {
        // Nur nach ausdrücklicher Zustimmung automatisch neu laden.
        if (update.requested) reloadOnce();
        else if (hadController) offerReloadUnlessPatch();
    });

    // Dasselbe, wenn der SW schon aktiv war (dann gibt es kein controllerchange).
    sw.addEventListener('message', ({ data }) => {
        if (data?.type === 'UPDATE_INSTALLED') offerReloadUnlessPatch();
    });
}

function checkForUpdate() {
    if (swReg && navigator.onLine && !offlineEnabled()) swReg.update().catch(() => {});
}

/** Wartende oder aktive, aber noch nicht heruntergeladene Version anbieten. */
function offerPending() {
    const controller = navigator.serviceWorker?.controller;
    if (!swReg || !controller || offlineEnabled()) return;
    if (swReg.waiting) { offerUpdate(swReg.waiting); return; }
    askWorker(controller, 'GET_VERSION').then(info => {
        if (info?.ready === false && !update.worker) offerUpdate(controller, info.version, true);
    });
}

function setUpdateText(text) {
    const el = document.getElementById('updateBannerText');
    if (el) el.textContent = text;
}

function setUpdateButtonsDisabled(disabled) {
    for (const id of ['reloadUpdateBtn', 'dismissUpdateBtn']) {
        const btn = document.getElementById(id);
        if (btn) btn.disabled = disabled;
    }
}

function showUpdateBanner(text, actionLabel) {
    setUpdateText(text);
    const btn = document.getElementById('reloadUpdateBtn');
    if (btn) btn.textContent = actionLabel;
    setUpdateButtonsDisabled(false);
    DOM.updateBanner.hidden = false;
}

const updateText = version =>
    `${version ? `Version ${version}` : 'Neue Version'} verfügbar. Jetzt herunterladen und installieren?`;

async function offerUpdate(worker, version, active = false) {
    if (offlineEnabled()) return;
    Object.assign(update, { worker, active, requested: false, silent: false });
    version ??= (await askWorker(worker, 'GET_VERSION'))?.version;
    if (update.worker !== worker || update.requested) return;
    if (isPatch(version)) installSilently(worker);
    else showUpdateBanner(updateText(version), 'Installieren');
}

/** Kleines Update ohne Rückfrage herunterladen; die laufende Seite bleibt unverändert. */
async function installSilently(worker) {
    update.silent = true;
    const result = await askWorker(worker, 'INSTALL_UPDATE', 120000);
    // Fehlgeschlagen: beim nächsten Start erneut versuchen. REDUNDANT: Eine noch neuere
    // Version wurde gefunden und läuft über updatefound erneut durch offerUpdate.
    if (update.worker === worker && result?.type !== 'UPDATE_READY') update.silent = false;
}

function offerReload() {
    Object.assign(update, { worker: null, active: false, requested: false });
    showUpdateBanner('Eine neue Version wurde installiert. Jetzt neu laden?', 'Neu laden');
}

async function installUpdate() {
    if (!update.worker) { reloadOnce(); return; }
    if (offlineEnabled()) { DOM.updateBanner.hidden = true; return; }
    update.requested = true;
    setUpdateText('Neue Version wird heruntergeladen …');
    setUpdateButtonsDisabled(true);
    const result = await askWorker(update.worker, 'INSTALL_UPDATE', 120000);
    if (result?.type === 'REDUNDANT') {
        // Inzwischen wurde eine noch neuere Version veröffentlicht: diese installieren.
        const reg = await navigator.serviceWorker.getRegistration();
        await reg?.update().catch(() => {});
        const next = reg?.waiting || reg?.installing;
        if (!next) { reloadOnce(); return; }
        if (next.state !== 'installed') {
            await new Promise(r => next.addEventListener('statechange', function f() {
                if (next.state === 'installed' || next.state === 'redundant') { next.removeEventListener('statechange', f); r(); }
            }));
        }
        // Direkt aufrufen: click() auf die (noch deaktivierte) Schaltfläche würde ignoriert.
        Object.assign(update, { worker: next, active: false });
        installUpdate();
    } else if (!result || result.type === 'UPDATE_FAILED') {
        update.requested = false;
        setUpdateText('Download fehlgeschlagen. Erneut versuchen?');
        setUpdateButtonsDisabled(false);
    } else if (update.active) {
        reloadOnce(); // SW war schon aktiv: kein controllerchange
    } else {
        // Wartender SW: neu laden bei controllerchange – oder spätestens, sobald er aktiviert ist
        // (das Ereignis bleibt in WebKit gelegentlich aus; dann hinge die Seite im alten Stand).
        const worker = update.worker;
        const onActivated = () => {
            if (worker.state !== 'activated') return;
            worker.removeEventListener('statechange', onActivated);
            reloadOnce();
        };
        worker.addEventListener('statechange', onActivated);
        onActivated();
    }
}

document.getElementById('reloadUpdateBtn')?.addEventListener('click', installUpdate);

document.getElementById('dismissUpdateBtn')?.addEventListener('click', () => {
    // Banner erscheint beim nächsten Start erneut.
    DOM.updateBanner.hidden = true;
});

export { APP_VERSION };
