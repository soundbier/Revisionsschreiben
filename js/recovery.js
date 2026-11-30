/**
 * Notfall-Wiederherstellung, falls der Start an beschädigten oder nicht lesbaren Speicherinhalten scheitert.
 * Bietet Neuladen, Export aller App-Daten und Zurücksetzen der Arbeitsdaten an.
 */
import { BIG_KEYS, IDB_FLAG, KvUnavailableError, rohDaten, entferneDirekt } from './kv.js';
import { downloadBlob } from './ui.js';

const DATA_KEYS = [...BIG_KEYS.filter(k => k !== 'arbeitsSafe_customCsv'), 'arbeitsSafe_revision_aktiv'];

async function exportAll() {
    const data = await rohDaten();
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        `aufsicht-plus-notfall-${new Date().toISOString().slice(0, 10)}.json`);
}

/** Arbeitsdaten auch aus IndexedDB entfernen (unabhängig davon, ob der Start bis dorthin kam); höchstens 3 s warten. */
const datenbankLeeren = keys => Promise.race([
    entferneDirekt(keys).catch(e => console.error('IndexedDB konnte nicht geleert werden:', e)),
    new Promise(r => setTimeout(r, 3000))
]);

function btn(label, cls, onClick) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${cls}`, textContent: label });
    b.addEventListener('click', onClick);
    return b;
}

export function showRecovery(error) {
    console.error('Start fehlgeschlagen:', error);
    if (document.getElementById('bootRecovery')) return;
    const nichtLesbar = error instanceof KvUnavailableError;
    const overlay = Object.assign(document.createElement('div'), { id: 'bootRecovery', className: 'boot-overlay' });
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-labelledby', 'bootRecoveryTitle');
    const box = Object.assign(document.createElement('div'), { className: 'state-box' });
    box.append(
        Object.assign(document.createElement('p'), { id: 'bootRecoveryTitle', className: 'state-title', textContent: 'Die App konnte nicht gestartet werden' }),
        Object.assign(document.createElement('p'), {
            className: 'state-text',
            textContent: nichtLesbar
                ? 'Der Gerätespeicher hat nicht rechtzeitig geantwortet. Ihre Daten sind weiterhin gespeichert – bitte neu laden. Hilft das nicht, die App vollständig schließen und erneut öffnen.'
                : 'Gespeicherte Daten sind vermutlich beschädigt. Versuchen Sie zuerst „Neu laden“. Sonst exportieren Sie die Daten zur Sicherung und setzen Sie sie anschließend zurück.'
        }),
        btn('Neu laden', 'btn--primary', () => location.reload()),
        btn('Daten exportieren', 'btn--ghost', exportAll),
        btn('Daten zurücksetzen', 'btn--danger', () => {
            if (!confirm('Entwurf und Revisionen wirklich löschen? Einstellungen bleiben erhalten.')) return;
            [...DATA_KEYS, IDB_FLAG].forEach(k => { try { localStorage.removeItem(k); } catch { /* privat */ } });
            datenbankLeeren(DATA_KEYS).finally(() => location.reload());
        })
    );
    overlay.append(box);
    document.body.append(overlay);
}
