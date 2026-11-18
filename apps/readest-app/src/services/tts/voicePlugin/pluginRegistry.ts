// One in-memory table of loaded plugin engines, shared by both consumers:
// the settings voice library (what the picker lists) and the reader's TTS
// controller (what actually synthesizes). Keeping a single table is what makes
// a plugin behave exactly like a built-in engine in both places.

import type { SpeechProvider } from '../providers/types';
import type { LoadedVoicePlugin } from './types';

class VoicePluginRegistry {
  readonly #plugins = new Map<string, LoadedVoicePlugin>();
  // Bumped on every change so callers that cache derived lists (voice
  // libraries, per-controller client sets) can tell they are stale.
  #generation = 0;

  register(plugin: LoadedVoicePlugin): void {
    this.#plugins.set(plugin.manifest.id, plugin);
    this.#generation += 1;
  }

  unregister(id: string): void {
    if (this.#plugins.delete(id)) this.#generation += 1;
  }

  clear(): void {
    if (this.#plugins.size === 0) return;
    this.#plugins.clear();
    this.#generation += 1;
  }

  get(id: string): SpeechProvider | undefined {
    return this.#plugins.get(id)?.provider;
  }

  getPlugin(id: string): LoadedVoicePlugin | undefined {
    return this.#plugins.get(id);
  }

  has(id: string): boolean {
    return this.#plugins.has(id);
  }

  list(): LoadedVoicePlugin[] {
    return [...this.#plugins.values()];
  }

  ids(): string[] {
    return [...this.#plugins.keys()];
  }

  get generation(): number {
    return this.#generation;
  }
}

export const voicePluginRegistry = new VoicePluginRegistry();
