// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import {
  applyRulesToSSML,
  applyRulesToText,
  compileReplaceRules,
  normalizeReplaceConfig,
  parseReplaceRulesJson,
  serializeReplaceRules,
  sortRulesForCompile,
  UNGROUPED_GROUP_ID,
} from '@/services/tts/replaceRules';
import type { TTSReplaceGroup, TTSReplaceRule } from '@/types/book';

const rule = (patch: Partial<TTSReplaceRule> = {}): TTSReplaceRule => ({
  id: 'r1',
  groupId: 'g1',
  name: '',
  pattern: '重的',
  replacement: '仲的',
  isRegex: false,
  caseSensitive: true,
  enabled: true,
  order: 0,
  ...patch,
});

const run = (text: string, rules: TTSReplaceRule[]) =>
  applyRulesToText(text, compileReplaceRules(rules));

const SSML =
  '<speak version="1.0" xml:lang="zh-CN"><voice name="v"><prosody rate="1">' +
  '<mark name="m1"/>这件行李很重的。<break/><mark name="m2"/>别硬扛。</prosody></voice></speak>';

describe('applyRulesToText', () => {
  test('replaces every occurrence, not just the first', () => {
    expect(run('重的重的', [rule()])).toBe('仲的仲的');
  });

  test('applies rules in order, each seeing the previous output', () => {
    const rules = [
      rule({ id: 'a', pattern: '重的', replacement: '仲的' }),
      rule({ id: 'b', pattern: '仲的', replacement: 'X' }),
    ];
    expect(run('很重的', rules)).toBe('很X');
  });

  test('skips disabled rules', () => {
    expect(run('重的', [rule({ enabled: false })])).toBe('重的');
  });

  test('regex rules keep back-references', () => {
    const rules = [rule({ pattern: '(很)(重)的', replacement: '$2$1的', isRegex: true })];
    expect(run('很重的', rules)).toBe('重很的');
  });

  test('literal rules treat $ as text, not a back-reference', () => {
    const rules = [rule({ pattern: 'A', replacement: '$1 & <b>' })];
    expect(run('A', rules)).toBe('$1 & <b>');
  });

  test('respects case sensitivity', () => {
    const insensitive = [rule({ pattern: 'abc', replacement: 'x', caseSensitive: false })];
    expect(run('ABC', insensitive)).toBe('x');
    const sensitive = [rule({ pattern: 'abc', replacement: 'x', caseSensitive: true })];
    expect(run('ABC', sensitive)).toBe('ABC');
  });

  test('an invalid regex is skipped without breaking later rules', () => {
    const rules = [
      rule({ id: 'bad', pattern: '([', replacement: 'x', isRegex: true }),
      rule({ id: 'good', pattern: '重的', replacement: '仲的' }),
    ];
    expect(run('重的', rules)).toBe('仲的');
  });

  test('an empty pattern is ignored', () => {
    expect(run('abc', [rule({ pattern: '' })])).toBe('abc');
  });
});

describe('applyRulesToSSML', () => {
  test('rewrites text nodes and leaves marks, tags and attributes intact', () => {
    const compiled = compileReplaceRules([rule()]);
    const out = applyRulesToSSML(SSML, compiled);
    expect(out).toContain('这件行李很仲的。');
    expect(out).toContain('<mark name="m1"');
    expect(out).toContain('<mark name="m2"');
    expect(out).toContain('rate="1"');
    expect(out).toContain('别硬扛');
  });

  test('returns the identical string when nothing matches', () => {
    const compiled = compileReplaceRules([rule({ pattern: '不存在的词' })]);
    expect(applyRulesToSSML(SSML, compiled)).toBe(SSML);
  });

  test('returns the input when the rule list is empty', () => {
    expect(applyRulesToSSML(SSML, [])).toBe(SSML);
  });

  test('a replacement containing markup characters is escaped, not injected', () => {
    const compiled = compileReplaceRules([rule({ pattern: '重的', replacement: '<b>&</b>' })]);
    const out = applyRulesToSSML(SSML, compiled);
    // Serialized form must not contain a real element built from the payload.
    expect(out).not.toContain('<b>');
    expect(out).toContain('&lt;b&gt;');
  });
});

