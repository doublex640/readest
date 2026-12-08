import { Database, LoadOptions, QueryResult } from 'tauri-plugin-turso';
import { DatabaseService, DatabaseExecResult, DatabaseRow, DatabaseOpts } from '@/types/database';

// The plugin keys connections by path, so two layers of the app can hold one
// connection at the same time — a TTS session restarted on a book opens its
// per-book cache.db while the previous session's teardown is still finishing.
// The plugin counts holders now (see src-tauri/plugins/tauri-plugin-turso), so
// a close from one of them no longer drops the connection for the rest. This
// guard covers what is left: if the path was dropped anyway (older session
// closing after us, another webview, a blanket close), every statement fails
// with "database ... not loaded" while the file itself is fine. Every call
// addresses the connection by path rather than by a handle, so re-registering
// the path once is enough to recover.
const isNotLoaded = (error: unknown, path: string): boolean => {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes('not loaded') && text.includes(path);
};

export class NativeDatabaseService implements DatabaseService {
  private db: Database;
  private closed = false;

  private constructor(db: Database) {
    this.db = db;
  }

  static async open(path: string, opts?: DatabaseOpts): Promise<NativeDatabaseService> {
    // Translate the cross-platform DatabaseOpts (from @readest/turso-database-common,
    // used by WASM bindings) to tauri-plugin-turso's LoadOptions. The two interfaces
    // have diverged: `experimental` is the same field name with compatible types
    // (literal union vs `string[]`); `encryption` shapes differ entirely (native
    // 'aes256cbc' + byte-array key vs WASM 'aes256gcm'/etc + hex key) and is not
    // wired in MVP — revisit alongside any Reedy.db encryption work. Skip the
    // translation when no relevant opts are set so existing callers preserve their
    // plain path-string call shape.
    const loadArg: string | LoadOptions = opts?.experimental?.length
      ? { path, experimental: opts.experimental as string[] }
      : path;
    const db = await Database.load(loadArg);
    return new NativeDatabaseService(db);
  }

  // One retry only: a connection that is gone twice is not a race we can fix
  // here, and looping would turn a real failure into a hang.
  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (this.closed || !isNotLoaded(error, this.db.path)) throw error;
      // Same path, new handle: the caller's closure reads this.db again on the
      // retry, so the statement lands on the re-registered connection.
      this.db = await Database.load(this.db.path);
      return operation();
    }
  }

  async execute(sql: string, params: unknown[] = []): Promise<DatabaseExecResult> {
    const result: QueryResult = await this.run(() => this.db.execute(sql, params));
    return {
      rowsAffected: result.rowsAffected,
      lastInsertId: result.lastInsertId,
    };
  }

  async select<T extends DatabaseRow = DatabaseRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return await this.run(() => this.db.select<T[]>(sql, params));
  }

  async batch(statements: string[]): Promise<void> {
    await this.run(() => this.db.batch(statements));
  }

  async close(): Promise<void> {
    // Repeated close() (a controller torn down twice, a store closed again at
    // session end) must not release this holder's reference twice.
    if (this.closed) return;
    this.closed = true;
    // Turso is WAL-only with no auto-checkpoint and does not fold the WAL on
    // close by itself; without this the main file never grows past its header
    // and every written byte sits in the -wal sidecar, which file-level copy
    // or sync of the containing directory can miss. Deliberately not through
    // run(): closing must never resurrect a connection.
    await this.db.execute('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
    // The plugin's arg-less close() drains EVERY open connection app-wide;
    // pass our path so closing this database cannot tear down the others
    // (statistics.db etc. dying with "database ... not loaded", READEST-6).
    await this.db.close(this.db.path);
  }
}
