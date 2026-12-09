import { describe, expect, it } from 'vitest';
import { createRoleCharacter } from '@/services/tts/roleStore';
import { planCleanupCandidates } from '@/services/tts/roleCleanup';

// LOCAL CUSTOMIZATION: who the cleanup pass is allowed to propose. The evidence
// is the chapter on screen plus whatever the renderer holds, and the rules exist
// because 「弗农姨夫」 was proposed (it appears) while 「宫欧」 was not (it never
// appears).

const cast = (...names: string[]): ReturnType<typeof createRoleCharacter>[] =>
  names.map((name) => createRoleCharacter(name));

describe('planCleanupCandidates', () => {
  it('protects a name the chapter contains, even inside a longer word', () => {
    const characters = cast('弗农', '弗农姨夫');
    const plan = planCleanupCandidates(characters, {
      chapterBody: '弗农姨夫又哼了一声。',
    });
    expect(plan.candidates.map((character) => character.name)).not.toContain('弗农姨夫');
    // 弗农 is inside 弗农姨夫 as well, so it is protected too.
    expect(plan.zeroHit).toEqual([]);
  });

  it('flags a name nothing loaded mentions', () => {
    const characters = cast('哈利', '宫欧');
    const plan = planCleanupCandidates(characters, { chapterBody: '哈利站了起来。' });
    expect(plan.candidates.map((character) => character.name)).toContain('宫欧');
    expect(plan.zeroHit).toEqual(['宫欧']);
  });

  it('protects a character the rule scan already heard speaking', () => {
    const characters = cast('宫欧');
    const plan = planCleanupCandidates(characters, {
      chapterBody: '他没有说话。',
      locatedOf: (id) => (id === characters[0]!.id ? 3 : 0),
    });
    expect(plan.candidates).toEqual([]);
    expect(plan.zeroHit).toEqual([]);
  });

  it('counts loaded text beyond the current chapter as evidence', () => {
    const characters = cast('罗恩');
    const plan = planCleanupCandidates(characters, {
      chapterBody: '哈利站了起来。',
      bookBody: '哈利站了起来。罗恩笑了。',
    });
    expect(plan.candidates.map((character) => character.name)).toEqual(['罗恩']);
    // It is a suspect only because this CHAPTER does not name it; the model gets
    // its real book count, so the prompt can keep it.
    expect(plan.bookHits.get(characters[0]!.id)).toBe(1);
    expect(plan.zeroHit).toEqual([]);
  });

  it('never proposes the whole table', () => {
    const characters = cast('甲', '乙', '丙');
    const plan = planCleanupCandidates(characters, { chapterBody: '空。' });
    expect(plan.zeroHit).toHaveLength(2);
    expect(plan.candidates.length).toBeLessThan(characters.length);
  });

  it('falls back to the chapter when no book text is available', () => {
    const characters = cast('哈利');
    const plan = planCleanupCandidates(characters, { chapterBody: '哈利。' });
    expect(plan.candidates).toEqual([]);
  });
});
