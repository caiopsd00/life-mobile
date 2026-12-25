/** Folds case and accents, so “Reunião ” and “reuniao” compare equal in searches and name lookups. */
export const searchKey = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** What a failure says of itself, in whatever language: only for details, never as the message on a screen. */
export const technicalText = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * The messages of the Life and its servers have an accent, one of these words or endings, which the English of Android, SQLite and
 * the libraries does not use. A word that goes on after a point is a name of theirs, as in com.android.
 */
const inPortuguese = /[áéíóúâêôãõàç]|(?<!\S)(?:[OoEe]|ou|de|da|das|dos|do Google|uma?|numa?|para|pel[oa]|[Ss]em|com|est[ea]|neste|nenhuma?|muito|Informe|Escreva|resposta|\p{L}{2,}[ai]d[ao]s?)(?![\p{L}\d_]|[.:/-]\S)/u;
/** The message of an error the Life wrote for the user; nothing for one that came from Android, the database, the network or a library. */
export function ownMessage(error: unknown) {
  if (!(error instanceof Error) || error.name !== 'Error') return;
  // The errors of Android's modules come with a code; these are the ones of the Life's own module.
  const code = String((error as { code?: unknown }).code ?? '');
  if (code.startsWith('ERR_') && !code.startsWith('ERR_GOOGLE_')) return;
  return inPortuguese.test(error.message) ? error.message : undefined;
}

/** What to do about a technical failure, from the few causes the user can solve. */
function wayOut(error: unknown) {
  const text = `${error instanceof Error ? error.name : ''} ${technicalText(error)}`;
  if (/disk is full|no space left|ENOSPC/i.test(text)) return 'O celular está sem espaço: libere um pouco e tente de novo.';
  if (/network|unable to resolve host|failed to connect|fetch failed|timed? ?out|AbortError/i.test(text)) return 'Confira a internet e tente de novo.';
  return 'Tente de novo. Se continuar, feche e abra o Life.';
}

/** What a screen says of a failure: the Life's own message, or `what` could not be done, in the user's words, and what to do about it. */
export const errorMessage = (error: unknown, what: string) => ownMessage(error) ?? `${what} ${wayOut(error)}`;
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
