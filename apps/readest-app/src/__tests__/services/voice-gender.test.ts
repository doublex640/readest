// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { normalizeRolePool } from '@/services/tts/roleStore';
import { voiceGenderOf, voiceIdGenderHint, voiceNameGenderHint } from '@/services/tts/voiceGender';

describe('voice gender hints (L241)', () => {
  it('reads 「傲娇阿姨」 as female even with no catalog gender', () => {
    expect(voiceNameGenderHint('傲娇阿姨')).toBe('female');
    expect(voiceIdGenderHint('BV152_streaming')).toBe('');
    expect(voiceGenderOf('', '傲娇阿姨', 'BV152_streaming')).toBe('female');
  });

  it('reads common female and male voice names', () => {
    expect(voiceNameGenderHint('高冷御姐')).toBe('female');
    expect(voiceNameGenderHint('暖心学姐')).toBe('female');
    expect(voiceNameGenderHint('亲切男声')).toBe('male');
    expect(voiceNameGenderHint('霸道总裁')).toBe('male');
    expect(voiceNameGenderHint('病娇弟弟')).toBe('male');
    expect(voiceNameGenderHint('磁性阿铭')).toBe('');
  });

  it('a stated gender always wins over the name', () => {
    expect(voiceGenderOf('male', '傲娇阿姨')).toBe('male');
    expect(voiceGenderOf('female', '阳光男生')).toBe('female');
  });

  it('falls back to the id prefix only when the name says nothing', () => {
    expect(voiceIdGenderHint('zh_female_wenroutaozi_v2_mars_bigtts')).toBe('female');
    expect(voiceIdGenderHint('zh_male_nuanxinshizhe_mars_bigtts')).toBe('male');
    expect(voiceGenderOf('', '磁性俊宇', 'zh_male_nuanxinshizhe_mars_bigtts')).toBe('male');
    expect(voiceGenderOf('', '磁性俊宇', 'ICL_df4fc4d1ce4b')).toBe('');
  });
});

describe('normalizeRolePool fills missing genders and drops the removed switch', () => {
  it('backfills 傲娇阿姨 and ignores legacy enabled: false', () => {
    const [item] = normalizeRolePool([
      {
        engineId: 'doubao-maoxiang',
        voiceUri: 'BV152_streaming',
        name: '傲娇阿姨',
        gender: '',
        lang: 'zh',
        category: 'female',
        enabled: false,
      },
    ]);
    expect(item).toMatchObject({
      engineId: 'doubao-maoxiang',
      voiceUri: 'BV152_streaming',
      name: '傲娇阿姨',
      gender: 'female',
      category: 'female',
    });
    expect('enabled' in item!).toBe(false);
  });
});
