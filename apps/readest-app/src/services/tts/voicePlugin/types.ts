// An imported voice engine is one `.rvoice` package: a zip holding
// `manifest.json` and `provider.js`. The manifest is the identity every
// persisted preference and cache namespace keys off, so its `id` is a
// migration surface: renaming one after release orphans both.

import type { BaseDir } from '@/types/system';
import type { SpeechProvider } from '../providers/types';

// Bumped only when the package layout changes in a way older readers cannot
// read; a reader refuses formats it does not know instead of guessing.
export const VOICE_PLUGIN_FORMAT = 1;
export const VOICE_PLUGIN_EXTENSION = '.rvoice';
// Packages live under the app's data dir, beside settings, so a reinstall of
// the binary keeps them and a backup of the data dir carries them along.
export const VOICE_PLUGIN_BASE: BaseDir = 'Data';
export const VOICE_PLUGIN_DIR = 'TTSPlugins';

// What the settings sheet can render for one configuration field. Deliberately
// small: every extra type is another branch the sheet has to get right, and a
// plugin that needs something exotic can put it in a 'text' field.
export type VoicePluginConfigType = 'text' | 'secret' | 'number' | 'select';

/**
 * One user-supplied setting (login cookie, API key, server URL). Declared in
 * the manifest rather than reported by the engine, so the sheet still works
 * when the package fails to load — which is exactly when its credentials are
 * most likely to need fixing.
 */
export interface VoicePluginConfigField {
  /** Identifies the value; `api.getConfig(key)` reads it back. */
  key: string;
  label: string;
  /** `secret` masks the input; `select` needs `options`. */
  type?: VoicePluginConfigType;
  hint?: string;
  placeholder?: string;
  required?: boolean;
  /** For cookies and other long values: a textarea instead of one line. */
  multiline?: boolean;
  default?: string;
  /** `select` choices as [value, label]. */
  options?: [string, string][];
  /**
   * When set, the field grows a sign-in button: the sheet opens this page in
   * the in-app browser and reads the cookie store back into the field after
   * the user closes it.
   */
  loginUrl?: string;
}

export interface VoicePluginManifest {
  format: number;
  /** Stable engine id. Persisted voice choices and cache keys embed it. */
  id: string;
  /** Engine name shown as a voice-group header. */
  name: string;
  version: string;
  /** The app version the package was built for; older readers refuse it. */
  minAppVersion?: string;
  description?: string;
  /** Settings this package needs before its engine can speak. */
  config?: VoicePluginConfigField[];
}

export interface VoicePluginRecord {
  id: string;
  name: string;
  version: string;
  minAppVersion?: string;
  description?: string;
  /** Path relative to VOICE_PLUGIN_BASE: `TTSPlugins/<id>/package.rvoice`. */
  path: string;
  importedAt: number;
  disabled?: boolean;
  /**
   * The manifest's `config` as of the last successful read, cached here so the
   * settings sheet can offer the fields even when the package currently fails
   * to load (`error` below). Schema only — values live in their own store and
   * never travel with the record.
   */
  configFields?: VoicePluginConfigField[];
  /** Set when the package failed to load; the picker then hides the engine. */
  error?: string;
}

export interface LoadedVoicePlugin {
  manifest: VoicePluginManifest;
  provider: SpeechProvider;
}

// A package that cannot be used, with a message fit for a toast.
export class VoicePluginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoicePluginError';
  }
}

// Ids the built-in engines already own: a package taking one of them would
// hijack a persisted choice or a cache namespace.
export const RESERVED_VOICE_ENGINE_IDS = new Set([
  'edge-tts',
  'readest-tts',
  'custom-tts',
  'web-speech',
  'native-tts',
  'media-overlay',
]);
