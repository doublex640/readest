// Package files on disk: every plugin keeps its own directory so an update is
// a directory replace and a delete is one directory removal, with no shared
// state to corrupt.
//
// The parameter is the app service rather than its FileSystem: the filesystem
// handle is protected on the service, and the methods used here are already
// public on it.

import type { AppService } from '@/types/system';
import { loadVoicePluginPackage } from './pluginLoader';
import type { VoicePluginEnv } from './pluginApi';
import {
  LoadedVoicePlugin,
  VOICE_PLUGIN_BASE,
  VOICE_PLUGIN_DIR,
  VoicePluginError,
  type VoicePluginRecord,
} from './types';

const PACKAGE_FILE = 'package.rvoice';

export const voicePluginDir = (id: string) => `${VOICE_PLUGIN_DIR}/${id}`;
export const voicePluginPath = (id: string) => `${voicePluginDir(id)}/${PACKAGE_FILE}`;

export const readVoicePluginBytes = async (
  fs: AppService,
  path: string,
): Promise<Uint8Array | null> => {
  try {
    if (!(await fs.exists(path, VOICE_PLUGIN_BASE))) return null;
    const file = await fs.openFile(path, VOICE_PLUGIN_BASE);
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
};

export const loadVoicePluginFromDisk = async (
  fs: AppService,
  record: VoicePluginRecord,
  env: Omit<VoicePluginEnv, 'isTauriApp'>,
): Promise<LoadedVoicePlugin> => {
  const bytes = await readVoicePluginBytes(fs, record.path);
  if (!bytes) throw new VoicePluginError('The package file is missing');
  return loadVoicePluginPackage(bytes, env);
};

/**
 * Validate a chosen file, then keep it. Nothing is written unless the package
 * loads, so a bad file never leaves a broken entry behind.
 */
export const importVoicePluginFile = async (
  fs: AppService,
  file: string | File,
  env: Omit<VoicePluginEnv, 'isTauriApp'>,
): Promise<VoicePluginRecord> => {
  let bytes: Uint8Array;
  if (typeof file === 'string') {
    const selected = await fs.openFile(file, 'None');
    bytes = new Uint8Array(await selected.arrayBuffer());
  } else {
    bytes = new Uint8Array(await file.arrayBuffer());
  }

  const { manifest } = loadVoicePluginPackage(bytes, env);
  const path = voicePluginPath(manifest.id);

  await fs.createDir(voicePluginDir(manifest.id), VOICE_PLUGIN_BASE, true);
  await fs.writeFile(path, VOICE_PLUGIN_BASE, bytes.buffer as ArrayBuffer);

  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    minAppVersion: manifest.minAppVersion,
    description: manifest.description,
    // Cached so the settings sheet can still list the fields when a later load
    // fails — the moment those credentials usually need fixing.
    configFields: manifest.config,
    path,
    importedAt: Date.now(),
  };
};

export const deleteVoicePluginFile = async (
  fs: AppService,
  record: VoicePluginRecord,
): Promise<void> => {
  try {
    const dir = voicePluginDir(record.id);
    if (await fs.exists(dir, VOICE_PLUGIN_BASE)) {
      await fs.deleteDir(dir, VOICE_PLUGIN_BASE, true);
    }
  } catch (error) {
    // The store entry is gone either way; a leftover file is harmless and
    // gets overwritten by the next import of the same id.
    console.warn('Failed to remove voice plugin directory', record.id, error);
  }
};
