// @vitest-environment node
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { LoadOptions } from 'tauri-plugin-turso';

// The plugin keys connections by path: load() is idempotent (a second load
// hands back the same connection) and close(path) removes it from the
// registry. Holder counting lives in the Rust plugin; what this layer must do
// is survive a path that was dropped anyway — re-register it once and retry,
// instead of failing the caller with "database ... not loaded".
type FakeDb = {
  path: string;
  closed: boolean;
  execute: Mock;
  select: Mock;
  batch: Mock;
  close: Mock;
};

const { opened, loadCalls } = vi.hoisted(() => ({
  opened: [] as FakeDb[],
  loadCalls: [] as string[],
}));

const drop = (path: string) => {
  const index = opened.findIndex((db) => db.path === path);
  if (index >= 0) opened.splice(index, 1);
};

vi.mock('tauri-plugin-turso', () => ({
  Database: {
    load: vi.fn(async (pathOrOptions: string | LoadOptions) => {
      const path = typeof pathOrOptions === 'string' ? pathOrOptions : pathOrOptions.path;
      loadCalls.push(path);
      const existing = opened.find((db) => db.path === path);
      if (existing) return existing;
      const db: FakeDb = {
        path,
        closed: false,
        execute: vi.fn(async () => ({ rowsAffected: 0, lastInsertId: 0 })),
        select: vi.fn(async () => {
          // The plugin rejects with a plain string, not an Error.
          if (db.closed) throw `database ${db.path} not loaded`;
          return [];
        }),
        batch: vi.fn(async () => {}),
        close: vi.fn(async () => {
          db.closed = true;
          drop(path);
        }),
      };
      opened.push(db);
      return db;
    }),
  },
}));

describe('NativeDatabaseService survives a dropped connection', () => {
  beforeEach(() => {
    opened.length = 0;
    loadCalls.length = 0;
  });

  it('re-registers a path another holder dropped and retries once', async () => {
    const { NativeDatabaseService } = await import('@/services/database/nativeDatabaseService');
    const service = await NativeDatabaseService.open('sqlite:shared.db');
    expect(loadCalls).toEqual(['sqlite:shared.db']);

    // An older session's teardown closing after ours removed the connection.
    await opened[0]!.close();
    expect(opened).toHaveLength(0);

    await expect(service.select('SELECT 1')).resolves.toEqual([]);
    expect(loadCalls).toEqual(['sqlite:shared.db', 'sqlite:shared.db']);
    expect(opened).toHaveLength(1);
  });

  it('does not retry unrelated failures', async () => {
    const { NativeDatabaseService } = await import('@/services/database/nativeDatabaseService');
    const service = await NativeDatabaseService.open('sqlite:broken.db');
    vi.mocked(opened[0]!.select).mockRejectedValueOnce(new Error('no such table: nope'));

    await expect(service.select('SELECT * FROM nope')).rejects.toThrow('no such table: nope');
    expect(loadCalls).toEqual(['sqlite:broken.db']);
  });

  it('close() releases the path once and never resurrects it', async () => {
    const { NativeDatabaseService } = await import('@/services/database/nativeDatabaseService');
    const service = await NativeDatabaseService.open('sqlite:closing.db');
    const db = opened[0]!;

    await service.close();
    await service.close();
    expect(db.close).toHaveBeenCalledTimes(1);
    expect(db.close).toHaveBeenCalledWith('sqlite:closing.db');

    // A closed service must not load the path back just to answer a query.
    await expect(service.select('SELECT 1')).rejects.toBeTruthy();
    expect(loadCalls).toEqual(['sqlite:closing.db']);
  });
});
