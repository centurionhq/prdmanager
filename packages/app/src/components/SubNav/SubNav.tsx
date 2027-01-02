/**
 * The navigation of one section of the app (SDD-056/PRD-036 R2, canvas `AjustesGeneral.dc.html`): links
 * gathered in titled groups, the current one marked. It was markup Ajustes built for itself; as a component,
 * the next section that needs a sub-navigation does not build a second one.
 *
 * On a phone each group becomes a two-column grid above the screen (SDD-189), keeping titles and sentences.
 */
import { useId, type ReactElement } from 'react';
import { NavLink } from 'react-router';
import styles from './SubNav.module.css';

export interface SubNavItem {
  readonly to: string;
  readonly label: string;
  /** One sentence on what the destination is for. */
  readonly description?: string;
}

export interface SubNavGroup {
  readonly title: string;
  readonly items: readonly SubNavItem[];
}

export interface SubNavProps {
  /** Accessible name of the navigation landmark. */
  readonly label: string;
  /** Visible title above the groups. */
  readonly heading?: string;
  readonly groups: readonly SubNavGroup[];
}

function linkClassName({ isActive }: { readonly isActive: boolean }): string {
  return [styles.link, isActive ? styles.active : null].filter((value): value is string => Boolean(value)).join(' ');
}

export function SubNav({ label, heading, groups }: SubNavProps): ReactElement {
  const idPrefix = useId();

  return (
    <nav aria-label={label} className={styles.nav}>
      {heading ? (
        <p className={styles.heading} aria-hidden="true">
          {heading}
        </p>
      ) : null}
      {groups
        .filter((group) => group.items.length > 0)
        .map((group, index) => {
          const titleId = `${idPrefix}-${index}`;
          return (
            <div key={group.title} role="group" aria-labelledby={titleId} className={styles.group}>
              <span id={titleId} className={styles.title}>
                {group.title}
              </span>
              <ul className={styles.list}>
                {group.items.map((item, itemIndex) => {
                  // The name of the link is the label alone; the sentence describes it.
                  const labelId = `${titleId}-${itemIndex}`;
                  return (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        className={linkClassName}
                        aria-labelledby={labelId}
                        aria-describedby={item.description ? `${labelId}-description` : undefined}
                      >
                        <span id={labelId}>{item.label}</span>
                        {item.description ? (
                          <span id={`${labelId}-description`} className={styles.description}>
                            {item.description}
                          </span>
                        ) : null}
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
    </nav>
  );
}
