import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter } from '@/services/tts/roleStore';
import {
  localSuspectNamesOf,
  planCleanupCandidates,
  speakerEvidenceOf,
} from '@/services/tts/roleCleanup';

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

  it('flags speech fragments even when the word occurs in the text', () => {
    // These were created by the old quote-first rule and then protected forever:
    // 「什么」「一半一半」 occur in dialogue all the time, so an occurrence-based
    // guard alone reported "nothing to remove". The creation rule and the
    // cleanup rule now share the same fragment test.
    const characters = cast('哈利', '什么', '一个', '一半一半', '学生们', '的名字');
    const plan = planCleanupCandidates(characters, {
      chapterBody: '“什么，一半一半，”学生们说。哈利站了起来。',
    });
    expect(plan.nonNames.sort()).toEqual(['一个', '一半一半', '的名字', '什么', '学生们'].sort());
    for (const name of plan.nonNames) {
      expect(plan.candidates.map((character) => character.name)).toContain(name);
    }
    // A real name mentioned in the chapter stays protected.
    expect(plan.candidates.map((character) => character.name)).not.toContain('哈利');
  });

  it('accepts a descriptive name whose descriptor occurs in the text', () => {
    const characters = cast('哈利', '披紫罗兰色斗篷的人');
    const body = '过了几秒钟，他才发现这人披了一件紫罗兰色斗篷。哈利没吭声。';
    const plan = planCleanupCandidates(characters, { chapterBody: body, bookBody: body });
    expect(plan.zeroHit).toEqual([]);
    expect(plan.candidates.map((character) => character.name)).not.toContain('披紫罗兰色斗篷的人');
  });

  it('still flags the descriptive name when its descriptor never occurs', () => {
    const characters = cast('哈利', '披紫罗兰色斗篷的人');
    const plan = planCleanupCandidates(characters, {
      chapterBody: '哈利没吭声。',
      bookBody: '哈利没吭声。',
    });
    expect(plan.zeroHit).toContain('披紫罗兰色斗篷的人');
  });

  // L196: with no AI the shared plan protects a card whose name occurs in the
  // text, so the quote-first junk could never be removed. The local-only helper
  // flags the same junk by name shape while protecting real names and any card
  // that actually owns a line — it lists suspects, never deletes implicitly.
  describe('localSuspectNamesOf (no-AI cleanup only)', () => {
    it('flags the L196 screenshot fragments that have no attributed line', () => {
      const characters = cast(
        '哈利',
        '好像是这样',
        '胡说',
        '叫哈利',
        '没有',
        '我知',
        '幸亏这里很黑',
        '这我知',
        '最后',
      );
      const suspects = localSuspectNamesOf(characters, () => 0);
      for (const junk of [
        '好像是这样',
        '胡说',
        '叫哈利',
        '没有',
        '我知',
        '幸亏这里很黑',
        '这我知',
        '最后',
      ]) {
        expect(suspects).toContain(junk);
      }
      expect(suspects).not.toContain('哈利');
    });

    it('protects a junk-shaped card that owns a line', () => {
      const characters = cast('最后');
      expect(localSuspectNamesOf(characters, () => 1)).toEqual([]);
    });

    it('protects translated names and never empties the table', () => {
      const characters = cast('伏地魔', '赫敏', '哈利');
      expect(localSuspectNamesOf(characters, () => 0)).toEqual([]);
      const onlyJunk = cast('胡说');
      expect(localSuspectNamesOf(onlyJunk, () => 0)).toEqual([]);
    });
  });

  it('treats stored speaker answers as evidence across paragraphs', () => {
    const [harry, aunt] = cast('哈利', '德思礼太太');
    const table = {
      id: 't1',
      title: 'T',
      scope: 'book',
      bookKey: 'b1',
      characters: [harry!, aunt!],
      speakerMap: {
        savedAt: 1,
        entries: { p1: ['哈利', null], p2: ['哈利'] },
        blocks: [{ core: '某句对白', speaker: '德思礼太太' }],
      },
    } as unknown as TTSRoleTable;
    const evidence = speakerEvidenceOf(table);
    expect(evidence.get(harry!.id)).toBe(2);
    expect(evidence.get(aunt!.id)).toBe(1);
    const plan = planCleanupCandidates(table.characters, {
      chapterBody: '空。',
      locatedOf: (id) => evidence.get(id) || 0,
    });
    expect(plan.candidates).toEqual([]);
    expect(plan.zeroHit).toEqual([]);
  });
});
