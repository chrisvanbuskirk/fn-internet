import { useCallback, useEffect, useState } from 'react';
import { moment, plural, sizeText } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import type { OwnBackup } from '../lib/types.ts';
import { Row } from './form.tsx';

/** How a copy came to be, beside its date. */
export function backupKind(file: Pick<OwnBackup, 'name' | 'automatic'>): string {
  if (file.automatic) return 'Automatic';
  if (file.name.includes('before-upgrade')) return 'Pre-upgrade';
  if (file.name.includes('before-restore')) return 'Set aside by a restore';
  return 'Manual';
}

const RESTORED = 'fn-restored';
/** Kept for the window that opens on the restored library, because the one that asked is replaced. */
export function rememberRestored(file: OwnBackup): void {
  try { sessionStorage.setItem(RESTORED, `Went back to the library from ${moment(file.createdAt)}.`); } catch { /* Then it isn't said. */ }
}
export function takeRestored(): string | null {
  try { const said = sessionStorage.getItem(RESTORED); sessionStorage.removeItem(RESTORED); return said; } catch { return null; }
}

/** What going back means, and the one press that does it. Where the library can't be opened there is less to lose, so it says less. */
export function ConfirmRestore({ file, broken = false, busy, onRestore, onCancel }: { file: OwnBackup; broken?: boolean; busy: boolean; onRestore(): void; onCancel(): void }) {
  return (
    <div className="restore-confirm" role="alertdialog" aria-label="Restore this backup">
      <p>{broken
        ? `The library goes back to how it was on ${moment(file.createdAt)}. The one that won’t open is kept in the backups folder, in case anything can still be read from it.`
        : `The library goes back to how it was on ${moment(file.createdAt)}, without anything added since. The one you have now is set aside whole in this list, and restoring that brings it back.`}</p>
      <p>{broken
        ? 'Saved keys and paired devices stay.'
        : 'Saved keys and paired devices stay, and so do your current choices for podcasts, voices, the local model, backups, sending from your accounts, and what’s shared with the agent.'} Keep limits and automations are turned off until you choose them again, and downloaded episodes need downloading again.</p>
      {broken && <p>Podcast choices, voices, the local model, what’s shared with the agent, sending from your accounts, and the second backup folder may need choosing again too.</p>}
      <div className="form-buttons">
        <button type="button" className="btn" disabled={busy} autoFocus onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onRestore}>{busy ? 'Restoring…' : 'Restore'}</button>
      </div>
    </div>
  );
}

/** Expand row shown when a backup list is capped to the most recent snapshots. */
export function OlderBackupsRow({ total, shown, onShowAll }: { total: number; shown: number; onShowAll(): void }) {
  if (total <= shown) return null;
  return (
    <Row label={`${plural(total - shown, 'older backup')}`}>
      <button type="button" className="btn btn-small" onClick={onShowAll}>Show all {total}</button>
    </Row>
  );
}

/** Rows for backups, read from their folder without opening the library, for when it can't be opened to ask. */
export function RestoreList({ onRestored, onProblem }: { onRestored(): void | Promise<void>; onProblem(message: string): void }) {
  const [files, setFiles] = useState<OwnBackup[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setFiles(null);
    setLoadError(null);
    void native.listBackups().then(
      items => { if (active) setFiles(items); },
      error => {
        if (!active) return;
        setFiles([]);
        setLoadError(typeof error === 'string' && error.trim() ? error : 'Could not read the backups folder.');
      },
    );
    return () => { active = false; };
  }, [attempt]);
  const restore = useCallback(async (file: OwnBackup) => {
    setBusy(true);
    try { await native.restoreBackup(file.name); rememberRestored(file); setChosen(null); await onRestored(); }
    catch (error) { onProblem(typeof error === 'string' ? error : 'That backup could not be restored. Nothing was changed.'); }
    finally { setBusy(false); }
  }, [onProblem, onRestored]);
  if (!files) return <Row label="Looking for backups…" />;
  if (loadError) {
    return (
      <Row label="Could not read the backups folder" hint={loadError}>
        <button type="button" className="btn btn-small" onClick={() => setAttempt(count => count + 1)}>Try again</button>
      </Row>
    );
  }
  if (!files.length) return <Row label="No backups to go back to" hint="There are none in this library’s folder." />;
  const file = files.find(entry => entry.name === chosen);
  if (file) return <ConfirmRestore file={file} broken busy={busy} onCancel={() => setChosen(null)} onRestore={() => void restore(file)} />;
  const visible = showAll ? files : files.slice(0, 5);
  return <>
    {visible.map(entry => (
      <Row key={entry.name} label={moment(entry.createdAt)} hint={`${backupKind(entry)} · ${sizeText(entry.bytes)}`}>
        <button type="button" className="btn btn-small" aria-label={`Restore the backup from ${moment(entry.createdAt)}`} onClick={() => setChosen(entry.name)}>Restore…</button>
      </Row>
    ))}
    {!showAll && <OlderBackupsRow total={files.length} shown={5} onShowAll={() => setShowAll(true)} />}
  </>;
}
