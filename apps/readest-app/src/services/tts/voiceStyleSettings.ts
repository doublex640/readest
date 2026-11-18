// Per-voice style options for providers whose voices support speaking styles
// (currently Microsoft Translator only). Kept in localStorage so they survive
// restarts; the provider reads them at synthesis time and feeds them into its
// cacheScope, so a changed style never replays audio made under the old one.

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
