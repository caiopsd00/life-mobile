export const alarmGroupName = (name?: string) => name?.trim().replace(/\s+/g, ' ') ?? '';

export const groupKey = (name: string) => name.toLocaleLowerCase('pt-BR');

export function alarmGroupNames(names: string[]) {
  const groups = new Map<string, string>();
  for (const name of names) {
    const label = alarmGroupName(name);
    const key = groupKey(label);
    if (label && !groups.has(key)) groups.set(key, label);
  }
  return [...groups.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}
