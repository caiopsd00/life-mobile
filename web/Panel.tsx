import { useEffect, useRef, useState } from 'react';
import { isPanelArea, type PanelArea, panelPage } from '../src/airDomo/areas';

/** The panel is on the same computer as this page, without a door of its own in the address. */
const origin = `https://${location.hostname}`;

/**
 * The Air Domo panel, beside the menu, as the phone opens it. Once open it stays loaded behind the other screens, with what was
 * being written in it. `show`: a button of the panel's own went to another part.
 */
export function Panel({ area, show }: { area?: PanelArea; show: (area: PanelArea) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [first, setFirst] = useState(area);
  if (area && !first) setFirst(area);
  /** The part the panel has on screen. */
  const at = useRef(first);
  at.current ??= first;
  useEffect(() => {
    if (!area || area === at.current) return;
    at.current = area;
    // Only the end of the address changes: the panel goes there without loading again.
    frame.current?.contentWindow?.location.replace(panelPage(`${origin}/`, { area }));
  }, [area]);
  useEffect(() => {
    const told = ({ source, origin: from, data }: MessageEvent<{ type?: string; area?: unknown } | null>) => {
      if (from !== origin || source !== frame.current?.contentWindow || data?.type !== 'area' || !isPanelArea(data.area) || data.area === at.current) return;
      at.current = data.area;
      show(data.area);
    };
    addEventListener('message', told);
    return () => removeEventListener('message', told);
  }, [show]);
  return first && <iframe ref={frame} title="Painel do Air Domo" src={panelPage(`${origin}/`, { area: first })} allow="clipboard-write"
    style={{ flex: 1, minWidth: 0, border: 0, display: area ? 'block' : 'none' }} />;
}
