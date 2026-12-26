import { DateTime } from 'luxon';

export const moment = (at: number) => {
  const when = DateTime.fromMillis(at);
  return when.toFormat(when.year === DateTime.local().year ? "dd/MM 'às' HH:mm" : "dd/MM/yyyy 'às' HH:mm");
};
export const percent = (done: number) => `${Math.floor(done * 100)}%`;

/** What putting another Life in the place of this one does with what still has to go to Google. */
export const unsentText = (unsent: number) => unsent === 1 ? 'Uma mudança de agora ainda não foi ao Google. Tento enviar antes; se não der, ela não vai mais.'
  : `${unsent} mudanças de agora ainda não foram ao Google. Tento enviar antes; se não der, elas não vão mais.`;
