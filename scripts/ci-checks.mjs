#!/usr/bin/env node
// =========================================================================
// CI-Prüfungen für Aufsicht+ (ergänzt scripts/build-check.mjs)
// -------------------------------------------------------------------------
// 1. gesetze.csv: Spaltenzahl, Pflichtfelder, doppelte Normen
// 2. Versionsnummern in app.js, sw2.js, package.json, README und HTML gleich
// 3. Precache-Liste in sw2.js vollständig (alle ausgelieferten Dateien)
// 4. Content-Security-Policy in jeder HTML-Seite, keine externen Ressourcen
// Aufruf: npm run check
// =========================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let failed = 0;
const fail = msg => { console.error(`✗ ${msg}`); failed++; };
const ok = msg => console.log(`✓ ${msg}`);

// --- 1. gesetze.csv ---
function parseRows(text) {
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
            else if (c === '"') quoted = false;
            else field += c;
        } else if (c === '"') quoted = true;
        else if (c === ';') { row.push(field); field = ''; }
        else if (c === '\n' || c === '\r') {
            if (c === '\r' && text[i + 1] === '\n') i++;
            row.push(field); rows.push(row); row = []; field = '';
        } else field += c;
    }
    if (quoted) fail('gesetze.csv: nicht geschlossenes Anführungszeichen am Dateiende');
    if (field || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(v => v.trim()));
}

{
    const before = failed;
    const [header, ...rows] = parseRows(read('gesetze.csv').replace(/^﻿/, ''));
    const EXPECTED = ['gesetzKuerzel', 'gesetzName', 'paragraf', 'absatz', 'titel', 'inhalt', 'mangelVorgefunden', 'rechtsgrundlage', 'handlungsaufforderung'];
    if (header.join(';') !== EXPECTED.join(';')) fail(`gesetze.csv: Kopfzeile weicht ab: ${header.join(';')}`);
    const seen = new Map();
    rows.forEach((r, i) => {
        const line = i + 2;
        if (r.length !== EXPECTED.length) { fail(`gesetze.csv Zeile ${line}: ${r.length} statt ${EXPECTED.length} Spalten`); return; }
        const [kuerzel, , paragraf, absatz, titel, inhalt, mangel] = r;
        if (!kuerzel.trim()) fail(`gesetze.csv Zeile ${line}: Gesetzeskürzel leer`);
        if (!inhalt.trim() && !mangel.trim()) fail(`gesetze.csv Zeile ${line}: weder Inhalt noch Textbaustein`);
        const key = [kuerzel, paragraf, absatz, titel].join('|');
        if (seen.has(key)) fail(`gesetze.csv Zeile ${line}: Doppelte Norm (wie Zeile ${seen.get(key)}): ${kuerzel} ${paragraf} Abs. ${absatz}`);
        else seen.set(key, line);
    });
    if (failed === before) ok(`gesetze.csv: ${rows.length} Zeilen geprüft`);
}

// --- 2. Versionen ---
{
    const before = failed;
    const version = read('js/app.js').match(/const APP_VERSION = '([\d.]+)';/)?.[1];
    if (!version) fail('js/app.js: APP_VERSION nicht gefunden');
    const sw = read('sw2.js');
    const found = {
        'sw2.js (CACHE_NAME)': sw.match(/const CACHE_NAME = 'arbeitssafe-v([\d.]+)';/)?.[1],
        'sw2.js (Kopfzeile)': sw.match(/Aufsicht\+ Service Worker — v([\d.]+)/)?.[1],
        'package.json': JSON.parse(read('package.json')).version,
        'README.md': read('README.md').match(/Aufsicht\+ \S* ?\(v([\d.]+)\)/)?.[1],
        'index.html (Anzeige)': read('index.html').match(/Aufsicht\+ · Version ([\d.]+)/)?.[1],
    };
    for (const file of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
        for (const m of read(file).matchAll(/(?:href|src)="((?:css|js)\/[\w/.-]+\.(?:css|js))\?v=([\d.]+)"/g))
            found[`${file} (${m[1]})`] = m[2];
    }
    for (const [where, v] of Object.entries(found))
        if (v !== version) fail(`Version ${where}: ${v ?? 'nicht gefunden'} ≠ ${version} (app.js) – \`node scripts/bump-version.js --set ${version}\``);
    if (failed === before) ok(`Version ${version} überall gleich (${Object.keys(found).length + 1} Stellen)`);
}

// --- 3. Precache-Vollständigkeit ---
{
    const before = failed;
    const list = read('sw2.js').match(/ASSETS_TO_CACHE\s*=\s*\[([\s\S]*?)\]/)?.[1] || '';
    const precached = new Set([...list.matchAll(/'([^']+)'/g)].map(m => m[1]));
    const walk = dir => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(e => {
        const p = `${dir}/${e.name}`;
        return e.isDirectory() ? walk(p) : [p];
    });
    const shipped = [
        ...fs.readdirSync(ROOT).filter(f => f.endsWith('.html')),
        ...walk('js').filter(f => f.endsWith('.js')),
        ...walk('css').filter(f => f.endsWith('.css')),
        ...walk('src/data').filter(f => f.endsWith('.json')),
        'manifest.json', 'gesetze.csv', 'gesetze.json',
        ...JSON.parse(read('manifest.json')).icons?.map(i => i.src.replace(/^\.?\//, '')) ?? [],
    ];
    for (const f of shipped) if (!precached.has(f)) fail(`sw2.js: ${f} fehlt in ASSETS_TO_CACHE (offline nicht verfügbar)`);
    if (failed === before) ok(`Precache vollständig (${shipped.length} Dateien)`);
}

// --- 4. CSP und externe Ressourcen ---
{
    const before = failed;
    const REQUIRED = ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "object-src 'none'"];
    for (const file of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
        const html = read(file);
        const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
        if (!csp) { fail(`${file}: Content-Security-Policy fehlt`); continue; }
        const directives = csp.split(';').map(d => d.trim().replace(/\s+/g, ' ')).filter(Boolean);
        for (const req of REQUIRED) if (!directives.includes(req)) fail(`${file}: CSP-Direktive fehlt oder gelockert: ${req}`);
        if (/'unsafe-eval'|https?:|\*/.test(csp)) fail(`${file}: CSP erlaubt externe Quellen oder unsafe-eval`);
        for (const m of html.matchAll(/<(script|link|img|iframe|source|audio|video|embed)\b[^>]*\b(?:src|href)="(https?:)?\/\/[^"]*"/gi))
            fail(`${file}: externe Ressource in <${m[1]}>: ${m[0].slice(0, 120)}`);
    }
    for (const f of ['sw2.js', ...fs.readdirSync(path.join(ROOT, 'js'), { recursive: true }).filter(f => f.endsWith('.js')).map(f => `js/${f}`)]) {
        for (const m of read(f).matchAll(/(?:fetch|importScripts|import)\s*\(\s*['"`](https?:)?\/\/[^'"`]*/g))
            fail(`${f}: externer Abruf: ${m[0]}`);
        for (const m of read(f).matchAll(/\bfrom\s+['"](https?:)?\/\/[^'"]*/g))
            fail(`${f}: externer Import: ${m[0]}`);
    }
    if (failed === before) ok('CSP in allen HTML-Seiten, keine externen Ressourcen');
}

if (failed) process.exit(1);
