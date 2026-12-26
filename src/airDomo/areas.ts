/** The parts of the panel, each an item of the menu. The panel shows only the tabs of the part it was opened on. */
export const panelAreas = {
  flow: { name: 'Airbnb Flow', icon: 'home-outline', home: 'desk' },
  finance: { name: 'Airbnb Finance', icon: 'stats-chart-outline', home: 'money' },
  personal: { name: 'Personal Finance', icon: 'wallet-outline', home: 'personal' },
  linkedin: { name: 'LinkedIn Flow', icon: 'logo-linkedin', home: 'jobs' },
} as const;
export type PanelArea = keyof typeof panelAreas;

export const isPanelArea = (value: unknown): value is PanelArea => typeof value === 'string' && Object.hasOwn(panelAreas, value);
export const panelPage = (address: string, area: PanelArea) => `${address}?menu=app#${panelAreas[area].home}`;
/** Takes a panel already open to what waits for the host, without loading it again: what he was writing there stays. */
export const showWaiting = `location.hash = '#${panelAreas.flow.home}'; true;`;
