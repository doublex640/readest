import { beforeEach, describe, expect, test, vi } from 'vitest';

// The real settings store pulls in the cloud-sync stack (and its Supabase env),
// which this test has no business loading: the store under test only needs
// getState/setSettings/saveSettings.
vi.mock('@/store/settingsStore', () => {
  const state = {
    settings: { globalViewSettings: {} },
    setSettings: () => {},
    saveSettings: async () => {},
  };
  return { useSettingsStore: { getState: () => state } };
});

import { useTTSReplaceStore } from '@/store/ttsReplaceStore';
import { useSettingsStore } from '@/store/settingsStore';
import { UNGROUPED_GROUP_ID } from '@/services/tts/replaceRules';
import type { TTSReplaceRulesConfig } from '@/types/book';

const store = () => useTTSReplaceStore.getState();

const reset = () => {
  useTTSReplaceStore.setState({
    groups: [{ id: UNGROUPED_GROUP_ID, name: 'Ungrouped', order: -1, system: true }],
    rules: [],
    compiled: [],
    loaded: true,
  });
};

beforeEach(reset);

const addRule = (patch: Partial<{ groupId: string; pattern: string; name: string }> = {}) =>
  store().addRule(null, {
    groupId: patch.groupId ?? UNGROUPED_GROUP_ID,
    name: patch.name ?? '',
    pattern: patch.pattern ?? '重的',
    replacement: '仲的',
    isRegex: false,
    caseSensitive: true,
  });

describe('groups and rules', () => {
  test('addGroup creates a group with an increasing order', () => {
    const first = store().addGroup(null, '多音字');
    const second = store().addGroup(null, '音效');
    expect(first?.name).toBe('多音字');
    expect(second!.order).toBeGreaterThan(first!.order);
    expect(store().groups).toHaveLength(3);
  });

  test('a blank group name is rejected', () => {
    expect(store().addGroup(null, '   ')).toBeNull();
    expect(store().groups).toHaveLength(1);
  });

  test('addRule falls back to the pattern as the display name', () => {
    const created = addRule();
    expect(created?.name).toBe('重的');
    expect(created?.enabled).toBe(true);
  });

  test('addRule with an unknown group lands in Ungrouped', () => {
    expect(addRule({ groupId: 'nope' })?.groupId).toBe(UNGROUPED_GROUP_ID);
  });

  test('toggleRule flips one rule only', () => {
    const a = addRule({ pattern: 'A' })!;
    const b = addRule({ pattern: 'B' })!;
    store().toggleRule(null, a.id);
    const rules = store().rules;
    expect(rules.find((rule) => rule.id === a.id)!.enabled).toBe(false);
    expect(rules.find((rule) => rule.id === b.id)!.enabled).toBe(true);
  });

  test('setGroupRulesEnabled switches a whole group, leaving others alone', () => {
    const group = store().addGroup(null, 'G')!;
    addRule({ groupId: group.id, pattern: 'A' });
    addRule({ groupId: group.id, pattern: 'B' });
    addRule({ pattern: 'C' });

    store().setGroupRulesEnabled(null, group.id, false);
    expect(
      store()
        .rules.filter((rule) => rule.groupId === group.id)
        .every((rule) => !rule.enabled),
    ).toBe(true);
    expect(store().rules.find((rule) => rule.pattern === 'C')!.enabled).toBe(true);

    store().setGroupRulesEnabled(null, group.id, true);
    expect(
      store()
        .rules.filter((rule) => rule.groupId === group.id)
        .every((rule) => rule.enabled),
    ).toBe(true);
  });

  test('the compiled list mirrors the enabled rules', () => {
    addRule({ pattern: 'A' });
    const b = addRule({ pattern: 'B' })!;
    expect(store().compiled).toHaveLength(2);
    store().toggleRule(null, b.id);
    expect(store().compiled).toHaveLength(1);
  });

  test('reorderRules rewrites the order field inside one group', () => {
    const group = store().addGroup(null, 'G')!;
    const a = addRule({ groupId: group.id, pattern: 'A' })!;
    const b = addRule({ groupId: group.id, pattern: 'B' })!;
    store().reorderRules(null, group.id, [b.id, a.id]);
    const orders = new Map(store().rules.map((rule) => [rule.id, rule.order]));
    expect(orders.get(b.id)!).toBeLessThan(orders.get(a.id)!);
    expect(store().rules.find((rule) => rule.pattern === 'B')!.order).toBe(0);
  });

  test('the compiled list follows (group order, rule order), not the stored array', () => {
    useSettingsStore.getState().settings = {
      globalViewSettings: {
        ttsReplaceRules: {
          groups: [
            { id: 'gB', name: 'B', order: 0 },
            { id: 'gA', name: 'A', order: 1 },
            { id: UNGROUPED_GROUP_ID, name: 'Ungrouped', order: -1, system: true },
          ],
          rules: [
            {
              id: 'rA',
              groupId: 'gA',
              name: '',
              pattern: '重的',
              replacement: '轻的',
              isRegex: false,
              caseSensitive: true,
              enabled: true,
              order: 0,
            },
            {
              id: 'rB',
              groupId: 'gB',
              name: '',
              pattern: '重的 仲的',
              replacement: '重的仲的',
              isRegex: false,
              caseSensitive: true,
              enabled: true,
              order: 0,
            },
          ],
        },
      },
      setSettings: () => {},
      saveSettings: async () => {},
    } as never;
    store().load();
    // gB (order 0) speaks first even though rA sits first in the stored array.
    expect(store().compiled.map((item) => item.replacement)).toEqual(['重的仲的', '轻的']);
  });
});

