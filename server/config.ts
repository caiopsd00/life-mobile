import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The addresses and the devices stay on this computer, out of the repository. */
export const dataFolder = process.env.LIFE_SERVER_DATA ?? join(homedir(), '.local/share/life-servidor');
mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
export const releasePath = join(dataFolder, 'fase.json');
export const readConfig = () => JSON.parse(readFileSync(process.env.LIFE_SERVER_CONFIG ?? join(homedir(), '.config/life-servidor/config.json'), 'utf8')) as {
  port: number; hosts: string[]; devices: string[]; mac: string; /** The Air Domo panel, on this same computer. */ panel?: string;
};
