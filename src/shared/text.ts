/** Folds case and accents, so “Reunião ” and “reuniao” compare equal in searches and name lookups. */
export const searchKey = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** The message of a thrown error, or a fallback written for the user when it carries none. */
export const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
export const saveError = (error: unknown) => errorMessage(error, 'Não foi possível salvar.');

/** Where a parenthesis closes that the link itself did not open: it belongs to the sentence around it. */
function outerParenthesis(link: string) {
  let open = 0;
  for (let at = 0; at < link.length; at++) {
    if (link[at] === '(') open++;
    else if (link[at] === ')' && --open < 0) return at;
  }
}

/** The links written in a text, each once, without the punctuation of the sentence around them. */
export const textLinks = (text: string) => [...new Set((text.match(/\bhttps?:\/\/[^\s<>"]+/gi) ?? [])
  .map(link => link.slice(0, outerParenthesis(link)).replace(/[.,;:!?'’”*\]]+$/, '')))];
