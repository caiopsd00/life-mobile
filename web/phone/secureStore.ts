import { device } from './device';

/** Choices of a screen made on this computer stay in this browser, and never reach the phone; what was not chosen here follows it. */
export const getItemAsync = async (key: string) => localStorage.getItem(key) ?? device.now?.preferences[key] ?? null;
export const setItemAsync = async (key: string, value: string) => localStorage.setItem(key, value);
export const deleteItemAsync = async (key: string) => localStorage.removeItem(key);
