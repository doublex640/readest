import { MULTILINGUAL_LANG, TTSVoice } from './types';

export class TTSUtils {
  private static readonly LOCAL_STORAGE_KEY = 'ttsPreferredVoices';
  private static readonly PREFERRED_CLIENT_KEY = 'preferredClient';
  // The engine section last shown in a voice picker (Settings' voice library
  // and the reader's voice sheet share it), so leaving a page and coming back
  // keeps the engine in use instead of dropping back to "All".
  private static readonly VOICE_SECTION_KEY = 'ttsVoiceSection';
  // The engine the reader falls back to when the chosen one is gone (an
  // imported engine removed, a package that no longer loads).
  static readonly FALLBACK_ENGINE = 'edge-tts';

  static getSavedVoiceSection(): string {
    try {
      return localStorage.getItem(this.VOICE_SECTION_KEY) || '';
    } catch {
      return '';
    }
  }

  static setSavedVoiceSection(section: string): void {
    try {
      localStorage.setItem(this.VOICE_SECTION_KEY, section);
    } catch {
      // Storage may be blocked; the picker still works for this session.
    }
  }

  private static normalizeLanguage(language: string): string {
    if (!language) return 'n/a';
    return language.toLowerCase().slice(0, 2);
  }

  // The engine is remembered globally, and per language when one is given: a
  // language's own engine wins over the global one (see getPreferredClient).
  static setPreferredClient(engine: string, language?: string): void {
    if (!engine) return;
    const preferences = this.getPreferences();
    preferences[this.PREFERRED_CLIENT_KEY] = engine;
    if (language) {
      preferences[`${this.PREFERRED_CLIENT_KEY}-${this.normalizeLanguage(language)}`] = engine;
    }
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
  }

  static setPreferredVoice(engine: string, language: string, voiceId: string): void {
    if (!engine || !language || !voiceId) return;
    const preferences = this.getPreferences();
    const lang = this.normalizeLanguage(language);
    preferences[`${engine}-${lang}`] = voiceId;
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
  }

  static getPreferredClient(language?: string): string | null {
    const preferences = this.getPreferences();
    return (
      (language && this.getPreferredClientForLang(language)) ||
      preferences[this.PREFERRED_CLIENT_KEY] ||
      null
    );
  }

  static getPreferredClientForLang(language: string): string | null {
    const preferences = this.getPreferences();
    return preferences[`${this.PREFERRED_CLIENT_KEY}-${this.normalizeLanguage(language)}`] || null;
  }

  static getPreferredVoice(engine: string, language: string): string | null {
    const preferences = this.getPreferences();
    const lang = this.normalizeLanguage(language);
    return preferences[`${engine}-${lang}`] || null;
  }

  // Drop every preference that names `engine`. Called when a voice engine is
  // removed. A preference that selected the removed engine is REPOINTED, not
  // deleted: deleting it would let the global preference (often another engine
  // the reader had chosen before) take over, and the reader would silently
  // start speaking with a different engine than the fallback we promise.
  static forgetEngine(engine: string, fallbackEngine: string = this.FALLBACK_ENGINE): void {
    if (!engine) return;
    const preferences = this.getPreferences();
    let changed = false;
    for (const key of Object.keys(preferences)) {
      const namesEngine =
        key === this.PREFERRED_CLIENT_KEY || key.startsWith(`${this.PREFERRED_CLIENT_KEY}-`)
          ? preferences[key] === engine
          : key.startsWith(`${engine}-`);
      if (!namesEngine) continue;
      if (key.startsWith(`${engine}-`)) {
        // That engine's voice ids mean nothing to another engine.
        delete preferences[key];
      } else {
        preferences[key] = fallbackEngine;
      }
      changed = true;
    }
    if (changed) {
      localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
    }
  }

  // A language's default voice, set in Settings: its engine for that language
  // only, leaving the other languages and the global engine as they are.
  static setDefaultVoice(engine: string, language: string, voiceId: string): void {
    if (!engine || !language || !voiceId) return;
    const preferences = this.getPreferences();
    const lang = this.normalizeLanguage(language);
    preferences[`${this.PREFERRED_CLIENT_KEY}-${lang}`] = engine;
    preferences[`${engine}-${lang}`] = voiceId;
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
  }

  // The voice a language is read with when one was chosen: the language's
  // engine (else the global one) and its voice for the language, or the
  // multilingual voice it reads every language with.
  static getDefaultVoice(language: string): { engine: string; voiceId: string } | null {
    const engine = this.getPreferredClient(language);
    if (!engine) return null;
    const voiceId =
      this.getPreferredVoice(engine, language) ?? this.getPreferredVoice(engine, MULTILINGUAL_LANG);
    return voiceId ? { engine, voiceId } : null;
  }

  private static getPreferences(): Record<string, string> {
    const storedPreferences = localStorage.getItem(this.LOCAL_STORAGE_KEY);
    return storedPreferences ? JSON.parse(storedPreferences) : {};
  }

  // Sorts voices matching the given locale (e.g. 'en-GB') before the rest,
  // falling back to sortVoicesFunc, so region-relevant voices stay on top
  // while the overall voice set remains the same for every region variant.
  static sortVoicesPreferLocaleFunc(locale: string): (a: TTSVoice, b: TTSVoice) => number {
    const normalizedLocale = locale.toLowerCase();
    return (a: TTSVoice, b: TTSVoice): number => {
      if (normalizedLocale) {
        const aMatches = a.lang.toLowerCase().startsWith(normalizedLocale);
        const bMatches = b.lang.toLowerCase().startsWith(normalizedLocale);
        if (aMatches !== bMatches) return aMatches ? -1 : 1;
      }
      return TTSUtils.sortVoicesFunc(a, b);
    };
  }

  static sortVoicesFunc(a: TTSVoice, b: TTSVoice): number {
    const aRegion = a.lang.split('-')[1] || '';
    const bRegion = b.lang.split('-')[1] || '';
    if (aRegion === bRegion) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    }
    if (aRegion === 'CN') return -1;
    if (bRegion === 'CN') return 1;
    if (aRegion === 'TW') return -1;
    if (bRegion === 'TW') return 1;
    if (aRegion === 'HK') return -1;
    if (bRegion === 'HK') return 1;
    if (aRegion === 'US') return -1;
    if (bRegion === 'US') return 1;
    if (aRegion === 'GB') return -1;
    if (bRegion === 'GB') return 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  }
}
