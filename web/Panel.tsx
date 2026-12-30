import { useCallback, useEffect, useRef, useState } from 'react';
import { agendaAsked, type AgendaSource } from '../core/airDomo/panelApi';
import { isPanelArea, type PanelArea, panelPage, type PanelSpot } from '../src/airDomo/areas';

/** The panel is on the same computer as this page, without a door of its own in the address. */
const origin = `https://${location.hostname}`;

/**
 * The Air Domo panel, beside the menu, as the phone opens it. Once open it stays loaded behind the other screens, with what was
 * being written in it. `called`: what an alarm of it opened, a new object each time. `show`: a button of the panel's own went to another part.
 * `openAgenda`: takes one of its results to the agenda, while that can be done from here; without it, the panel offers no such button.
 * `covered`: that screen is in its place, and once it leaves the panel looks again at what waits.
 */
export function Panel({ area, called, show, openAgenda, covered }: {
  area?: PanelArea; called?: PanelSpot; show: (area: PanelArea) => void; openAgenda?: (source: AgendaSource) => void; covered: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const spot = area && (called?.area === area ? called : { area });
  const [first, setFirst] = useState(spot);
  if (spot && !first) setFirst(spot);
  /** The part the panel has on screen, and the last call it went to. */
  const at = useRef(first?.area);
  at.current ??= first?.area;
  const answered = useRef(first);
  answered.current ??= first;
  useEffect(() => {
    if (!area) return;
    const asked = called?.area === area && called !== answered.current ? called : undefined;
    if (!asked && area === at.current) return;
    if (asked) answered.current = asked;
    at.current = area;
    // Only the end of the address changes: the panel goes there without loading again.
    frame.current?.contentWindow?.location.replace(panelPage(`${origin}/`, asked ?? { area }));
  }, [area, called]);
  const takes = !!openAgenda;
  const tell = useCallback((message: object) => frame.current?.contentWindow?.postMessage(message, origin), []);
  useEffect(() => {
    const told = ({ source, origin: from, data }: MessageEvent<{ type?: string; area?: unknown; stage?: unknown; run?: unknown } | null>) => {
      if (from !== origin || source !== frame.current?.contentWindow) return;
      const asked = agendaAsked(data);
      if (asked) { openAgenda?.(asked); return; }
      if (data?.type !== 'area' || !isPanelArea(data.area)) return;
      // It says so each time it is loaded: a new page does not know yet what can be done here.
      tell({ type: 'agenda', takes });
      if (data.area === at.current) return;
      at.current = data.area;
      show(data.area);
    };
    addEventListener('message', told);
    return () => removeEventListener('message', told);
  }, [show, openAgenda, takes, tell]);
  useEffect(() => { tell({ type: 'agenda', takes }); }, [takes, tell]);
  const was = useRef(covered);
  useEffect(() => {
    if (was.current && !covered) tell({ type: 'refresh' });
    was.current = covered;
  }, [covered, tell]);
  return first && <iframe ref={frame} title="Painel do Air Domo" src={panelPage(`${origin}/`, first)} allow="clipboard-write"
    style={{ flex: 1, minWidth: 0, border: 0, display: area && !covered ? 'block' : 'none' }} />;
}
