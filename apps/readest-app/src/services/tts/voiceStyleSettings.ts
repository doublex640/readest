// Per-voice style options for providers whose voices support speaking styles
// (currently the imported voice engines that report a style catalog). Kept in
// localStorage so they survive restarts; the provider reads them at synthesis
// time and feeds them into its cacheScope, so a changed style never replays
// audio made under the old one.

import type { TTSVoice, TTSVoicesGroup } from './types';
import { voicePluginRegistry } from './voicePlugin/pluginRegistry';

export interface VoiceStyleOption {
  code: string;
  label: string;
}

export interface VoiceStyleOptions {
  // 'Default' or a style code (e.g. 'cheerful').
  style: string;
  // Style strength as a decimal string; '1.0' is the style's natural strength.
  styleDegree: string;
}

// The catalog and persistence contract shared by every voice-list host: the
// reader's voice picker and the settings voice library must offer exactly the
// same styles for a voice, and write to the same per-voice options.
export interface VoiceStyleSettings {
  getStyles: (group: TTSVoicesGroup, voice: TTSVoice) => readonly VoiceStyleOption[] | null;
  getDegrees: (group: TTSVoicesGroup, voice: TTSVoice) => readonly VoiceStyleOption[] | null;
  getOptions: (voiceId: string) => VoiceStyleOptions | null;
  setOption: (voiceId: string, patch: Partial<VoiceStyleOptions>) => void;
}

// One settings object per host. Imported engines carry their own style
// catalog through getVoiceStyles / getVoiceStyleDegrees; built-in engines have
// none, so their voices get no style UI.
export const createVoiceStyleSettings = (): VoiceStyleSettings => ({
  getStyles: (group, voice) => {
    if (!group.engine) return null;
    const styles = voicePluginRegistry.get(group.engine)?.getVoiceStyles?.(voice.id);
    return styles?.map(([code, label]) => ({ code, label })) ?? null;
  },
  getDegrees: (group, _voice) => {
    if (!group.engine) return null;
    const degrees = voicePluginRegistry.get(group.engine)?.getVoiceStyleDegrees?.();
    return degrees?.map(([code, label]) => ({ code, label })) ?? null;
  },
  getOptions: getVoiceStyleOptions,
  setOption: setVoiceStyleOptions,
});

const STORAGE_KEY = 'ttsVoiceStyleOptions';

const read = (): Record<string, VoiceStyleOptions> => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? (JSON.parse(stored) as Record<string, VoiceStyleOptions>) : {};
  } catch {
    return {};
  }
};

export const getVoiceStyleOptions = (voiceId: string): VoiceStyleOptions | null =>
  read()[voiceId] ?? null;

// Merges the patch into the voice's options; both values at their defaults
// clears the entry, so the voice reads with its natural settings again and
// every consumer agrees on what "unset" looks like.
export const setVoiceStyleOptions = (voiceId: string, patch: Partial<VoiceStyleOptions>): void => {
  const all = read();
  const next: VoiceStyleOptions = {
    style: 'Default',
    styleDegree: '1.0',
    ...all[voiceId],
    ...patch,
  };
  if (next.style === 'Default' && next.styleDegree === '1.0') {
    delete all[voiceId];
  } else {
    all[voiceId] = next;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
};
