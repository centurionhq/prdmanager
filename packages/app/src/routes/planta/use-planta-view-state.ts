import { useSearchParams } from 'react-router';
import { parsePlantaViewState, resetPageOnChange, serializePlantaViewState, type PlantaViewState } from '../../lib/planta-view-state.js';

/** The Planta's view state, read from and written to the URL (PRD-045 R6): every change replaces the entry. */
export function usePlantaViewState(): readonly [PlantaViewState, (next: PlantaViewState) => void] {
  const [params, setParams] = useSearchParams();
  const state = parsePlantaViewState(params);
  const update = (next: PlantaViewState): void => {
    // `flushSync`: the search box is controlled by the URL, so a deferred update would move the caret.
    setParams(serializePlantaViewState(resetPageOnChange(state, next), params), { replace: true, flushSync: true });
  };
  return [state, update];
}
