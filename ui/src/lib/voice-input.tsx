/**
 * The mic beside a message box. The shell records and turns speech into text on this computer, with Whisper, and the
 * window only ever gets the words, which go where the caret is. Nothing is sent: the person reads it and presses Send.
 * A click starts and the next click stops; a press held down stops when it's let go. Escape throws the recording away.
 * While it listens, the box shows a line of bars that moves with the voice, and the time; the words it had wait under it.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Loader2, Mic } from 'lucide-react';
import { useApp } from './context.ts';
import { inApp, native, type NativeVoiceEvent } from './native.ts';
import type { VoiceStatus } from './types.ts';
import { clock, HEARD, HOLD_MS, insertSpoken, loudness, nothingHeard, QUIET_AFTER_MS, quietHint } from './voice-text.ts';
import { VoiceWave, WAVE_KEEP, type Wave } from './voice-wave.tsx';

const PLATFORM_NAME = typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent;
const IS_MAC = /Mac/i.test(PLATFORM_NAME);
const PLATFORM = IS_MAC ? 'mac' : /Win/i.test(PLATFORM_NAME) ? 'windows' : 'other';

type Phase = 'idle' | 'starting' | 'listening' | 'working';

/** One recording at a time in the whole window: starting one ends any other without keeping it. */
let current: { id: number; reset(): void } | null = null;
let nextId = Date.now();

/** What the shell last said, for every mic in the window, and read again when the window comes back or Settings saves. */
let known: VoiceStatus | null = null;
const listeners = new Set<(status: VoiceStatus | null) => void>();
export function refreshVoiceStatus(): Promise<VoiceStatus | null> {
  return native.voiceStatus().then(status => {
    known = status;
    for (const listener of listeners) listener(status);
    return status;
  }, () => known);
}

function useVoiceStatus(): VoiceStatus | null {
  const [status, setStatus] = useState(known);
  useEffect(() => {
    if (!inApp) return;
    listeners.add(setStatus);
    if (!known) void refreshVoiceStatus();
    const again = () => { void refreshVoiceStatus(); };
    window.addEventListener('focus', again);
    return () => { listeners.delete(setStatus); window.removeEventListener('focus', again); };
  }, []);
  return status;
}

type Field = HTMLTextAreaElement | HTMLInputElement;

