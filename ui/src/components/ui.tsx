import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { ArrowUpRight, Check, Copy, Search } from 'lucide-react';
import { useApp } from '../lib/context.ts';
import { safeLink } from '../lib/links.ts';
import { described, Glyph, type RowIcon } from './form.tsx';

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

/** The label names the switch, and the hint under it describes it, so a screen reader says them apart. */
export function Switch({ checked, disabled, onChange, label, hint, icon }: { checked: boolean; disabled?: boolean; onChange(next: boolean): void; label: string; hint?: string; icon?: RowIcon }) {
  const id = useId();
  return (
    <label className={`switch-row${disabled ? ' is-disabled' : ''}${icon ? ' has-icon' : ''}`}>
      <span className="switch-copy">{icon && <Glyph icon={icon} />}<span id={`${id}-label`}>{label}</span>{hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}</span>
      <input type="checkbox" role="switch" aria-labelledby={`${id}-label`} aria-describedby={hint ? `${id}-hint` : undefined} checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
      <span className="switch" aria-hidden="true"><i /></span>
    </label>
  );
}

/**
 * A text or number box that saves itself, on Enter or on leaving it, so nothing typed waits for a button that closing Settings would skip.
 * Escape puts the saved value back. What the box doesn't allow is said on Enter, and put back on leaving. A failed save keeps what was typed.
 */
export function SavedInput({ value, onSave, ...input }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'onKeyDown'> & { value: string; onSave(next: string): Promise<unknown> }) {
  const { announce, fail } = useApp();
  const [typed, setTyped] = useState<string | null>(null);
  // What leaving has to finish, kept for when the whole page goes away and no blur comes.
  const waiting = useRef<{ text: string; valid: boolean } | null>(null);
  const commit = async (text: string) => {
    waiting.current = null;
    if (text === value) { setTyped(null); return; }
    try {
      await onSave(text);
      setTyped(now => now === text ? null : now);
    } catch (error) { fail(error); }
  };
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => () => { if (waiting.current?.valid) void latest.current(waiting.current.text); }, []);
  return (
    <input {...input} value={typed ?? value}
      onChange={event => { const text = event.currentTarget.value; setTyped(text); waiting.current = { text, valid: event.currentTarget.validity.valid }; }}
      onBlur={event => {
        if (!waiting.current) return;
        if (waiting.current.valid) { void commit(waiting.current.text); return; }
        announce(`Not changed. ${event.currentTarget.validationMessage}`);
        waiting.current = null;
        setTyped(null);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          if (waiting.current && event.currentTarget.reportValidity()) void commit(waiting.current.text);
        } else if (event.key === 'Escape' && typed !== null) {
          event.preventDefault();
          event.stopPropagation();
          waiting.current = null;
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
