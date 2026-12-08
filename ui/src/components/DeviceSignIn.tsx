import { useEffect, useId, useReducer, useRef, useState } from 'react';
import { Smartphone, X } from 'lucide-react';
import { agentApi } from '../lib/agent.ts';
import { useApp } from '../lib/context.ts';
import { native } from '../lib/native.ts';
import type { SignInRequest } from '../lib/types.ts';
import { Switch } from './ui.tsx';

export const APPROVE_HINT = 'Lets it apply what the agent proposes, including changes that cost money, post under your name, or remove stored items, and its messages count as yours. Without this it can read and ask, and changes wait for you here.';

/**
 * Only the host window can read or answer requests. The server keeps at most one waiting. A request shows as a line at
 * the top of the window, and its review opens as a sheet only when the person asks, from that line or the menu bar,
 * because any device on the tailnet can ask, and a sheet that opened by itself could take a click meant for the page.
 */
export function DeviceSignIn({ onApproved }: { onApproved(request: SignInRequest): void }) {
  const [request, setRequest] = useState<SignInRequest | null>(null);
  const [review, setReview] = useState<string | null>(null);
  const [revision, reload] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    let stopped = false;
    let active: AbortController | null = null;
    const poll = async () => {
      if (document.hidden || active) return;
      const controller = new AbortController();
      active = controller;
      const deadline = window.setTimeout(() => controller.abort(), 8000);
      try {
        const { items } = await agentApi<{ items: SignInRequest[] }>('/agent/devices/requests', { signal: controller.signal });
        if (stopped) return;
        const waiting = items.find(item => Date.parse(item.expiresAt) > Date.now()) ?? null;
        // The shell keeps the click until the window is ready, including when it started in the background.
        const selected = waiting && await native.takeSignInReview();
        if (stopped) return;
        setRequest(waiting);
        if (selected) setReview(selected);
      } catch {
        if (!stopped) setRequest(null);
      } finally {
        clearTimeout(deadline);
        active = null;
      }
    };
    void poll();
    const timer = window.setInterval(poll, 3000);
    const stopMenu = native.onSignInReview(poll);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      stopped = true;
      active?.abort();
      stopMenu();
      clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [revision]);

  const id = request?.id;
  const expires = request?.expiresAt;
  useEffect(() => {
    if (!expires) return;
    const timer = window.setTimeout(() => setRequest(current => current?.id === id ? null : current), Math.max(0, Date.parse(expires) - Date.now()));
    return () => clearTimeout(timer);
  }, [id, expires]);

  if (!request) return null;
  // A replacement is a different request, so whatever was open for the last one closes.
  const open = review === request.id;
  return <>
    <div className="banner device-request">
      <Smartphone size={16} aria-hidden="true" />
      <span role="status"><strong><bdi>{request.name}</bdi></strong> wants to sign in</span>
      <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setReview(request.id)}>Review</button>
    </div>
    {open && <RequestSheet key={request.id} request={request} onClose={() => setReview(null)}
      onAnswered={approved => {
        setReview(null);
        setRequest(current => current?.id === request.id ? null : current);
        if (approved) onApproved(request);
        reload();
      }} />}
  </>;
}

function RequestSheet({ request, onClose, onAnswered }: { request: SignInRequest; onClose(): void; onAnswered(approved: boolean): void }) {
  const { announce } = useApp();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [off, setOff] = useState<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const decline = useRef<HTMLButtonElement>(null);
  const title = useId();
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    // Modal, so it sits over any other sheet and leaves that one as it was. Return declines rather than approves.
    element.showModal();
    decline.current?.focus();
    return () => {
      element.close();
      // The sheet is gone from the page by now, so the browser can't put focus back itself.
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  const allowed = request.scopes.map(scope => scope.id).filter(id => !off.includes(id));
  const usable = (id: string) => id !== 'agent.approve' || allowed.includes('agent');
  const granted = allowed.filter(usable);

  const answer = async (approved: boolean) => {
    setBusy(true);
    setProblem('');
    try {
      const body = approved ? { decision: 'approve', scopes: granted } : { decision: 'decline' };
      await agentApi('/agent/devices/requests/' + encodeURIComponent(request.id), { method: 'POST', body });
      onAnswered(approved);
      announce(approved ? 'Device sign-in approved.' : 'Device sign-in declined.');
    } catch (error) {
      // Said here, because the window's own banner is behind the sheet.
      setProblem(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  };

  return <dialog ref={dialog} className="sheet device-sheet" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    // Escape closes only this, not a sheet underneath that listens on the window.
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
    <header className="sheet-head">
      <Smartphone size={17} aria-hidden="true" />
      <h2 id={title}>Sign in <bdi>{request.name}</bdi>?</h2>
      <button type="button" className="icon-btn" aria-label="Close" disabled={busy} onClick={onClose}><X size={16} /></button>
    </header>
    <div className="sheet-body">
      <p className="device-from">{request.client}, from <bdi>{request.from}</bdi></p>
      <div className="device-match">
        <span className="check-code" aria-label={'Letters ' + [...request.checkCode].join(' ')}>{request.checkCode}</span>
        <p>Approve only if your device shows these same four letters.</p>
      </div>
      <div className="form-group">
        {request.scopes.map(scope => <Switch key={scope.id} label={scope.words} hint={scope.id === 'agent.approve' ? APPROVE_HINT : undefined}
          checked={granted.includes(scope.id)} disabled={busy || !usable(scope.id)}
          onChange={next => setOff(current => next ? current.filter(id => id !== scope.id) : [...current, scope.id])} />)}
      </div>
      <p className="hint">The request expires at {new Date(request.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Closing this leaves it waiting until then.</p>
    </div>
    {/* Outside the scrolling part, so a short window never hides the answer. */}
    <footer className="device-decisions">
      {problem && <p className="device-problem" role="alert">{problem}</p>}
      <button ref={decline} type="button" className="btn" disabled={busy} onClick={() => void answer(false)}>Decline</button>
      <button type="button" className="btn btn-primary" disabled={busy || !granted.length} onClick={() => void answer(true)}>Approve</button>
    </footer>
  </dialog>;
}
