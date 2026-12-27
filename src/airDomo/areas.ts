import { airDomoPrices, airDomoSource, type PanelPlace } from '../../core/alarms/panelAlarms';

/** The parts of the panel, each an item of the menu. The panel shows only the tabs of the part it was opened on. */
export const panelAreas = {
  flow: { name: 'Airbnb Flow', icon: 'home-outline', home: 'desk' },
  finance: { name: 'Airbnb Finance', icon: 'stats-chart-outline', home: 'money' },
  personal: { name: 'Personal Finance', icon: 'wallet-outline', home: 'personal' },
  linkedin: { name: 'LinkedIn Flow', icon: 'logo-linkedin', home: 'jobs' },
} as const;
export type PanelArea = keyof typeof panelAreas;

export const isPanelArea = (value: unknown): value is PanelArea => typeof value === 'string' && Object.hasOwn(panelAreas, value);
/** A part of the panel, on its first tab or on the one an alarm is about. */
export type PanelSpot = { area: PanelArea; tab?: 'prices' };
const tabOf = ({ area, tab }: PanelSpot) => `#${tab ?? panelAreas[area].home}`;
export const panelPage = (address: string, spot: PanelSpot) => `${address}?menu=app${tabOf(spot)}`;
/** Takes a panel already open to what waits for the host, without loading it again: what he was writing there stays. */
export const showSpot = (spot: PanelSpot) => `location.hash = '${tabOf(spot)}'; true;`;
/** Where the panel opens for an alarm of it. */
export const calledSpots: Record<PanelPlace, PanelSpot> = { [airDomoSource]: { area: 'flow' }, [airDomoPrices]: { area: 'finance', tab: 'prices' } };
export const isPanelPlace = (source: string): source is PanelPlace => Object.hasOwn(calledSpots, source);
