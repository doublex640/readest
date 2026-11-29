// Reading a `.rvoice` package: unzip, validate the manifest, then run its
// `provider.js` once against a narrow API object to obtain the engine object.
//
// The package is code the user chose to import, and it runs in the webview —
// the same trust model as a browser extension. It cannot reach the app's
// stores, filesystem, or network beyond the API handed to it, but it is not
// sandboxed either: only import packages you built or trust.

import { unzipSync } from 'fflate';
import type { SpeechProvider } from '../providers/types';
import { createVoicePluginApi, type VoicePluginApi, type VoicePluginEnv } from './pluginApi';
import {
  LoadedVoicePlugin,
  RESERVED_VOICE_ENGINE_IDS,
  VOICE_PLUGIN_FORMAT,
  VoicePluginError,
  type VoicePluginConfigField,
  type VoicePluginConfigType,
  type VoicePluginManifest,
} from './types';

export const VOICE_PLUGIN_ENTRY = 'provider.js';
export const VOICE_PLUGIN_MANIFEST = 'manifest.json';

const ID_PATTERN = /^[a-z][a-z0-9-]{1,40}$/;
const CONFIG_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;
const CONFIG_TYPES: ReadonlySet<string> = new Set(['text', 'secret', 'number', 'select']);
const MAX_CONFIG_FIELDS = 12;

/**
 * The settings a package declares. Rejected rather than repaired: a bad
 * declaration renders a settings sheet the user cannot use, so it has to fail
 * at import time when there is still a message to show.
 */
const parseConfigFields = (raw: unknown): VoicePluginConfigField[] | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new VoicePluginError('manifest.json "config" must be an array');
  if (raw.length > MAX_CONFIG_FIELDS) {
    throw new VoicePluginError(`manifest.json declares more than ${MAX_CONFIG_FIELDS} settings`);
  }
  const seen = new Set<string>();
  return raw.map((entry, index) => {
    const field = entry as Partial<VoicePluginConfigField> | null;
    if (!field || typeof field !== 'object') {
      throw new VoicePluginError(`config[${index}] is not an object`);
    }
    if (typeof field.key !== 'string' || !CONFIG_KEY_PATTERN.test(field.key)) {
      throw new VoicePluginError(
        `config[${index}] needs a key of letters, digits, dashes and underscores`,
      );
    }
    if (seen.has(field.key))
      throw new VoicePluginError(`config key "${field.key}" is declared twice`);
    seen.add(field.key);
    if (typeof field.label !== 'string' || !field.label.trim()) {
      throw new VoicePluginError(`config "${field.key}" needs a label`);
    }
    const type = (field.type ?? 'text') as string;
    if (!CONFIG_TYPES.has(type)) {
      throw new VoicePluginError(
        `config "${field.key}" has unsupported type "${type}" (text, secret, number, select)`,
      );
    }
    let options: [string, string][] | undefined;
    if (type === 'select') {
      if (!Array.isArray(field.options) || field.options.length === 0) {
        throw new VoicePluginError(`config "${field.key}" is a select without options`);
      }
      options = field.options.map((option) => {
        if (!Array.isArray(option) || option.length !== 2) {
          throw new VoicePluginError(`config "${field.key}" options must be [value, label] pairs`);
        }
        return [String(option[0]), String(option[1])];
      });
    }
    let loginUrl: string | undefined;
    if (field.loginUrl !== undefined && field.loginUrl !== '') {
      try {
        const url = new URL(String(field.loginUrl));
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('scheme');
        loginUrl = url.toString();
      } catch {
        throw new VoicePluginError(`config "${field.key}" has an invalid loginUrl`);
      }
    }
    return {
      key: field.key,
      label: field.label.trim(),
      type: type as VoicePluginConfigType,
      hint: typeof field.hint === 'string' ? field.hint : undefined,
      placeholder: typeof field.placeholder === 'string' ? field.placeholder : undefined,
      required: field.required === true,
      multiline: field.multiline === true,
      default: typeof field.default === 'string' ? field.default : undefined,
      options,
      loginUrl,
    };
  });
};

