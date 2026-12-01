import { create } from 'zustand';
import type { EnvConfigType } from '@/services/environment';
import type { TTSReplaceGroup, TTSReplaceRule, TTSReplaceRulesConfig } from '@/types/book';
import { useSettingsStore } from './settingsStore';
import {
  UNGROUPED_GROUP_ID,
  compileReplaceRules,
  createEmptyConfig,
  normalizeReplaceConfig,
  sortRulesForCompile,
  type CompiledReplaceRule,
} from '@/services/tts/replaceRules';

export type ReplaceImportMode = 'overwrite' | 'merge';

export interface ReplaceRuleInput {
  groupId: string;
  name: string;
  pattern: string;
  replacement: string;
  isRegex: boolean;
  caseSensitive: boolean;
}

const nextOrder = (items: { order: number }[]): number =>
  items.length === 0 ? 0 : Math.max(...items.map((item) => item.order)) + 1;

const readConfig = (): TTSReplaceRulesConfig =>
  normalizeReplaceConfig(useSettingsStore.getState().settings?.globalViewSettings?.ttsReplaceRules);

const persist = (envConfig: EnvConfigType | null, config: TTSReplaceRulesConfig): void => {
  if (!envConfig) return;
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  const next = {
    ...settings,
    globalViewSettings: { ...settings.globalViewSettings, ttsReplaceRules: config },
  };
  setSettings(next);
  void saveSettings(envConfig, next);
};

interface TTSReplaceState {
  groups: TTSReplaceGroup[];
  rules: TTSReplaceRule[];
  // Compiled enabled rules, rebuilt on every write so the speech pipeline never
  // re-compiles a thousand regular expressions per paragraph.
  compiled: CompiledReplaceRule[];
  loaded: boolean;

  load: () => void;

  addGroup: (envConfig: EnvConfigType | null, name: string) => TTSReplaceGroup | null;
  renameGroup: (envConfig: EnvConfigType | null, id: string, name: string) => void;
  deleteGroup: (envConfig: EnvConfigType | null, id: string, mode: 'move' | 'delete') => void;
  reorderGroups: (envConfig: EnvConfigType | null, orderedIds: string[]) => void;

  addRule: (envConfig: EnvConfigType | null, input: ReplaceRuleInput) => TTSReplaceRule | null;
  updateRule: (
    envConfig: EnvConfigType | null,
    id: string,
    patch: Partial<ReplaceRuleInput> & { enabled?: boolean },
  ) => void;
  deleteRule: (envConfig: EnvConfigType | null, id: string) => void;
  toggleRule: (envConfig: EnvConfigType | null, id: string) => void;
  reorderRules: (envConfig: EnvConfigType | null, groupId: string, orderedIds: string[]) => void;

  setGroupRulesEnabled: (
    envConfig: EnvConfigType | null,
    groupId: string,
    enabled: boolean,
  ) => void;

  clearAll: (envConfig: EnvConfigType | null) => void;
  importConfig: (
    envConfig: EnvConfigType | null,
    incoming: TTSReplaceRulesConfig,
    mode: ReplaceImportMode,
  ) => { groups: number; rules: number };

  getCompiled: () => CompiledReplaceRule[];
}

const apply = (
  set: (partial: Partial<TTSReplaceState>) => void,
  envConfig: EnvConfigType | null,
  config: TTSReplaceRulesConfig,
  save = true,
): void => {
  set({
    groups: config.groups,
    rules: config.rules,
    // Compile in the canonical (group order, rule order) sequence the settings
    // page displays, not the raw insertion order of the stored array.
    compiled: compileReplaceRules(sortRulesForCompile(config.groups, config.rules)),
    loaded: true,
  });
  if (save) persist(envConfig, config);
};

