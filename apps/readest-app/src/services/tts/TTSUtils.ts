import { EDGE_RETIRED_VOICES } from '@/libs/edgeTTSRetiredVoices';
import { MULTILINGUAL_LANG, TTSVoice } from './types';
import {
  FAVORITE_VOICES_KEY as FAVORITES_STORAGE_KEY,
  PREFERRED_VOICES_KEY as PREFERENCES_STORAGE_KEY,
  readFavoriteVoices,
  stampVoiceKeys,
} from './voiceSyncState';

export class TTSUtils {
  private static readonly LOCAL_STORAGE_KEY = PREFERENCES_STORAGE_KEY;
  private static readonly PREFERRED_CLIENT_KEY = 'preferredClient';
  private static readonly FAVORITE_VOICES_KEY = FAVORITES_STORAGE_KEY;
  // The engine the reader falls back to when the chosen one is gone (an
  // imported engine removed, a package that no longer loads).
  static readonly FALLBACK_ENGINE = 'edge-tts';
  // Upstream #8731: Edge's retired voice ids read back as their successor.
  private static readonly EDGE_ENGINE = 'edge-tts';
  private static upgradeEdgeVoiceId(voiceId: string): string {
    return EDGE_RETIRED_VOICES[voiceId] ?? voiceId;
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
    const changed = [this.PREFERRED_CLIENT_KEY];
    if (language) {
      const key = `${this.PREFERRED_CLIENT_KEY}-${this.normalizeLanguage(language)}`;
      preferences[key] = engine;
      changed.push(key);
    }
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
    stampVoiceKeys('preference', changed);
  }

  static setPreferredVoice(engine: string, language: string, voiceId: string): void {
    if (!engine || !language || !voiceId) return;
    const preferences = this.getPreferences();
    const key = `${engine}-${this.normalizeLanguage(language)}`;
    preferences[key] = voiceId;
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
    stampVoiceKeys('preference', [key]);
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
  // Chrome on Android reports voice locales with an underscore (en_US) and
  // some system voices use chn/cmn for Chinese; normalize both to BCP 47.
  static normalizeVoiceLang(lang: string): string {
    return lang.replace(/_/g, '-').replace(/^(chn|cmn)(?=-|$)/i, 'zh');
  }

  static forgetEngine(engine: string, fallbackEngine: string = this.FALLBACK_ENGINE): void {
    if (!engine) return;
    const preferences = this.getPreferences();
    let changed = false;
    const removed: string[] = [];
    const repointed: string[] = [];
    for (const key of Object.keys(preferences)) {
      const namesEngine =
        key === this.PREFERRED_CLIENT_KEY || key.startsWith(`${this.PREFERRED_CLIENT_KEY}-`)
          ? preferences[key] === engine
          : key.startsWith(`${engine}-`);
      if (!namesEngine) continue;
      if (key.startsWith(`${engine}-`)) {
        // That engine's voice ids mean nothing to another engine.
        delete preferences[key];
        removed.push(key);
      } else {
        preferences[key] = fallbackEngine;
        repointed.push(key);
      }
      changed = true;
    }
    if (changed) {
      localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
      stampVoiceKeys('preference', removed, { deleted: true });
      stampVoiceKeys('preference', repointed);
    }
  }

  // A language's default voice, set in Settings: its engine for that language
  // only, leaving the other languages and the global engine as they are.
  static setDefaultVoice(engine: string, language: string, voiceId: string): void {
    if (!engine || !language || !voiceId) return;
    const preferences = this.getPreferences();
    const lang = this.normalizeLanguage(language);
    const clientKey = `${this.PREFERRED_CLIENT_KEY}-${lang}`;
    const voiceKey = `${engine}-${lang}`;
    preferences[clientKey] = engine;
    preferences[voiceKey] = voiceId;
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
    stampVoiceKeys('preference', [clientKey, voiceKey]);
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

  // A voice id is only unique within its engine, so a favorite is kept as
  // "engine:voiceId".
  static favoriteVoiceKey(engine: string, voiceId: string): string {
    return `${engine}:${voiceId}`;
  }

  static getFavoriteVoices(): string[] {
    // Upstream #8731 upgrades retired Edge ids; keep FALLBACK_ENGINE as a
    // separate constant for the import-engine fallback (local改造).
    try {
      const stored = JSON.parse(localStorage.getItem(this.FAVORITE_VOICES_KEY) ?? '[]');
      if (!Array.isArray(stored)) return [];
      const edgePrefix = this.favoriteVoiceKey(this.EDGE_ENGINE, '');
      const keys = stored
        .filter((key): key is string => typeof key === 'string')
        .map((key) =>
          key.startsWith(edgePrefix)
            ? edgePrefix + this.upgradeEdgeVoiceId(key.slice(edgePrefix.length))
            : key,
        );
      return [...new Set(keys)];
    } catch {
      return [];
    }
  }

  // Returns whether the voice is a favorite afterwards.
  static toggleFavoriteVoice(engine: string, voiceId: string): boolean {
    const key = this.favoriteVoiceKey(engine, voiceId);
    const favorites = readFavoriteVoices();
    const isFavorite = !favorites.includes(key);
    const next = isFavorite ? [...favorites, key] : favorites.filter((k) => k !== key);
    try {
      localStorage.setItem(this.FAVORITE_VOICES_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: nothing changed.
      return !isFavorite;
    }
    // A removal has to be able to beat the copy on another device, so it is
    // stamped as a decision too (see voiceSyncState).
    stampVoiceKeys('favorite', [key], { deleted: !isFavorite });
    return isFavorite;
  }

  private static getPreferences(): Record<string, string> {
    const storedPreferences = localStorage.getItem(this.LOCAL_STORAGE_KEY);
    const preferences: Record<string, string> = storedPreferences
      ? JSON.parse(storedPreferences)
      : {};
    for (const [key, value] of Object.entries(preferences)) {
      if (key.startsWith(`${this.EDGE_ENGINE}-`)) preferences[key] = this.upgradeEdgeVoiceId(value);
    }
    return preferences;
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
