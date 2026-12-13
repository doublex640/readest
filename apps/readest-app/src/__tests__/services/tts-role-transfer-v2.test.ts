import { describe, expect, test } from 'vitest';
import {
  applyRoleImport,
  EXPORT_KIND,
  EXPORT_VERSION,
  parseRoleExport,
  PROMPT_KINDS,
  serializeRoleExport,
  type ExportedPrompts,
} from '@/services/tts/roleTransfer';
import type { TTSRolePoolItem, TTSRoleTable } from '@/types/book';

const prompts = (): ExportedPrompts => ({
  system: {
    create: 'CREATE-SYS',
    speaker: '',
    gender: 'GENDER-SYS',
    voice: '',
    cleanup: 'CLEAN-SYS',
  },
  users: {
    create: [{ name: '主角表', prompt: '哈利是主角', savedAt: 1 }],
    speaker: [{ name: '主角表', prompt: '说话人线索', savedAt: 2 }],
    gender: [],
    voice: [],
    cleanup: [],
  },
});

const table = (name: string): TTSRoleTable =>
  ({
    id: `t-${name}`,
    title: name,
    characters: [{ id: `c-${name}`, name, aliases: [], gender: '', voiceByLang: {} }],
    updatedAt: 1,
    scope: 'book',
    bookKey: 'local-book',
    enabled: true,
  }) as unknown as TTSRoleTable;

const poolItem = (uri: string, age = 'youth'): TTSRolePoolItem =>
  ({
    engineId: 'edge-tts',
    voiceUri: uri,
    name: uri,
    gender: 'female',
    lang: 'zh-CN',
    category: 'female',
    age,
    enabled: true,
  }) as unknown as TTSRolePoolItem;

describe('v2 export/import format', () => {
  test('serialize writes version 2 and the prompts section', () => {
    const { json } = serializeRoleExport(
      [table('哈利')],
      [poolItem('zh-CN-XiaoxiaoNeural')],
      {},
      prompts(),
    );
    const parsed = JSON.parse(json);
    expect(parsed.version).toBe(EXPORT_VERSION);
    expect(parsed.kind).toBe(EXPORT_KIND);
    expect(parsed.prompts.system.create).toBe('CREATE-SYS');
    expect(parsed.prompts.users.speaker[0].prompt).toBe('说话人线索');
  });

  test('a v1 file without prompts still parses (backward compatible)', () => {
    const v1 = JSON.stringify({
      kind: EXPORT_KIND,
      version: 1,
      exportedAt: '',
      exportedBy: 'Readest',
      pool: [],
      groupEnabled: {},
      tables: [],
    });
    const parsed = parseRoleExport(v1);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.payload.prompts).toBeUndefined();
  });

  test('system prompts: non-empty overwrites, empty is skipped', () => {
    const { json } = serializeRoleExport([], [], {}, prompts());
    const parsed = parseRoleExport(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const applied = applyRoleImport(parsed.payload, { tables: [], pool: [], groupEnabled: {} });
    expect(applied.systemPrompts).toEqual({
      create: 'CREATE-SYS',
      gender: 'GENDER-SYS',
      cleanup: 'CLEAN-SYS',
    });
    expect(applied.systemPrompts?.speaker).toBeUndefined();
    expect(applied.summary.promptsSystem).toBe(3);
  });

  test('user prompts: same name in two steps stay separate; clash gets an incrementing suffix', () => {
    const { json } = serializeRoleExport([], [], {}, prompts());
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const applied = applyRoleImport(parsed.payload, {
      tables: [],
      pool: [],
      groupEnabled: {},
      userPrompts: [
        { name: '主角表', prompt: 'local create', kind: 'create', savedAt: 0 },
        { name: '主角表', prompt: 'local speaker', kind: 'speaker', savedAt: 0 },
      ],
    });
    // Both steps' "主角表" collide locally -> each file copy is renamed "(2)".
    expect(applied.userPrompts?.map((p) => `${p.kind}:${p.name}`)).toEqual([
      'create:主角表 (2)',
      'speaker:主角表 (2)',
    ]);
    // No cross-talk: the create step never received the speaker prompt text.
    expect(applied.userPrompts?.find((p) => p.kind === 'create')?.prompt).toBe('哈利是主角');
    expect(applied.userPrompts?.find((p) => p.kind === 'speaker')?.prompt).toBe('说话人线索');
    for (const kind of PROMPT_KINDS) expect(kind).toBeTruthy();
  });

  test('section selection: unselected sections are left untouched', () => {
    const { json } = serializeRoleExport(
      [table('哈利')],
      [poolItem('zh-CN-XiaoxiaoNeural')],
      {},
      prompts(),
    );
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const applied = applyRoleImport(
      parsed.payload,
      { tables: [], pool: [], groupEnabled: {} },
      { sections: { tables: false, pool: false, prompts: true } },
    );
    expect(applied.tables).toEqual([]);
    expect(applied.pool).toEqual([]);
    expect(applied.summary.promptsUsers).toBe(2);
  });

  test('tables merge by name, keeping local binding and voices', () => {
    const incoming = table('哈利');
    (incoming.characters[0] as { name: string; aliases: string[] }).aliases = ['哈利波特'];
    const { json } = serializeRoleExport([incoming], [], {});
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const local = table('哈利');
    const applied = applyRoleImport(
      parsed.payload,
      { tables: [local], pool: [], groupEnabled: {} },
      { tables: 'merge' },
    );
    expect(applied.tables).toHaveLength(1);
    expect(applied.tables[0]?.bookKey).toBe('local-book');
    expect(applied.summary.tablesMerged).toBe(1);
  });

  test('pool overwrite replaces the local entry wholesale, including age', () => {
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural', 'youth')], {});
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const localOld = poolItem('zh-CN-XiaoxiaoNeural', 'elder');
    const applied = applyRoleImport(
      parsed.payload,
      { tables: [], pool: [localOld], groupEnabled: {} },
      { pool: 'overwrite' },
    );
    expect(applied.pool).toHaveLength(1);
    expect(applied.pool[0]?.age).toBe('youth');
    expect(applied.summary.poolOverwritten).toBe(1);
  });

  test('pool merge keeps the local hand-set age', () => {
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural', 'youth')], {});
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const localOld = poolItem('zh-CN-XiaoxiaoNeural', 'elder');
    const applied = applyRoleImport(parsed.payload, {
      tables: [],
      pool: [localOld],
      groupEnabled: {},
    });
    expect(applied.pool[0]?.age).toBe('elder');
  });
});
