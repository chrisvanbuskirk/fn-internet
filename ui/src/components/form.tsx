import { Children, cloneElement, isValidElement, useId, useState, type ComponentType, type FormEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, Info } from 'lucide-react';
import { safeLink } from '../lib/links.ts';

/**
 * Settings as grouped forms: a plain header, a rounded group of rows, and an optional footnote below it.
 * Every direct child of a group is a row, and gets a hairline above it, so a child that renders nothing
 * should be left out rather than rendered empty. With `onSubmit`, the group is the form, and with `list`, a list whose rows are items.
 */
export function Section({ title, aside, footer, id, list, onSubmit, children }: { title?: ReactNode; aside?: ReactNode; footer?: ReactNode; id?: string; list?: boolean; onSubmit?(event: FormEvent<HTMLFormElement>): void; children?: ReactNode }) {
  const titleId = useId();
  const footId = useId();
  const rows = Children.toArray(children);
  const named = { 'aria-labelledby': title ? titleId : undefined, 'aria-describedby': footer ? footId : undefined };
  const group = !rows.length ? null : onSubmit
    ? <form className="form-group" {...named} onSubmit={event => { event.preventDefault(); onSubmit(event); }}>{rows}</form>
    : list ? <ul className="form-group" {...named}>{rows}</ul>
    : <div className="form-group" role={title ? 'group' : undefined} {...named}>{rows}</div>;
  return (
    <section className="form-section" id={id}>
      {(title || aside) && <div className="form-head">{title && <h2 id={titleId}>{title}</h2>}{aside}</div>}
      {group}
      {footer && <div className="form-foot" id={footId}>{typeof footer === 'string' ? <p>{footer}</p> : footer}</div>}
    </section>
  );
}

/** A row's leading icon: a Lucide icon, or one of the app's own glyphs. It is decoration, so it is hidden from screen readers. */
export type RowIcon = ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;

export function Glyph({ icon: Icon }: { icon: RowIcon }) {
  return <span className="form-icon" aria-hidden="true"><Icon size={17} strokeWidth={1.75} /></span>;
}

const iconic = (base: string, icon: unknown) => icon ? `${base} has-icon` : base;

/** Gives a single control the hint beside it as its description. */
export function described(control: ReactNode, hintId: string | undefined): ReactNode {
  return hintId && isValidElement(control) ? cloneElement(control as ReactElement<{ 'aria-describedby'?: string }>, { 'aria-describedby': hintId }) : control;
}

/**
 * The rest of what a row has to say, behind a small ⓘ at the end of its line, as Rex's settings do: the line says what
 * the setting does, and this holds what fewer people need, such as what else a change restarts. It opens in the row, so
 * it reads in order and needs no pointer. A click on it never reaches the switch or label around it.
 */
/** A line with the ⓘ after it, kept apart so the button's name isn't read as part of the line. */
export function withToggle(line: ReactNode, toggle: ReactNode): ReactNode {
  return toggle ? <span className="form-line">{line}{toggle}</span> : line;
}

export function useMore(more: ReactNode | undefined, about: ReactNode): { toggle: ReactNode; text: ReactNode } {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!more) return { toggle: null, text: null };
  const name = typeof about === 'string' ? about : 'this';
  return {
    toggle: (
      <button type="button" className="form-more" aria-expanded={open} aria-controls={id} aria-label={`More about ${name}`} title={open ? 'Less' : 'More'}
        onClick={event => { event.preventDefault(); event.stopPropagation(); setOpen(shown => !shown); }}>
        <Info size={13} strokeWidth={1.9} aria-hidden="true" />
      </button>
    ),
    text: <span id={id} className="hint form-more-text" hidden={!open}>{more}</span>,
  };
}

/**
 * A label on the leading side and its control or value on the trailing side. `htmlFor` makes the label name the control.
 * `stacked` puts a long control under its label, the whole width of the row.
 */
