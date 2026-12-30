import { DateTime, Settings } from 'luxon';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type AlarmCardState, alarmCards } from '../core/alarms/alarmList';
import { farAlarms } from '../core/alarms/farAlarms';
import { type PanelAlarm, withPanelAlarms } from '../core/alarms/panelAlarms';
import type { Quiet } from '../core/alarms/phoneAlarms';
import {
  choiceOf, chosenQuiet, endLabel, markedLabel, nextSound, nothingMarked, offersNoAgenda, type QuietChoice, quietEnd, type QuietNow, quietOnLabel, quietStrip, quietTitle, readQuiet, readQuietChoice, saveQuietChoice,
  silencedLabel, silences, wasDueLabel,
} from '../core/alarms/quiet';
import { type Entry, freshEntry, newEventAlarm, noAgenda } from '../core/model';
import type { MirrorPhone } from '../core/protocol/mirrorFormat';
import { runWith } from './support/device';

const zone = 'America/Sao_Paulo';
const now = DateTime.fromISO('2027-01-07T14:20:40', { zone }); // quinta-feira
const at = (time: string, day = '2027-01-07') => +DateTime.fromISO(`${day}T${time}`, { zone });
let previousZone: typeof Settings.defaultZone;
beforeAll(() => { previousZone = Settings.defaultZone; Settings.defaultZone = zone; vi.useFakeTimers({ now: +now, toFake: ['Date'] }); });
afterAll(() => { Settings.defaultZone = previousZone; vi.useRealTimers(); });

const choices = new Map<string, string>();
beforeEach(() => { choices.clear(); runWith({ choices: { read: async (key: string) => choices.get(key) ?? null, save: async (key: string, value: string) => { choices.set(key, value); } } }); });

const all: Quiet = { standalone: true, agendas: true, except: [], domo: ['aprovar', 'pagamento', 'lista'], until: at('18:30') };
const on = (change: Partial<QuietNow> = {}): QuietNow => ({ ...all, kept: [], ...change });
const clock = (title: string, startTime: string, more: Partial<Entry> = {}): Entry => ({ ...freshEntry(title, null, '2027-01-07', 'alarm'), zone, title, startDay: '2027-01-07', endDay: '2027-01-07', startTime, endTime: startTime, alarmTime: startTime, ...more });
const event = (title: string, startTime: string, calendarId: string | null, day = '2027-01-07'): Entry => ({ ...freshEntry(title, calendarId, day), zone, title, startDay: day, endDay: day, startTime, endTime: startTime,
  mode: 'alarm', alarms: [{ ...newEventAlarm('a'), alarmOffset: 0 }] });
const daily = { frequency: 'daily' as const };
const panel = (kind: string, time: string): PanelAlarm => ({ source: `domo:${kind}`, title: kind, at: at(time), original: at(time), waiting: true });
const cards = (entries: Entry[], alarms: PanelAlarm[] = []) => withPanelAlarms(alarmCards(entries, now), alarms, now);
const quietOf = (list: AlarmCardState[], quiet: Quiet, time = at('15:00')) => list.filter(card => silences(quiet, card, time)).map(card => card.title);

it('só o que está marcado fica em silêncio, e o que vence no minuto do fim toca', () => {
  const list = cards([clock('avulso', '15:00'), event('trabalho', '15:00', 'work'), event('solto', '15:00', null)], [panel('aprovar', '15:00'), panel('lista', '15:00')]);
  const titles = (quiet: Partial<Quiet>) => quietOf(list, { ...all, ...quiet }).sort();
  expect(titles({})).toEqual(['aprovar', 'avulso', 'lista', 'solto', 'trabalho']);
  expect(titles({ standalone: false, domo: ['lista'] })).toEqual(['lista', 'solto', 'trabalho']);
  expect(titles({ except: ['work'], domo: [] })).toEqual(['avulso', 'solto']);
  expect(titles({ except: [noAgenda], domo: [] })).toEqual(['avulso', 'trabalho']);
  expect(titles({ agendas: false, domo: [] })).toEqual(['avulso']);
  expect([at('18:29'), at('18:30')].map(time => quietOf(list, all, time).length)).toEqual([5, 0]);
  expect(quietOf(list, { ...all, until: 0 }, at('07:00', '2027-03-01'))).toHaveLength(5);
});

