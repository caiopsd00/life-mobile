/** The part of SQLite the Life uses: on the phone it comes from Expo, on the server from Node. */
export type SqlValue = string | number | null | Uint8Array;
type Changed = { changes: number; lastInsertRowId: number };
export type Database = {
  execAsync(sql: string): Promise<void>;
  getFirstAsync<T>(sql: string, ...values: SqlValue[]): Promise<T | null>;
  getFirstAsync<T>(sql: string, named: Record<string, SqlValue>): Promise<T | null>;
  getAllAsync<T>(sql: string, ...values: SqlValue[]): Promise<T[]>;
  getAllAsync<T>(sql: string, named: Record<string, SqlValue>): Promise<T[]>;
  runAsync(sql: string, ...values: SqlValue[]): Promise<Changed>;
  prepareAsync(sql: string): Promise<{ executeAsync(...values: SqlValue[]): Promise<Changed>; finalizeAsync(): Promise<void> }>;
  withTransactionAsync(operation: () => Promise<void>): Promise<void>;
  closeAsync(): Promise<void>;
};
