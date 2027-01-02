import { ChevronsUpDown } from 'lucide-react';
import type { ReactElement } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import type { AppShellData } from './AppShell.js';
import { UserMenu } from '../UserMenu/UserMenu.js';
import { accountPath } from '../SettingsNav/account-path.js';
import { localizePath } from '../../lib/localized-path.js';
import { buildPrimaryNav, initialsFor, projectBasePath } from './project-nav.js';
import styles from './Sidebar.module.css';
import { shellMessages } from './shell.messages.js';

function DriftBadge({ to, base, count }: { readonly to: string; readonly base: string; readonly count: number }): ReactElement | null {
  if (to !== `${base}/drift` || count <= 0) return null;
  return (
    <span className={styles.andonBadge}>
      <span aria-hidden="true" className="num">
        {count}
      </span>
      <span className="visually-hidden">{shellMessages().driftErrors(count)}</span>
    </span>
  );
}

export function Sidebar({ data }: { readonly data: AppShellData }): ReactElement {
  const { pathname } = useLocation();
  const base = projectBasePath(data.orgSlug, data.projectSlug);
  // The account screens are part of Ajustes too, at the organization level.
  const isSettings = [`${base}/ajustes`, `/o/${data.orgSlug}/ajustes`].some((path) => pathname.startsWith(localizePath(path)));
  const items = buildPrimaryNav(data.orgSlug, data.projectSlug);
  const t = shellMessages();

  return (
    <aside className={styles.sidebar}>
      <div className={styles.brand}>Centurion Factory</div>
      <Link
        to={`/o/${data.orgSlug}`}
        className={styles.switcher}
        aria-label={t.switchProjectFrom(data.projectName, data.orgName)}
      >
        <span className={styles.switcherText}>
          <span className={styles.switcherOrg}>{data.orgName}</span>
          <span className={styles.switcherProject}>{data.projectName}</span>
        </span>
        <ChevronsUpDown aria-hidden="true" size={16} strokeWidth={2} className={styles.switcherIcon} />
      </Link>
      <nav aria-label={t.mainNav}>
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} end={item.end} className={({ isActive }) => (isActive ? `${styles.link} ${styles.active}` : styles.link)}>
                <span className={styles.label}>{item.label}</span>
                <DriftBadge to={item.to} base={base} count={data.driftErrorCount} />
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className={styles.footer}>
        <Link
          to={`${base}/ajustes/general`}
          className={isSettings ? `${styles.link} ${styles.active}` : styles.link}
          aria-current={isSettings ? 'page' : undefined}
        >
          {t.settings}
        </Link>
        <div className={styles.person}>
          <UserMenu placement="up" profileTo={accountPath(data.orgSlug, 'perfil', data.projectSlug)}>
            <span className={styles.avatar} aria-hidden="true">
              {initialsFor(data.personName)}
            </span>
            <span className={styles.personText}>
              <span className={styles.personName}>{data.personName}</span>
              <span className={styles.personRole}>{data.personRole}</span>
            </span>
          </UserMenu>
        </div>
      </div>
    </aside>
  );
}
