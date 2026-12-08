// Per-voice style options for providers whose voices support speaking styles
// (currently the imported voice engines that report a style catalog). Kept in
// localStorage so they survive restarts; the provider reads them at synthesis
// time and feeds them into its cacheScope, so a changed style never replays
// audio made under the old one.

import { eventDispatcher } from '@/utils/event';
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
  // Heading for the degree select: the engine's own name for it when it uses
  // the slot for something other than style strength (语速).
  getDegreesLabel: (group: TTSVoicesGroup) => string | null;
  getOptions: (voiceId: string) => VoiceStyleOptions | null;
  setOption: (voiceId: string, patch: Partial<VoiceStyleOptions>) => void;
}

// All voice search fields match the style labels too, so e.g. "品质拟人"
// finds every voice whose engine offers that speaking style. Returns an empty
// array for engines without a catalog (built-ins), keeping the caller's match
// a plain string test. Labels are the same ones the picker shows, after the
// native-Default move and duplicate renumbering below.
export const styleLabelsOf = (
  settings: VoiceStyleSettings | null | undefined,
  group: TTSVoicesGroup,
  voice: TTSVoice,
): string[] => settings?.getStyles(group, voice)?.map((style) => style.label) ?? [];

// One settings object per host. Imported engines carry their own style
// catalog through getVoiceStyles / getVoiceStyleDegrees; built-in engines have
// none, so their voices get no style UI.
export const createVoiceStyleSettings = (): VoiceStyleSettings => ({
  getStyles: (group, voice) => {
    if (!group.engine) return null;
    const styles = voicePluginRegistry.get(group.engine)?.getVoiceStyles?.(voice.id);
    if (!styles) return null;
    const options = styles.map(([code, label]) => ({ code, label }));
    // A style's code is the synthesis parameter and must never change. Only
    // the display label and ordering are adjusted here.
    // Some catalogs (e.g. 讯飞) ship two options labelled 默认: the engine's
    // native voice (code 'Default') and a catalog style with its own code.
    // Number them so the user can tell them apart; the codes stay untouched.
    const defaultCount = options.filter((style) => style.label === '默认').length;
    if (defaultCount > 1) {
      let slot = 2;
      for (const style of options) {
        if (style.label !== '默认') continue;
        // The engine-native 'Default' always takes the first slot.
        style.label = style.code === 'Default' ? '风格1' : `风格${slot++}`;
      }
    }
    // All engines: lead with the native 'Default' option wherever it was in
    // the catalog, so the natural voice is the first choice in the menu.
    const native = options.findIndex((style) => style.code === 'Default');
    if (native > 0) {
      const [item] = options.splice(native, 1);
      options.unshift(item!);
    }
    return options;
  },
  getDegrees: (group, _voice) => {
    if (!group.engine) return null;
    const degrees = voicePluginRegistry.get(group.engine)?.getVoiceStyleDegrees?.();
    return degrees?.map(([code, label]) => ({ code, label })) ?? null;
  },
  getDegreesLabel: (group) => {
    if (!group.engine) return null;
    return voicePluginRegistry.get(group.engine)?.styleDegreeLabel ?? null;
  },
  getOptions: getVoiceStyleOptions,
  setOption: setVoiceStyleOptions,
});

const STORAGE_KEY = 'ttsVoiceStyleOptions';

// Fired after a style/strength is written. A running session has already
// preloaded audio synthesised under the previous style, so the style by itself
// does not change what is being heard — the reader must re-apply the voice to
// drop those preloads and synthesise again. The event carries the voice id so
// only the voice actually speaking is restarted (see useTTSControl).
export const TTS_VOICE_STYLE_CHANGED = 'tts-voice-style-changed';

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
  const before = all[voiceId];
  if (next.style === 'Default' && next.styleDegree === '1.0') {
    delete all[voiceId];
  } else {
    all[voiceId] = next;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  // Only announce a real change: toggling a select back to its current value
  // must not restart the voice the reader is listening to.
  if (before?.style !== next.style || before?.styleDegree !== next.styleDegree) {
    void eventDispatcher.dispatch(TTS_VOICE_STYLE_CHANGED, { voiceId });
  }
};
