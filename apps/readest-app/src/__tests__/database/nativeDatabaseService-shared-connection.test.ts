// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LoadOptions } from 'tauri-plugin-turso';

// The plugin keys connections by path and load() is idempotent, so two
// Database.load() calls on one file share a single connection and one close()
// removes it for both callers. That is exactly what broke offline-audio export:
// a restarted TTS session opened its per-book cache.db before the previous
// session's teardown closed it, and every later statement failed with
// "database ... not loaded".
type FakeDb = {
  path: string;
  execute: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  batch: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

const { opened } = vi.hoisted(() => ({ opened: [] as FakeDb[] }));

vi.mock('tauri-plugin-turso', () => ({
  Database: {
    load: vi.fn(async (pathOrOptions: string | LoadOptions) => {
      const path = typeof pathOrOptions === 'string' ? pathOrOptions : pathOrOptions.path;
      const existing = opened.find((db) => db.path === path);
      if (existing) return existing;
      const db: FakeDb = {
        path,
        execute: vi.fn(async () => ({ rowsAffected: 0, lastInsertId: 0 })),
        select: vi.fn(async () => []),
        batch: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      };
      opened.push(db);
      return db;
    }),
  },
}));

describe('NativeDatabaseService shares one connection per path', () => {
  beforeEach(() => {
    opened.length = 0;
  });

  it('keeps the connection open until the last holder closes it', async () => {
    const { NativeDatabaseService } = await import('@/services/database/nativeDatabaseService');
    const previous = await NativeDatabaseService.open('sqlite:shared.db');
    const next = await NativeDatabaseService.open('sqlite:shared.db');
    const db = opened[0]!;
    expect(opened).toHaveLength(1);

    // The previous session's teardown finishing late must not pull the rug out
    // from under the session that now owns the book.
    await previous.close();
    expect(db.close).not.toHaveBeenCalled();
    await expect(next.select('SELECT 1')).resolves.toEqual([]);

    await next.close();
    expect(db.close).toHaveBeenCalledWith('sqlite:shared.db');
  });

  it('closes a path nobody else holds', async () => {
    const { NativeDatabaseService } = await import('@/services/database/nativeDatabaseService');
    const only = await NativeDatabaseService.open('sqlite:solo.db');
    await only.close();
    expect(opened[0]!.close).toHaveBeenCalledWith('sqlite:solo.db');
  });

  it('releases a path once even when close() runs twice', async () => {
    const { NativeDatabaseService } = await import('@/services/database/nativeDatabaseService');
    const first = await NativeDatabaseService.open('sqlite:double-close.db');
    const second = await NativeDatabaseService.open('sqlite:double-close.db');
    const db = opened[0]!;

    await first.close();
    await first.close();
    expect(db.close).not.toHaveBeenCalled();

    await second.close();
    expect(db.close).toHaveBeenCalledTimes(1);
  });
});
