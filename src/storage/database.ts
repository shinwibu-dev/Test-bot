import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface AppDatabase {
  readonly path: string;
  readonly isMemory: boolean;
  readonly raw: DatabaseSync;
  exec(sql: string): void;
  prepare(sql: string): ReturnType<DatabaseSync['prepare']>;
  transaction<T>(fn: () => T): T;
  getUserVersion(): number;
  setUserVersion(version: number): void;
  close(): void;
  isClosed(): boolean;
}

export function normalizeRow<T extends Record<string, unknown>>(
  row: unknown,
): T | undefined {
  if (row === undefined || row === null) {
    return undefined;
  }
  return { ...(row as Record<string, unknown>) } as T;
}

export function normalizeRows<T extends Record<string, unknown>>(
  rows: readonly unknown[],
): T[] {
  return rows.map((row) => ({ ...(row as Record<string, unknown>) }) as T);
}

export function openDatabase(dbPath: string): AppDatabase {
  const isMemory =
    dbPath === ':memory:' || dbPath.startsWith('file::memory:');

  if (!isMemory) {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  let closed = false;
  let txDepth = 0;

  db.exec('PRAGMA foreign_keys = ON;');
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }

  return {
    path: dbPath,
    isMemory,
    raw: db,
    exec(sql: string) {
      db.exec(sql);
    },
    prepare(sql: string) {
      return db.prepare(sql);
    },
    transaction<T>(fn: () => T): T {
      const savepointName = `sp_${txDepth}`;
      const isOuter = txDepth === 0;
      txDepth += 1;
      if (isOuter) {
        db.exec('BEGIN IMMEDIATE;');
      } else {
        db.exec(`SAVEPOINT ${savepointName};`);
      }
      try {
        const result = fn();
        if (isOuter) {
          db.exec('COMMIT;');
        } else {
          db.exec(`RELEASE SAVEPOINT ${savepointName};`);
        }
        return result;
      } catch (err) {
        try {
          if (isOuter) {
            db.exec('ROLLBACK;');
          } else {
            db.exec(`ROLLBACK TO SAVEPOINT ${savepointName};`);
            db.exec(`RELEASE SAVEPOINT ${savepointName};`);
          }
        } catch {
          // Ignore rollback error if DB already rolled back
        }
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
    getUserVersion(): number {
      const row = db.prepare('PRAGMA user_version;').get() as
        | { user_version?: number }
        | undefined;
      return Number(row?.user_version ?? 0);
    },
    setUserVersion(version: number): void {
      const v = Math.trunc(version);
      if (!Number.isFinite(v) || v < 0) {
        throw new Error(`Invalid user_version: ${version}`);
      }
      db.exec(`PRAGMA user_version = ${v};`);
    },
    close(): void {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
    isClosed(): boolean {
      return closed;
    },
  };
}
