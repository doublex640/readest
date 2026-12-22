import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { chapterHitsSignature } from '@/app/reader/components/roles/roleUi';

// L240: the chapter hit count is cached by this signature. Picking a voice
// bumps `table.updatedAt` (and rewrites voiceByLang), which must NOT invalidate
// the cache — the invalidation dropped every 「N 句」 badge for a frame and
// read as the page flashing after a pick.
const base = (): TTSRoleTable => ({
  id: 't1',
  title: 't1',
  updatedAt: 1,
  characters: [
    {
      id: 'c1',
      name: '哈利',
      aliases: ['波特'],
      gender: 'male',
      voiceByLang: {},
    },
    {
      id: 'c2',
      name: '罗恩',
      aliases: [],
      gender: 'male',
      voiceByLang: {},
    },
  ],
  speakerMap: { savedAt: 5, entries: {}, blocks: [] },
});

describe('chapterHitsSignature', () => {
  it('a voice pick (updatedAt bump + voiceByLang write) keeps the signature', () => {
    const before = base();
    const after: TTSRoleTable = {
      ...before,
      updatedAt: 999,
      characters: before.characters.map((character) =>
        character.id === 'c1'
          ? { ...character, voiceByLang: { zh: { engineId: 'e', voiceUri: 'v' } } }
          : character,
      ),
    };
    expect(chapterHitsSignature([after])).toBe(chapterHitsSignature([before]));
  });

  it('anything that changes who speaks what changes the signature', () => {
    const before = chapterHitsSignature([base()]);
    const renamed = base();
    renamed.characters[0]!.name = '哈利·波特';
    expect(chapterHitsSignature([renamed])).not.toBe(before);

    const aliased = base();
    aliased.characters[1]!.aliases = ['韦斯莱'];
    expect(chapterHitsSignature([aliased])).not.toBe(before);

    const regendered = base();
    regendered.characters[1]!.gender = 'female';
    expect(chapterHitsSignature([regendered])).not.toBe(before);

    const rescanned = base();
    rescanned.speakerMap = { savedAt: 6, entries: {}, blocks: [] };
    expect(chapterHitsSignature([rescanned])).not.toBe(before);

    const fewer = base();
    fewer.characters = fewer.characters.slice(0, 1);
    expect(chapterHitsSignature([fewer])).not.toBe(before);
  });
});