export function useVoiceInput({ field, limit, onText, disabled = false }: {
  field: RefObject<Field | null>;
  limit: number;
  /** The box's whole new value, with the words in it. */
  onText(value: string): void;
  disabled?: boolean;
}): {
  button: ReactNode;
  /** Over the box while it listens and while Whisper works: the bars and the time. It goes in the box's row. */
  surface: ReactNode;
  /** One line, while it listens or turns speech into text. It goes over the box's footer, so nothing moves under the pointer. */
  status: ReactNode;
  /** What went wrong, or why nothing was heard, under the footer. */
  message: ReactNode;
  active: boolean;
} {
  const status = useVoiceStatus();
  const { openSettings } = useApp();
  const [phase, setPhase] = useState<Phase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const wave = useRef<Wave>({ levels: [], at: 0 });
  const heard = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // The ring follows the voice without the box rendering again twenty times a second.
  const ring = (level: number) => buttonRef.current?.style.setProperty('--level', String(level));
  const [message, setMessage] = useState<string | null>(null);
  const id = useRef(0);
  const began = useRef(0);
  const pressed = useRef<number | null>(null);
  const heldThenLet = useRef(false);
  const releaseRef = useRef(() => {});
  const released = useCallback(() => releaseRef.current(), []);
  const phaseRef = useRef<Phase>('idle');
  const textRef = useRef(onText);
  textRef.current = onText;
  const move = (next: Phase) => { phaseRef.current = next; setPhase(next); };

  const reset = useCallback(() => {
    move('idle');
    ring(0);
    setSeconds(0);
    setQuiet(false);
    heldThenLet.current = false;
    pressed.current = null;
  }, []);

  const cancel = useCallback(() => {
    if (phaseRef.current !== 'starting' && phaseRef.current !== 'listening') return;
    void native.voiceCancel(id.current);
    if (current?.id === id.current) current = null;
    reset();
  }, [reset]);

  const finish = useCallback(async () => {
    if (phaseRef.current !== 'listening') return;
    move('working');
    ring(0);
    setQuiet(false);
    const recording = id.current;
    try {
      const result = await native.voiceStop(recording);
      if (recording !== id.current) return;
      const missing = nothingHeard(result, IS_MAC);
      if (missing) { setMessage(missing); return; }
      const box = field.current;
      const value = box?.value ?? '';
      const placed = insertSpoken(value, box?.selectionStart ?? value.length, box?.selectionEnd ?? value.length, result.text, limit);
      textRef.current(placed.value);
      requestAnimationFrame(() => {
        const element = field.current;
        if (!element) return;
        element.focus();
        element.setSelectionRange(placed.caret, placed.caret);
      });
    } catch (error) {
      if (recording === id.current) setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (recording === id.current) {
        if (current?.id === recording) current = null;
        reset();
      }
    }
  }, [field, limit, reset]);

  const begin = useCallback(async () => {
    if (phaseRef.current !== 'idle') return;
    setMessage(null);
    const fresh = known?.available ? known : await refreshVoiceStatus();
    if (!fresh?.available) {
      openSettings('general', 'settings-voice-input');
      return;
    }
    current?.reset();
    const recording = ++nextId;
    id.current = recording;
    current = { id: recording, reset };
    wave.current = { levels: [], at: 0 };
    heard.current = false;
    move('starting');
    try {
      await native.voiceStart(recording);
      if (id.current !== recording || (phaseRef.current as Phase) !== 'starting') { void native.voiceCancel(recording); return; }
      began.current = Date.now();
      move('listening');
      // A press that was let go while the microphone opened was a click, unless it was held long enough.
      if (heldThenLet.current) void finish();
    } catch (error) {
      if (id.current !== recording) return;
      if (current?.id === recording) current = null;
      reset();
      setMessage(error instanceof Error ? error.message : String(error));
      void refreshVoiceStatus();
    }
  }, [finish, openSettings, reset]);

  // Level and the two-minute limit come from the shell, for this recording only.
  useEffect(() => native.onVoiceEvent((event: NativeVoiceEvent) => {
    if (event.id !== id.current) return;
    if (event.kind === 'level') {
      if (phaseRef.current !== 'listening') return;
      const level = loudness(event.level ?? 0);
      const levels = wave.current.levels;
      levels.push(level);
      if (levels.length > WAVE_KEEP) levels.splice(0, levels.length - WAVE_KEEP);
      wave.current.at = Date.now();
      ring(level);
      if (level >= HEARD) { heard.current = true; setQuiet(false); }
    }
    else if (event.kind === 'limit') void finish();
    else if (event.kind === 'error') { cancel(); setMessage('The microphone stopped. Check that it’s still connected, then try again.'); }
  }), [cancel, finish]);

  useEffect(() => {
    if (phase !== 'listening') return;
    const timer = window.setInterval(() => {
      setSeconds((Date.now() - began.current) / 1000);
      if (!heard.current && Date.now() - began.current >= QUIET_AFTER_MS) setQuiet(true);
    }, 250);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.clearInterval(timer); window.removeEventListener('keydown', onKey, true); };
  }, [phase, cancel]);

  // Leaving the view, or the box going away, throws the recording away.
  useEffect(() => () => {
    window.removeEventListener('pointerup', released, true);
    window.removeEventListener('mouseup', released, true);
    if (phaseRef.current === 'starting' || phaseRef.current === 'listening') {
      void native.voiceCancel(id.current);
      if (current?.id === id.current) current = null;
    }
  }, [released]);

  useEffect(() => { if (!message) return; const timer = window.setTimeout(() => setMessage(null), 9000); return () => window.clearTimeout(timer); }, [message]);

  /** The press is over: a held one stops, a click leaves it listening, and a press while listening stops it. */
  releaseRef.current = () => {
    window.removeEventListener('pointerup', released, true);
    window.removeEventListener('mouseup', released, true);
    const at = pressed.current;
    pressed.current = null;
    if (at === null) return;
    if (at === -1) { if (phaseRef.current === 'listening') void finish(); else cancel(); return; }
    if (Date.now() - at >= HOLD_MS) {
      if (phaseRef.current === 'listening') void finish();
      else heldThenLet.current = true;
    }
  };

  if (!inApp) return { button: null, surface: null, status: null, message: null, active: false };
  const live = phase === 'starting' || phase === 'listening';
  const ready = Boolean(status?.available);
  if (status && !status.processor) return { button: null, surface: null, status: null, message: null, active: false };
  // One title whatever it's doing, because a tooltip left showing doesn't change when the title does.
  const title = ready ? 'Voice input: click to start and stop, or hold while you speak' : 'Voice input: download a Whisper model in Settings';
  const button = (
    <button
      ref={buttonRef}
      type="button"
      className={`icon-btn mic-btn${live ? ' is-live' : ''}`}
      title={title}
      aria-label={live ? 'Stop voice input' : 'Voice input'}
      aria-pressed={live}
      disabled={disabled || phase === 'working'}
      onPointerDown={event => {
        if (event.button !== 0) return;
        if (phaseRef.current === 'idle') {
          pressed.current = Date.now();
          heldThenLet.current = false;
          void begin();
        } else if (phaseRef.current === 'listening' || phaseRef.current === 'starting') {
          pressed.current = -1;
        } else {
          return;
        }
        // The release is heard wherever it happens, since WebKitGTK doesn't always send it to the button. A click after
        // it is the last word, in case neither came.
        window.addEventListener('pointerup', released, true);
        window.addEventListener('mouseup', released, true);
      }}
      onPointerCancel={() => { pressed.current = null; }}
      onClick={event => {
        if (pressed.current !== null) { released(); return; }
        // Enter or Space on the button: a click with no pointer.
        if (event.detail !== 0) return;
        if (phaseRef.current === 'idle') void begin();
        else if (phaseRef.current === 'listening') void finish();
        else cancel();
      }}
    >
      {phase === 'working' ? <Loader2 size={14} className="spinning" aria-hidden="true" /> : <Mic size={14} />}
    </button>
  );
  const held = phase === 'listening' && (pressed.current ?? 0) > 0 && Date.now() - (pressed.current ?? 0) >= HOLD_MS;
  const surface = phase === 'idle' ? null : (
    <div className={`voice-surface is-${phase}`} aria-hidden="true">
      {phase !== 'working' && <span className="voice-dot" />}
      <span className="voice-time">{clock(seconds)}</span>
      <VoiceWave wave={wave} phase={phase} />
    </div>
  );
  const line = phase === 'starting'
    ? <p className="voice-state" role="status">Opening the microphone…</p>
    : phase === 'listening'
      ? quiet
        ? <p className="voice-state is-quiet" role="status">{quietHint(PLATFORM)}</p>
        : <p className="voice-state" role="status">Listening<span className="voice-hint">{held ? '· let go to stop' : '· click the mic to stop · Esc cancels'}</span></p>
      : phase === 'working'
        ? <p className="voice-state" role="status">Turning speech into text…</p>
        : null;
  const problem = !line && message
    ? <p className="voice-state is-problem" role="status">{message}{/Settings/.test(message) && !/System Settings/.test(message) && <> <button type="button" className="text-btn" onClick={() => openSettings('general', 'settings-voice-input')}>Open voice input settings</button></>}</p>
    : null;
  return { button, surface, status: line, message: problem, active: live || phase === 'working' };
}