it('o fim cai no minuto cheio, e os textos dizem até quando', () => {
  expect(quietEnd(+now, 250)).toBe(at('18:30'));
  expect(quietEnd(+now, 1)).toBe(at('14:21'));
  const tomorrow = at('07:00', '2027-01-08');
  expect([quietTitle(at('18:30'), now), quietTitle(tomorrow, now), quietTitle(0, now)]).toEqual(['Não perturbe até 18:30', 'Não perturbe até amanhã às 07:00', 'Não perturbe ligado']);
  expect([endLabel(at('18:30'), now), endLabel(tomorrow, now), endLabel(0, now)]).toEqual(['até 18:30', 'até amanhã às 07:00', 'até eu desligar']);
  expect([quietOnLabel(at('18:30'), now), quietOnLabel(0, now)]).toEqual(['Não perturbe ligado até 18:30', 'Não perturbe ligado']);
  const ring = { source: 'a', title: 'a', at: at('14:00'), original: at('14:00') };
  expect([quietStrip(on(), now), quietStrip(on({ kept: [ring] }), now), quietStrip(on({ until: 0, kept: [ring, ring, ring] }), now)])
    .toEqual(['Não perturbe até 18:30', 'Não perturbe até 18:30 · 1 guardado', 'Não perturbe ligado · 3 guardados']);
  expect([at('14:00'), at('23:10', '2027-01-06'), at('07:00', '2027-01-04'), at('07:00', '2026-12-18')].map(time => wasDueLabel(time, now)))
    .toEqual(['às 14:00', 'ontem às 23:10', 'segunda-feira às 07:00', 'sex., 18/12 às 07:00']);
});

it('antes de ligar, diz o que vai calar: conta cada despertador uma vez, só os marcados, com o primeiro pelo nome', () => {
  const list = cards([clock('Academia', '07:00', daily), clock('Remédio', '22:00', daily), event('Reunião', '16:00', 'work'), clock('Desligado', '15:00', { enabled: false })]);
  const say = (quiet: Partial<Quiet>) => silencedLabel(list, { ...all, ...quiet }, now);
  expect(say({})).toBe('Até lá: Reunião, às 16:00');
  expect(say({ until: at('08:00', '2027-01-10') })).toBe('Até lá: Reunião, às 16:00, e mais 2');
  expect(say({ until: at('08:00', '2027-01-08'), agendas: false })).toBe('Até lá: Remédio, às 22:00, e mais 1');
  expect(say({ standalone: false, agendas: false })).toBe('Até lá: só o que chegar da esteira');
  expect(say({ standalone: false, agendas: false, domo: ['lista'] })).toBe('Até lá: nada para silenciar');
  expect(say({ until: 0, agendas: false })).toBe('O primeiro: Remédio, às 22:00');
  expect(say({ until: 0, standalone: false, agendas: false })).toBeUndefined();
  expect(silencedLabel(cards([clock('Academia', '07:00', daily)]), { ...all, until: at('08:00', '2027-01-08') }, now)).toBe('Até lá: Academia, amanhã às 07:00');
});

it('o próximo a soar pula o que está em silêncio e conta o fim, que toca o que ficou guardado', () => {
  const list = cards([clock('Academia', '07:00', daily), clock('Remédio', '16:00', daily), event('Reunião', '17:00', 'work')]);
  const ring = { source: 'x', title: 'x', at: at('14:00'), original: at('14:00') };
  expect(nextSound(list, null)).toBe(at('16:00'));
  expect(nextSound(list, on())).toBe(at('18:30'));
  expect(nextSound(list, on({ except: ['work'] }))).toBe(at('17:00'));
  expect(nextSound(list, on({ until: at('15:00') }))).toBe(at('16:00'));
  expect(nextSound(list, on({ until: at('15:00'), kept: [ring] }))).toBe(at('15:00'));
  expect(nextSound(list, on({ until: 0 }))).toBe('never');
  expect(nextSound(list, on({ until: 0, agendas: false }))).toBe(at('17:00'));
  expect(nextSound([], on({ until: 0 }))).toBeUndefined();
  expect(nextSound([], on({ until: 0, kept: [ring] }))).toBe('never');
});

