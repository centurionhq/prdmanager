/** "La línea" (PRD-045): the controls, the seven-station rail and the orders drawer, all driven by the URL. */
import { useState, type ReactElement } from 'react';
import { STATIONS, type FeatureLineDto, type LineBoardDto, type Station } from '@prdm/contracts';
import { Button } from '../../components/Button/Button';
import { ColumnFilter } from '../../components/ColumnFilter/ColumnFilter';
import { ordersPanelId, PlantaRail } from '../../components/PlantaRail/PlantaRail';
import { PlantaToolbar } from '../../components/PlantaToolbar/PlantaToolbar';
import { StationOrdersDrawer } from '../../components/StationOrdersDrawer/StationOrdersDrawer';
import { StoppedNotice } from '../../components/StoppedNotice/StoppedNotice';
import { applyPlantaView } from '../../lib/planta-query.js';
import { clearFilters, toggleHistory, type PlantaStopped, type PlantaViewState } from '../../lib/planta-view-state.js';
import { STATION_META } from '../../lib/station-meta.js';
import styles from './PlantaLine.module.css';
import { usePlantaViewState } from './use-planta-view-state.js';

const STOPPED_LABEL: Record<PlantaStopped, string> = { si: 'Solo detenidas', no: 'Sin las detenidas' };

function activeFilters({ stations, stopped }: PlantaViewState): readonly string[] {
  const chosen = STATIONS.filter((station) => stations.includes(station)).map((station) => STATION_META[station].label);
  return [...(chosen.length > 0 ? [`Estación: ${chosen.join(', ')}`] : []), ...(stopped ? [STOPPED_LABEL[stopped]] : [])];
}

export interface PlantaLineProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly lineBoard: LineBoardDto;
}

export function PlantaLine({ orgSlug, projectSlug, lineBoard }: PlantaLineProps): ReactElement {
  const [state, update] = usePlantaViewState();
  const result = applyPlantaView(lineBoard.features, state);
  // The drawer stays mounted after closing (`open: false`) so `Drawer` can hand focus back to the button.
  const [orders, setOrders] = useState<{ readonly feature: FeatureLineDto | null; readonly open: boolean }>({ feature: null, open: false });
  const toggleOrders = (feature: FeatureLineDto): void =>
    setOrders((prev) => (prev.open && prev.feature?.id === feature.id ? { ...prev, open: false } : { feature, open: true }));

  const filters = activeFilters(state);
  const canClear = filters.length > 0 || state.query !== '';
  const canShowHistory = !state.history && result.historyCount > 0;

  const stationFilter = (
    <ColumnFilter
      label="Estación"
      options={STATIONS.map((station) => ({ value: station, label: STATION_META[station].label, count: result.stationCounts[station] }))}
      selected={state.stations}
      onChange={(next) => {
        const stations = next as readonly Station[];
        update({ ...state, stations, history: state.history || stations.includes('entregado') });
      }}
    />
  );

  const stoppedFilter = (
    <ColumnFilter
      label="Detenida"
      options={[
        { value: 'si', label: 'Detenidas', count: result.stoppedCounts.si },
        { value: 'no', label: 'No detenidas', count: result.stoppedCounts.no },
      ]}
      selected={state.stopped ? [state.stopped] : []}
      // Both values at once would mean "all": picking the other one replaces the choice instead.
      onChange={(next) => update({ ...state, stopped: (next.find((value) => value !== state.stopped) ?? null) as PlantaStopped | null })}
    />
  );

  const emptyState = (
    <div className={styles.empty}>
      <p>{canClear || canShowHistory ? 'Ninguna iniciativa coincide.' : 'Todavía no hay iniciativas en esta vista.'}</p>
      {canShowHistory ? <Button onClick={() => update(toggleHistory(state))}>Ver historial</Button> : null}
      {canClear ? <Button onClick={() => update(clearFilters(state))}>Limpiar búsqueda y filtros</Button> : null}
    </div>
  );

  return (
    <section aria-label="La línea" className={styles.line}>
      <div className={styles.header}>
        <h2 className={styles.title}>La línea</h2>
        <StoppedNotice orgSlug={orgSlug} projectSlug={projectSlug} features={lineBoard.features} />
      </div>

      <PlantaToolbar
        view={state.view}
        onViewChange={(view) => update({ ...state, view })}
        history={state.history}
        historyCount={result.historyCount}
        onToggleHistory={() => update(toggleHistory(state))}
        query={state.query}
        onQueryChange={(query) => update({ ...state, query })}
        count={result.rows.length}
        total={result.total}
        activeFilters={filters}
        onClear={() => update(clearFilters(state))}
      />

      <PlantaRail
        orgSlug={orgSlug}
        projectSlug={projectSlug}
        rows={result.rows}
        sort={state.sort}
        onSortChange={(sort) => update({ ...state, sort })}
        openOrdersId={orders.open ? (orders.feature?.id ?? null) : null}
        onToggleOrders={toggleOrders}
        stationFilter={stationFilter}
        stoppedFilter={stoppedFilter}
        emptyState={emptyState}
      />

      {orders.feature ? (
        <StationOrdersDrawer
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          feature={orders.feature}
          open={orders.open}
          panelId={ordersPanelId(orders.feature.id)}
          onClose={() => setOrders((prev) => ({ ...prev, open: false }))}
        />
      ) : null}
    </section>
  );
}