export function Row({ label, hint, more, htmlFor, stacked, icon, children }: { label: ReactNode; hint?: ReactNode; more?: ReactNode; htmlFor?: string; stacked?: boolean; icon?: RowIcon; children?: ReactNode }) {
  const hintId = useId();
  const shown = children !== undefined && children !== null && children !== false;
  const { toggle, text } = useMore(more, label);
  return (
    <div className={iconic(`form-row${stacked ? ' is-stacked' : ''}`, icon)}>
      <div className="form-label">
        {icon && <Glyph icon={icon} />}
        {withToggle(htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>, !hint && toggle)}
        {hint && withToggle(<span className="hint" id={hintId}>{hint}</span>, toggle)}
        {text}
      </div>
      {shown && <div className="form-value">{htmlFor && hint ? described(children, hintId) : children}</div>}
    </div>
  );
}

/**
 * What something is doing, as the first row of its group: a dot, or a spinner while it's `working`, then a line of words.
 * `aligned` puts the dot where the other rows' icons are, for a group whose rows have them.
 */
export function StatusRow({ state, children, hint, more, aligned }: { state: 'on' | 'off' | 'problem' | 'working'; children: ReactNode; hint?: ReactNode; more?: ReactNode; aligned?: boolean }) {
  const { toggle, text } = useMore(more, children);
  return (
    <div className={iconic(`form-status is-${state}`, aligned)}>
      <span className="form-dot" aria-hidden="true" />
      <div className="form-label">{withToggle(<span>{children}</span>, !hint && toggle)}{hint && withToggle(<span className="hint">{hint}</span>, toggle)}{text}</div>
    </div>
  );
}

/** A button as a whole row. `danger` is for a row that removes something, in a row of its own. */
export function ActionRow({ id, children, detail, onClick, disabled, danger, submit, title, label, icon }: { id?: string; children: ReactNode; detail?: ReactNode; onClick?(): void; disabled?: boolean; danger?: boolean; submit?: boolean; title?: string; label?: string; icon?: RowIcon }) {
  return (
    <button id={id} type={submit ? 'submit' : 'button'} className={iconic(`form-action${danger ? ' is-danger' : ''}`, icon)} disabled={disabled} title={title} aria-label={label} onClick={onClick}>
      {icon && <Glyph icon={icon} />}{children}{detail && <span className="form-link-detail">{detail}</span>}
    </button>
  );
}

/** A row that opens more, in the app or, for a web address, in the person's browser. */
export function LinkRow({ href, url, onClick, children, detail, icon }: { href?: string; url?: string; onClick?(event: MouseEvent<HTMLAnchorElement>): void; children: ReactNode; detail?: ReactNode; icon?: RowIcon }) {
  const external = url ? safeLink(url) : null;
  if (url && !external) return null;
  return (
    <a className={iconic('form-action form-link', icon)} href={external ?? href} onClick={onClick}>
      {icon && <Glyph icon={icon} />}
      <span className="form-link-text">{children}</span>
      {detail && <span className="form-link-detail">{detail}</span>}
      {external ? <ArrowUpRight size={14} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
    </a>
  );
}

/** What a folded row says while it's closed: its name, a line about what's inside, and a count or state at the end. */
export function Folded({ title, hint, detail }: { title: ReactNode; hint?: ReactNode; detail?: ReactNode }) {
  return (
    <>
      <span className="form-link-text"><span className="form-link-title">{title}</span>{hint && <span className="hint">{hint}</span>}</span>
      {detail && <span className="form-link-detail">{detail}</span>}
    </>
  );
}

/** A row that shows more rows under it when opened. Its summary reads as a row with a chevron. */
export function DisclosureRow({ id, summary, open, icon, children }: { id?: string; summary: ReactNode; open?: boolean; icon?: RowIcon; children: ReactNode }) {
  return (
    <details id={id} className={iconic('form-sub form-disclosure', icon)} open={open}>
      <summary>{icon && <Glyph icon={icon} />}{summary}</summary>
      {children}
    </details>
  );
}
