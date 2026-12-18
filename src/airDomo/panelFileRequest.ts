/** The largest file the panel hands over or takes back: its agent files are a few kilobytes. */
export const maxFileLength = 1_000_000;
const fileName = /^[\w.-]{1,100}\.json$/;

export type PanelFileRequest = { id: number } & ({ type: 'saveFile'; name: string; text: string } | { type: 'openFile' });
export type PanelFileResult = { ok: boolean; text?: string; message?: string };

/** A file request from the panel's page, as the Life accepts it: only a JSON file of a sane name and size. */
export function panelFileRequest(message: unknown): PanelFileRequest | undefined {
  if (!message || typeof message !== 'object') return;
  const { id, type, name, text } = message as Record<string, unknown>;
  if (!Number.isInteger(id)) return;
  if (type === 'openFile') return { id: id as number, type };
  if (type !== 'saveFile' || typeof text !== 'string' || text.length > maxFileLength) return;
  return { id: id as number, type, name: typeof name === 'string' && fileName.test(name) ? name : 'air-domo.json', text };
}

