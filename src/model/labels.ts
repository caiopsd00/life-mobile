import type { Frequency, Kind } from './types';

export const eventStatuses = { pending: 'Pendente', inProgress: 'Em andamento', done: 'Finalizado' } as const;

export const colors = ['#cae211', '#60a5fa', '#f28e82', '#c4a1ff', '#4ade80', '#fbbf24', '#67e8f9', '#f49dc2'];
/** The names of `colors`, in the same order. */
export const colorNames = ['Lima', 'Azul', 'Coral', 'Lilás', 'Verde', 'Âmbar', 'Ciano', 'Rosa'];
export const labels: Record<Kind, string> = { event: 'Evento', task: 'Tarefa', away: 'Fora do escritório', birthday: 'Aniversário', alarm: 'Despertador' };
export const frequencies: Record<Frequency, string> = { none: 'Não se repete', daily: 'Diariamente', weekly: 'Semanalmente', monthly: 'Mensalmente', yearly: 'Anualmente' };
export const weekdayLabels = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