describe('deleting', () => {
  test('deleting a group can move its rules to Ungrouped', () => {
    const group = store().addGroup(null, 'G')!;
    addRule({ groupId: group.id, pattern: 'A' });
    store().deleteGroup(null, group.id, 'move');
    expect(store().groups.some((item) => item.id === group.id)).toBe(false);
    expect(store().rules[0]!.groupId).toBe(UNGROUPED_GROUP_ID);
  });

  test('deleting a group can take its rules with it', () => {
    const group = store().addGroup(null, 'G')!;
    addRule({ groupId: group.id, pattern: 'A' });
    addRule({ pattern: 'B' });
    store().deleteGroup(null, group.id, 'delete');
    expect(store().rules.map((rule) => rule.pattern)).toEqual(['B']);
  });

  test('the built-in Ungrouped group cannot be deleted or renamed', () => {
    store().deleteGroup(null, UNGROUPED_GROUP_ID, 'delete');
    expect(store().groups.some((item) => item.id === UNGROUPED_GROUP_ID)).toBe(true);
    store().renameGroup(null, UNGROUPED_GROUP_ID, '新名字');
    expect(store().groups.find((item) => item.id === UNGROUPED_GROUP_ID)!.name).toBe('Ungrouped');
  });

  test('clearAll leaves exactly one empty Ungrouped group', () => {
    const group = store().addGroup(null, 'G')!;
    addRule({ groupId: group.id, pattern: 'A' });
    store().clearAll(null);
    expect(store().groups).toHaveLength(1);
    expect(store().groups[0]!.id).toBe(UNGROUPED_GROUP_ID);
    expect(store().rules).toHaveLength(0);
    expect(store().compiled).toHaveLength(0);
  });
});

describe('import', () => {
  const incoming: TTSReplaceRulesConfig = {
    groups: [
      { id: 'g-1', name: '多音字', order: 0 },
      { id: 'g-2', name: '音效', order: 1 },
    ],
    rules: [
      {
        id: 'r-1-0',
        groupId: 'g-1',
        name: '重的',
        pattern: '重的',
        replacement: '仲的',
        isRegex: false,
        caseSensitive: true,
        enabled: true,
        order: 0,
      },
      {
        id: 'r-2-0',
        groupId: 'g-2',
        name: '哈哈',
        pattern: '哈哈',
        replacement: '笑声',
        isRegex: false,
        caseSensitive: true,
        enabled: false,
        order: 0,
      },
    ],
  };

  test('merge adds groups and rules, keeping existing ones', () => {
    addRule({ pattern: '已存在' });
    const result = store().importConfig(null, incoming, 'merge');
    expect(result.groups).toBe(2);
    expect(result.rules).toBe(2);
    expect(store().groups).toHaveLength(3);
    expect(store().rules).toHaveLength(3);
    // The disabled flag travels with the rule.
    expect(store().rules.find((rule) => rule.pattern === '哈哈')!.enabled).toBe(false);
  });

  test('merge into an existing same-name group does not duplicate it', () => {
    const group = store().addGroup(null, '多音字')!;
    addRule({ groupId: group.id, pattern: '已有的' });
    const result = store().importConfig(null, incoming, 'merge');
    expect(result.groups).toBe(1);
    expect(store().groups.filter((item) => item.name === '多音字')).toHaveLength(1);
    expect(
      store()
        .rules.filter((rule) => rule.groupId === group.id)
        .map((rule) => rule.pattern)
        .sort(),
    ).toEqual(['已有的', '重的'].sort());
  });

  test('merge skips an identical pattern+replacement pair', () => {
    addRule({ pattern: '重的' });
    const result = store().importConfig(null, incoming, 'merge');
    // "重的" already exists, so only "哈哈" is added.
    expect(result.rules).toBe(1);
    expect(store().rules.filter((rule) => rule.pattern === '重的')).toHaveLength(1);
  });

  test('overwrite clears first', () => {
    addRule({ pattern: '旧的' });
    store().addGroup(null, '旧组');
    store().importConfig(null, incoming, 'overwrite');
    expect(
      store()
        .rules.map((rule) => rule.pattern)
        .sort(),
    ).toEqual(['哈哈', '重的'].sort());
    expect(
      store()
        .groups.map((group) => group.name)
        .sort(),
    ).toEqual(['Ungrouped', '多音字', '音效'].sort());
  });
});
