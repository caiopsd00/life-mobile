/** Folds case and accents, so “Reunião ” and “reuniao” compare equal in searches and name lookups. */
export const searchKey = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** The message of a thrown error, or a fallback written for the user when it carries none. */
export const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
