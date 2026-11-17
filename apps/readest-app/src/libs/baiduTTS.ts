// Baidu online TTS ("bdotts") transport: the binary frame protocol of the
// wss://tts.baidu.com/ws/sdktts websocket, as spoken by the Baidu TTS SDK
// that MultiTTS 1.8.3 embeds (its b2 package, reverse-engineered 2026-11-17).
//
// Every frame: [LE32 len = payload + 4][0x01][seq][0x00][type][payload].
// Requests are type 0x01 with a JSON payload; responses are type 0x50 (data:
// [LE32 jsonLen][JSON][audio...] — the JSON carries err_no / audio_len / sn)
// and 0x5F (end of synthesis). The URL carries an sn UUID echoed by the
// response JSON; the handshake requires no credentials (verified live) and
// the server answers with subprotocol "websocket", which native-websocket
// clients must ask for explicitly.
//
// Audio comes out as MP3 (aue=3, MPEG-2.5 Layer III) ready for playback.

import WebSocket from 'isomorphic-ws';
import type TauriWebSocketConnection from '@tauri-apps/plugin-websocket';
import { isTauriAppPlatform } from '@/services/environment';

export const BAIDU_TTS_WS_URL = 'wss://tts.baidu.com/ws/sdktts';
const BAIDU_SDK_VERSION = '6.1.4.1add0da';
// A socket gone silent this long is dead: fail so callers can retry, instead
// of holding synthesis forever (same budget as the Edge transport).
const WS_INACTIVITY_TIMEOUT_MS = 30_000;

const DATA_FRAME = 0x50;
const END_FRAME = 0x5f;

export interface BaiduTTSOptions {
  text: string;
  // The sdktts voice: per (speaker id) and pdt (model domain), e.g. 0/12.
  per: number;
  pdt: number;
  // The protocol's utterance parameters (SDK defaults: all 5).
  spd?: number;
  pit?: number;
  vol?: number;
  signal?: AbortSignal;
}

// One request frame: seq is a per-connection counter (the SDK starts at 1).
const buildFrame = (seq: number, payload: Uint8Array): Uint8Array => {
  const frame = new Uint8Array(payload.length + 8);
  const total = payload.length + 4;
  frame[0] = total & 0xff;
  frame[1] = (total >> 8) & 0xff;
  frame[2] = (total >> 16) & 0xff;
  frame[3] = (total >> 24) & 0xff;
  frame[4] = 0x01;
  frame[5] = seq;
  frame[6] = 0x00;
  frame[7] = 0x01;
  frame.set(payload, 8);
  return frame;
};

const requestPayload = (opts: BaiduTTSOptions, sn: string): Uint8Array => {
  const request = {
    pdt: opts.pdt,
    sn,
    ctp: 10,
    multiplex: 1,
    tex: opts.text,
    cuid: 'readest-' + crypto.randomUUID().slice(0, 16),
    lip: 0,
    spd: opts.spd ?? 5,
    pit: opts.pit ?? 5,
    vol: opts.vol ?? 5,
    per: opts.per,
    aue: 3, // MP3: playable as-is, no SDK-side decoder needed
    ver: BAIDU_SDK_VERSION,
    rate: 3,
    lan: 'ZH',
    xml: 0,
    mode: 0,
    platform: 'Android',
    audio_ctrl: JSON.stringify({ pack_size_type: 1 }),
  };
  return new TextEncoder().encode(JSON.stringify(request));
};

// The error the server reports in a data frame (err_no != 0).
export class BaiduTTSError extends Error {
  readonly code: number;
  constructor(code: number, detail: string) {
    super(`Baidu TTS error ${code}: ${detail}`);
    this.name = 'BaiduTTSError';
    this.code = code;
  }
}

const abortError = () => new DOMException('Aborted', 'AbortError');

// Parses one response frame. Returns null for partial/non-frame input.
const parseFrame = (buf: Uint8Array) => {
  if (buf.length < 8) return null;
  const total = buf[0]! | (buf[1]! << 8) | (buf[2]! << 16) | (buf[3]! << 24);
  if (buf.length < total + 4) return null;
  const jsonLen = buf[8]! | (buf[9]! << 8) | (buf[10]! << 16) | (buf[11]! << 24);
  return { type: buf[7]!, buf, total, jsonLen };
};

