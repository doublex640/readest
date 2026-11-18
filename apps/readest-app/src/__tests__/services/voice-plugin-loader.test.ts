import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  compareVersions,
  loadVoicePluginPackage,
  parseVoicePluginManifest,
} from '@/services/tts/voicePlugin/pluginLoader';
import { VoicePluginError } from '@/services/tts/voicePlugin/types';

const env = {
  isAndroidApp: false,
  isIOSApp: false,
  isLinuxApp: false,
  isMacApp: false,
  isWindowsApp: false,
};

const manifest = {
  format: 1,
  id: 'demo-engine',
  name: '演示引擎',
  version: '1.0.0',
};

const providerSource = `
globalThis.__rvoice__ = () => ({
  id: 'demo-engine',
  label: '演示引擎',
  init: async () => true,
  getAllVoices: async () => [],
  synthesize: async () => ({ audio: new ArrayBuffer(0), boundaries: [] }),
});
`;

const buildPackage = (
  manifestJson: unknown = manifest,
  provider: string | null = providerSource,
) => {
  const files: Record<string, Uint8Array> = {
    'manifest.json': strToU8(JSON.stringify(manifestJson)),
  };
  if (provider !== null) files['provider.js'] = strToU8(provider);
  return zipSync(files);
};

describe('voice plugin loader', () => {
  it('loads a valid package and hands back its engine', () => {
    const plugin = loadVoicePluginPackage(buildPackage(), env, '0.12.20');
    expect(plugin.manifest.id).toBe('demo-engine');
    expect(plugin.manifest.name).toBe('演示引擎');
    expect(plugin.provider.id).toBe('demo-engine');
    expect(typeof plugin.provider.synthesize).toBe('function');
  });

  it('rejects a package whose format this build does not read', () => {
    expect(() => loadVoicePluginPackage(buildPackage({ ...manifest, format: 2 }), env)).toThrow(
      VoicePluginError,
    );
  });

  it('rejects an id a built-in engine already owns', () => {
    expect(() =>
      loadVoicePluginPackage(buildPackage({ ...manifest, id: 'edge-tts' }), env),
    ).toThrow(/built-in engine/);
  });

  it('takes its identity from the manifest, not from the engine object', () => {
    // A package cannot rename itself at runtime: persisted voice choices and
    // cache namespaces key off the manifest id.
    const renamed = providerSource.replace("id: 'demo-engine'", "id: 'other-engine'");
    const plugin = loadVoicePluginPackage(buildPackage(manifest, renamed), env);
    expect(plugin.provider.id).toBe('demo-engine');
  });

  it('rejects a package with no provider entry', () => {
    expect(() => loadVoicePluginPackage(buildPackage(manifest, null), env)).toThrow(
      /no provider\.js/,
    );
  });

  it('rejects an engine missing a contract method', () => {
    const incomplete = `globalThis.__rvoice__ = () => ({ id: 'demo-engine', label: 'x', init: async () => true, getAllVoices: async () => [] });`;
    expect(() => loadVoicePluginPackage(buildPackage(manifest, incomplete), env)).toThrow(
      /no synthesize/,
    );
  });

  it('refuses a package that needs a newer app', () => {
    expect(() =>
      loadVoicePluginPackage(
        buildPackage({ ...manifest, minAppVersion: '0.13.0' }),
        env,
        '0.12.20',
      ),
    ).toThrow(/needs app 0\.13\.0/);
  });

  it('accepts a package built for this or an older app', () => {
    const plugin = loadVoicePluginPackage(
      buildPackage({ ...manifest, minAppVersion: '0.12.0' }),
      env,
      '0.12.20',
    );
    expect(plugin.manifest.minAppVersion).toBe('0.12.0');
  });
});

describe('voice plugin manifest', () => {
  it('requires an id shaped like an engine id', () => {
    expect(() => parseVoicePluginManifest({ ...manifest, id: 'Demo Engine' })).toThrow(
      VoicePluginError,
    );
  });

  it('compares versions numerically, not lexically', () => {
    expect(compareVersions('0.12.20', '0.12.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.9.0', '0.10.0')).toBe(-1);
  });
});
