import { globSync, readFileSync } from 'node:fs';
import { createSourceFile, isTypeAliasDeclaration, isTypeLiteralNode, isUnionTypeNode, ScriptTarget } from 'typescript';
import { expect, it } from 'vitest';
import { airDomoPrices, airDomoSource, priceListSource } from '../core/alarms/panelAlarms';
import { quietSource } from '../core/alarms/phoneAlarms';
import { maxRingMinutes, maxSnooze } from '../core/model';
import { latestRing } from '../core/protocol/alarmOrders';

/** The part that rings, which no test here runs: what the app repeats of it is compared with its text. */
const kotlin = globSync('modules/life-alarms/android/src/main/**/*.kt').map(path => readFileSync(path, 'utf8')).join('\n');

/** What the pattern finds in it, which has to be there once. */
function only(pattern: RegExp) {
  const found = [...kotlin.matchAll(pattern)];
  expect(found, `${pattern} no Kotlin`).toHaveLength(1);
  return found[0][1];
}
const constant = (name: string) => only(new RegExp(`const val ${name} = (.+)$`, 'gm'));
const text = (name: string) => JSON.parse(constant(name)) as string;
/** "24 * 60 - 1" or "30 * 60_000L". */
function amount(name: string) {
  const sum = constant(name).replaceAll(/[_L]/g, '');
  expect(sum).toMatch(/^[\d *+-]+$/);
  return Number(new Function(`return ${sum}`)());
}

/** The members of a type, or the texts it may be, by its text: the type itself is gone when the tests run. */
function members(path: string, name: string) {
  const file = createSourceFile(path, readFileSync(path, 'utf8'), ScriptTarget.Latest);
  const type = file.statements.filter(isTypeAliasDeclaration).find(item => item.name.text === name)?.type;
  if (type && isUnionTypeNode(type)) return type.types.map(item => item.getText(file).slice(1, -1));
  return type && isTypeLiteralNode(type) ? type.members.map(member => member.name!.getText(file)) : [];
}

it('o app pede ao Android só o que ele tem, e tudo o que ele tem', () => {
  const functions = [...kotlin.matchAll(/^ *(?:Async)?Function\("(\w+)"\)/gm)].map(([, name]) => name);
  // These two are only of the page, where the alarms are of another device.
  const asked = members('core/alarms/phoneAlarms.ts', 'PhoneAlarms').filter(name => name !== 'askForPlan' && name !== 'gather');
  expect(functions.toSorted()).toEqual(asked.toSorted());
});

it('os limites e os nomes que o app repete são os do Android', () => {
  expect({ latestRing, maxSnooze, maxRingMinutes }).toEqual({ latestRing: amount('MAX_DELAY'), maxSnooze: amount('MAX_MINUTES'), maxRingMinutes: amount('MAX_MINUTES') });
  const domoSource = (kind: string) => only(/fun domoSource\(kind: String\) = "(.+)"/g).replace('$DOMO', text('DOMO')).replace('$kind', kind);
  expect({ airDomoSource, airDomoPrices, priceListSource }).toEqual({ airDomoSource: text('AIR_DOMO'), airDomoPrices: text('AIR_DOMO_PRICES'), priceListSource: domoSource(text('DOMO_LIST')) });
  // What the user sets in an alarm goes in the plan by the names Android reads.
  const settings = only(/val settings = listOf\((.+)\)/g).split(', ').map(item => item.startsWith('"') ? JSON.parse(item) as string : text(item));
  expect(members('core/model/types.ts', 'AlertJob')).toEqual(expect.arrayContaining(settings));
  // What "Não perturbe" is for: a kind or a field by another name would ring in the middle of it.
  expect(members('core/alarms/panelAlarms.ts', 'PanelKind')).toEqual(only(/val domoKinds = listOf\((.+)\)/g).split(', ').map(text));
  const read = [...only(/fun of\(json: JSONObject\) = Quiet\((.+?)\n    }/gs).matchAll(/json\.opt\w+\("(\w+)"\)/g)].map(([, name]) => name);
  expect(members('core/alarms/phoneAlarms.ts', 'Quiet').toSorted()).toEqual(read.toSorted());
  expect(quietSource).toBe(text('QUIET'));
  // With another name, Android would wake the app for a new plan and nobody would answer.
  expect(readFileSync('index.ts', 'utf8')).toContain(`registerHeadlessTask('${only(/HeadlessJsTaskConfig\("(.+?)"/g)}'`);
});
