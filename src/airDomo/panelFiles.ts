import * as DocumentPicker from 'expo-document-picker';
import { Directory, File } from 'expo-file-system';
import { maxFileLength, type PanelFileRequest, type PanelFileResult } from './panelFileRequest';

/** Saves the panel's file in a folder the user picks, through Android's own picker: no permission is needed. */
async function saveFile(name: string, text: string): Promise<PanelFileResult> {
  let folder: Directory;
  try { folder = await Directory.pickDirectoryAsync(); } catch { return { ok: false }; }
  folder.createFile(name, 'application/json').write(text);
  return { ok: true, message: `Arquivo salvo: ${name}` };
}

/** Opens a file the user picks and gives its text and name to the panel, which checks the format itself. */
async function openFile(any: boolean): Promise<PanelFileResult> {
  const picked = await DocumentPicker.getDocumentAsync({ type: any ? '*/*' : ['application/json', 'text/plain', 'application/octet-stream'], copyToCacheDirectory: false });
  if (picked.canceled) return { ok: false };
  const [asset] = picked.assets;
  if (asset.size !== undefined && asset.size > maxFileLength) return { ok: false, message: 'Esse arquivo é grande demais para um arquivo do painel.' };
  return { ok: true, name: asset.name, text: await new File(asset.uri).text() };
}

export async function handlePanelFile(request: PanelFileRequest): Promise<PanelFileResult> {
  try {
    return request.type === 'saveFile' ? await saveFile(request.name, request.text) : await openFile(request.any);
  } catch {
    return { ok: false, message: request.type === 'saveFile' ? 'Não consegui salvar o arquivo nessa pasta.' : 'Não consegui ler esse arquivo.' };
  }
}

/** The script that hands the result back to the page's waiting request. */
export const panelFileReply = (id: number, result: PanelFileResult) => `window.airDomoFile && window.airDomoFile(${id}, ${JSON.stringify(result)}); true;`;
