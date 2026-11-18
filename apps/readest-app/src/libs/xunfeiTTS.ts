// 讯飞配音 TTS ("xunfei peiyin", peiyin.xunfei.cn) transport, ported from the
// TTSServer plugin peiyin.xunfei.cm (plugin code verified against its JSON
// source on 2026-11-18). It is a two-step HTTPS flow:
//
//   1. POST https://peiyin.xunfei.cn/web-server/1.0/works_synth_sign
//      with body {"req": base64(AES-128-ECB(JSON of {synth_text_hash_code:
//      md5(text)}))} under the fixed key below -> {body: base64(...)} whose
//      decryption yields {time_stamp, sign_text}.
//   2. GET https://peiyin.xunfei.cn/synth?ts=..&sign=..&vid=..&volume=..&speed=..
//      &content=..&listen=0 -> audio (PCM WAV, 24 kHz mono).
//
// The key and the text mangling (special symbols spelled out, [em<emo>:<n>]
// emotion tag) are constants of the xunfei web app baked into the plugin; no
// login is involved. Text passes through before hashing: the hash is over the
// exact string sent as `content`.

import { md5 } from '@noble/hashes/legacy';
import { isTauriAppPlatform } from '@/services/environment';

const SIGN_URL = 'https://peiyin.xunfei.cn/web-server/1.0/works_synth_sign';
const SYNTH_URL = 'https://peiyin.xunfei.cn/synth';
// The fixed AES key of the xunfei web app, as spelled in the plugin's
// strToBytes('REDACTED-16BYTE!') — 16 ASCII bytes.
const AES_KEY = new TextEncoder().encode('REDACTED-16BYTE!');
const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';
// The plugin always tags the emotion with the stored intensity; without a
// style-intensity control the neutral 0 is what TTSServer sends by default.
const EMO_VALUE = 0;

export interface XunfeiTTSOptions {
  text: string;
  // The entry's voice code: the numeric voice id, optionally with an
  // _<emo> suffix selecting the speaker's emotion/style.
  voiceCode: string;
  signal?: AbortSignal;
}

export class XunfeiTTSError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(`Xunfei TTS error ${status}: ${detail}`);
    this.name = 'XunfeiTTSError';
    this.status = status;
  }
}

// The plugin spells out every symbol the synth would choke on or mangle, so
// "#" reads as "井号" and so on; everything else passes through.
const SPECIAL_SYMBOLS: Record<string, string> = {
  '#': '井号',
  '@': '艾特',
  '&': '和',
  '*': '星号',
  '%': '百分号',
  $: '美元符号',
  '^': '脱字符',
  '`': '反引号',
  '\\': '反斜杠',
  '/': '斜杠',
  '|': '竖线',
  '[': '左方括号',
  ']': '右方括号',
  '{': '左花括号',
  '}': '右花括号',
  '<': '小于号',
  '>': '大于号',
  '+': '加号',
  '=': '等号',
  ':': '冒号',
  ';': '分号',
  '"': '双引号',
  "'": '单引号',
  '?': '问号',
  '!': '感叹号',
};

// Exported for tests: the plugin's processSpecialSymbols, verbatim.
export const processSpecialSymbols = (text: string): string => {
  let processed = '';
  for (const char of text) processed += SPECIAL_SYMBOLS[char] ?? char;
  return processed;
};

// The voice code's _<emo> suffix selects the speaker's style; the plugin
// parses it with split('_')-equivalent semantics — NOT its buggy /_\d/
// vid regex, which mangles two-digit emotions (e.g. 130087_12 → vid
// "1300872"). Exported for tests.
export const parseVoiceCode = (voiceCode: string): { vid: string; emo: string } => {
  const at = voiceCode.indexOf('_');
  if (at === -1) return { vid: voiceCode, emo: '' };
  return { vid: voiceCode.slice(0, at), emo: voiceCode.slice(at + 1) };
};

// The text sent as `content` (and hashed): the emotion tag prefixes the
// symbol-safe text. Exported for tests.
export const buildSynthText = (voiceCode: string, text: string): string => {
  const { emo } = parseVoiceCode(voiceCode);
  const tag = emo ? `[em${emo}:${EMO_VALUE}]` : '';
  return tag + processSpecialSymbols(text);
};

// --- AES-128-ECB (PKCS#7) ---------------------------------------------------
//
// The service's request/response envelopes are AES-ECB under the fixed key.
// WebCrypto offers no ECB, so the block cipher is implemented here — plain
// FIPS-197 encrypt/decrypt, byte-oriented.

