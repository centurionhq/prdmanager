/**
 * The Planta's two doors (FR-091, SDD-169 D5): what can be done from here, never who the person is. Both are
 * links with the same look; neither is the primary action of the screen.
 */
import { ArrowRight } from 'lucide-react';
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import { projectBasePath } from '../shell/project-nav.js';
import styles from './PlantaDoors.module.css';

export interface PlantaDoorsProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
}

const DOORS = [
  { action: 'Conectar Claude Code o un agente', purpose: 'para tomar un PRD y construir', destination: 'construir/developer' },
  { action: 'Escribir un PRD o definiciones', purpose: null, destination: 'construir' },
] as const;

export function PlantaDoors({ orgSlug, projectSlug }: PlantaDoorsProps): ReactElement {
  return (
    <nav aria-labelledby="planta-puertas-titulo" className={styles.band}>
      <h2 id="planta-puertas-titulo" className={styles.title}>
        Conectá Claude Code o escribí un PRD
      </h2>
      <div className={styles.doors}>
        {DOORS.map(({ action, purpose, destination }) => (
          <Link key={destination} to={`${projectBasePath(orgSlug, projectSlug)}/${destination}`} className={styles.door}>
            <span className={styles.text}>
              <span className={styles.action}>{action}</span>
              {purpose ? <span className={styles.purpose}>{purpose}</span> : null}
            </span>
            <ArrowRight aria-hidden="true" size={16} className={styles.arrow} />
          </Link>
        ))}
      </div>
    </nav>
  );
}