export const useTTSReplaceStore = create<TTSReplaceState>((set, get) => ({
  groups: [],
  rules: [],
  compiled: [],
  loaded: false,

  load: () => {
    const config = readConfig();
    set({
      groups: config.groups,
      rules: config.rules,
      compiled: compileReplaceRules(sortRulesForCompile(config.groups, config.rules)),
      loaded: true,
    });
  },

  addGroup: (envConfig, name) => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const { groups, rules } = get();
    const group: TTSReplaceGroup = {
      id: `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      order: nextOrder(groups.filter((item) => item.id !== UNGROUPED_GROUP_ID)),
    };
    apply(set, envConfig, { groups: [...groups, group], rules });
    return group;
  },

  renameGroup: (envConfig, id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const { groups, rules } = get();
    if (groups.some((group) => group.id === id && group.system)) return;
    apply(set, envConfig, {
      groups: groups.map((group) => (group.id === id ? { ...group, name: trimmed } : group)),
      rules,
    });
  },

  deleteGroup: (envConfig, id, mode) => {
    const { groups, rules } = get();
    const target = groups.find((group) => group.id === id);
    if (!target || target.system) return;
    const remaining = groups.filter((group) => group.id !== id);
    const nextRules =
      mode === 'delete'
        ? rules.filter((rule) => rule.groupId !== id)
        : rules.map((rule) =>
            rule.groupId === id ? { ...rule, groupId: UNGROUPED_GROUP_ID } : rule,
          );
    apply(set, envConfig, { groups: remaining, rules: nextRules });
  },

  reorderGroups: (envConfig, orderedIds) => {
    const { groups, rules } = get();
    const rank = new Map(orderedIds.map((id, index) => [id, index]));
    const nextGroups = groups.map((group) => ({
      ...group,
      order: rank.has(group.id) ? rank.get(group.id)! : group.order,
    }));
    apply(set, envConfig, { groups: nextGroups, rules });
  },

  addRule: (envConfig, input) => {
    const pattern = input.pattern.trim();
    if (!pattern) return null;
    const { groups, rules } = get();
    const groupId = groups.some((group) => group.id === input.groupId)
      ? input.groupId
      : UNGROUPED_GROUP_ID;
    const siblings = rules.filter((rule) => rule.groupId === groupId);
    const rule: TTSReplaceRule = {
      id: `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      groupId,
      name: input.name.trim() || pattern,
      pattern,
      replacement: input.replacement,
      isRegex: input.isRegex,
      caseSensitive: input.caseSensitive,
      enabled: true,
      order: nextOrder(siblings),
    };
    apply(set, envConfig, { groups, rules: [...rules, rule] });
    return rule;
  },

  updateRule: (envConfig, id, patch) => {
    const { groups, rules } = get();
    const nextRules = rules
      .map((rule) => {
        if (rule.id !== id) return rule;
        const next: TTSReplaceRule = { ...rule, ...patch };
        if (patch.pattern !== undefined) next.pattern = patch.pattern.trim();
        if (patch.name !== undefined) next.name = patch.name.trim() || next.pattern;
        if (patch.groupId !== undefined && !groups.some((group) => group.id === patch.groupId)) {
          next.groupId = rule.groupId;
        }
        return next;
      })
      .filter((rule) => rule.pattern.length > 0);
    apply(set, envConfig, { groups, rules: nextRules });
  },

  deleteRule: (envConfig, id) => {
    const { groups, rules } = get();
    apply(set, envConfig, { groups, rules: rules.filter((rule) => rule.id !== id) });
  },

  toggleRule: (envConfig, id) => {
    const { groups, rules } = get();
    apply(set, envConfig, {
      groups,
      rules: rules.map((rule) => (rule.id === id ? { ...rule, enabled: !rule.enabled } : rule)),
    });
  },

  reorderRules: (envConfig, groupId, orderedIds) => {
    const { groups, rules } = get();
    const rank = new Map(orderedIds.map((id, index) => [id, index]));
    apply(set, envConfig, {
      groups,
      rules: rules.map((rule) =>
        rule.groupId === groupId && rank.has(rule.id)
          ? { ...rule, order: rank.get(rule.id)! }
          : rule,
      ),
    });
  },

  setGroupRulesEnabled: (envConfig, groupId, enabled) => {
    const { groups, rules } = get();
    apply(set, envConfig, {
      groups,
      rules: rules.map((rule) => (rule.groupId === groupId ? { ...rule, enabled } : rule)),
    });
  },

  clearAll: (envConfig) => {
    apply(set, envConfig, createEmptyConfig());
  },

  importConfig: (envConfig, incoming, mode) => {
    const current = mode === 'overwrite' ? createEmptyConfig() : get();
    const groups = [...current.groups];
    const rules = [...current.rules];

    let addedGroups = 0;
    let addedRules = 0;

    for (const incomingGroup of incoming.groups) {
      // Merge by name: re-importing a backup should top up the same bucket
      // rather than create a second "多音字".
      const existing =
        groups.find((group) => group.name === incomingGroup.name) ??
        groups.find((group) => group.id === incomingGroup.id);
      let groupId: string;
      if (existing) {
        groupId = existing.id;
      } else {
        groupId = `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        groups.push({
          id: groupId,
          name: incomingGroup.name,
          order: nextOrder(groups.filter((group) => group.id !== UNGROUPED_GROUP_ID)),
        });
        addedGroups += 1;
      }

      for (const incomingRule of incoming.rules.filter(
        (rule) => rule.groupId === incomingGroup.id,
      )) {
        const duplicate = rules.some(
          (rule) =>
            rule.pattern === incomingRule.pattern &&
            rule.replacement === incomingRule.replacement &&
            rule.isRegex === incomingRule.isRegex,
        );
        if (duplicate) continue;
        rules.push({
          ...incomingRule,
          id: `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          groupId,
          order: nextOrder(rules),
        });
        addedRules += 1;
      }
    }

    apply(set, envConfig, { groups, rules });
    return { groups: addedGroups, rules: addedRules };
  },

  getCompiled: () => get().compiled,
}));

// The speech pipeline needs the compiled rules before it speaks, whether or not
// the settings page was ever opened in this session.
export const ensureTTSReplaceRulesLoaded = (): void => {
  const state = useTTSReplaceStore.getState();
  if (!state.loaded) state.load();
};

export const getCompiledReplaceRules = (): CompiledReplaceRule[] => {
  ensureTTSReplaceRulesLoaded();
  return useTTSReplaceStore.getState().compiled;
};
