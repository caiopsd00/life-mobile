import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import {
  maxCalendarFileSize, parseCalendarFile, supportedCalendarFile, type CalendarImportResult, type ImportedCalendar,
} from '../../core/model/calendarImport';
import { Button, ErrorLabel, Section, Txt, s } from '../ui';
import { errorMessage } from '../../core/shared/text';

const totalEntries = (cal: ImportedCalendar) => cal.groups.reduce((total, entries) => total + entries.length, 0);

export function ImportCalendars({ save, viewCalendars }: {
  save: (calendars: ImportedCalendar[]) => Promise<CalendarImportResult>;
  viewCalendars: () => void;
}) {
  const [preview, setPreview] = useState<ImportedCalendar[]>();
  const [result, setResult] = useState<CalendarImportResult>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const run = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(undefined);
    try { await action(); }
    catch (error) { setError(errorMessage(error, 'Não foi possível importar suas agendas.')); }
    finally { pending.current = false; setBusy(false); }
  };
  const choose = () => void run(async () => {
    // Android's picker grants access to the original document. Expo Go's
    // scoped file system cannot read DocumentPicker's shared cache copy.
    const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: false });
    if (picked.canceled) return;
    setPreview(undefined); setResult(undefined);
    const calendars: ImportedCalendar[] = [];
    for (const asset of picked.assets) {
      if (!supportedCalendarFile(asset.name)) throw new Error('Selecione arquivos .ics ou ZIPs de exportação do Google Agenda.');
      const file = new File(asset.uri);
      if ((asset.size ?? file.size) > maxCalendarFileSize) throw new Error('Arquivo muito grande. Selecione os arquivos .ics separadamente.');
      const bytes = await file.bytes().catch(error => {
        throw new Error(`Não foi possível ler ${asset.name}. Salve uma cópia em Downloads e selecione o arquivo novamente.`, { cause: error });
      });
      calendars.push(...parseCalendarFile(asset.name, bytes, calendars.length));
    }
    setPreview(calendars);
  });
  const confirm = () => void run(async () => {
    if (!preview?.length) return;
    setResult(await save(preview));
    setPreview(undefined);
  });
  const ignored = preview?.reduce((total, cal) => total + cal.ignored, 0) ?? 0;

  return <ScrollView contentContainerStyle={s.body}>
    <Txt muted>Escolha arquivos .ics ou ZIPs exportados pelo Google Agenda. Os compromissos ficam no aparelho e começam como só visíveis.</Txt>
    {preview && <Section title="Revisar agendas">
      {preview.map((cal, index) => <Txt key={`${cal.calendar.id}:${index}`}>{cal.calendar.name} · {totalEntries(cal)} registros de eventos</Txt>)}
      {ignored > 0 && <Txt muted size={13}>{ignored} registros cancelados, repetidos ou incompatíveis serão ignorados.</Txt>}
      <Button title="Confirmar importação" icon="download-outline" busy={busy} onPress={confirm} />
    </Section>}
    {result && <Section title="Importação concluída">
      <Txt>{result.calendars} agendas criadas e {result.entries} registros adicionados.</Txt>
      {result.duplicates > 0 && <Txt muted>{result.duplicates} registros de agendas já importadas foram ignorados.</Txt>}
      <Button title="Ver agendas" onPress={viewCalendars} />
    </Section>}
    <ErrorLabel message={error} />
    <Button title={preview ? 'Escolher outros arquivos' : 'Selecionar arquivos'} variant={preview || result ? 'secondary' : 'primary'} icon="folder-open-outline" busy={busy} onPress={choose} />
  </ScrollView>;
}
