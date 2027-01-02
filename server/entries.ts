/**
 * Every way into the server from the phone and from the page, and the step from which it answers: `app.ts` looks here before it does
 * anything, and what is not here does not exist. `*` is one piece of the address; `**`, all of the rest of it.
 */
export const entries: Record<string, number> = {
  // The safety copy, how the steps are, and the Life as it is, only to look at.
  'GET fases': 1, 'GET copias': 1, 'POST copia': 1, 'GET copia/*': 1, 'PUT copia/*': 1, 'POST copia/*/fim': 1, 'GET vida': 1, 'POST vida': 1,
  'POST fases/2': 2,
  'POST fases/3': 3,
  'POST fases/4': 4, 'GET painel/api/prices/alarm': 4, 'GET painel/api/routine/alarms': 4, 'POST espelho': 4, 'POST espelho/conferir': 4, 'POST espelho/conferido': 4,
  'POST fases/5': 5, 'GET troca/marca': 5, 'POST troca': 5, 'POST troca/conferir': 5, 'POST troca/conferido': 5, 'POST troca/copia': 5, 'POST troca/devolver': 5, 'POST vida/*': 5,
  'GET anexos': 5, 'GET anexos/*': 5, 'PUT anexos/*': 5, 'DELETE anexos/*': 5, 'GET openrouter/**': 5, 'POST openrouter/**': 5, 'GET painel/api/runs/*': 5, 'POST painel/**': 5,
};

const known = Object.entries(entries).map(([entry, step]) => ({ step, asked: new RegExp(`^${entry.replace(/\*+/g, stars => stars === '*' ? '[^/]+' : '.+')}$`) }));
/** The step from which this is answered; none, for what does not exist. `path`: what comes after `/api/`. */
export const stepOf = (method: string, path: string) => known.find(({ asked }) => asked.test(`${method} ${path}`))?.step;
