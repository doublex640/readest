import { describe, expect, it } from 'vitest';
import type { TTSRolePoolItem } from '@/types/book';
import { fillMissingBuckets, randomFillPool } from '@/services/tts/poolRandom';
import { voiceAgeOf } from '@/services/tts/voiceAge';

const voice = (
  engineId: string,
  voiceUri: string,
  gender: 'female' | 'male',
  age: 'child' | 'youth' | 'middle' | 'elder',
) => ({ engineId, voiceUri, name: voiceUri, gender, age });

const poolItem = (over: Partial<TTSRolePoolItem>): TTSRolePoolItem => ({
  engineId: 'baidu-tts',
  voiceUri: 'v1',
  name: 'v1',
  gender: 'female',
  lang: 'zh',
  category: 'female',
  ...over,
});

describe('voiceAgeOf', () => {
  it('reads the reference catalog by engine and uri', () => {
    // 4118_12 is 度小鹿·标准女声, tagged 青年 in the reference plugin's data.
    expect(voiceAgeOf('baidu-tts', '4118_12')).toBe('youth');
  });

  it('returns empty for an engine the catalog does not cover', () => {
    expect(voiceAgeOf('edge-tts', 'zh-CN-XiaoxiaoNeural')).toBe('');
    expect(voiceAgeOf('', '4118_12')).toBe('');
  });
});

describe('randomFillPool', () => {
  const voices = [
    voice('baidu-tts', 'f-child', 'female', 'child'),
    voice('baidu-tts', 'f-youth', 'female', 'youth'),
    voice('baidu-tts', 'm-youth', 'male', 'youth'),
    // Unknown age: must never be dropped into a band.
    { engineId: 'baidu-tts', voiceUri: 'f-unknown', name: 'f-unknown', gender: 'female' },
  ];

  it('tops each gender × age band up to the target', () => {
    const result = randomFillPool({ lang: 'zh-CN', target: 1, pool: [], voices });
    expect(result.reason).toBeUndefined();
    expect(result.added.map((item) => item.voiceUri).sort()).toEqual([
      'f-child',
      'f-youth',
      'm-youth',
    ]);
    // Candidates only, and every entry says which band it fills.
    for (const item of result.added) {
      expect(item.category).toBe(item.gender);
      expect('enabled' in item).toBe(false);
      expect(item.lang).toBe('zh');
    }
  });

  it('counts what the pool already holds against the target', () => {
    const result = randomFillPool({
      lang: 'zh-CN',
      target: 1,
      pool: [poolItem({ voiceUri: 'f-youth', gender: 'female', age: 'youth' })],
      voices,
    });
    expect(result.added.map((item) => item.voiceUri).sort()).toEqual(['f-child', 'm-youth']);
  });

  it('never adds a voice the pool already has, even under another category', () => {
    const result = randomFillPool({
      lang: 'zh-CN',
      target: 2,
      pool: [poolItem({ voiceUri: 'f-youth', category: 'narrator' })],
      voices,
    });
    expect(result.added.some((item) => item.voiceUri === 'f-youth')).toBe(false);
  });

  it('reports the bands it could not fill', () => {
    const result = randomFillPool({ lang: 'zh-CN', target: 2, pool: [], voices });
    expect(result.short.length).toBeGreaterThan(0);
    expect(result.short[0]).toMatch(/\(1\/2\)/);
  });

  it('fills a language the age catalog does not cover, by gender only', () => {
    // English voices carry no age tag: the pool fills one gender-only bucket
    // each instead of refusing the language as it used to.
    const englishVoices = [
      { engineId: 'edge-tts', voiceUri: 'en-f', name: 'en-f', gender: 'female' },
      { engineId: 'edge-tts', voiceUri: 'en-m', name: 'en-m', gender: 'male' },
    ];
    const result = randomFillPool({ lang: 'en', target: 1, pool: [], voices: englishVoices });
    expect(result.reason).toBeUndefined();
    expect(result.added.map((item) => item.voiceUri).sort()).toEqual(['en-f', 'en-m']);
    expect(result.added.every((item) => item.lang === 'en' && !item.age)).toBe(true);
  });

  it('reads a blank gender from the voice name and id (L241)', () => {
    const blankVoices = [
      { engineId: 'doubao-maoxiang', voiceUri: 'BV152_streaming', name: '傲娇阿姨', gender: '' },
    ];
    const result = randomFillPool({ lang: 'zh-CN', target: 1, pool: [], voices: blankVoices });
    expect(result.added.map((item) => item.voiceUri)).toEqual(['BV152_streaming']);
    expect(result.added[0]!.category).toBe('female');
  });

  it('says so when nothing can be drawn', () => {
    const result = randomFillPool({ lang: 'zh-CN', target: 1, pool: [], voices: [] });
    expect(result.reason).toBe('no-candidates');
  });
});

describe('fillMissingBuckets', () => {
  const voices = [
    voice('baidu-tts', 'f-child-1', 'female', 'child'),
    voice('baidu-tts', 'f-child-2', 'female', 'child'),
    voice('baidu-tts', 'f-youth', 'female', 'youth'),
    voice('baidu-tts', 'm-youth', 'male', 'youth'),
  ];

  it('fills only the short band, exactly the shortfall, leaving other bands alone', () => {
    const result = fillMissingBuckets({
      lang: 'zh-CN',
      needs: { 'female|child': 2 },
      pool: [],
      voices,
    });
    expect(result.added.map((item) => item.voiceUri).sort()).toEqual(['f-child-1', 'f-child-2']);
    expect(result.added.every((item) => item.gender === 'female' && item.age === 'child')).toBe(
      true,
    );
    expect(result.short).toHaveLength(0);
  });

  it('does not re-add a voice already in the pool', () => {
    const result = fillMissingBuckets({
      lang: 'zh-CN',
      needs: { 'female|child': 2 },
      pool: [poolItem({ voiceUri: 'f-child-1', gender: 'female', age: 'child' })],
      voices,
    });
    expect(result.added.map((item) => item.voiceUri)).toEqual(['f-child-2']);
  });

  it('reports a band the engines cannot cover as short', () => {
    const result = fillMissingBuckets({
      lang: 'zh-CN',
      needs: { 'male|elder': 2 },
      pool: [],
      voices,
    });
    expect(result.added).toHaveLength(0);
    expect(result.reason).toBe('no-candidates');
    expect(result.short[0]).toMatch(/\(0\/2\)/);
  });

  it('reports an unknown-gender bucket as short instead of drawing a wrong voice', () => {
    const result = fillMissingBuckets({
      lang: 'zh-CN',
      needs: { 'unknown|child': 1 },
      pool: [],
      voices,
    });
    expect(result.added).toHaveLength(0);
    expect(result.short[0]).toContain('未知');
  });

  it('fills a non-Chinese language by gender-only bucket', () => {
    const englishVoices = [
      { engineId: 'edge-tts', voiceUri: 'en-f', name: 'en-f', gender: 'female' },
      { engineId: 'edge-tts', voiceUri: 'en-m', name: 'en-m', gender: 'male' },
    ];
    const result = fillMissingBuckets({
      lang: 'en',
      needs: { 'female|': 1 },
      pool: [],
      voices: englishVoices,
    });
    expect(result.added.map((item) => item.voiceUri)).toEqual(['en-f']);
    expect(result.added[0]!.lang).toBe('en');
    expect(result.added[0]!.age).toBeUndefined();
  });
});