// Synthesizes one utterance: resolves with the complete MP3 audio, or rejects.
// The server streams data frames after the request and ends with an 0x5f
// frame; every exit path (end, close, error, timeout, abort) settles.
export async function fetchBaiduTTSAudio(opts: BaiduTTSOptions): Promise<ArrayBuffer> {
  const sn = crypto.randomUUID();
  const url = `${BAIDU_TTS_WS_URL}?sn=${sn}`;
  const payload = requestPayload(opts, sn);
  const signal = opts.signal;

  if (isTauriAppPlatform()) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      let ws: TauriWebSocketConnection | null = null;
      let settled = false;
      let unlisten: (() => void) | null = null;
      let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
      const audio: Uint8Array[] = [];
      const cleanup = () => {
        if (inactivityTimer !== null) clearTimeout(inactivityTimer);
        inactivityTimer = null;
        unlisten?.();
        unlisten = null;
        void ws?.disconnect().catch(() => {});
      };
      const settle = (complete: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        complete();
      };
      const armInactivityTimer = () => {
        if (inactivityTimer !== null) clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
          settle(() => reject(new Error('Baidu TTS timed out waiting for audio.')));
        }, WS_INACTIVITY_TIMEOUT_MS);
      };
      const onAbort = () => settle(() => reject(abortError()));
      signal?.addEventListener('abort', onAbort, { once: true });
      (async () => {
        try {
          const TauriWebSocket = (await import('@tauri-apps/plugin-websocket')).default;
          ws = await TauriWebSocket.connect(url, {
            // The Rust side deserializes headers as Vec<(String, String)> — a
            // record object fails the command. As array pairs, plus the
            // subprotocol header: the endpoint always echoes back
            // "Sec-WebSocket-Protocol: websocket" and tungstenite (the
            // plugin's Rust client) fails the handshake when the server
            // answers with a subprotocol the request did not ask for, while
            // the plugin has no subprotocol option of its own.
            headers: [
              ['User-Agent', 'okhttp/4.5.0'],
              ['Sec-WebSocket-Protocol', 'websocket'],
            ],
          });
          unlisten = ws.addListener((msg) => {
            if (settled) return;
            armInactivityTimer();
            if (typeof msg === 'string') {
              return settle(() => reject(new Error(`Baidu TTS WebSocket error: ${msg}`)));
            }
            if (msg.type === 'Text') return; // the endpoint speaks binary only
            if (msg.type === 'Close') {
              return settle(() => reject(new Error('Baidu TTS closed before audio completed.')));
            }
            if (msg.type !== 'Binary') return; // Ping/Pong keep the timer warm
            const data = msg.data instanceof Uint8Array ? msg.data : new Uint8Array(msg.data);
            const frame = parseFrame(data);
            if (!frame) return;
            if (frame.type === END_FRAME) {
              return settle(() => {
                if (!audio.length) reject(new Error('No audio data received.'));
                else resolve(concatChunks(audio));
              });
            }
            if (frame.type !== DATA_FRAME) return;
            const { json, audioStart } = parseDataFrame(frame);
            if (json.err_no !== 0) {
              return settle(() =>
                reject(new BaiduTTSError(json.err_no, json.err_detail ?? json.err_msg ?? '')),
              );
            }
            if (12 + frame.jsonLen + (json.audio_len ?? 0) > frame.buf.length) return; // partial
            const audioLen = json.audio_len ?? 0;
            if (audioLen > 0) {
              audio.push(frame.buf.slice(audioStart, audioStart + audioLen));
            }
          });
          armInactivityTimer();
          await ws.send(Array.from(buildFrame(1, payload)));
        } catch (error) {
          settle(() => reject(new Error(`Baidu TTS WebSocket error: ${error}`)));
        }
      })();
    });
  }

  // Native websocket path (web builds): the server insists on answering with
  // the subprotocol "websocket", so it must be requested to pass validation.
  return new Promise<ArrayBuffer>((resolve, reject) => {
    let ws: WebSocket | null = null;
    let settled = false;
    let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
    const audio: Uint8Array[] = [];
    const settle = (complete: () => void) => {
      if (settled) return;
      settled = true;
      if (inactivityTimer !== null) clearTimeout(inactivityTimer);
      inactivityTimer = null;
      signal?.removeEventListener('abort', onAbort);
      complete();
    };
    const armInactivityTimer = () => {
      if (inactivityTimer !== null) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        settle(() => reject(new Error('Baidu TTS timed out waiting for audio.')));
      }, WS_INACTIVITY_TIMEOUT_MS);
    };
    const onAbort = () => {
      try {
        ws?.close();
      } catch {
        // already gone
      }
      settle(() => reject(abortError()));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      ws = new WebSocket(url, 'websocket');
      (ws as unknown as { binaryType: string }).binaryType = 'arraybuffer';
      ws.onerror = () => settle(() => reject(new Error('Baidu TTS WebSocket error.')));
      ws.onclose = () =>
        settle(() => reject(new Error('Baidu TTS closed before audio completed.')));
      ws.onmessage = (event) => {
        if (settled) return;
        armInactivityTimer();
        const raw = event.data;
        if (typeof raw === 'string') return;
        const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
        const frame = parseFrame(data);
        if (!frame) return;
        if (frame.type === END_FRAME) {
          return settle(() => {
            if (!audio.length) reject(new Error('No audio data received.'));
            else resolve(concatChunks(audio));
          });
        }
        if (frame.type !== DATA_FRAME) return;
        const { json, audioStart } = parseDataFrame(frame);
        if (json.err_no !== 0) {
          return settle(() =>
            reject(new BaiduTTSError(json.err_no, json.err_detail ?? json.err_msg ?? '')),
          );
        }
        const audioLen = json.audio_len ?? 0;
        if (audioLen > 0) {
          audio.push(frame.buf.slice(audioStart, audioStart + audioLen));
        }
      };
      ws.onopen = () => {
        armInactivityTimer();
        ws!.send(buildFrame(1, payload).buffer as ArrayBuffer);
      };
    } catch (error) {
      settle(() => reject(new Error(`Baidu TTS WebSocket error: ${error}`)));
    }
  });
}

interface DataFrame {
  json: { err_no: number; err_msg?: string; err_detail?: string; audio_len?: number };
  audioStart: number;
}

// Data frame payload: [LE32 jsonLen][JSON][audio...]; the buffer also carries
// the 8-byte frame header before it, so the JSON sits at offset 12.
const parseDataFrame = (frame: NonNullable<ReturnType<typeof parseFrame>>): DataFrame => {
  const { jsonLen } = frame;
  const json = JSON.parse(
    new TextDecoder().decode(frame.buf.subarray(12, 12 + jsonLen)),
  ) as DataFrame['json'];
  return { json, audioStart: 12 + jsonLen };
};

const concatChunks = (chunks: Uint8Array[]): ArrayBuffer => {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out.buffer;
};
