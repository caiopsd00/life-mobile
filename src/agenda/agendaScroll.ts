import { agendaMaxDays, type AgendaStep, agendaSteps } from '../../core/settings/displaySettings';
import { pinchRatio } from '../shared/pinch';

export const agendaHourHeight: Record<AgendaStep, number> = { 30: 96, 60: 66, 120: 48, 180: 38, 240: 32, 360: 24 };
/** The narrowest day column: the seven days of a week fit on a phone, as in Google Agenda. */
const agendaMinColumn = 40;

/** The day columns that fit: never part of a day, and never narrower than `agendaMinColumn`. */
export const agendaVisibleDays = (days: number, viewport: number) =>
  Math.max(1, Math.min(days, agendaMaxDays, Math.floor(viewport / agendaMinColumn)));

/** Where a sideways scroll settles: the nearest whole day, so every day on screen is complete. */
export const agendaSnapOffset = (x: number, columnWidth: number) => Math.round(x / columnWidth) * columnWidth;

/** Days on screen while pinching sideways: the columns follow the fingers, and the count rounds to whole days. */
export function agendaPinchDays(startDays: number, startSpan: number, span: number, maxDays: number) {
  return Math.max(1, Math.min(maxDays, Math.round(startDays / pinchRatio(startSpan, span))));
}

/** The grid interval while pinching up and down: the hour height follows the fingers to the nearest interval. */
export function agendaPinchStep(startStep: AgendaStep, startSpan: number, span: number): AgendaStep {
  const target = agendaHourHeight[startStep] * pinchRatio(startSpan, span);
  const distance = (step: AgendaStep) => Math.abs(Math.log(agendaHourHeight[step] / target));
  return agendaSteps.reduce((best, step) => distance(step) < distance(best) ? step : best);
}

/** The scroll after the day count changes: the day under the fingers stays under them, and the days stay whole. */
export function agendaPinchOffset(x: number, columnWidth: number, nextColumn: number, nextDays: number, focus: number) {
  // A screen can stop a fraction of a pixel before the day it shows.
  const day = Math.floor((x + focus + 1) / columnWidth);
  const column = Math.max(0, Math.min(nextDays - 1, Math.floor(focus / nextColumn)));
  return (day - column) * nextColumn;
}

/** The scroll after the interval changes: the hour under the fingers stays under them. */
export const agendaPinchTop = (y: number, hourHeight: number, nextHourHeight: number, focus: number) =>
  Math.max(0, (y + focus) * nextHourHeight / hourHeight - focus);

export const agendaBufferDays = 10;
export const agendaCenterDay = 1024;
export const agendaCanvasDays = agendaCenterDay * 2 + 1;

/** The middle column, or the left one of the two middle columns: a centered date sits there, with whole days around it. */
const middleColumn = (viewport: number, columnWidth: number) => Math.floor((Math.max(1, Math.round(viewport / columnWidth)) - 1) / 2);

export function agendaStartOffset(viewport: number, columnWidth: number, centered: boolean) {
  return (agendaCenterDay - (centered ? middleColumn(viewport, columnWidth) : 0)) * columnWidth;
}

export function agendaFocusedDay(x: number, viewport: number, columnWidth: number, centered: boolean) {
  const { first } = agendaDayRange(x, viewport, columnWidth);
  return Math.min(agendaCanvasDays - 1, first + (centered ? middleColumn(viewport, columnWidth) : 0));
}

export function agendaDayRange(x: number, viewport: number, columnWidth: number) {
  const first = Math.max(0, Math.min(agendaCanvasDays - 1, Math.floor((x + 0.5) / columnWidth)));
  const end = Math.min(agendaCanvasDays, Math.max(first + 1, Math.ceil((x + viewport - 0.5) / columnWidth)));
  return { first, end };
}

export function agendaRecentering(x: number, viewport: number, columnWidth: number) {
  const { first, end } = agendaDayRange(x, viewport, columnWidth);
  if (first >= agendaBufferDays && end <= agendaCanvasDays - agendaBufferDays) return;
  const shift = first - agendaCenterDay;
  return { shift, offset: x - shift * columnWidth };
}
