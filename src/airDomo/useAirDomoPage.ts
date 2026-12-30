import { useCallback, useRef, useState } from 'react';
import type { AgendaSource } from '../../core/airDomo/panelApi';
import type { PanelPlace } from '../../core/alarms/panelAlarms';
import { calledSpots, type PanelArea, type PanelSpot } from './areas';

/** What the Air Domo page shows, kept while the user is on another page. */
export function useAirDomoPage() {
  const [spot, setSpot] = useState<PanelSpot>({ area: 'flow' });
  const [reload, setReload] = useState(0);
  const [called, setCalled] = useState(0);
  const [editing, edit] = useState(false);
  const [agenda, openAgenda] = useState<AgendaSource | null>(null);
  const back = useRef<(() => void) | null>(null);
  const showPanel = useCallback((next: PanelSpot) => { edit(false); openAgenda(null); setSpot(next); }, []);
  const reloadPanel = useCallback(() => setReload(value => value + 1), []);
  return {
    /** The panel itself is on screen, not its address nor a result being taken to the agenda. */
    onPanel: !editing && !agenda,
    reloadPanel,
    /** Each part opens at its start, also when the panel was already open. */
    openArea: useCallback((area: PanelArea) => { showPanel({ area }); reloadPanel(); }, [showPanel, reloadPanel]),
    /** Opens on what an alarm of the panel is about, also when it was already open on something else. */
    openCalled: useCallback((place: PanelPlace) => { showPanel(calledSpots[place]); setCalled(value => value + 1); }, [showPanel]),
    /** The phone's back button on this page. False when there is nothing to go back to in it. */
    goBack: useCallback(() => {
      if (back.current) back.current();
      else if (agenda) openAgenda(null);
      else return false;
      return true;
    }, [agenda]),
    panel: { spot, showArea: useCallback((area: PanelArea) => setSpot(current => current.area === area ? current : { area }), []),
      reload, called, editing, edit, agenda, openAgenda, back },
  };
}
