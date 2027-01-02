/** The button that opens the user menu, in the project sidebar and the organization header (SDD-189). */
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import styles from './UserMenu.module.css';
import { UserMenuItems, type UserMenuItemsProps } from './UserMenuItems.js';
import { userMenuMessages } from './user-menu.messages.js';

export interface UserMenuProps extends UserMenuItemsProps {
  /** What the button shows; its accessible name always includes «Tu cuenta». */
  readonly children?: ReactNode;
  /** Where the panel opens: above the button (foot of the sidebar) or under it (header). */
  readonly placement: 'up' | 'down';
}

export function UserMenu({ children, placement, profileTo }: UserMenuProps): ReactElement {
  const t = userMenuMessages();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const { pathname } = useLocation();

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return undefined;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    function onPointerDown(event: PointerEvent): void {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      className={styles.root}
      onBlur={(event) => {
        // A click inside reports no next focus in some browsers; only a focus that lands elsewhere closes it.
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={children ? styles.trigger : `${styles.trigger} ${styles.plain}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {children}
        <span className={children ? 'visually-hidden' : undefined}>{t.account}</span>
      </button>
      {open ? (
        <div id={panelId} className={`${styles.panel} ${placement === 'up' ? styles.up : styles.down}`}>
          <UserMenuItems profileTo={profileTo} />
        </div>
      ) : null}
    </div>
  );
}
