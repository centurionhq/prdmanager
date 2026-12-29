/**
 * The catalog of design systems (SDD-153, WO-1015, canvas `Construir-Sistema.dc.html`): search, categories,
 * and the isolated sample of the chosen one. What to do with it is asked in the chat.
 */
import { useState, type ReactElement } from 'react';
import { listSystems, type SystemSummary } from '../../../api/design-system.js';
import { EmptyState } from '../../../components/EmptyState/EmptyState.js';
import { ErrorState } from '../../../components/ErrorState/ErrorState.js';
import { SearchField } from '../../../components/SearchField/SearchField.js';
import { Skeleton } from '../../../components/Skeleton/Skeleton.js';
import { StatusBadge } from '../../../components/StatusBadge/StatusBadge.js';
import { ToggleChips } from '../../../components/ToggleChips/ToggleChips.js';
import { useLoad } from '../use-load.js';
import { SystemFrame } from './SystemFrame.js';
import { systemError } from './system-errors.js';
import styles from './System.module.css';
import type { SystemStudio } from './use-system-studio.js';

const ALL = '';

function Row({ system, chosen, isDefault, onChoose }: { readonly system: SystemSummary; readonly chosen: boolean; readonly isDefault: boolean; readonly onChoose: () => void }): ReactElement {
  const meta = [system.category, isDefault ? 'por defecto' : system.theme || (system.version > 1 ? `v${system.version}` : '')].filter(Boolean).join(' · ');
  return (
    <li>
      <button type="button" className={isDefault ? `${styles.system} ${styles.default}` : styles.system} aria-pressed={chosen} onClick={onChoose}>
        <span className={styles.swatches} aria-hidden="true">
          {system.swatches.slice(0, 4).map((color, index) => (
            // A plain hex color: the client accepts nothing else.
            <span key={index} className={styles.swatch} style={{ background: color }} />
          ))}
        </span>
        <span className={styles.name}>
          <strong>{system.name}</strong>
          <span className={styles.meta}>{meta}</span>
        </span>
        <StatusBadge kind="designSystem" status={system.status} />
      </button>
    </li>
  );
}

export function SystemCatalog({ studio, query: asked = '' }: { readonly studio: SystemStudio; readonly query?: string }): ReactElement {
  const [query, setQuery] = useState(asked);
  const [category, setCategory] = useState(ALL);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${studio.revision}:${attempt}`;
  const list = useLoad(key, () => listSystems(studio.orgSlug, studio.projectSlug));

  if (!list.data) {
    return list.error ? <ErrorState title="No se pudo cargar el catálogo" body={systemError(list.error)} onRetry={() => setAttempt((n) => n + 1)} /> : <Skeleton rows={4} />;
  }
  const { systems, categories, activeId } = list.data;
  const wanted = query.trim().toLowerCase();
  const shown = systems.filter((system) => (category === ALL || system.category === category) && system.name.toLowerCase().includes(wanted));
  const chosen = shown.find((system) => system.id === chosenId) ?? shown.find((system) => system.id === activeId) ?? shown[0];
  const selected = chosen ? chosen.id : null;

  return (
    <div className={styles.stack}>
      <SearchField label="Buscar design system" placeholder="Buscar design system" value={query} onChange={setQuery} />
      {categories.length > 0 ? (
        <ToggleChips label="Categoría" options={[{ value: ALL, label: 'Todos' }, ...categories.map((value) => ({ value, label: value }))]} value={category} onChange={(value) => setCategory(value ?? ALL)} />
      ) : null}
      {shown.length === 0 ? (
        <EmptyState
          title="Sin resultados"
          body="Probá otra palabra o quitá el filtro."
          action={{
            label: 'Limpiar búsqueda',
            onClick: () => {
              setQuery('');
              setCategory(ALL);
            },
          }}
        />
      ) : (
        <ul className={styles.list} aria-label="Design systems">
          {shown.map((system) => (
            <Row key={system.id} system={system} chosen={system.id === selected} isDefault={system.id === activeId} onChoose={() => setChosenId(system.id)} />
          ))}
        </ul>
      )}
      {chosen ? (
        <section className={styles.chosen} aria-label={`Sistema elegido: ${chosen.name}`}>
          <SystemFrame studio={studio} id={chosen.id} version={chosen.version} name={chosen.name} />
        </section>
      ) : null}
      <p className={styles.note}>Con qué estilo se generan los diseños. No cambia la interfaz de Centurion.</p>
    </div>
  );
}
