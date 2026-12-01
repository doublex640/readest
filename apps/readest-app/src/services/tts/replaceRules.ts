// TTS-only text replacement: a flat, ordered list of "find → replace" rewrites
// applied to the spoken copy of a paragraph right before synthesis.
//
// Design notes:
// - Rewrites never touch the rendered document: they run on the SSML block the
//   reader is about to speak, so the page text, highlights and CFIs stay put.
//   The mark ranges are carried by foliate, not by the rewritten strings, so a
//   rewritten word only loses word-level highlight alignment — the collector in
//   wordHighlight.ts already skips unmatched boundary words.
// - Application is sequential: every rule sees the previous rule's output.
// - Rules run per text node, never over the raw SSML string, so a pattern can
//   never eat a tag, an attribute or a <mark name>. A match that spans two
//   nodes (a word split by <span>) is not matched — the same limitation the
//   proofread rules have.
// - A bad regular expression is skipped, never allowed to break the paragraph.

import type { TTSReplaceGroup, TTSReplaceRule, TTSReplaceRulesConfig } from '@/types/book';

export const UNGROUPED_GROUP_ID = 'ungrouped';
export const UNGROUPED_GROUP_NAME = 'Ungrouped';

export interface CompiledReplaceRule {
  re: RegExp;
  replacement: string;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// For a literal (non-regex) rule the replacement is literal too: `$&` and `$1`
// must not be read as back-references. Kotlin's String.replace in the Android
// app this feature is modelled on behaves the same way.
const escapeReplacement = (text: string): string => text.replace(/\$/g, '$$$$');

export const compileReplaceRule = (rule: TTSReplaceRule): CompiledReplaceRule | null => {
  if (!rule.pattern) return null;
  const flags = `g${rule.caseSensitive === false ? 'i' : ''}`;
  const source = rule.isRegex ? rule.pattern : escapeRegExp(rule.pattern);
  try {
    return {
      re: new RegExp(source, flags),
      replacement: rule.isRegex ? rule.replacement : escapeReplacement(rule.replacement),
    };
  } catch {
    // An invalid pattern must not take the whole paragraph down.
    return null;
  }
};

export const compileReplaceRules = (rules: TTSReplaceRule[]): CompiledReplaceRule[] =>
  rules
    .filter((rule) => rule.enabled && rule.pattern)
    .map(compileReplaceRule)
    .filter((rule): rule is CompiledReplaceRule => rule !== null);

// The spoken sequence must match what the settings page shows: groups sorted
// with the system bucket last regardless of its order value, then each group's
// rules by their order field. The stored rules array is merely insertion order
// (and TTSServer merges can interleave groups), so compile from this canonical
// sequence rather than the raw array.
export const sortRulesForCompile = (
  groups: TTSReplaceGroup[],
  rules: TTSReplaceRule[],
): TTSReplaceRule[] => {
  if (rules.length === 0) return rules;
  const orderedGroups = [...groups].sort((a, b) => {
    if (!!a.system !== !!b.system) return a.system ? 1 : -1;
    return a.order - b.order;
  });
  const rank = new Map(orderedGroups.map((group, index) => [group.id, index]));
  const groupRank = (rule: TTSReplaceRule): number =>
    rank.get(rule.groupId) ?? orderedGroups.length;
  return [...rules].sort((a, b) => groupRank(a) - groupRank(b) || a.order - b.order);
};

export const applyRulesToText = (text: string, rules: CompiledReplaceRule[]): string => {
  let out = text;
  for (const rule of rules) {
    if (!out) break;
    try {
      // A fresh lastIndex per call: `g` regexes are stateful.
      rule.re.lastIndex = 0;
      out = out.replace(rule.re, rule.replacement);
    } catch {
      // Keep the previous output and move on.
    }
  }
  return out;
};

// Rewrite every text node of the SSML block. Returns the original string
// untouched when nothing matched, so the common case costs no re-serialization.
export const applyRulesToSSML = (ssml: string, rules: CompiledReplaceRule[]): string => {
  if (!ssml || rules.length === 0) return ssml;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(ssml, 'application/xml');
  } catch {
    return ssml;
  }
  if (!doc?.documentElement || doc.querySelector('parsererror')) return ssml;

  let changed = false;
  try {
    const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.nodeValue ?? '';
      if (!value) continue;
      const next = applyRulesToText(value, rules);
      if (next !== value) {
        node.nodeValue = next;
        changed = true;
      }
    }
  } catch {
    return ssml;
  }
  if (!changed) return ssml;

  try {
    // The serializer escapes &, < and > written by a replacement, so arbitrary
    // user text is safe to inject here.
    return new XMLSerializer().serializeToString(doc);
  } catch {
    return ssml;
  }
};

export const createEmptyConfig = (): TTSReplaceRulesConfig => ({
  groups: [{ id: UNGROUPED_GROUP_ID, name: UNGROUPED_GROUP_NAME, order: 0, system: true }],
  rules: [],
});

