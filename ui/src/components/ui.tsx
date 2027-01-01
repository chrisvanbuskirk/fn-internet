import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { ArrowUpRight, Check, Copy, Search } from 'lucide-react';
import { useApp } from '../lib/context.ts';
import { safeLink } from '../lib/links.ts';
import { described, Glyph, useMore, withToggle, type RowIcon } from './form.tsx';

export function Empty({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {detail && <p>{detail}</p>}
      {children}
    </div>
  );
}

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  const hintId = `${id}-hint`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint ? described(children, hintId) : children}
      {hint && <span className="hint" id={hintId}>{hint}</span>}
    </div>
  );
}

export function ExternalLink({ url, children }: { url: string; children: ReactNode }) {
  const href = safeLink(url);
  return href ? <a className="link" href={href}>{children}<ArrowUpRight size={13} /></a> : null;
}

export function CopyValue({ value, label }: { value: string; label: string }) {
  const { announce } = useApp();
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-value">
      <code aria-label={label}>{value}</code>
      <button type="button" className="btn btn-small" aria-label={`Copy ${label}`} onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch { announce('Could not copy. Select the text instead.'); }
      }}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

/** A change that takes a while: what the switch is on its way to, and what's happening until it's there. */
export interface Working { to: boolean; says: string }

/**
 * The label names the switch, and the hint under it describes it, so a screen reader says them apart. While a change is
 * `working`, the switch has already moved, and says what it's waiting for beside a spinner.
 */
export function Switch({ checked, disabled, working, onChange, label, hint, more, icon }: { checked: boolean; disabled?: boolean; working?: Working | null; onChange(next: boolean): void; label: string; hint?: string; more?: ReactNode; icon?: RowIcon }) {
  const id = useId();
  const { toggle, text } = useMore(more, label);
  return (
    <label className={`switch-row${working ? ' is-working' : disabled ? ' is-disabled' : ''}${icon ? ' has-icon' : ''}`} aria-busy={Boolean(working)}>
      <span className="switch-copy">{icon && <Glyph icon={icon} />}{withToggle(<span id={`${id}-label`}>{label}</span>, !hint && toggle)}{working ? <span className="hint" id={`${id}-hint`} role="status">{working.says}</span> : hint && withToggle(<span className="hint" id={`${id}-hint`}>{hint}</span>, toggle)}{text}</span>
      {working && <span className="spinner" aria-hidden="true" />}
      <input type="checkbox" role="switch" aria-labelledby={`${id}-label`} aria-describedby={hint || working ? `${id}-hint` : undefined} checked={working ? working.to : checked} disabled={disabled || Boolean(working)} onChange={event => onChange(event.currentTarget.checked)} />
      <span className="switch" aria-hidden="true"><i /></span>
    </label>
  );
}

/**
 * A text or number box that saves itself, on Enter or on leaving it, so nothing typed waits for a button that closing Settings would skip.
 * Escape puts the saved value back. What the box doesn't allow is said on Enter, and put back on leaving. A failed save keeps what was typed
 * so pressing Enter or leaving again retries it. Commits made while a save is already running are queued in order without flushing in-progress typing.
 */
export function SavedInput({ value, onSave, ...input }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'onKeyDown'> & { value: string; onSave(next: string): Promise<unknown> }) {
  const { announce, fail } = useApp();
  const [typed, setTyped] = useState<string | null>(null);
  const mounted = useRef(true);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const failRef = useRef(fail);
  failRef.current = fail;
  // Uncommitted text currently in the box (not flushed until Enter, blur, or unmount), tagged with a monotonic edit generation.
  const draftGen = useRef(0);
  const draft = useRef<{ text: string; valid: boolean; gen: number } | null>(null);
  // Explicitly committed value waiting to be saved in order.
  const queued = useRef<{ text: string; gen: number } | null>(null);
  const committed = useRef(value);
  const inFlight = useRef(false);
  const inFlightGen = useRef<number | null>(null);
  const failedGen = useRef<number | null>(null);
  if (!inFlight.current && draft.current === null && queued.current === null) committed.current = value;

  const flush = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      while (queued.current !== null) {
        const { text: target, gen: targetGen } = queued.current;
        queued.current = null;
        if (target === committed.current) {
          if (failedGen.current === targetGen) failedGen.current = null;
          if (draft.current?.gen === targetGen) draft.current = null;
          if (mounted.current && draft.current === null) setTyped(null);
          continue;
        }
        inFlightGen.current = targetGen;
        try {
          await onSaveRef.current(target);
          committed.current = target;
          failedGen.current = null;
          if (draft.current?.gen === targetGen) draft.current = null;
          if (mounted.current && draft.current === null && queued.current === null) setTyped(null);
        } catch (error) {
          failedGen.current = targetGen;
          failRef.current(error);
          // If the user committed a newer value while this request failed, keep going and save the newer value.
        } finally {
          inFlightGen.current = null;
        }
      }
    } finally {
      inFlight.current = false;
    }
  };
  const submit = (text: string, gen: number) => {
    queued.current = { text, gen };
    void flush();
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const pending = draft.current;
      if (
        pending?.valid
        && pending.gen !== failedGen.current
        && pending.gen !== inFlightGen.current
        && pending.gen !== queued.current?.gen
      ) {
        submitRef.current(pending.text, pending.gen);
      }
    };
  }, []);
  return (
    <input {...input} value={typed ?? value}
      onChange={event => {
        const text = event.currentTarget.value;
        failedGen.current = null;
        setTyped(text);
        draft.current = { text, valid: event.currentTarget.validity.valid, gen: ++draftGen.current };
      }}
      onBlur={event => {
        if (!draft.current) return;
        if (draft.current.valid) { submit(draft.current.text, draft.current.gen); return; }
        announce(`Not changed. ${event.currentTarget.validationMessage}`);
        draft.current = null;
        failedGen.current = null;
        setTyped(null);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          if (draft.current && event.currentTarget.reportValidity()) {
            draft.current = { text: draft.current.text, valid: true, gen: draft.current.gen };
            failedGen.current = null;
            submit(draft.current.text, draft.current.gen);
          }
        } else if (event.key === 'Escape' && typed !== null) {
          event.preventDefault();
          event.stopPropagation();
          draft.current = null;
          queued.current = null;
          failedGen.current = null;
          setTyped(null);
        }
      }} />
  );
}

export function SearchBox({ value, onChange, onSubmit, placeholder = 'Search' }: { value: string; onChange(value: string): void; onSubmit?(): void; placeholder?: string }) {
  return (
    <form className="search" role="search" onSubmit={event => { event.preventDefault(); onSubmit?.(); }}>
      <Search size={14} aria-hidden="true" />
      <input type="search" value={value} placeholder={placeholder} maxLength={200} aria-label={placeholder} onChange={event => onChange(event.currentTarget.value)} />
    </form>
  );
}

/** A short menu in a list's tools, such as which section to show. */
export function Picker({ value, options, onChange, label }: { value: string; options: readonly (readonly [string, string])[]; onChange(value: string): void; label: string }) {
  return (
    <select className="picker" aria-label={label} value={value} onChange={event => onChange(event.currentTarget.value)}>
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  );
}

export function Segmented<const T extends string>({ value, options, onChange, label, disabled = false }: { value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void; label: string; disabled?: boolean }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key} disabled={disabled && value !== key} onClick={() => onChange(key)}>{text}</button>)}
    </div>
  );
}
