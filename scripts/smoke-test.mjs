#!/usr/bin/env node
// =========================================================================
// Rauchtest für Aufsicht+ (Playwright, optional – nicht Teil von `build`)
// Aufruf: npm test   (benötigt ein installiertes Playwright + Chromium)
// =========================================================================
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
    console.log('↷ Playwright nicht installiert – Rauchtest übersprungen.');
    process.exit(0);
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv', '.png': 'image/png' };
const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
}).listen(0);
const base = `http://localhost:${server.address().port}`;

let failed = false;
const check = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); if (!ok) failed = true; };

/** Gespeicherter Entwurf (liegt in IndexedDB, siehe js/kv.js). */
const entwurf = page => page.evaluate(() => new Promise((resolve, reject) => {
    const r = indexedDB.open('arbeitssafe', 1);
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
        const g = r.result.transaction('kv').objectStore('kv').get('arbeitsSafe_revisionsSchreiben');
        g.onsuccess = () => { r.result.close(); resolve(JSON.parse(g.result || '[]')); };
        g.onerror = () => reject(g.error);
    };
}));

const browser = await chromium.launch();
try {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    // Service Worker blockiert, damit stets der aktuelle Stand getestet wird.
    await page.addInitScript(() => localStorage.setItem('arbeitsSafe_legal_accepted_v2', 'true'));

    await page.goto(`${base}/index.html`);
    await page.waitForSelector('.quick-tile');
    check(true, 'Startseite mit Schnellstart');

    await page.fill('#searchInput', 'Unterweisung');
    await page.waitForSelector('.law-card');
    check(await page.locator('.law-card').count() > 0, 'Suche liefert Treffer');

    // Treffer werden im Rohtext markiert (nicht im escapten HTML).
    check(await page.locator('.law-card mark.hl').count() > 0, 'Suchtreffer markiert');

    // Bearbeiteter Textbaustein ist sofort durchsuchbar (Suchindex wird erneuert).
    await page.fill('#searchInput', 'Arbeitsschutzgesetz');
    await page.waitForSelector('.js-edit-baustein');
    await page.locator('.js-edit-baustein').first().click();
    await page.fill('#bausteinMangel', 'Smoketestwort fehlt.');
    await page.click('#bausteinForm ~ .modal-foot [type="submit"], .baustein-foot [type="submit"]');
    await page.fill('#searchInput', 'Smoketestwort');
    await page.waitForTimeout(300);
    check(await page.locator('.law-card').count() === 1, 'Bearbeiteter Textbaustein durchsuchbar');
    await page.locator('.js-edit-baustein').first().click();
    await page.click('#bausteinResetBtn');
    await page.fill('#searchInput', 'Unterweisung');
    await page.waitForSelector('.law-card');

    // Zweites Fenster: Entwurf wird übernommen, ohne neu zu laden (IndexedDB → BroadcastChannel).
    const page2 = await context.newPage();
    await page2.goto(`${base}/index.html#document`);
    await page2.waitForSelector('#draftList .state-box');

    await page.locator('.js-toggle-norm').first().click();
    await page2.waitForSelector('#draftList .draft-item', { timeout: 5000 }).catch(() => {});
    check(await page2.locator('#draftList .draft-item').count() === 1, 'Entwurf im zweiten Fenster aktualisiert');
    await page2.close();
    check(!('inhalt' in ((await entwurf(page))[0] || {})), 'Entwurf speichert keinen Gesetzestext');
    await page.goto(`${base}/index.html#document`);
    await page.waitForSelector('.draft-item');
    check(await page.locator('.draft-item').count() === 1, 'Norm im Entwurf');

    await page.click('#clearDraftBtn');
    await page.click('.toast-action');
    check(await page.locator('.draft-item').count() === 1, 'Entwurf leeren rückgängig');

    // Nutzungshinweise beim ersten Start lassen sich nicht per Esc überspringen.
    const fresh = await browser.newContext({ serviceWorkers: 'block' });
    const gate = await fresh.newPage();
    await gate.goto(`${base}/index.html`);
    await gate.waitForSelector('#legalModal:not([hidden])');
    await gate.keyboard.press('Escape');
    check(await gate.locator('#legalModal').isVisible(), 'Esc schließt die Nutzungshinweise nicht');
    await fresh.close();

    await page.goto(`${base}/bogen.html`);
    await page.waitForLoadState('networkidle');
    check(true, 'Revisionsbogen lädt');

    await page.click('#bgNewBtn');
    await page.keyboard.press('ArrowRight');
    await page.locator('.choice').first().click();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    check(await page.locator('.bg-item.is-answered').count() === 1, 'Abschnittswechsel behält Antworten');

    // Doppeltipp: zweiter Tipp hebt die Antwort nicht auf und beantwortet nicht die nächste Frage.
    const first = page.locator('.bg-item[data-item]').nth(1);
    await page.waitForTimeout(600);
    await first.locator('.choice').first().dblclick();
    await page.waitForTimeout(600);
    check(await first.locator('.choice[aria-pressed="true"]').count() === 1, 'Doppeltipp lässt Antwort stehen');
    check(await page.locator('.bg-item.is-answered').count() === 2, 'Doppeltipp beantwortet keine weitere Frage');

    // Fragekarten (Phase 2): Felder erst nach Antwort, Prüfpunkt-Chips mit Zähler, „Nein“ öffnet Bemerkung.
    await page.click('#bgPagerLabel');
    await page.click('.bg-chip[data-page="s_asig"]');
    const asig = page.locator('#item-b2_1');
    check(await asig.locator(':scope > .bg-fields').isHidden(), 'Zusatzfelder vor der Antwort eingeklappt');
    await asig.locator('.bg-pp-chip').first().click();
    check((await asig.locator('.bg-pp-count').textContent()).includes('1/6'), 'Prüfpunkt-Chip zählt im Kartenkopf');
    await asig.locator('.choice[data-key="b2_1"][data-val="nein"]').click();
    check(await asig.locator(':scope > .bg-fields').isVisible(), 'Zusatzfelder nach der Antwort sichtbar');
    check(await asig.locator('.bg-bemerkung[open]').count() === 1, '„Nein“ öffnet Bemerkung inline');

    // Kopfdaten: Teilnehmende als Drei-Zustand-Chips (offen → ja → nein → offen).
    await page.click('#bgPagerLabel');
    await page.click('.bg-chip[data-page="kopf"]');
    const tn = page.locator('.js-tn[data-key="tn_sifa"]');
    await tn.click();
    check(await tn.getAttribute('data-state') === 'ja', 'Teilnehmer-Chip: anwesend');
    await tn.click();
    check(await tn.getAttribute('data-state') === 'nein', 'Teilnehmer-Chip: nicht anwesend');
    await tn.click();
    check(await tn.getAttribute('data-state') === '', 'Teilnehmer-Chip: wieder offen');

    // Beschäftigtenzahl gilt auch für bereits besuchte (zwischengespeicherte) Abschnitte (minAN 21).
    await page.fill('[data-scope="kopf"][data-key="an_gesamt"]', '5');
    await page.click('#bgPagerLabel');
    await page.click('.bg-chip[data-page="s_asig"]');
    check(await page.locator('#item-b2_sibe').count() === 0, 'Beschäftigtenzahl blendet Frage im besuchten Abschnitt aus');
    await page.click('#bgPagerLabel');
    await page.click('.bg-chip[data-page="kopf"]');
    await page.fill('[data-scope="kopf"][data-key="an_gesamt"]', '');

    // Mangel in Zusatzfeld (Prüfplakette: Nein) erscheint in der Auswertung.
    // Abschnittswahl über das Blatt (Pager-Mitte).
    await page.click('#bgPagerLabel');
    // Abschnittsblatt nach Ablauf gruppiert (Gespräch, Rundgang, Abschluss) mit Status je Abschnitt.
    check(await page.locator('#bgSectionBar .bg-sec-group').count() === 3, 'Abschnittsblatt: drei Ablaufgruppen');
    check(await page.locator('.bg-chip[data-page="s_asig"]').getAttribute('data-status') === 'teilweise', 'Abschnittsblatt: Status „teilweise“');
    await page.click('.bg-chip[data-page="s_rundgang_plakette"]');
    check(!(await page.locator('#bgSections').evaluate(el => el.classList.contains('is-open'))), 'Abschnittsblatt schließt nach Auswahl');

    // Rundgang: Einzelfrage-Modus (Standard) – eine Frage, kein Auto-Weiter, Weiter/Zurück fragenweise.
    check(await page.locator('.bg-section.is-einzel').count() === 1, 'Rundgang startet im Einzelfrage-Modus');
    check(await page.locator('.bg-section.is-einzel > .bg-item[data-item]:visible').count() === 1, 'Einzelfrage: nur eine Frage sichtbar');
    await page.locator('#item-rg_fluchtwege .choice[data-key="rg_fluchtwege"][data-val="rot"]').click();
    await page.waitForTimeout(600);
    check(await page.locator('#item-rg_fluchtwege.is-current .bg-bemerkung[open]').count() === 1, 'Einzelfrage: Ampel rot bleibt auf der Frage, Bemerkung offen');
    await page.click('#bgNextBtn');
    check(await page.locator('#item-rg_anfahrschutz.is-current').isVisible(), 'Einzelfrage: Weiter zur nächsten Frage');
    check((await page.locator('.bg-einzel-pos').textContent()).trim() === '2/7', 'Einzelfrage: Position 2/7');
    await page.waitForTimeout(500);
    await page.keyboard.press('ArrowUp');
    check(await page.locator('#item-rg_fluchtwege.is-current').isVisible(), 'Einzelfrage: zurück per Taste');
    await page.click('.bg-section.is-einzel .bg-sec-menu-btn');
    await page.click('.js-einzel');
    check(await page.locator('.bg-section.is-einzel').count() === 0, 'Umschalten auf Listenansicht');
    await page.waitForTimeout(500);

    // Zusatzfelder nur bei „vorhanden“: „Nein“ klappt zu und springt weiter.
    await page.locator('#item-rg_kraene .choice[data-key="rg_kraene"][data-val="nein"]').click();
    await page.waitForTimeout(600);
    check(await page.locator('#item-rg_kraene.is-collapsed').count() === 1, 'Nicht vorhanden: Frage klappt zu');

    await page.locator('#item-rg_feuerloescher .choice[data-key="rg_feuerloescher"][data-val="gruen"]').click();
    await page.locator('#item-rg_feuerloescher .choice[data-key="rg_fl_plakette"][data-val="nein"]').click();
    // Fluchtwege (Ampel rot) – oben im Einzelfrage-Modus gesetzt.
    await page.waitForTimeout(600);
    await page.reload();
    await page.waitForSelector('#item-rg_feuerloescher');
    check(true, 'Nach Neuladen wieder im zuletzt bearbeiteten Abschnitt');
    await page.goto(`${base}/bogen.html#auswertung`);
    await page.waitForSelector('[data-befund]');
    check(await page.locator('[data-befund="rg_feuerloescher"] [data-grund="feld"]').count() === 1, 'Zusatzfeld-Mangel in Auswertung');
    check(await page.locator('[data-befund="rg_fluchtwege"]').count() === 1, 'Rundgang-Mangel (Ampel rot) in Auswertung');

    // Abschluss-Prüfung, „Alle übernehmen“.
    check(await page.locator('#bgAuswertung .bg-ausw-group').count() >= 1, 'Abschlussbesprechung: Mängel nach Abschnitt gruppiert');
    await page.click('.js-take-all');
    check(await page.locator('[data-take]:checked').count() === await page.locator('[data-take]').count(), 'Alle übernehmen');
    check((await page.locator('#bgToDraftBtn').textContent()).includes(`(${await page.locator('[data-take]').count()})`), 'Übernahme-Button zeigt Anzahl');
    await page.locator('[data-befund="rg_fluchtwege"] .js-fs-toggle').click();

    // Übernahme in den Entwurf, danach Änderung im Bogen → Aktualisieren.
    await page.click('#bgToDraftBtn');
    await page.waitForURL(/index\.html#document/);
    const vorher = (await entwurf(page)).filter(p => p.quelle === 'revisionsbogen').length;
    check(vorher >= 2, 'Feststellungen im Entwurf');
    await page.goto(`${base}/bogen.html#auswertung`);
    await page.waitForSelector('[data-befund="rg_fluchtwege"]');
    await page.locator('[data-befund="rg_fluchtwege"] .js-fs-toggle').click();
    // Vorbelegte Felder sind eingeklappt: wie im Bedienablauf erst aufklappen.
    if (!(await page.locator('#fs-rg_fluchtwege-massnahme').isVisible())) {
        await page.locator('details.bg-fs-sec:has(#fs-rg_fluchtwege-massnahme) > summary').click();
    }
    await page.fill('#fs-rg_fluchtwege-massnahme', 'Fluchtwege kennzeichnen.');
    await page.click('#bgToDraftBtn');
    await page.click('.js-cd-ok');
    await page.waitForURL(/index\.html#document/);
    const text = (await entwurf(page)).find(p => p.id.endsWith('_rg_fluchtwege'))?.editedText || '';
    check(text.includes('Fluchtwege kennzeichnen.'), 'Geänderte Feststellung im Entwurf aktualisiert');

    check(errors.length === 0, `Keine Konsolenfehler${errors.length ? `: ${errors.join(' | ')}` : ''}`);

    // Startwächter: Scheitert ein Modul (z. B. unvollständiges Update), erst automatisch
    // reparieren (neu laden), danach Hinweis statt leerer Oberfläche.
    const broken = await browser.newContext({ serviceWorkers: 'block' });
    await broken.addInitScript(() => localStorage.setItem('arbeitsSafe_legal_accepted_v2', 'true'));
    await broken.route('**/js/icons.js*', r => r.abort());
    const bp = await broken.newPage();
    let loads = 0;
    bp.on('load', () => loads++);
    await bp.goto(`${base}/index.html`);
    await bp.waitForSelector('#bootFail', { timeout: 10000 });
    check(loads === 2, 'Startwächter: einmal automatisch repariert, dann Hinweis');
    await broken.unroute('**/js/icons.js*');
    await bp.click('#bootFail .btn--ghost'); // Neu laden
    await bp.waitForSelector('.quick-tile');
    check(await bp.locator('#bootFail').count() === 0, 'Startwächter: nach erfolgreichem Laden kein Hinweis');
    await broken.close();
} catch (e) {
    check(false, e.message);
} finally {
    await browser.close();
    server.close();
}
process.exit(failed ? 1 : 0);
