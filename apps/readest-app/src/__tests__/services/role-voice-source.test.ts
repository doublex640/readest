import { describe, expect, it } from 'vitest';
import type { TTSRolePoolItem, TTSRoleTable } from '@/types/book';
import {
  assignRoleVoices,
  createRoleCharacter,
  createRoleTable,
  isProtectedVoice,
  voiceForLang,
} from '@/services/tts/roleStore';
import { planVoiceAssignments } from '@/services/tts/roleAssign';

// LOCAL CUSTOMIZATION (not upstream): who wrote a voice decides whether an
// automatic pass may replace it. The old rule ("the voice is still in the
// pool") protected every assignment ever made, so a wrong automatic pick could
// never be corrected — and a hand-pick could not be told apart from it.

const table = (
  names: string[],
  voiceOf?: (name: string) => { voiceUri: string; source?: 'manual' | 'ai' | 'rule' } | undefined,
): TTSRoleTable => {
  const created = createRoleTable('test');
  created.characters = names.map((name) => {
    const character = createRoleCharacter(name);
    const voice = voiceOf?.(name);
    if (voice) {
      character.voiceByLang['zh'] = {
        engineId: 'edge',
        voiceUri: voice.voiceUri,
        ...(voice.source ? { source: voice.source } : {}),
      };
    }
    return character;
  });
  return created;
};

const pool = (uris: string[], category: 'female' | 'male' = 'female'): TTSRolePoolItem[] =>
  uris.map((voiceUri, index) => ({
    engineId: 'edge',
    voiceUri,
    name: voiceUri,
    gender: category,
    lang: 'zh',
    category,
    enabled: true,
    ...(index === 0 ? { age: 'youth' as const } : {}),
  }));

describe('isProtectedVoice', () => {
  it('protects a hand-pick and a legacy voice, not an automatic one', () => {
    expect(isProtectedVoice({ engineId: 'e', voiceUri: 'a', source: 'manual' })).toBe(true);
    expect(isProtectedVoice({ engineId: 'e', voiceUri: 'a' })).toBe(true);
    expect(isProtectedVoice({ engineId: 'e', voiceUri: 'a', source: 'ai' })).toBe(false);
    expect(isProtectedVoice({ engineId: 'e', voiceUri: 'a', source: 'rule' })).toBe(false);
    expect(isProtectedVoice(null)).toBe(false);
  });
});

describe('assignRoleVoices', () => {
  it('leaves a hand-picked voice alone and fills the empty rows', () => {
    const t = table(['哈利', '罗恩'], (name) =>
      name === '哈利' ? { voiceUri: 'picked', source: 'manual' } : undefined,
    );
    const result = assignRoleVoices(t, pool(['picked', 'other']), { lang: 'zh' });
    expect(voiceForLang(result.table.characters[0]!, 'zh')?.voiceUri).toBe('picked');
    const filled = voiceForLang(result.table.characters[1]!, 'zh');
    expect(filled?.voiceUri).toBe('other');
    // Written by the rule pass, so a later run may correct it.
    expect(filled?.source).toBe('rule');
  });

  it('replaces an earlier automatic pick without asking', () => {
    const t = table(['哈利'], () => ({ voiceUri: 'auto1', source: 'ai' }));
    const result = assignRoleVoices(t, pool(['other']), { lang: 'zh' });
    const voice = voiceForLang(result.table.characters[0]!, 'zh');
    expect(voice?.voiceUri).toBe('other');
    expect(voice?.source).toBe('rule');
  });

  it('re-deals everything when overwrite is on, hand-picks included', () => {
    const t = table(['哈利'], () => ({ voiceUri: 'picked', source: 'manual' }));
    const result = assignRoleVoices(t, pool(['picked', 'other']), {
      lang: 'zh',
      overwrite: true,
    });
    expect(result.assigned).toBe(1);
    expect(voiceForLang(result.table.characters[0]!, 'zh')?.voiceUri).toBe('picked');
    expect(voiceForLang(result.table.characters[0]!, 'zh')?.source).toBe('rule');
  });
});

describe('planVoiceAssignments', () => {
  it('keeps hand-picked rows out of the pass and reports them', async () => {
    const t = table(['哈利', '罗恩'], (name) =>
      name === '哈利' ? { voiceUri: 'picked', source: 'manual' } : undefined,
    );
    const plan = await planVoiceAssignments({
      tables: [t],
      pool: pool(['picked', 'other']),
      lang: 'zh',
      avoidRepeat: true,
    });
    expect(plan.entries.map((entry) => entry.characterId)).toEqual([t.characters[1]!.id]);
    expect(plan.kept).toBe(1);
  });

  it('reassigns an automatic pick, including with no AI configured', async () => {
    const t = table(['哈利'], () => ({ voiceUri: 'stale', source: 'rule' }));
    const plan = await planVoiceAssignments({
      tables: [t],
      pool: pool(['fresh']),
      lang: 'zh',
      avoidRepeat: true,
    });
    expect(plan.reason).toBe('ai-off');
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]!.voice).toMatchObject({ voiceUri: 'fresh', source: 'rule' });
  });

  it('keeps a hand-picked voice even after it left the pool', async () => {
    // 2026-12-10: 哈利 was pinned to 阳光男生, that voice was later dropped from
    // the pool, and the next pass put 楠楠 in its place while 「覆盖已有音色」
    // was off. A hand-pick is the user's, not the pool's to revoke.
    const t = table(['哈利'], () => ({ voiceUri: 'sunny', source: 'manual' }));
    const plan = await planVoiceAssignments({
      tables: [t],
      pool: pool(['fresh']),
      lang: 'zh',
      avoidRepeat: true,
    });
    expect(plan.entries).toHaveLength(0);
    expect(plan.kept).toBe(1);
  });

  it('re-deals that same row once overwrite is on', async () => {
    const t = table(['哈利'], () => ({ voiceUri: 'sunny', source: 'manual' }));
    const plan = await planVoiceAssignments({
      tables: [t],
      pool: pool(['fresh']),
      lang: 'zh',
      avoidRepeat: true,
      overwrite: true,
    });
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]!.voice.voiceUri).toBe('fresh');
  });

  it('reports the shortfall per gender so the dialog can explain it', async () => {
    const t = createRoleTable('test');
    t.characters = [
      createRoleCharacter('甲'),
      createRoleCharacter('乙'),
      createRoleCharacter('丙'),
    ];
    t.characters[0]!.gender = 'female';
    t.characters[1]!.gender = 'male';
    const plan = await planVoiceAssignments({
      tables: [t],
      pool: [...pool(['f1'], 'female')],
      lang: 'zh',
      avoidRepeat: true,
    });
    expect(plan.unassigned).toBe(2);
    expect(plan.missing).toEqual({ female: 0, male: 1, unknown: 1 });
  });

  it('overwrite re-deals a hand-picked row and asks for nothing', async () => {
    const t = table(['哈利'], () => ({ voiceUri: 'picked', source: 'manual' }));
    const plan = await planVoiceAssignments({
      tables: [t],
      // The pick is not the first candidate: a re-deal must move the row.
      pool: pool(['other', 'picked']),
      lang: 'zh',
      avoidRepeat: true,
      overwrite: true,
    });
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]!.voice.voiceUri).toBe('other');
    expect(plan.kept).toBe(0);
  });
});
