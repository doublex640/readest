import { describe, expect, it } from 'vitest';
import type { TTSRolePoolItem, TTSRoleTable } from '@/types/book';
import {
  assignRoleVoices,
  createRoleCharacter,
  createRoleTable,
  voiceForLang,
} from '@/services/tts/roleStore';

const voice = (voiceUri: string, over: Partial<TTSRolePoolItem> = {}): TTSRolePoolItem => ({
  engineId: 'edge',
  voiceUri,
  name: voiceUri,
  gender: 'female',
  lang: 'zh',
  category: 'female',
  ...over,
});

const table = (characters: ReturnType<typeof createRoleCharacter>[]): TTSRoleTable => {
  const t = createRoleTable('测试');
  t.characters = characters;
  return t;
};

describe('assignment borrow: favourites and reading voice', () => {
  it('prefers a favourite voice of the right gender and age over an earlier entry', () => {
    const t = table([createRoleCharacter('甲', { gender: 'female' })]);
    const pool = [voice('plain'), voice('favorite')];
    const withFav = assignRoleVoices(t, pool, {
      lang: 'zh',
      favoriteVoices: ['edge:favorite'],
    });
    expect(voiceForLang(withFav.table.characters[0]!, 'zh')?.voiceUri).toBe('favorite');
    const withoutFav = assignRoleVoices(t, pool, { lang: 'zh' });
    expect(voiceForLang(withoutFav.table.characters[0]!, 'zh')?.voiceUri).toBe('plain');
  });

  it('never hands the reading voice to a character, and leaves the row empty when only that voice is left', () => {
    const t = table([createRoleCharacter('甲', { gender: 'female' })]);
    const pool = [voice('reading'), voice('candidate')];
    const result = assignRoleVoices(t, pool, {
      lang: 'zh',
      avoidVoiceUris: ['reading'],
    });
    expect(voiceForLang(result.table.characters[0]!, 'zh')?.voiceUri).toBe('candidate');
    const onlyReading = assignRoleVoices(t, [voice('reading')], {
      lang: 'zh',
      avoidVoiceUris: ['reading'],
    });
    expect(onlyReading.assigned).toBe(0);
    expect(voiceForLang(onlyReading.table.characters[0]!, 'zh')).toBeNull();
  });

  it('frees an automatic voice replaced by gender correction so the next card can use it', () => {
    const corrected = createRoleCharacter('甲', {
      gender: 'female',
      voiceByLang: {
        zh: { engineId: 'edge', voiceUri: 'auto1', source: 'rule' },
      },
    });
    const empty = createRoleCharacter('乙', { gender: 'female' });
    const result = assignRoleVoices(table([corrected, empty]), [voice('auto1'), voice('auto2')], {
      lang: 'zh',
      avoidRepeat: true,
    });
    expect(result.assigned).toBe(2);
    expect(voiceForLang(result.table.characters[0]!, 'zh')?.voiceUri).toBe('auto2');
    expect(voiceForLang(result.table.characters[1]!, 'zh')?.voiceUri).toBe('auto1');
  });

  it('still protects a hand-picked voice while excluding and favouring candidates', () => {
    const pinned = createRoleCharacter('甲', {
      gender: 'female',
      voiceByLang: {
        zh: { engineId: 'edge', voiceUri: 'manual', source: 'manual' },
      },
    });
    const result = assignRoleVoices(table([pinned]), [voice('reading'), voice('manual')], {
      lang: 'zh',
      favoriteVoices: ['edge:reading'],
      avoidVoiceUris: ['reading'],
    });
    expect(result.assigned).toBe(0);
    expect(voiceForLang(result.table.characters[0]!, 'zh')?.voiceUri).toBe('manual');
  });
});