describe('parseReplaceRulesJson', () => {
  const ttsServerFile = JSON.stringify([
    {
      group: { id: 1762420260101, name: '多音字', order: 0, onExecution: 1 },
      list: [
        {
          id: 1,
          groupId: 1762420260101,
          name: '重的/仲的',
          pattern: '重的',
          replacement: '仲的',
          isRegex: false,
          isEnabled: true,
          order: 1,
          sampleText: '',
        },
        {
          id: 2,
          groupId: 1762420260101,
          name: '关闭的',
          pattern: '便宜的',
          replacement: '便谊的',
          isRegex: false,
          isEnabled: false,
          order: 2,
        },
      ],
    },
    { group: { id: 2, name: '音效' }, list: [] },
  ]);

  test('reads a TTS Server export, keeping names, flags and order', () => {
    const result = parseReplaceRulesJson(ttsServerFile);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.groupCount).toBe(2);
    expect(result.config.ruleCount).toBe(2);
    const first = result.config.rules[0]!;
    expect(first.name).toBe('重的/仲的');
    expect(first.pattern).toBe('重的');
    expect(first.enabled).toBe(true);
    const second = result.config.rules[1]!;
    expect(second.enabled).toBe(false);
  });

  test('rejects malformed JSON and non-array payloads', () => {
    expect(parseReplaceRulesJson('{oops').ok).toBe(false);
    expect(parseReplaceRulesJson('{"a":1}').ok).toBe(false);
    expect(parseReplaceRulesJson('[]').ok).toBe(false);
  });

  test('rules pointing at an unknown group are dropped, not misfiled', () => {
    const payload = JSON.stringify([{ group: { id: 5, name: 'G' }, list: [] }]);
    const result = parseReplaceRulesJson(payload);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.rules).toHaveLength(0);
  });
});

describe('serializeReplaceRules', () => {
  test('round-trips through parse, so the export can be re-imported', () => {
    const config = normalizeReplaceConfig({
      groups: [
        { id: UNGROUPED_GROUP_ID, name: 'Ungrouped', order: 0, system: true },
        { id: 'g1', name: '多音字', order: 1 },
      ],
      rules: [
        rule({ id: 'r1', groupId: 'g1' }),
        rule({ id: 'r2', groupId: UNGROUPED_GROUP_ID, pattern: '哈哈', replacement: '笑声' }),
      ],
    });
    const json = serializeReplaceRules(config.groups, config.rules);
    const parsed = parseReplaceRulesJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config.groupCount).toBe(2);
    expect(parsed.config.ruleCount).toBe(2);
    const patterns = parsed.config.rules.map((item) => item.pattern).sort();
    expect(patterns).toEqual(['哈哈', '重的']);
  });
});

describe('sortRulesForCompile', () => {
  const group = (id: string, order: number, system = false): TTSReplaceGroup => ({
    id,
    name: id,
    order,
    ...(system ? { system: true } : {}),
  });

  test('orders rules by (group order, rule order), ignoring the stored array order', () => {
    const groups = [group('gA', 0), group('gB', 1), group(UNGROUPED_GROUP_ID, -1, true)];
    // Stored array interleaves the groups; the spoken sequence must not.
    const rules = [
      rule({ id: 'r1', groupId: 'gB', order: 1 }),
      rule({ id: 'r2', groupId: 'gA', order: 1 }),
      rule({ id: 'r3', groupId: 'gB', order: 0 }),
      rule({ id: 'r4', groupId: 'gA', order: 0 }),
    ];
    expect(sortRulesForCompile(groups, rules).map((item) => item.id)).toEqual([
      'r4',
      'r2',
      'r3',
      'r1',
    ]);
  });

  test('the system bucket runs last regardless of its order value', () => {
    const groups = [group(UNGROUPED_GROUP_ID, -1, true), group('gA', 0)];
    const rules = [
      rule({ id: 'rU', groupId: UNGROUPED_GROUP_ID, order: 0 }),
      rule({ id: 'rA', groupId: 'gA', order: 0 }),
    ];
    expect(sortRulesForCompile(groups, rules).map((item) => item.id)).toEqual(['rA', 'rU']);
  });

  test('rules from an unknown group fall after every known group', () => {
    const groups = [group('gA', 0)];
    const rules = [
      rule({ id: 'rX', groupId: 'gone', order: 0 }),
      rule({ id: 'rA', groupId: 'gA', order: 0 }),
    ];
    expect(sortRulesForCompile(groups, rules).map((item) => item.id)).toEqual(['rA', 'rX']);
  });

  test('compiling the sorted sequence makes each rule see the previous output', () => {
    const groups = [group('gB', 0), group('gA', 1)];
    const rules = [
      // gA's rule would corrupt gB's pattern if it ran first, so the sorted
      // order (group B before group A) is what makes the chain work.
      rule({ id: 'rB', groupId: 'gB', order: 0, pattern: '重的 仲的', replacement: '重的仲的' }),
      rule({ id: 'rA', groupId: 'gA', order: 0, pattern: '重的', replacement: '轻的' }),
    ];
    const sorted = sortRulesForCompile(groups, rules);
    expect(sorted[0]!.id).toBe('rB');
    expect(run('重的 仲的', sorted)).toBe('轻的仲的');
  });
});

describe('normalizeReplaceConfig', () => {
  test('always includes the Ungrouped bucket', () => {
    const config = normalizeReplaceConfig(undefined);
    expect(config.groups).toHaveLength(1);
    expect(config.groups[0]!.id).toBe(UNGROUPED_GROUP_ID);
    expect(config.rules).toHaveLength(0);
  });

  test('moves rules with an unknown group into Ungrouped', () => {
    const config = normalizeReplaceConfig({
      groups: [{ id: 'g1', name: 'G', order: 0 }],
      rules: [rule({ groupId: 'gone' })],
    });
    expect(config.rules[0]!.groupId).toBe(UNGROUPED_GROUP_ID);
  });
});
