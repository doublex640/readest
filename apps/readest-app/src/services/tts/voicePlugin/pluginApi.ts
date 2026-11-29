// The only surface a `.rvoice` package sees: transport helpers it cannot
// reach from a sandboxed module, plus the error classes that make its failures
// mean the same thing as a built-in engine's. Everything else — scheduling,
// caching, playout, settings — stays on this side of the seam on purpose: a
// plugin gets no handle on the app's stores or filesystem.
//
// `fetch` exists because the webview's own fetch is CORS-bound and every
// online speech endpoint we care about answers without CORS headers; the
// Tauri HTTP plugin is the transport the built-in engines already use.

import { md5 } from 'js-md5';
import { isTauriAppPlatform } from '@/services/environment';
import { getVoiceStyleOptions } from '../voiceStyleSettings';
import {
  DAILY_QUOTA_EXCEEDED,
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
} from '../providers/types';
import { readPluginConfig } from './configStore';
import type { VoicePluginConfigField } from './types';

export interface PluginWebSocket {
  send(data: string | ArrayBuffer | Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** Binary frames only: audio and protocol payloads. */
  onMessage(cb: (data: Uint8Array) => void): void;
  /** Text frames: some endpoints report errors inline. */
  onText(cb: (text: string) => void): void;
  onClose(cb: () => void): void;
}

export interface VoicePluginEnv {
  isTauriApp: boolean;
  isAndroidApp: boolean;
  isIOSApp: boolean;
  isLinuxApp: boolean;
  isMacApp: boolean;
  isWindowsApp: boolean;
}

export interface VoicePluginApi {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /**
   * HMAC over `key`/`data`, hex or base64. The signature inputs are assembled
   * by the plugin (every engine concatenates them differently); this only
   * does the hashing.
   */
  hmac: (
    algorithm: 'SHA-256' | 'SHA-384' | 'SHA-512',
    key: ArrayBuffer | Uint8Array | string,
    data: ArrayBuffer | Uint8Array | string,
    encoding?: 'hex' | 'base64',
  ) => Promise<string>;
  connectWebSocket: (url: string, protocols?: string[]) => Promise<PluginWebSocket>;
  /** MD5 of a string, lowercase hex: some engines hash the text they send. */
  md5: (text: string) => string;
  /**
   * The reader's chosen pronunciation style for a voice, as stored by the
   * voice library's style picker. Read-only: the picker writes it. Null when
   * the voice was never styled, which every engine reads as "natural".
   */
  getVoiceStyle: (voiceId: string) => { style: string; styleDegree: string } | null;
  /**
   * A setting the user filled in for this package, as declared by the
   * manifest's `config`. Read on every call, not snapshotted at load time, so
   * a freshly pasted cookie applies to the next sentence without a restart.
   * Undefined when the user never set it (the field's `default` applies).
   */
  getConfig: (key: string) => string | undefined;
  /** Every declared setting with defaults applied, for engines that want them all. */
  getAllConfig: () => Record<string, string>;
  SpeechSynthesisPermanentError: typeof SpeechSynthesisPermanentError;
  SpeechSynthesisFatalError: typeof SpeechSynthesisFatalError;
  DAILY_QUOTA_EXCEEDED: string;
  env: VoicePluginEnv;
  log: (message: string) => void;
}

const toBytes = (value: ArrayBuffer | Uint8Array | string): Uint8Array => {
  if (typeof value === 'string') return new TextEncoder().encode(value);
  return value instanceof Uint8Array ? value : new Uint8Array(value);
};

const toHex = (buffer: ArrayBuffer) =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

const toBase64 = (buffer: ArrayBuffer) => {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

// The Tauri HTTP plugin ignores CORS; a plain web build keeps the page fetch.
const pluginFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  if (isTauriAppPlatform()) {
    const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
    return tauriFetch(url, init as Parameters<typeof tauriFetch>[1]) as unknown as Response;
  }
  return fetch(url, init);
};

const pluginHmac = async (
  algorithm: 'SHA-256' | 'SHA-384' | 'SHA-512',
  key: ArrayBuffer | Uint8Array | string,
  data: ArrayBuffer | Uint8Array | string,
  encoding: 'hex' | 'base64' = 'hex',
): Promise<string> => {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toBytes(key) as unknown as ArrayBuffer,
    { name: 'HMAC', hash: algorithm },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    toBytes(data) as unknown as ArrayBuffer,
  );
  return encoding === 'base64' ? toBase64(signature) : toHex(signature);
};

