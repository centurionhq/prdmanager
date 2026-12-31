/**
 * The floating bar over the picked element of a design (SDD-163 B-09/B-12, canvas `Construir-Lienzo-Edicion*`,
 * states 14 to 20). It only draws and walks what it is given: a `toolbar` with one tab stop, menus and small
 * panels that open from it, and at 375 px one row with the rest behind «Más controles».
 */
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode, type Ref } from 'react';
import styles from './ElementToolbar.module.css';
import { placeToolbar, type Bounds, type Box } from './place-toolbar';
import { canvasMessages } from '../canvas.messages.js';

export interface ToolbarOption {
  readonly id: string;
  readonly label: string;
  /** A heading over the option, said once for the options that share it. */
  readonly group?: string;
  readonly checked?: boolean;
  /** A color to show beside it, as a plain literal. */
  readonly swatch?: string;
  readonly onSelect: () => void;
}

export interface ToolbarItem {
  readonly id: string;
  /** Its accessible name. */
  readonly label: string;
  /** What is drawn in the button. */
  readonly icon?: ReactNode;
  readonly text?: ReactNode;
  /** Shows the label beside the icon. */
  readonly labelled?: boolean;
  readonly pressed?: boolean;
  /** Why it cannot be used: it stays reachable and says so. */
  readonly unavailable?: string;
  /** Kept behind «Más controles» on a phone. */
  readonly more?: boolean;
  /** A line before it, between groups of controls. */
  readonly divided?: boolean;
  readonly onPress?: () => void;
  readonly menu?: readonly ToolbarOption[];
  readonly panel?: (close: () => void) => ReactNode;
}

export interface ElementToolbarProps {
  /** What kind of element it edits. */
  readonly name: string;
  readonly items: readonly ToolbarItem[];
  /** The picked element, in the canvas's pixels. */
  readonly anchor: Box;
  readonly bounds: Bounds;
  readonly compact?: boolean;
  readonly onEscape: () => void;
  readonly ref?: Ref<HTMLDivElement>;
}

const MORE = 'more';
const OPTION = '[role="menuitem"], [role="menuitemradio"]';

const moreIcon = (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
    <path d="M4 10h.01M10 10h.01M16 10h.01" />
  </svg>
);

/** The next of `all` after the focused one, `by` steps away, going around. */
function step(all: readonly HTMLElement[], by: number): void {
  const at = all.indexOf(document.activeElement as HTMLElement);
  all[(at + by + all.length) % all.length]?.focus();
}

