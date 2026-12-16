import { z } from 'zod';
import { isDay } from '../model';

/** Pieces shared by the tools the Assistant offers. The provider sends null for what it does not know. */
export const optional = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
export const day = z.string().refine(isDay, 'Informe uma data válida em AAAA-MM-DD.');
/** By ISO weekday, from 1 (Monday); short, to spend few tokens. */
export const weekdayNames = ['', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];