// Tolerates a config written by an older build, a hand-edited settings file or
// a sync peer: every field is optional on disk, and the Ungrouped bucket is
// always present.
export const normalizeReplaceConfig = (
  config: Partial<TTSReplaceRulesConfig> | null | undefined,
): TTSReplaceRulesConfig => {
  const groups: TTSReplaceGroup[] = Array.isArray(config?.groups)
    ? config!.groups
        .filter((group) => group && typeof group.id === 'string' && group.id)
        .map((group, index) => ({
          id: group.id,
          name:
            typeof group.name === 'string' && group.name.trim() ? group.name : UNGROUPED_GROUP_NAME,
          order: Number.isFinite(group.order) ? group.order : index,
          ...(group.system ? { system: true } : {}),
        }))
    : [];
  if (!groups.some((group) => group.id === UNGROUPED_GROUP_ID)) {
    groups.unshift({ id: UNGROUPED_GROUP_ID, name: UNGROUPED_GROUP_NAME, order: -1, system: true });
  }
  const known = new Set(groups.map((group) => group.id));

  const rules: TTSReplaceRule[] = Array.isArray(config?.rules)
    ? config!.rules
        .filter((rule) => rule && typeof rule.pattern === 'string' && rule.pattern)
        .map((rule, index) => ({
          id: typeof rule.id === 'string' && rule.id ? rule.id : `r-${index}`,
          groupId: known.has(rule.groupId) ? rule.groupId : UNGROUPED_GROUP_ID,
          name: typeof rule.name === 'string' ? rule.name : '',
          pattern: rule.pattern,
          replacement: typeof rule.replacement === 'string' ? rule.replacement : '',
          isRegex: !!rule.isRegex,
          caseSensitive: rule.caseSensitive !== false,
          enabled: rule.enabled !== false,
          order: Number.isFinite(rule.order) ? rule.order : index,
        }))
    : [];

  return { groups, rules };
};

// ---------------------------------------------------------------------------
// TTSServer interchange
//
// The Android app this feature mirrors stores its rules as
//   [{ "group": { "id": 1, "name": "...", "order": 0, "onExecution": 1 },
//      "list":  [{ "name": "...", "pattern": "...", "replacement": "...",
//                  "isRegex": true, "isEnabled": true, "order": 1,
//                  "sampleText": "" }] }]
// Import accepts that shape (and our own export, which is identical), so a
// backup file can be dropped straight in.
// ---------------------------------------------------------------------------

interface RawGroup {
  id?: number | string;
  name?: string;
  order?: number;
  onExecution?: number;
  system?: boolean;
}

interface RawRule {
  id?: number | string;
  groupId?: number | string;
  name?: string;
  pattern?: string;
  replacement?: string;
  isRegex?: boolean;
  isEnabled?: boolean;
  enabled?: boolean;
  caseSensitive?: boolean;
  order?: number;
  sampleText?: string;
}

interface RawGroupEntry {
  group?: RawGroup;
  list?: RawRule[];
}

export interface ImportedReplaceConfig {
  groups: TTSReplaceGroup[];
  rules: TTSReplaceRule[];
  groupCount: number;
  ruleCount: number;
}

export type ParseReplaceResult =
  | { ok: true; config: ImportedReplaceConfig }
  | { ok: false; error: string };

const toNumberId = (value: number | string | undefined, fallback: number): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return fallback;
};

export const parseReplaceRulesJson = (raw: string): ParseReplaceResult => {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Not valid JSON' };
  }
  if (!Array.isArray(data)) return { ok: false, error: 'Expected an array of groups' };

  const groups: TTSReplaceGroup[] = [];
  const rules: TTSReplaceRule[] = [];
  const seen = new Set<number>();

  data.forEach((entry, groupIndex) => {
    const item = (entry ?? {}) as RawGroupEntry;
    const rawGroup = item.group ?? {};
    const numericId = toNumberId(rawGroup.id, groupIndex + 1);
    // Two groups sharing an id in the source file would collide after mapping.
    const id = seen.has(numericId) ? numericId * 1000 + groupIndex : numericId;
    seen.add(id);
    const groupId = `g-${id}`;
    groups.push({
      id: groupId,
      name:
        typeof rawGroup.name === 'string' && rawGroup.name.trim()
          ? rawGroup.name.trim()
          : `Group ${groupIndex + 1}`,
      order: groupIndex,
    });

    const list = Array.isArray(item.list) ? item.list : [];
    list.forEach((rawRule, ruleIndex) => {
      const rule = (rawRule ?? {}) as RawRule;
      if (typeof rule.pattern !== 'string' || !rule.pattern) return;
      rules.push({
        id: `r-${id}-${ruleIndex}`,
        groupId,
        name: typeof rule.name === 'string' ? rule.name : '',
        pattern: rule.pattern,
        replacement: typeof rule.replacement === 'string' ? rule.replacement : '',
        isRegex: !!rule.isRegex,
        caseSensitive: rule.caseSensitive !== false,
        enabled: rule.enabled !== false && rule.isEnabled !== false,
        order: Number.isFinite(rule.order) ? (rule.order as number) : ruleIndex,
      });
    });
  });

  if (groups.length === 0) return { ok: false, error: 'No groups found' };
  return {
    ok: true,
    config: { groups, rules, groupCount: groups.length, ruleCount: rules.length },
  };
};

// Exported in the TTSServer shape so the file can be fed back into the Android
// app unchanged. `onExecution: 1` is the closer of its two stages: Readest
// rewrites a whole paragraph block, not a single sentence.
export const serializeReplaceRules = (
  groups: TTSReplaceGroup[],
  rules: TTSReplaceRule[],
): string => {
  const ordered = [...groups].sort((a, b) => a.order - b.order);
  const payload = ordered.map((group, groupIndex) => {
    const id = group.id === UNGROUPED_GROUP_ID ? 0 : groupIndex + 1;
    return {
      group: { id, name: group.name, order: groupIndex, onExecution: 1 },
      list: rules
        .filter((rule) => rule.groupId === group.id)
        .sort((a, b) => a.order - b.order)
        .map((rule, ruleIndex) => ({
          id: ruleIndex + 1,
          groupId: id,
          name: rule.name,
          pattern: rule.pattern,
          replacement: rule.replacement,
          isRegex: rule.isRegex,
          isEnabled: rule.enabled,
          caseSensitive: rule.caseSensitive,
          order: ruleIndex + 1,
          sampleText: '',
        })),
    };
  });
  return JSON.stringify(payload, null, 2);
};
