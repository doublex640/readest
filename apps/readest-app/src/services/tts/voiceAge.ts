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

/** Translation key for an age band; '' when unknown. */
export const VOICE_AGE_LABEL: Record<string, string> = {
  child: 'Child',
  youth: 'Young Adult',
  middle: 'Middle-aged',
  elder: 'Elderly',
};