const SBOX = Uint8Array.from([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const INV_SBOX = Uint8Array.from([
  0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
  0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
  0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
  0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
  0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
  0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
  0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
  0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
  0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
  0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
  0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
  0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
  0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
  0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
  0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
  0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
]);

// Multiply in GF(2^8) with the AES polynomial x^8+x^4+x^3+x+1.
const gmul = (a: number, b: number): number => {
  let out = 0;
  for (let bit = 0; bit < 8; bit++) {
    if (b & 1) out ^= a;
    a = ((a << 1) & 0xff) ^ (a & 0x80 ? 0x1b : 0);
    b >>= 1;
  }
  return out;
};

const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

// AES-128 key schedule: eleven 16-byte round keys.
const expandKey = (key: Uint8Array): Uint8Array[] => {
  if (key.length !== 16) throw new Error('AES-128 requires a 16-byte key');
  const rounds: Uint8Array[] = [key.slice()];
  let prev = key.slice();
  for (let round = 0; round < 10; round++) {
    const next = new Uint8Array(16);
    // RotWord + SubWord on the last word, Rcon on the head byte — then the
    // usual w[i] = w[i-4] ^ temp, head word included.
    next[0] = prev[0]! ^ SBOX[prev[13]!]! ^ RCON[round]!;
    next[1] = prev[1]! ^ SBOX[prev[14]!]!;
    next[2] = prev[2]! ^ SBOX[prev[15]!]!;
    next[3] = prev[3]! ^ SBOX[prev[12]!]!;
    for (let i = 4; i < 16; i++) next[i] = next[i - 4]! ^ prev[i]!;
    rounds.push(next);
    prev = next;
  }
  return rounds;
};

// --- Round primitives over the flat column-major state (state[r][c] = s[r+4c]).

const subBytes = (s: Uint8Array, box: Uint8Array) => {
  for (let i = 0; i < 16; i++) s[i] = box[s[i]!]!;
};

const shiftRows = (s: Uint8Array) => {
  // Row r (indices r, r+4, r+8, r+12) rotates left by r.
  let t = s[1]!;
  s[1] = s[5]!;
  s[5] = s[9]!;
  s[9] = s[13]!;
  s[13] = t;
  t = s[2]!;
  s[2] = s[10]!;
  s[10] = t;
  t = s[6]!;
  s[6] = s[14]!;
  s[14] = t;
  t = s[3]!;
  s[3] = s[15]!;
  s[15] = s[11]!;
  s[11] = s[7]!;
  s[7] = t;
};

const invShiftRows = (s: Uint8Array) => {
  // Row r rotates right by r.
  let t = s[13]!;
  s[13] = s[9]!;
  s[9] = s[5]!;
  s[5] = s[1]!;
  s[1] = t;
  t = s[2]!;
  s[2] = s[10]!;
  s[10] = t;
  t = s[6]!;
  s[6] = s[14]!;
  s[14] = t;
  t = s[3]!;
  s[3] = s[7]!;
  s[7] = s[11]!;
  s[11] = s[15]!;
  s[15] = t;
};

const mixColumns = (s: Uint8Array) => {
  for (let c = 0; c < 16; c += 4) {
    const a0 = s[c]!,
      a1 = s[c + 1]!,
      a2 = s[c + 2]!,
      a3 = s[c + 3]!;
    s[c] = gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3;
    s[c + 1] = a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3;
    s[c + 2] = a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3);
    s[c + 3] = gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2);
  }
};

