import { useRef, useState } from 'react';
import { quickAlarmTime } from '../../core/alarms/quickAlarm';
import { TimePickerDialog } from '../ui';

/** A new alarm starts with the time alone; the rest comes from the defaults and is edited next. */
export function QuickAlarmDialog({ save, close }: { save: (time: string) => Promise<void>; close: () => void }) {
  const [time] = useState(() => quickAlarmTime());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const saving = useRef(false);
  const confirm = async (chosen: string) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true); setError(undefined);
    try { await save(chosen); }
    catch { setError('Não foi possível salvar o despertador. Tente novamente.'); }
    finally { saving.current = false; setBusy(false); }
  };
  return <TimePickerDialog title="Horário do despertador" value={time} busy={busy} error={error}
    close={() => { if (!saving.current) close(); }} confirm={chosen => void confirm(chosen)} />;
}
