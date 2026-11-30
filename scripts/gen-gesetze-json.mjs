#!/usr/bin/env node
// Erzeugt gesetze.json (vorab geparste Standard-Datenbank) aus gesetze.csv.
// Aufruf: npm run gen   ·   Die Build-Prüfung schlägt fehl, wenn beide nicht übereinstimmen.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { parseCSV } = await import(pathToFileURL(path.join(ROOT, 'js/data.js')));

export const buildGesetzeJson = () =>
    JSON.stringify(parseCSV(fs.readFileSync(path.join(ROOT, 'gesetze.csv'), 'utf8'))) + '\n';

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    fs.writeFileSync(path.join(ROOT, 'gesetze.json'), buildGesetzeJson());
    console.log('✓ gesetze.json erzeugt');
}
