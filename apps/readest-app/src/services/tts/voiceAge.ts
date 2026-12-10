// LOCAL CUSTOMIZATION (not upstream): voice age bands.

import type { TTSRoleAge } from '@/types/book';
import table from './voiceAgeTable.json';

// The reference plugin tags most Chinese voices with one of four age bands.
// Rather than tagging them again, the table is generated once from that
// plugin's own voice catalogs (`voiceAgeTable.json`, keyed
// `<engineId>|<voiceUri>`) and read here. Engines it does not cover — Edge has
// no age data at all — simply resolve to '', and a pool entry can be given an
// age by hand.
const AGE_TABLE = table as Record<string, string>;

export const VOICE_AGES: TTSRoleAge[] = ['child', 'youth', 'middle', 'elder'];

const AGE_SET = new Set<string>(VOICE_AGES);

/** The catalog age for one voice, or '' when the engine does not say. */
export const voiceAgeOf = (engineId: string, voiceUri: string): TTSRoleAge => {
  if (!engineId || !voiceUri) return '';
  const age = AGE_TABLE[`${engineId}|${voiceUri}`];
  return age && AGE_SET.has(age) ? (age as TTSRoleAge) : '';
};

export const normalizeVoiceAge = (value: unknown): TTSRoleAge => {
  const age = String(value ?? '').trim();
  return age && AGE_SET.has(age) ? (age as TTSRoleAge) : '';
};

// A character's age comes back from the model in Chinese (the prompt names the
// four bands in Chinese), while a voice's age is stored as the code. Both have
// to collapse to the same four values, otherwise an assigned role can never be
// matched against the pool: this table is the one place that translation lives.
const AGE_WORDS: Record<string, TTSRoleAge> = {
  child: 'child',
  孩子: 'child',
  儿童: 'child',
  小孩: 'child',
  孩童: 'child',
  youth: 'youth',
  青年: 'youth',
  少年: 'youth',
  青少年: 'youth',
  年轻人: 'youth',
  middle: 'middle',
  中年: 'middle',
  中年人: 'middle',
  壮年: 'middle',
  elder: 'elder',
  老年: 'elder',
  老人: 'elder',
  老者: 'elder',
  年迈: 'elder',
};

/** A character's age band from a model answer (Chinese word or code), or ''. */
export const normalizeRoleAge = (value: unknown): TTSRoleAge => {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  return text ? (AGE_WORDS[text] ?? '') : '';
};

/** Translation key for an age band; '' when unknown. */
export const VOICE_AGE_LABEL: Record<string, string> = {
  child: 'Child',
  youth: 'Young Adult',
  middle: 'Middle-aged',
  elder: 'Elderly',
};