// Two transports, one shape: the Rust websocket client on desktop/Android
// (which also sidesteps the webview's origin checks) and the native
// WebSocket elsewhere. Baidu's endpoint answers with a subprotocol the Tauri
// client only accepts when the request asked for it, hence the header route.
const connectWebSocket = async (
  url: string,
  protocols: string[] = [],
): Promise<PluginWebSocket> => {
  if (isTauriAppPlatform()) {
    const TauriWebSocket = (await import('@tauri-apps/plugin-websocket')).default;
    const ws = await TauriWebSocket.connect(url, {
      headers: protocols.length
        ? [['Sec-WebSocket-Protocol', protocols.join(', ')] as [string, string]]
        : undefined,
    });
    return {
      send: async (data) => {
        const payload =
          typeof data === 'string'
            ? data
            : Array.from(data instanceof Uint8Array ? data : new Uint8Array(data));
        await ws.send(payload);
      },
      close: async () => {
        await ws.disconnect().catch(() => {});
      },
      onMessage: (cb) => {
        ws.addListener((msg) => {
          if (typeof msg !== 'object' || msg.type !== 'Binary' || !msg.data) return;
          const data = msg.data instanceof Uint8Array ? msg.data : new Uint8Array(msg.data);
          cb(data);
        });
      },
      onText: (cb) => {
        ws.addListener((msg) => {
          if (typeof msg === 'string') cb(msg);
          // The Rust side hands a text frame over as a JSON string, not bytes:
          // decoding it as a BufferSource threw, and the throw was swallowed by
          // the channel, so plugins never saw a single text frame (an engine
          // whose handshake is text timed out instead of failing loudly).
          else if (typeof msg === 'object' && msg.type === 'Text') cb(msg.data);
        });
      },
      onClose: (cb) => {
        ws.addListener((msg) => {
          if (typeof msg === 'object' && msg.type === 'Close') cb();
        });
      },
    };
  }

  const ws = new WebSocket(url, protocols[0]);
  ws.binaryType = 'arraybuffer';
  // The Tauri client resolves only once connected; the native one does not,
  // so sends wait for `open` here. Baidu's request frame is sent immediately
  // after connecting and would otherwise be dropped.
  const ready = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('WebSocket error')), { once: true });
  });
  return {
    send: async (data) => {
      await ready;
      // A view is a valid BufferSource at runtime; the DOM lib types reject the
      // generic Uint8Array<ArrayBufferLike> shape.
      ws.send(data as unknown as string | ArrayBuffer);
    },
    close: async () => {
      try {
        ws.close();
      } catch {
        // already gone
      }
    },
    onMessage: (cb) => {
      ws.addEventListener('message', (event) => {
        if (typeof event.data === 'string') return;
        cb(new Uint8Array(event.data as ArrayBuffer));
      });
    },
    onText: (cb) => {
      ws.addEventListener('message', (event) => {
        if (typeof event.data === 'string') cb(event.data);
      });
    },
    onClose: (cb) => {
      ws.addEventListener('close', () => cb());
    },
  };
};

export const createVoicePluginApi = (
  env: Omit<VoicePluginEnv, 'isTauriApp'>,
  pluginId = '',
  configFields: VoicePluginConfigField[] = [],
): VoicePluginApi => {
  // Manifest defaults first, then whatever the user saved. Rebuilt per call:
  // the stored record is tiny and reading it live is what lets a settings
  // edit take effect mid-session.
  const getAllConfig = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const field of configFields) {
      if (field.default !== undefined) out[field.key] = field.default;
    }
    if (pluginId) Object.assign(out, readPluginConfig(pluginId));
    return out;
  };

  return {
    fetch: pluginFetch,
    hmac: pluginHmac,
    connectWebSocket,
    md5: (text) => md5(text),
    getVoiceStyle: (voiceId) => {
      const options = getVoiceStyleOptions(voiceId);
      return options ? { style: options.style, styleDegree: options.styleDegree } : null;
    },
    getConfig: (key) => getAllConfig()[key],
    getAllConfig,
    SpeechSynthesisPermanentError,
    SpeechSynthesisFatalError,
    DAILY_QUOTA_EXCEEDED,
    env: { ...env, isTauriApp: isTauriAppPlatform() },
    log: (message) => console.log('[voice-plugin]', message),
  };
};
