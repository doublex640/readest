// Contract tests for the one surface a `.rvoice` package sees.
//
// These do not test any engine: they pin what the host promises the plugin
// about each transport. A broken promise here does not surface as an error —
// it surfaces as an engine that never answers. `onText` shipped decoding a
// text frame as bytes, the throw was swallowed inside the channel callback, and
// the first engine to handshake over text (BidirectionalTTS) sat silent until
// its first-chunk timeout fired. Nothing on the plugin side can detect that, so
// the assertion has to live here.
//
// The Tauri messages below are shaped exactly like the ones the Rust client
// emits (`MessageKind<'Text', string>` / `<'Binary', number[]>` / `'Close'`).
// If tauri-plugin-websocket ever changes that shape, these mocks will keep
// passing while the real app breaks: the packaged-app smoke test
// (`scripts/verify-pack.py`) covers that half.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ tauri: false }));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => platform.tauri,
}));

// Style storage pulls in the zustand registry; the transport contract does not
// need it, so the seam is stubbed and `getVoiceStyle` is asserted as pass-through.
vi.mock('@/services/tts/voiceStyleSettings', () => ({
  getVoiceStyleOptions: (voiceId: string) =>
    voiceId === 'styled' ? { style: 'happy', styleDegree: '1.4' } : null,
}));

// The Rust client: `connect` resolves with an object whose `addListener`
// receives the decoded frames.
const tauri = vi.hoisted(() => ({
  listeners: [] as ((message: unknown) => void)[],
  sent: [] as unknown[],
  disconnects: 0,
  reset() {
    tauri.listeners.length = 0;
    tauri.sent.length = 0;
    tauri.disconnects = 0;
  },
  emit(message: unknown) {
    for (const listener of [...tauri.listeners]) listener(message);
  },
}));

vi.mock('@tauri-apps/plugin-websocket', () => ({
  default: {
    connect: async () => ({
      addListener: (cb: (message: unknown) => void) => {
        tauri.listeners.push(cb);
        return () => {};
      },
      send: async (data: unknown) => {
        tauri.sent.push(data);
      },
      disconnect: async () => {
        tauri.disconnects += 1;
      },
    }),
  },
}));

/** The browser transport: native WebSocket, `binaryType = 'arraybuffer'`. */
class FakeSocket {
  static last: FakeSocket | null = null;

  binaryType = 'blob';
  sent: unknown[] = [];
  closed = false;
  readonly url: string;
  readonly protocols: string | undefined;
  private listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(url: string, protocols?: string) {
    this.url = url;
    this.protocols = protocols;
    FakeSocket.last = this;
    // `connectWebSocket` resolves `ready` on `open`; the native constructor
    // does not wait, so the event has to arrive asynchronously.
    queueMicrotask(() => this.emit('open', {}));
  }

  addEventListener(type: string, callback: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(callback);
    this.listeners.set(type, list);
  }

  emit(type: string, event: unknown): void {
    // A real socket fires `close` at most once, however many times close() is
    // called; the fake has to behave the same or the assertion below tests the
    // fake instead of the host.
    if (type === 'close') {
      if (this.closed) return;
      this.closed = true;
    }
    for (const callback of [...(this.listeners.get(type) ?? [])]) callback(event);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(): void {
    this.emit('close', {});
  }
}

const { createVoicePluginApi } = await import('@/services/tts/voicePlugin/pluginApi');

const api = () =>
  createVoicePluginApi({
    isAndroidApp: false,
    isIOSApp: false,
    isLinuxApp: false,
    isMacApp: false,
    isWindowsApp: true,
  });

const records = <T>() => {
  const seen: T[] = [];
  return { seen, push: (value: T) => seen.push(value) };
};

beforeEach(() => {
  tauri.reset();
  FakeSocket.last = null;
  vi.stubGlobal('WebSocket', FakeSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  platform.tauri = false;
});

describe('Tauri transport', () => {
  beforeEach(() => {
    platform.tauri = true;
  });

  it('hands a text frame to onText as the string the endpoint sent', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');
    const text = records<string>();
    socket.onText(text.push);

    tauri.emit({ type: 'Text', data: '{"event":"TaskStarted"}' });

    expect(text.seen).toEqual(['{"event":"TaskStarted"}']);
  });

  it('keeps binary frames out of onText', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');
    const text = records<string>();
    socket.onText(text.push);

    tauri.emit({ type: 'Binary', data: [1, 2, 3] });

    expect(text.seen).toEqual([]);
  });

  it('hands a binary frame to onMessage as bytes', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');
    const audio = records<Uint8Array>();
    socket.onMessage(audio.push);

    tauri.emit({ type: 'Binary', data: [0x49, 0x44, 0x33] });

    expect(audio.seen).toHaveLength(1);
    expect(audio.seen[0]).toBeInstanceOf(Uint8Array);
    expect(audio.seen.map((frame) => [...frame])).toEqual([[0x49, 0x44, 0x33]]);
  });

