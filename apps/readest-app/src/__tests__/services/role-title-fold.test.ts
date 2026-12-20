import { describe, expect, it } from 'vitest';
import type { TTSRoleCharacter, TTSRoleTable } from '@/types/book';
import {
  isOccupationLabel,
  parseTitleMappingAnswer,
  planTitleFolds,
  remapSpeakerMapFolds,
  titleMappingExcerpt,
} from '@/services/tts/roleTitleFold';

const character = (name: string, id = name): TTSRoleCharacter => ({
  id,
  name,
  aliases: [],
  gender: '',
  voiceByLang: {},
});

const table = (chars: TTSRoleCharacter[]): TTSRoleTable =>
  ({ id: 't1', title: 'book', characters: chars }) as TTSRoleTable;

const keyOf = (p: string) => p.slice(0, 8);

describe('isOccupationLabel', () => {
  it('treats occupation labels as titles, but surnames + titles as people', () => {
    expect(isOccupationLabel('新闻播音员')).toBe(true);
    expect(isOccupationLabel('气象播音员')).toBe(true);
    expect(isOccupationLabel('主持人')).toBe(true);
    expect(isOccupationLabel('麦格教授')).toBe(false);
    expect(isOccupationLabel('德思礼先生')).toBe(false);
    expect(isOccupationLabel('哈利')).toBe(false);
  });
});

describe('planTitleFolds', () => {
  it('folds a title into the name the model answered for that paragraph', () => {
    const tables = [table([character('新闻播音员'), character('泰德')])];
    const paragraphs = ['新闻播音员说到这里，咧嘴一笑，“真是太奇妙了。”'];
    const answers: Record<string, (string | null)[]> = { [keyOf(paragraphs[0]!)]: ['泰德'] };
    const folds = planTitleFolds(tables, paragraphs, answers, keyOf);
    expect(folds).toEqual([{ from: '新闻播音员', to: '泰德' }]);
  });

  it('picks the most frequent real name across paragraphs', () => {
    const tables = [table([character('气象播音员'), character('吉姆·麦古'), character('泰德')])];
    const paragraphs = ['气象播音员说，“噢，泰德。”', '气象播音员说，“吉姆·麦古。”'];
    const answers = {
      [keyOf(paragraphs[0]!)]: ['泰德'],
      [keyOf(paragraphs[1]!)]: ['吉姆·麦古'],
    };
    const folds = planTitleFolds(tables, paragraphs, answers, keyOf);
    expect(folds).toEqual([{ from: '气象播音员', to: '吉姆·麦古' }]);
  });

  it('never folds into a name that is not an existing card', () => {
    const tables = [table([character('新闻播音员')])];
    const paragraphs = ['新闻播音员说，“你好。”'];
    const answers = { [keyOf(paragraphs[0]!)]: ['霍华德'] }; // hallucinated
    expect(planTitleFolds(tables, paragraphs, answers, keyOf)).toEqual([]);
  });

  it('leaves a title alone when the model only ever answers with the title', () => {
    const tables = [table([character('新闻播音员')])];
    const paragraphs = ['新闻播音员说，“你好。”'];
    const answers = { [keyOf(paragraphs[0]!)]: ['新闻播音员'] };
    expect(planTitleFolds(tables, paragraphs, answers, keyOf)).toEqual([]);
  });
});

describe('remapSpeakerMapFolds', () => {
  it('rewrites entries, blocks and manual fixes from the title to the person', () => {
    const map = {
      savedAt: 1,
      entries: { k: ['新闻播音员', null] },
      blocks: [{ core: '你好', speaker: '新闻播音员' }],
      manual: { k: { 0: '新闻播音员' } },
    };
    const out = remapSpeakerMapFolds(map, [{ from: '新闻播音员', to: '泰德' }])!;
    expect(out.entries['k']).toEqual(['泰德', null]);
    expect(out.blocks![0]!.speaker).toBe('泰德');
    expect(out.manual!['k']![0]).toBe('泰德');
  });
});

describe('L214 targeted title mapping', () => {
  it('builds an excerpt from title hits plus one paragraph of context each side', () => {
    const paras = ['p0', 'p1', '新闻播音员说', '气象播音员说', 'p4', 'p5'];
    const { text } = titleMappingExcerpt(paras, ['新闻播音员', '气象播音员']);
    expect(text).toContain('1|p1');
    expect(text).toContain('2|新闻播音员说');
    expect(text).toContain('3|气象播音员说');
    expect(text).toContain('4|p4');
    expect(text).not.toContain('p0');
    expect(text).not.toContain('p5');
  });

  it('parses the AI map and only accepts names that are real cards', () => {
    const tables = [table([character('新闻播音员'), character('泰德'), character('吉姆·麦古')])];
    const raw = '{"map":{"新闻播音员":"泰德","气象播音员":"吉姆·麦古"}}';
    expect(parseTitleMappingAnswer(raw, ['新闻播音员', '气象播音员'], tables)).toEqual([
      { from: '新闻播音员', to: '泰德' },
      { from: '气象播音员', to: '吉姆·麦古' },
    ]);
  });

  it('rejects null, unknown names and malformed replies', () => {
    const tables = [table([character('新闻播音员'), character('泰德')])];
    const raw = '{"map":{"新闻播音员":"一个不存在的名字"}}';
    expect(parseTitleMappingAnswer(raw, ['新闻播音员'], tables)).toEqual([]);
    expect(parseTitleMappingAnswer('not json', ['新闻播音员'], tables)).toEqual([]);
    expect(parseTitleMappingAnswer('{"map":{"新闻播音员":null}}', ['新闻播音员'], tables)).toEqual(
      [],
    );
  });
});