// Numeric semver compare; pre-release tags are ignored (a plugin never needs
// to distinguish them, and refusing on a tag would be surprising).
export const compareVersions = (a: string, b: string): number => {
  const parse = (value: string) =>
    value
      .split('-')[0]!
      .split('.')
      .map((part) => parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
};

const currentAppVersion = (): string => process.env['NEXT_PUBLIC_APP_VERSION'] || '';

export const parseVoicePluginManifest = (
  raw: unknown,
  appVersion?: string,
): VoicePluginManifest => {
  if (!raw || typeof raw !== 'object') throw new VoicePluginError('manifest.json is not an object');
  const manifest = raw as Partial<VoicePluginManifest>;

  if (manifest.format !== VOICE_PLUGIN_FORMAT) {
    throw new VoicePluginError(
      `Unsupported package format ${String(manifest.format)} (this build reads ${VOICE_PLUGIN_FORMAT})`,
    );
  }
  if (typeof manifest.id !== 'string' || !ID_PATTERN.test(manifest.id)) {
    throw new VoicePluginError('manifest.json needs an id of lowercase letters, digits and dashes');
  }
  if (RESERVED_VOICE_ENGINE_IDS.has(manifest.id)) {
    throw new VoicePluginError(`The id "${manifest.id}" belongs to a built-in engine`);
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new VoicePluginError('manifest.json needs a name');
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new VoicePluginError('manifest.json needs a version');
  }

  const app = appVersion ?? currentAppVersion();
  if (app && manifest.minAppVersion && compareVersions(manifest.minAppVersion, app) > 0) {
    throw new VoicePluginError(
      `This package needs app ${manifest.minAppVersion} or newer (this build is ${app})`,
    );
  }

  return {
    format: manifest.format,
    id: manifest.id,
    name: manifest.name.trim(),
    version: manifest.version.trim(),
    minAppVersion: manifest.minAppVersion,
    description: manifest.description,
    config: parseConfigFields(manifest.config),
  };
};

// A provider is what the reader will call; anything missing here would fail
// mid-sentence instead of at import time.
const assertProvider = (value: unknown, manifest: VoicePluginManifest): SpeechProvider => {
  const provider = value as Partial<SpeechProvider> | null;
  if (!provider || typeof provider !== 'object') {
    throw new VoicePluginError('provider.js did not return an engine object');
  }
  for (const method of ['init', 'getAllVoices', 'synthesize'] as const) {
    if (typeof provider[method] !== 'function') {
      throw new VoicePluginError(`The engine object has no ${method}()`);
    }
  }
  if (typeof provider.label !== 'string' || !provider.label.trim()) {
    throw new VoicePluginError('The engine object has no label');
  }
  // The manifest is the identity: a package cannot rename itself at runtime,
  // or a persisted voice choice would point at a different engine.
  try {
    Object.defineProperty(provider, 'id', { value: manifest.id, configurable: true });
  } catch {
    // A frozen object keeps its own id; the manifest check below still holds.
  }
  if (provider.id !== manifest.id) {
    throw new VoicePluginError(
      `The engine id "${String(provider.id)}" does not match the manifest id "${manifest.id}"`,
    );
  }
  return provider as SpeechProvider;
};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * Load a package held in memory. Throws VoicePluginError with a message the
 * import UI can show as-is.
 */
export const loadVoicePluginPackage = (
  bytes: ArrayBuffer | Uint8Array,
  env: Omit<VoicePluginEnv, 'isTauriApp'>,
  appVersion?: string,
): LoadedVoicePlugin => {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(bytes));
  } catch {
    throw new VoicePluginError('Not a readable .rvoice package (zip)');
  }

  const manifestBytes = files[VOICE_PLUGIN_MANIFEST];
  if (!manifestBytes) throw new VoicePluginError('The package has no manifest.json');

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(decode(manifestBytes));
  } catch {
    throw new VoicePluginError('manifest.json is not valid JSON');
  }
  const manifest = parseVoicePluginManifest(rawManifest, appVersion);

  const entryBytes = files[VOICE_PLUGIN_ENTRY];
  if (!entryBytes) throw new VoicePluginError(`The package has no ${VOICE_PLUGIN_ENTRY}`);

  const api: VoicePluginApi = createVoicePluginApi(env, manifest.id, manifest.config ?? []);
  let factory: unknown;
  try {
    // The trailing return keeps the global namespace clean-ish while letting
    // the script use a plain assignment (bundlers that wrap modules still
    // work when they end with `globalThis.__rvoice__ = ...`).
    const run = new Function(
      'api',
      `"use strict";\n${decode(entryBytes)}\n;return globalThis.__rvoice__;`,
    ) as (api: VoicePluginApi) => unknown;
    factory = run(api);
  } catch (error) {
    throw new VoicePluginError(
      `provider.js failed to run: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    delete (globalThis as { __rvoice__?: unknown }).__rvoice__;
  }

  if (typeof factory !== 'function') {
    throw new VoicePluginError('provider.js must end with globalThis.__rvoice__ = (api) => engine');
  }

  let provider: unknown;
  try {
    provider = (factory as (api: VoicePluginApi) => unknown)(api);
  } catch (error) {
    throw new VoicePluginError(
      `The engine factory threw: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { manifest, provider: assertProvider(provider, manifest) };
};