  it('keeps text frames out of onMessage', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');
    const audio = records<Uint8Array>();
    socket.onMessage(audio.push);

    tauri.emit({ type: 'Text', data: '{"status_code":20000000}' });

    expect(audio.seen).toEqual([]);
  });

  it('sends a string as a text frame and bytes as an array', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');

    await socket.send('{"event":"StartTask"}');
    await socket.send(new Uint8Array([9, 8, 7]));

    expect(tauri.sent).toEqual(['{"event":"StartTask"}', [9, 8, 7]]);
  });

  it('reports a close once, and only for a close frame', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');
    const closes = records<void>();
    socket.onClose(() => closes.push(undefined));

    tauri.emit({ type: 'Text', data: '{"event":"TaskFinished"}' });
    tauri.emit({ type: 'Close' });

    expect(closes.seen).toHaveLength(1);
  });

  it('closes through the plugin client', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');

    await socket.close();

    expect(tauri.disconnects).toBe(1);
  });
});

describe('browser transport', () => {
  it('resolves once open, then sends strings and bytes unchanged', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts', ['audio']);
    const native = FakeSocket.last;

    expect(native?.protocols).toBe('audio');
    expect(native?.binaryType).toBe('arraybuffer');

    await socket.send('{"event":"StartTask"}');
    await socket.send(new Uint8Array([1, 2]));

    expect(native?.sent[0]).toBe('{"event":"StartTask"}');
    expect(native?.sent[1]).toBeInstanceOf(Uint8Array);
  });

  it('routes string frames to onText and ArrayBuffer frames to onMessage', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');
    const native = FakeSocket.last!;
    const text = records<string>();
    const audio = records<Uint8Array>();
    socket.onText(text.push);
    socket.onMessage(audio.push);

    native.emit('message', { data: '{"event":"TaskStarted"}' });
    native.emit('message', { data: new Uint8Array([4, 5]).buffer });

    expect(text.seen).toEqual(['{"event":"TaskStarted"}']);
    expect(audio.seen).toHaveLength(1);
    expect(audio.seen.map((frame) => [...frame])).toEqual([[4, 5]]);
  });

  it('reports close exactly once', async () => {
    const socket = await api().connectWebSocket('wss://example.test/tts');
    const closes = records<void>();
    socket.onClose(() => closes.push(undefined));

    FakeSocket.last!.emit('close', {});
    await socket.close();

    expect(closes.seen).toHaveLength(1);
  });
});

describe('non-transport helpers', () => {
  it('reports the platform to the plugin', () => {
    platform.tauri = true;
    expect(api().env.isTauriApp).toBe(true);
    platform.tauri = false;
    expect(api().env.isTauriApp).toBe(false);
  });

  it('passes the stored style through, null when unstyled', () => {
    expect(api().getVoiceStyle('styled')).toEqual({ style: 'happy', styleDegree: '1.4' });
    expect(api().getVoiceStyle('plain')).toBeNull();
  });

  it('hashes with md5 in lowercase hex', () => {
    expect(api().md5('readest')).toBe('e1acdb0cde220fc2617efeabea3f3e0d');
  });

  it('exposes the error classes the providers throw', () => {
    const voiceApi = api();
    expect(new voiceApi.SpeechSynthesisPermanentError('x')).toBeInstanceOf(Error);
    expect(new voiceApi.SpeechSynthesisFatalError('x')).toBeInstanceOf(Error);
  });
});