const invMixColumns = (s: Uint8Array) => {
  for (let c = 0; c < 16; c += 4) {
    const a0 = s[c]!,
      a1 = s[c + 1]!,
      a2 = s[c + 2]!,
      a3 = s[c + 3]!;
    s[c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
    s[c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
    s[c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
    s[c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
  }
};

const addRoundKey = (s: Uint8Array, round: Uint8Array) => {
  for (let i = 0; i < 16; i++) s[i] = s[i]! ^ round[i]!;
};

const encryptBlock = (block: Uint8Array, rounds: Uint8Array[]): Uint8Array => {
  const s = block.slice();
  addRoundKey(s, rounds[0]!);
  for (let round = 1; round < 10; round++) {
    subBytes(s, SBOX);
    shiftRows(s);
    mixColumns(s);
    addRoundKey(s, rounds[round]!);
  }
  subBytes(s, SBOX);
  shiftRows(s);
  addRoundKey(s, rounds[10]!);
  return s;
};

const decryptBlock = (block: Uint8Array, rounds: Uint8Array[]): Uint8Array => {
  const s = block.slice();
  addRoundKey(s, rounds[10]!);
  for (let round = 9; round >= 1; round--) {
    invShiftRows(s);
    subBytes(s, INV_SBOX);
    addRoundKey(s, rounds[round]!);
    invMixColumns(s);
  }
  invShiftRows(s);
  subBytes(s, INV_SBOX);
  addRoundKey(s, rounds[0]!);
  return s;
};

const padPkcs7 = (bytes: Uint8Array): Uint8Array => {
  const padLen = 16 - (bytes.length % 16);
  const out = new Uint8Array(bytes.length + padLen);
  out.set(bytes);
  out.fill(padLen, bytes.length);
  return out;
};

const unpadPkcs7 = (bytes: Uint8Array): Uint8Array => {
  const padLen = bytes[bytes.length - 1]!;
  if (padLen < 1 || padLen > 16 || padLen > bytes.length) throw new Error('Bad PKCS#7 padding');
  for (let i = bytes.length - padLen; i < bytes.length; i++) {
    if (bytes[i] !== padLen) throw new Error('Bad PKCS#7 padding');
  }
  return bytes.slice(0, bytes.length - padLen);
};

// Exported for tests: FIPS-197 vectors exercise these directly.
export const aesEcbEncrypt = (bytes: Uint8Array, key: Uint8Array): Uint8Array => {
  const rounds = expandKey(key);
  const padded = padPkcs7(bytes);
  for (let at = 0; at < padded.length; at += 16) {
    padded.set(encryptBlock(padded.subarray(at, at + 16), rounds), at);
  }
  return padded;
};

export const aesEcbDecrypt = (bytes: Uint8Array, key: Uint8Array): Uint8Array => {
  if (bytes.length === 0 || bytes.length % 16 !== 0) throw new Error('Bad AES-ECB ciphertext');
  const rounds = expandKey(key);
  const out = bytes.slice();
  for (let at = 0; at < out.length; at += 16) {
    out.set(decryptBlock(out.subarray(at, at + 16), rounds), at);
  }
  return unpadPkcs7(out);
};

// --- Envelope helpers -------------------------------------------------------

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

const base64ToBytes = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const md5Hex = (text: string): string => {
  const digest = md5(new TextEncoder().encode(text));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
};

// The xunfei endpoints send no CORS headers for a browser origin, so like the
// mstrans transport the Tauri WebView fetches through the native HTTP plugin;
// web builds keep the page's fetch.
const httpFetch = async (url: string, init: RequestInit): Promise<Response> => {
  if (isTauriAppPlatform()) {
    const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
    return tauriFetch(url, init as Parameters<typeof tauriFetch>[1]);
  }
  return fetch(url, init);
};

interface SynthSign {
  time_stamp: string;
  sign_text: string;
}

// Exported for tests: the encrypted sign request body for one synth text.
export const buildSignRequestBody = (synthText: string): string => {
  const json = JSON.stringify({ synth_text_hash_code: md5Hex(synthText) });
  return JSON.stringify({
    req: bytesToBase64(aesEcbEncrypt(new TextEncoder().encode(json), AES_KEY)),
  });
};

// Exported for tests: the plugin's sign-response decryption, verbatim.
export const parseSignResponse = (body: string): SynthSign => {
  const json = JSON.parse(body) as { body: string };
  const plain = aesEcbDecrypt(base64ToBytes(json.body), AES_KEY);
  return JSON.parse(new TextDecoder().decode(plain)) as SynthSign;
};

// Synthesize one utterance to audio (PCM WAV, 24 kHz mono). Speed and volume
// stay at the engine's neutral values (the plugin's 50 -> 0 mapping): the
// playback rate is applied at playout, never at synthesis.
export async function fetchXunfeiTTSAudio(opts: XunfeiTTSOptions): Promise<ArrayBuffer> {
  const synthText = buildSynthText(opts.voiceCode, opts.text);
  const sign = await (async () => {
    const res = await httpFetch(SIGN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        'User-Agent': UA_BROWSER,
        Referer: 'https://peiyin.xunfei.cn/',
        Origin: 'https://peiyin.xunfei.cn',
      },
      body: buildSignRequestBody(synthText),
      signal: opts.signal,
    });
    if (!res.ok) {
      throw new XunfeiTTSError(res.status, (await res.text().catch(() => '')).slice(0, 200));
    }
    return parseSignResponse(await res.text());
  })();

  const { vid } = parseVoiceCode(opts.voiceCode);
  const url =
    `${SYNTH_URL}?ts=${encodeURIComponent(sign.time_stamp)}` +
    `&sign=${encodeURIComponent(sign.sign_text)}` +
    `&sid=&vid=${encodeURIComponent(vid)}` +
    `&volume=0&speed=0` +
    `&content=${encodeURIComponent(synthText)}&listen=0`;
  const res = await httpFetch(url, { headers: { 'User-Agent': UA_BROWSER }, signal: opts.signal });
  // A failure may still come back as HTTP 200 with a JSON/text error body
  // instead of audio, so the content type is checked too.
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || (!type.startsWith('audio/') && type !== '')) {
    throw new XunfeiTTSError(res.status, (await res.text().catch(() => '')).slice(0, 200));
  }
  const audio = await res.arrayBuffer();
  if (!audio.byteLength) throw new XunfeiTTSError(res.status, 'No audio data received.');
  return audio;
}