it('a janela começa com tudo marcado por uma hora e depois lembra a escolha, com a agenda nova em silêncio', async () => {
  const first = await readQuietChoice();
  expect(chosenQuiet(first, ['work', 'home'], true, 0)).toEqual({ ...all, until: 0 });
  expect(first.minutes).toBe(60);
  await saveQuietChoice({ standalone: false, except: ['work'], domo: ['lista'], minutes: 95 });
  const last = await readQuietChoice();
  expect(last.minutes).toBe(95);
  expect(chosenQuiet(last, ['work', 'home', 'nova'], true, 0)).toEqual({ standalone: false, agendas: true, except: ['work'], domo: ['lista'], until: 0 });
  // What is on comes back as it is: with no agenda marked, none shows marked.
  expect(chosenQuiet(choiceOf({ ...all, agendas: false, except: ['work'] }, ['work', 'home'], 60), ['work', 'home', noAgenda], true, 0)).toMatchObject({ agendas: false });
  choices.set([...choices.keys()][0], '{"minutes":-3,"domo":["outro"]}');
  expect(await readQuietChoice()).toEqual({ standalone: true, except: [], domo: [], minutes: 60 });
});

it('"Sem agenda" desmarcado antes não cai no silêncio enquanto os despertadores são lidos', () => {
  const choice: QuietChoice = { standalone: true, except: [noAgenda], domo: all.domo, minutes: 60 };
  const loose = event('solto', '15:00', null);
  const offers = (entries?: Entry[], except = choice.except) => offersNoAgenda({ ...choice, except }, entries);
  expect([offers(), offers([loose]), offers([clock('avulso', '15:00')]), offers(undefined, []), offers([loose], [])]).toEqual([true, true, false, false, true]);
  expect(silences(chosenQuiet(choice, ['work', noAgenda], true, 0), { entry: loose }, at('15:00'))).toBe(false);
});

it('o resumo diz o que está marcado, e sem o painel tudo continua sendo tudo', () => {
  const start: QuietChoice = { standalone: true, except: [], domo: all.domo, minutes: 60 };
  const say = (change: Partial<QuietChoice>, hasPanel = true) => markedLabel(chosenQuiet({ ...start, ...change }, ['work', 'home'], hasPanel, 0));
  expect(say({})).toBe('Tudo');
  expect(say({ domo: [] })).toBe('Avulsos e agendas');
  expect(say({ except: ['work'], domo: ['lista'] })).toBe('Avulsos, algumas agendas e parte da esteira');
  expect(say({ standalone: false, except: ['work', 'home'] })).toBe('Esteira');
  expect([say({}, false), say({ except: ['work'] }, false)]).toEqual(['Tudo', 'Avulsos e algumas agendas']);
  expect(say({ standalone: false, except: ['work', 'home'] }, false)).toBe('Nada');
  expect(nothingMarked(chosenQuiet({ ...start, standalone: false }, [], false, 0))).toBe(true);
});

it('o computador mostra o que o celular contou por último, e nada depois do fim nem com o app antigo', () => {
  const rings = [{ source: 'alarm:a', at: at('14:00'), original: at('13:50') }];
  const kept = [{ source: 'alarm:a', title: 'Água', at: at('14:00') }, { source: 'alarm:b', title: 'Mudou', at: at('14:05') }, { source: 'domo:aprovar', title: 'Mensagem', at: at('14:10') }];
  const told = (quiet?: MirrorPhone['alarms']['quiet']) => readQuiet(farAlarms({ told: () => ({ snoozes: [], heldRings: rings, dispensed: [], dismissals: [], reactivated: [], quiet }), waiting: () => [], order: async () => undefined }));
  expect(told({ ...all, kept })).toEqual({ ...all, kept: [{ ...kept[0], original: at('13:50') }, { ...kept[2], original: at('14:10') }] });
  expect(told({ ...all, until: at('14:20'), kept })).toBeNull();
  expect(told({ ...all, until: 0, kept: [] })).toMatchObject({ until: 0 });
  expect(told()).toBeNull();
  expect(readQuiet(null)).toBeNull();
});