export function ElementToolbar({ name, items, anchor, bounds, compact = false, onEscape, ref }: ElementToolbarProps): ReactElement {
  const [current, setCurrent] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();

  const rest = compact ? items.filter((item) => item.more) : [];
  const row: readonly ToolbarItem[] = compact ? [...items.filter((item) => !item.more), ...(rest.length > 0 ? [{ id: MORE, label: canvasMessages().moreControls, icon: moreIcon, menu: [] }] : [])] : items;
  const tabStop = Math.min(current, row.length - 1);
  const opened = open === null ? null : open === MORE ? row.find((item) => item.id === MORE) : items.find((item) => item.id === open);

  // What it measures changes with the element and with what it offers.
  useLayoutEffect(() => {
    const node = bar.current;
    if (node && (node.offsetWidth !== size.width || node.offsetHeight !== size.height)) setSize({ width: node.offsetWidth, height: node.offsetHeight });
  });

  const place = placeToolbar(anchor, size, bounds);

  // The menu opens towards where there is room.
  useLayoutEffect(() => {
    const node = popover.current;
    if (!node) return;
    // Measured without the limit of the last time, which would hide what it needs.
    const list = node.querySelector('[role="menu"]');
    const scrolled = list?.scrollTop ?? 0;
    node.style.maxHeight = '';
    const under = bounds.height - place.top - size.height - 4;
    const over = place.top - bounds.top - 4;
    const height = node.offsetHeight;
    const side = height <= under ? 'under' : height <= over || over > under ? 'over' : 'under';
    node.dataset.side = side;
    // On a canvas too short for it on either side, it scrolls in the roomier one.
    const room = side === 'under' ? under : over;
    if (height > room) node.style.maxHeight = `${room}px`;
    if (list) list.scrollTop = scrolled;
    node.style.left = `${Math.min(0, bounds.width - 8 - place.left - node.offsetWidth)}px`;
  });

  useEffect(() => {
    if (open === null) return;
    const node = popover.current;
    const target = node?.querySelector<HTMLElement>('[aria-checked="true"]') ?? node?.querySelector<HTMLElement>(`input, textarea, select, button`);
    target?.focus();
  }, [open]);

  function close(): void {
    setOpen(null);
    opener.current?.focus();
  }

  function press(item: ToolbarItem, button: HTMLButtonElement): void {
    if (item.unavailable !== undefined) return;
    opener.current = button;
    if (item.menu || item.panel) return setOpen(open === item.id ? null : item.id);
    setOpen(null);
    item.onPress?.();
  }

  /** From «Más controles»: an item with its own menu takes its place, any other runs. */
  function pick(item: ToolbarItem): void {
    if (item.unavailable !== undefined) return;
    if (item.menu || item.panel) return setOpen(item.id);
    close();
    item.onPress?.();
  }

  function keyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Neither the board nor the screen is let go of from here.
      event.stopPropagation();
      event.preventDefault();
      if (open !== null) return close();
      return onEscape();
    }
    const inside = popover.current?.contains(event.target as Node) ?? false;
    if (inside) {
      const options = Array.from(popover.current!.querySelectorAll<HTMLElement>(OPTION));
      if (options.length === 0) return;
      if (event.key === 'ArrowDown') step(options, 1);
      else if (event.key === 'ArrowUp') step(options, -1);
      else if (event.key === 'Home') options[0]!.focus();
      else if (event.key === 'End') options.at(-1)!.focus();
      else return;
    } else {
      const buttons = Array.from(bar.current!.querySelectorAll<HTMLElement>('button'));
      if (event.key === 'ArrowRight') step(buttons, 1);
      else if (event.key === 'ArrowLeft') step(buttons, -1);
      else if (event.key === 'Home') buttons[0]!.focus();
      else if (event.key === 'End') buttons.at(-1)!.focus();
      else return;
    }
    event.preventDefault();
    // The board moves with the arrows too.
    event.stopPropagation();
  }

  function content(item: ToolbarItem): ReactNode {
    // One option is in the tab order, so a menu long enough to scroll can be reached and scrolled by keyboard.
    const entry = Math.max(0, item.menu?.findIndex((option) => option.checked) ?? 0);
    if (item.id === MORE) {
      return (
        <div role="menu" aria-label={item.label} className={styles.menu}>
          {rest.map((other, at) => (
            <button key={other.id} type="button" role="menuitem" tabIndex={at === 0 ? 0 : -1} className={styles.option} aria-disabled={other.unavailable !== undefined || undefined} title={other.unavailable} onClick={() => pick(other)}>
              {other.label}
              {other.pressed ? <span aria-hidden="true">✓</span> : null}
            </button>
          ))}
        </div>
      );
    }
    if (item.panel) return item.panel(close);
    return (
      <div role="menu" aria-label={item.label} className={styles.menu}>
        {item.menu!.map((option, at) => (
          <Fragment key={option.id}>
            {option.group !== undefined && option.group !== item.menu![at - 1]?.group ? (
              <span role="presentation" className={styles.group}>
                {option.group}
              </span>
            ) : null}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={option.checked ?? false}
              tabIndex={at === entry ? 0 : -1}
              className={styles.option}
              onClick={() => {
                close();
                option.onSelect();
              }}
            >
              {option.swatch !== undefined ? <Swatch color={option.swatch} /> : null}
              {option.label}
            </button>
          </Fragment>
        ))}
      </div>
    );
  }

  return (
    <div
      ref={root}
      className={compact ? `${styles.root} ${styles.compact}` : styles.root}
      // Its place over the canvas changes with every move of the view.
      style={{ left: place.left, top: place.top }}
      data-below={place.below || undefined}
      onKeyDown={keyDown}
      // The canvas under it is not dragged by it.
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        ref={(node) => {
          bar.current = node;
          if (typeof ref === 'function') ref(node);
          else if (ref) ref.current = node;
        }}
        role="toolbar"
        aria-label={canvasMessages().editElement(name)}
        className={styles.bar}
      >
        {row.map((item, at) => (
          <Fragment key={item.id}>
            {item.divided && at > 0 ? <span aria-hidden="true" className={styles.divider} /> : null}
            <button
              type="button"
              className={styles.button}
              aria-label={item.label}
              title={item.unavailable ?? item.label}
              aria-pressed={item.pressed}
              aria-disabled={item.unavailable !== undefined || undefined}
              aria-haspopup={item.menu ? 'menu' : item.panel ? 'dialog' : undefined}
              aria-expanded={item.menu || item.panel ? open === item.id : undefined}
              aria-controls={open === item.id ? popoverId : undefined}
              tabIndex={at === tabStop ? 0 : -1}
              onFocus={() => setCurrent(at)}
              onClick={(event) => press(item, event.currentTarget)}
            >
              {item.icon}
              {item.text}
              {item.labelled ? <span>{item.label.split(' ')[0]}</span> : null}
              {item.menu && item.id !== MORE ? <span aria-hidden="true">▾</span> : null}
            </button>
          </Fragment>
        ))}
      </div>
      {opened ? (
        <div ref={popover} id={popoverId} className={styles.popover}>
          {content(opened)}
        </div>
      ) : null}
    </div>
  );
}

/** A color as an attribute of a drawing, which needs no style of its own. */
export function Swatch({ color }: { readonly color: string }): ReactElement {
  return (
    <svg aria-hidden="true" className={styles.swatch} viewBox="0 0 18 18">
      <rect width="18" height="18" fill={color} />
    </svg>
  );
}
