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
import type { TTSRolePoolItem, TTSRoleTable, TTSPoolScheme } from '@/types/book';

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

// L223: named voice-pool schemes travel with the pool (export -> import).
describe('voice pool schemes in the export file', () => {
  const scheme = (
    id: string,
    name: string,
    items: TTSRolePoolItem[],
    lang = '',
  ): TTSPoolScheme => ({ id, name, lang, items, savedAt: 123 });

  test('export carries schemes, filters non-portable engines and records the active pointer', () => {
    const privateItem = {
      ...poolItem('private-voice'),
      engineId: 'readest-tts',
    } as TTSRolePoolItem;
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural')], {}, undefined, {
      poolSchemes: [
        scheme('src-scheme', '常用声音', [
          poolItem('zh-CN-XiaoxiaoNeural'),
          poolItem('zh-CN-XiaoyiNeural'),
          privateItem,
        ]),
      ],
      poolSchemeByLang: { '': 'src-scheme' },
    });
    const parsed = JSON.parse(json);
    expect(parsed.poolSchemes.schemes).toHaveLength(1);
    expect(parsed.poolSchemes.schemes[0]).toMatchObject({
      id: 'src-scheme',
      name: '常用声音',
      lang: '',
    });
    expect(
      parsed.poolSchemes.schemes[0].items.map((item: { voiceUri: string }) => item.voiceUri),
    ).toEqual(['zh-CN-XiaoxiaoNeural', 'zh-CN-XiaoyiNeural']);
    expect(parsed.poolSchemes.active).toEqual({ '': 'src-scheme' });
  });

  test('a source without schemes writes no poolSchemes key (v1/v2 files unchanged)', () => {
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural')], {});
    expect(JSON.parse(json).poolSchemes).toBeUndefined();
  });

  test('import lands schemes as fresh local ids and activates the source active scheme', () => {
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural')], {}, undefined, {
      poolSchemes: [scheme('src-scheme', '常用声音', [poolItem('zh-CN-XiaoxiaoNeural')])],
      poolSchemeByLang: { '': 'src-scheme' },
    });
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const applied = applyRoleImport(
      parsed.payload,
      { tables: [], pool: [], groupEnabled: {}, poolSchemes: [], poolSchemeByLang: {} },
      { sections: { tables: false, pool: true, prompts: false }, pool: 'overwrite' },
    );
    expect(applied.summary.poolSchemesImported).toBe(1);
    expect(applied.poolSchemes).toHaveLength(1);
    const imported = applied.poolSchemes![0]!;
    expect(imported.name).toBe('常用声音');
    expect(imported.lang).toBe('');
    expect(imported.items.map((item) => item.voiceUri)).toEqual(['zh-CN-XiaoxiaoNeural']);
    // A fresh id, so a same-named scheme on the source can never alias a local one.
    expect(imported.id).not.toBe('src-scheme');
    expect(applied.poolSchemeByLang?.['']).toBe(imported.id);
  });

  test('a same-name scheme is kept as "(2)" and the active pointer follows it', () => {
    const localScheme = scheme('local-scheme', '常用声音', [poolItem('zh-CN-YunxiNeural')]);
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural')], {}, undefined, {
      poolSchemes: [scheme('src-scheme', '常用声音', [poolItem('zh-CN-XiaoxiaoNeural')])],
      poolSchemeByLang: { '': 'src-scheme' },
    });
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const applied = applyRoleImport(
      parsed.payload,
      {
        tables: [],
        pool: [],
        groupEnabled: {},
        poolSchemes: [localScheme],
        poolSchemeByLang: { '': 'local-scheme' },
      },
      { sections: { tables: false, pool: true, prompts: false }, pool: 'overwrite' },
    );
    expect(applied.poolSchemes?.map((item) => item.name)).toEqual(['常用声音', '常用声音 (2)']);
    const imported = applied.poolSchemes![1]!;
    expect(applied.poolSchemeByLang?.['']).toBe(imported.id);
    expect(applied.poolSchemes![0]!.name).toBe('常用声音');
  });

  test('pool merge imports schemes without switching the local active pointer', () => {
    const localScheme = scheme('local-scheme', '本地', [poolItem('zh-CN-YunxiNeural')]);
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural')], {}, undefined, {
      poolSchemes: [scheme('src-scheme', '常用声音', [poolItem('zh-CN-XiaoxiaoNeural')])],
      poolSchemeByLang: { '': 'src-scheme' },
    });
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const applied = applyRoleImport(
      parsed.payload,
      {
        tables: [],
        pool: [],
        groupEnabled: {},
        poolSchemes: [localScheme],
        poolSchemeByLang: { '': 'local-scheme' },
      },
      { sections: { tables: false, pool: true, prompts: false }, pool: 'merge' },
    );
    expect(applied.summary.poolSchemesImported).toBe(1);
    expect(applied.poolSchemes?.map((item) => item.name)).toEqual(['本地', '常用声音']);
    expect(applied.poolSchemeByLang).toBeUndefined();
  });

  test('skipping the pool section leaves local schemes untouched', () => {
    const { json } = serializeRoleExport([], [poolItem('zh-CN-XiaoxiaoNeural')], {}, undefined, {
      poolSchemes: [scheme('src-scheme', '常用声音', [poolItem('zh-CN-XiaoxiaoNeural')])],
    });
    const parsed = parseRoleExport(json);
    if (!parsed.ok) return;
    const localScheme = scheme('local-scheme', '本地', [poolItem('zh-CN-YunxiNeural')]);
    const applied = applyRoleImport(
      parsed.payload,
      { tables: [], pool: [], groupEnabled: {}, poolSchemes: [localScheme] },
      { sections: { tables: false, pool: false, prompts: false } },
    );
    expect(applied.summary.poolSchemesImported).toBe(0);
    expect(applied.poolSchemes).toBeUndefined();
    expect(applied.poolSchemeByLang).toBeUndefined();
  });
});
