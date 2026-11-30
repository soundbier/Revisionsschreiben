#!/usr/bin/env node
// =========================================================================
// Automatischer Versions-Bumper für ArbeitsSafe
// -------------------------------------------------------------------------
// Erhöht die Patch-Version an allen Stellen im Projekt konsistent, damit
// der Service-Worker-Cache (sw2.js) bei jeder Code-Änderung garantiert
// invalidiert wird. Wird von .github/workflows/auto-version-bump.yml bei
// jedem Push auf main automatisch ausgeführt.
//
// Kleine Änderungen erhöhen nur x3 (x1.x2.x3) und werden in der App still im
// Hintergrund installiert. Nur eine Änderung von x1 oder x2 zeigt Nutzer:innen den
// Update-Dialog. Größere Freigabe vor dem Push auf main manuell setzen:
//   node scripts/bump-version.js --minor   (2.1.56 -> 2.2.0)
//   node scripts/bump-version.js --major   (2.1.56 -> 3.0.0)
//   node scripts/bump-version.js --set X.Y.Z
// --since <git-ref>: Wurde die Version seit <ref> schon von Hand geändert, bleibt sie
// (nur Abgleich aller Dateien); sonst wird x3 erhöht. So nutzt es der Workflow.
// =========================================================================
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = path.join(ROOT, 'js', 'app.js');
const INDEX_HTML = path.join(ROOT, 'index.html');
const SW_JS = path.join(ROOT, 'sw2.js');
const PACKAGE_JSON = path.join(ROOT, 'package.json');
const README = path.join(ROOT, 'README.md');

function readCurrentVersion() {
    const content = fs.readFileSync(APP_JS, 'utf8');
    const match = content.match(/const APP_VERSION = '([\d.]+)';/);
    if (!match) throw new Error('APP_VERSION nicht in js/app.js gefunden.');
    return match[1];
}

function bump(version, level) {
    const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
    if (level === 'major') return `${major + 1}.0.0`;
    if (level === 'minor') return `${major}.${minor + 1}.0`;
    return `${major}.${minor}.${patch + 1}`;
}

/** APP_VERSION zum Stand <ref>; null, wenn nicht ermittelbar (z. B. neuer Branch). */
function versionAt(ref) {
    try {
        const content = require('child_process').execFileSync('git', ['show', `${ref}:js/app.js`], {
            cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
        });
        return content.match(/const APP_VERSION = '([\d.]+)';/)?.[1] || null;
    } catch {
        return null;
    }
}

function updateAppJs(newVersion) {
    let content = fs.readFileSync(APP_JS, 'utf8');
    content = content.replace(
        /const APP_VERSION = '[\d.]+';/,
        `const APP_VERSION = '${newVersion}';`
    );
    fs.writeFileSync(APP_JS, content);
}

/** Cache-Busting-Query an allen lokalen css/js-Links aller HTML-Seiten. */
function updateHtml(newVersion) {
    for (const file of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
        const p = path.join(ROOT, file);
        let content = fs.readFileSync(p, 'utf8');
        content = content.replace(/((?:href|src)="(?:css|js)\/[\w/.-]+\.(?:css|js)\?v=)[\d.]+(")/g, `$1${newVersion}$2`);
        // Sichtbare Versionsanzeige im UI.
        if (p === INDEX_HTML) content = content.replace(/(ArbeitsSafe · Version )[\d.]+/, `$1${newVersion}`);
        fs.writeFileSync(p, content);
    }
}

function updatePackageAndReadme(newVersion) {
    const pkg = fs.readFileSync(PACKAGE_JSON, 'utf8');
    fs.writeFileSync(PACKAGE_JSON, pkg.replace(/("version":\s*")[\d.]+(")/, `$1${newVersion}$2`));
    if (fs.existsSync(README)) {
        const md = fs.readFileSync(README, 'utf8');
        fs.writeFileSync(README, md.replace(/(ArbeitsSafe \S* ?\(v)[\d.]+(\))/, `$1${newVersion}$2`));
    }
}

function updateServiceWorker(newVersion) {
    let content = fs.readFileSync(SW_JS, 'utf8');
    content = content.replace(
        /(ArbeitsSafe Service Worker — v)[\d.]+/,
        `$1${newVersion}`
    );
    content = content.replace(
        /(const CACHE_NAME = 'arbeitssafe-v)[\d.]+(';)/,
        `$1${newVersion}$2`
    );
    fs.writeFileSync(SW_JS, content);
}

function main() {
    const arg = name => {
        const i = process.argv.indexOf(name);
        return i === -1 ? undefined : process.argv[i + 1];
    };
    const current = readCurrentVersion();
    const since = arg('--since');
    const before = since ? versionAt(since) : null;
    let next;
    if (arg('--set')) next = arg('--set');
    else if (process.argv.includes('--major')) next = bump(current, 'major');
    else if (process.argv.includes('--minor')) next = bump(current, 'minor');
    else if (before && before !== current) next = current; // von Hand gesetzt: nur abgleichen
    else next = bump(current, 'patch');
    if (!/^\d+\.\d+\.\d+$/.test(next)) throw new Error(`Ungültige Version: ${next}`);

    updateAppJs(next);
    updateHtml(next);
    updatePackageAndReadme(next);
    updateServiceWorker(next);

    console.log(`Version aktualisiert: ${current} -> ${next}`);
}

main();
