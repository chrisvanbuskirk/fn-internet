import { useCallback, useState } from 'react';
import { FileText, Play, RotateCw } from 'lucide-react';
import { Section } from '../components/form.tsx';
import { RestoreList } from '../components/RestoreBackup.tsx';
import { native } from '../lib/native.ts';
import type { ServerStatus } from '../lib/types.ts';

const FAILURES: Record<string, { title: string; detail: string }> = {
  port_in_use: { title: 'Port in use', detail: 'Another program is using the server’s port. An older background copy of the fn internet server may still be running. Stop it, or choose another port.' },
  missing_binary: { title: 'Server missing', detail: 'This copy of the app is incomplete. Reinstall it. Your library was not touched.' },
  startup_failed: { title: 'The server could not start', detail: 'Something unexpected stopped it. Try again, and open the log to see what it was if this keeps happening.' },
  library_damaged: { title: 'This library is damaged', detail: "Its file can't be opened. Restore a backup to carry on from there." },
  disk_full: { title: 'The disk is full', detail: 'There is no room to open this library. Make some room, then try again.' },
  library_in_use: { title: 'The library is in use', detail: 'Another copy of the app, a server, or a command has this library open. Quit it, then try again.' },
  library_no_access: { title: "The library can't be reached", detail: "Its folder couldn't be read or written. Check that its disk is connected, then try again." },
  startup_timeout: { title: 'The server took too long to start', detail: 'Startup did not finish in time. Try again, or open the log to see where it stopped.' },
  crashed: { title: 'The server stopped', detail: 'Your library is safe on disk. Try again, and check the log if this keeps happening.' },
};

/** Why the server isn't running, when it failed. The server's own words come first when it had any. */
export function serverFailure(server: ServerStatus): { title: string; detail: string } | null {
  if (server.state !== 'failed') return null;
  const failure = FAILURES[server.error ?? 'crashed'] ?? FAILURES.crashed!;
  return { title: failure.title, detail: server.errorDetail || failure.detail };
}

/** Only database-related failures warrant offering backup recovery; credential or newer-version faults do not. */
function restoreOffer(server: ServerStatus | null): 'primary' | 'secondary' | 'none' {
  if (!server || server.state !== 'failed') return 'none';
  if (server.error === 'library_damaged') return 'primary';
  if (!['startup_failed', 'startup_timeout', 'crashed'].includes(server.error ?? 'crashed')) return 'none';
  const detail = server.errorDetail ?? '';
  if (/credential|newer version|first release|permission|mode 0700|mode 0600|symbolic link/i.test(detail)) return 'none';
  return 'secondary';
}

export function Boot({ server, onChange }: { server: ServerStatus | null; onChange(status: ServerStatus): void }) {
  const [port, setPort] = useState(server?.port ?? 4317);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showRestore, setShowRestore] = useState(false);
  const failure = server ? serverFailure(server) : null;
  const offer = restoreOffer(server);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      onChange(await native.serverStatus());
    } catch (error) { setProblem(typeof error === 'string' ? error : 'That did not work. Please try again.'); }
    finally { setBusy(false); }
  };
  const restored = useCallback(async () => { setProblem(null); onChange(await native.serverStatus()); }, [onChange]);
  if (server?.state === 'stopped') return (
    <div className="boot" data-tauri-drag-region>
      <div className="boot-card">
        <h1>The server is stopped</h1>
        <p>Nothing is collected, and your other devices can’t reach the library, until it starts again.</p>
        <div className="actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act(() => native.restartServer())}><Play size={14} />Start the server</button></div>
        {problem && <p className="error-text" role="alert">{problem}</p>}
      </div>
    </div>
  );
  return (
    <div className="boot" data-tauri-drag-region>
      {!failure && <p className="boot-wait"><span className="spinner" aria-hidden="true" />{server?.state === 'restoring' ? 'Restoring backup…' : 'Starting…'}</p>}
      {failure && (
        <div className="boot-card">
          <h1>{failure.title}</h1>
          <p>{failure.detail}</p>
          {server?.error === 'port_in_use' && (
            <form className="inline-form" onSubmit={event => { event.preventDefault(); void act(() => native.updateSettings({ port })); }}>
              <label htmlFor="boot-port">Port</label>
              <input id="boot-port" type="number" min={1024} max={65535} value={port} onChange={event => setPort(Number(event.currentTarget.value))} />
              <button type="submit" className="btn btn-primary" disabled={busy}>Use this port</button>
            </form>
          )}
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void act(() => native.restartServer())}><RotateCw size={14} />Try again</button>
            <button type="button" className="btn" onClick={() => void native.revealLogs()}><FileText size={14} />Show log</button>
            {offer === 'secondary' && !showRestore && (
              <button type="button" className="btn" disabled={busy} onClick={() => setShowRestore(true)}>Restore a backup…</button>
            )}
          </div>
          {problem && <p className="error-text" role="alert">{problem}</p>}
          {(offer === 'primary' || (offer === 'secondary' && showRestore)) && (
            <Section title="Go back to a backup"><RestoreList onProblem={setProblem} onRestored={restored} /></Section>
          )}
        </div>
      )}
    </div>
  );
}
