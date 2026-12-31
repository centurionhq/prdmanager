/** "La línea" (PRD-045): the controls, the seven-station rail and the orders drawer, all driven by the URL. */
import { useRef, useState, type ReactElement } from 'react';
import { STATIONS, type FeatureLineDto, type LineBoardDto, type Station } from '@prdm/contracts';
import { Button } from '../../components/Button/Button';
import { ColumnFilter } from '../../components/ColumnFilter/ColumnFilter';
import { PlantaPagination } from '../../components/PlantaPagination/PlantaPagination';
import { ordersPanelId, PlantaRail } from '../../components/PlantaRail/PlantaRail';
import { PlantaToolbar } from '../../components/PlantaToolbar/PlantaToolbar';
import { StationOrdersDrawer } from '../../components/StationOrdersDrawer/StationOrdersDrawer';
import { applyPlantaView, PLANTA_PAGE_SIZE } from '../../lib/planta-query.js';
import { clearFilters, toggleHistory, type PlantaStopped, type PlantaViewState } from '../../lib/planta-view-state.js';
import { STATION_META } from '../../lib/station-meta.js';
import styles from './PlantaLine.module.css';
import { usePlantaViewState } from './use-planta-view-state.js';
import { plantaLineMessages } from '../../lib/planta-line.messages.js';

function activeFilters({ stations, stopped }: PlantaViewState): readonly string[] {
  const chosen = STATIONS.filter((station) => stations.includes(station)).map((station) => STATION_META[station].label);
  const t = plantaLineMessages().line;
  const stoppedLabel = stopped === 'si' ? t.onlyStopped : t.withoutStopped;
  return [...(chosen.length > 0 ? [t.stationFilter(chosen)] : []), ...(stopped ? [stoppedLabel] : [])];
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

  const statusRef = useRef<HTMLSpanElement>(null);
  const historyRef = useRef<HTMLButtonElement>(null);
  const chooseStations = (stations: readonly Station[]): void =>
    update({ ...state, stations, history: state.history || stations.includes('entregado') });
  const toggleStation = (station: Station): void =>
    chooseStations(STATIONS.filter((candidate) => (candidate === station) !== state.stations.includes(candidate)));
  const exploreStopped = (station: Station): void =>
    update({ ...state, stations: [station], stopped: 'si', history: state.history || station === 'entregado' });
  const exploredStation = state.stopped === 'si' && state.stations.length === 1 ? state.stations[0]! : null;
  // The empty state unmounts with its own button: move the focus to a control that stays.
  const showHistory = (): void => {
    historyRef.current?.focus({ preventScroll: true });
    update(toggleHistory(state));
  };
  const clearFromEmpty = (): void => {
    statusRef.current?.focus({ preventScroll: true });
    update(clearFilters(state));
  };

  const t = plantaLineMessages().line;
  const filters = activeFilters(state);
  const canClear = filters.length > 0 || state.query !== '';
  const canShowHistory = !state.history && result.historyCount > 0;

  const stationFilter = (
    <ColumnFilter
      label={t.station}
      options={STATIONS.map((station) => ({ value: station, label: STATION_META[station].label, count: result.stationCounts[station] }))}
      selected={state.stations}
      onChange={(next) => chooseStations(next as readonly Station[])}
    />
  );

  const stoppedFilter = (
    <ColumnFilter
      label={t.stoppedColumn}
      options={[
        { value: 'si', label: t.stopped, count: result.stoppedCounts.si },
        { value: 'no', label: t.notStopped, count: result.stoppedCounts.no },
      ]}
      selected={state.stopped ? [state.stopped] : []}
      allLabel={t.all}
      onChange={(next) => update({ ...state, stopped: (next[0] ?? null) as PlantaStopped | null })}
    />
  );

  const emptyState = (
    <div className={styles.empty}>
      <p>{canClear || canShowHistory ? t.noMatches : t.empty}</p>
      {canShowHistory ? <Button onClick={showHistory}>{t.showHistory}</Button> : null}
      {canClear ? <Button onClick={clearFromEmpty}>{t.clear}</Button> : null}
    </div>
  );

  return (
    <section aria-label={t.title} className={styles.line}>
      <h2 className={styles.title}>{t.title}</h2>

      <PlantaToolbar
        view={state.view}
        onViewChange={(view) => update({ ...state, view })}
        history={state.history}
        historyCount={result.historyCount}
        onToggleHistory={() => update(toggleHistory(state))}
        query={state.query}
        onQueryChange={(query) => update({ ...state, query })}
        count={result.filteredTotal}
        total={result.total}
        activeFilters={filters}
        onClear={() => update(clearFilters(state))}
        statusRef={statusRef}
        historyRef={historyRef}
      />

      <PlantaRail
        orgSlug={orgSlug}
        projectSlug={projectSlug}
        rows={result.pageRows}
        sort={state.sort}
        onSortChange={(sort) => update({ ...state, sort })}
        selectedStations={state.stations}
        onToggleStation={toggleStation}
        openOrdersId={orders.open ? (orders.feature?.id ?? null) : null}
        onToggleOrders={toggleOrders}
        stationFilter={stationFilter}
        stoppedFilter={stoppedFilter}
        stoppedByStation={result.stoppedByStation}
        exploredStation={exploredStation}
        onExploreStopped={exploreStopped}
        emptyState={emptyState}
        footer={
          <PlantaPagination page={result.page} pageSize={PLANTA_PAGE_SIZE} total={result.filteredTotal} onPageChange={(page) => update({ ...state, page })} />
        }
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
