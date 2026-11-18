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
