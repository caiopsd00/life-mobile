import { DateTime } from 'luxon';
import { dayKey, type Entry } from '../../core/model';

/** The cities whose name in Portuguese, or its article, is not the one written in the zone. */
const cities: Record<string, string> = {
  New_York: 'de Nova York', Mexico_City: 'da Cidade do México', Havana: 'de Havana', Panama: 'do Panamá', Guatemala: 'da Guatemala', Puerto_Rico: 'de Porto Rico',
  Costa_Rica: 'da Costa Rica', El_Salvador: 'de El Salvador', Bogota: 'de Bogotá', Asuncion: 'de Assunção', Montevideo: 'de Montevidéu', Guayaquil: 'de Guaiaquil',
  Sao_Paulo: 'de São Paulo', Bahia: 'da Bahia', Belem: 'de Belém', Cuiaba: 'de Cuiabá', Araguaina: 'de Araguaína', Maceio: 'de Maceió', Santarem: 'de Santarém',
  Noronha: 'de Fernando de Noronha', London: 'de Londres', Lisbon: 'de Lisboa', Azores: 'dos Açores', Madeira: 'da Madeira', Canary: 'das Ilhas Canárias',
  Cape_Verde: 'de Cabo Verde', Paris: 'de Paris', Berlin: 'de Berlim', Rome: 'de Roma', Brussels: 'de Bruxelas', Amsterdam: 'de Amsterdã', Zurich: 'de Zurique',
  Vienna: 'de Viena', Prague: 'de Praga', Warsaw: 'de Varsóvia', Budapest: 'de Budapeste', Athens: 'de Atenas', Copenhagen: 'de Copenhague', Stockholm: 'de Estocolmo',
  Helsinki: 'de Helsinque', Bucharest: 'de Bucareste', Belgrade: 'de Belgrado', Luxembourg: 'de Luxemburgo', Monaco: 'de Mônaco', Moscow: 'de Moscou',
  Kiev: 'de Kiev', Kyiv: 'de Kiev', Istanbul: 'de Istambul', Cairo: 'do Cairo', Johannesburg: 'de Joanesburgo', Nairobi: 'de Nairóbi', Algiers: 'de Argel',
  Jerusalem: 'de Jerusalém', Riyadh: 'de Riade', Qatar: 'do Catar', Tehran: 'de Teerã', Karachi: 'de Carachi', Kolkata: 'da Índia', Calcutta: 'da Índia',
  Singapore: 'de Singapura', Shanghai: 'de Xangai', Tokyo: 'de Tóquio', Seoul: 'de Seul', Jakarta: 'de Jacarta', Taipei: 'de Taipé',
};
const regions = new Set(['Africa', 'America', 'Antarctica', 'Arctic', 'Asia', 'Atlantic', 'Australia', 'Europe', 'Indian', 'Pacific']);

function zoneName(zone: string) {
  if (/^(Etc\/)?(UTC|GMT|Z|Zulu|Universal|UCT)$/i.test(zone)) return 'Horário universal';
  const city = zone.split('/').at(-1)!;
  return `Horário ${cities[city] ?? (regions.has(zone.split('/')[0]) ? `de ${city.replaceAll('_', ' ')}` : 'de outro lugar')}`;
}

/** Whose time a commitment made in another zone is in, and when it happens here. Nothing when the clocks agree on that day. */
export function otherZoneText({ startDay, endDay, startTime, endTime, zone, allDay }: Pick<Entry, 'startDay' | 'endDay' | 'startTime' | 'endTime' | 'zone' | 'allDay'>,
  here = DateTime.local().zoneName) {
  if (allDay || zone === here) return;
  const [start, end] = [`${startDay}T${startTime}`, `${endDay}T${endTime}`].map(moment => DateTime.fromISO(moment, { zone }));
  const [first, last] = [start, end].map(moment => moment.setZone(here));
  if (!first.isValid || !last.isValid || first.offset === start.offset && last.offset === end.offset) return;
  const moved = dayKey(first) !== startDay;
  const sameDay = dayKey(first) === dayKey(last);
  return `${zoneName(zone)} · aqui, ${first.toFormat(moved ? 'dd/MM, HH:mm' : 'HH:mm')}${sameDay ? `–${last.toFormat('HH:mm')}` : ` – ${last.toFormat('dd/MM, HH:mm')}`}`;
}
