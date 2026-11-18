import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  platform: { isTauriAppPlatform: vi.fn(() => false) },
  fetch: vi.fn(),
}));

vi.mock('@/services/environment', () => state.platform);

import {
  aesEcbDecrypt,
  aesEcbEncrypt,
  buildSignRequestBody,
  buildSynthText,
  fetchXunfeiTTSAudio,
  parseSignResponse,
  parseVoiceCode,
  processSpecialSymbols,
  XunfeiTTSError,
} from '@/libs/xunfeiTTS';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((b) => parseInt(b, 16)));

describe('xunfei AES-128-ECB', () => {
  // FIPS-197 appendix C.1.
  it('matches the FIPS-197 block vector', () => {
    const key = unhex('000102030405060708090a0b0c0d0e0f');
    const plain = unhex('00112233445566778899aabbccddeeff');
    const cipher = aesEcbEncrypt(plain, key);
    expect(hex(cipher.subarray(0, 16))).toBe('69c4e0d86a7b0430d8cdb78070b4c55a');
    expect(hex(aesEcbDecrypt(cipher, key))).toBe(hex(plain));
  });

  it('round-trips arbitrary lengths under the service key', () => {
    const key = new TextEncoder().encode('G%.g7"Y&Nf^40Ee<');
    expect(key.length).toBe(16);
    for (const text of ['', '测', '你好，世界！', 'a'.repeat(33), '长'.repeat(100)]) {
      const bytes = new TextEncoder().encode(text);
      const decrypted = aesEcbDecrypt(aesEcbEncrypt(bytes, key), key);
      expect(new TextDecoder().decode(decrypted)).toBe(text);
    }
  });
});

describe('xunfei text building', () => {
  it('spells out the special symbols verbatim from the plugin', () => {
    expect(processSpecialSymbols('a#b&c!')).toBe('a井号b和c感叹号');
    expect(processSpecialSymbols('你好。')).toBe('你好。');
  });

  it('splits the voice code into vid and emo, two-digit emo included', () => {
    expect(parseVoiceCode('130048_4')).toEqual({ vid: '130048', emo: '4' });
    expect(parseVoiceCode('130087_12')).toEqual({ vid: '130087', emo: '12' });
    expect(parseVoiceCode('575071068')).toEqual({ vid: '575071068', emo: '' });
  });

  it('prefixes the emo tag and leaves plain voices untouched', () => {
    expect(buildSynthText('130048_4', '你好')).toBe('[em4:0]你好');
    expect(buildSynthText('130087_12', 'a#')).toBe('[em12:0]a井号');
    expect(buildSynthText('575071068', '你好')).toBe('你好');
  });
});

describe('xunfei envelope', () => {
  const key = new TextEncoder().encode('G%.g7"Y&Nf^40Ee<');

  it('encrypts the md5 json into a decodable sign request', () => {
    const body = JSON.parse(buildSignRequestBody('测试文本')) as { req: string };
    const bin = atob(body.req);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const plain = new TextDecoder().decode(aesEcbDecrypt(bytes, key));
    expect(JSON.parse(plain)).toEqual({
      // md5("测试文本") in hex.
      synth_text_hash_code: 'd9f09b7badda07e6db79008e3e05a69d',
    });
  });

  it('parses the encrypted sign response', () => {
    const response = JSON.stringify({
      body: btoa(
        String.fromCharCode(
          ...aesEcbEncrypt(
            new TextEncoder().encode(
              JSON.stringify({ time_stamp: '1700000000', sign_text: 'abc123' }),
            ),
            key,
          ),
        ),
      ),
    });
    expect(parseSignResponse(response)).toEqual({ time_stamp: '1700000000', sign_text: 'abc123' });
  });
});

describe('xunfei synthesis flow', () => {
  beforeEach(() => {
    state.fetch.mockReset();
    state.platform.isTauriAppPlatform.mockReturnValue(false);
    vi.stubGlobal('fetch', state.fetch);
  });

  const signResponse = () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () =>
      JSON.stringify({
        body: btoa(
          String.fromCharCode(
            ...aesEcbEncrypt(
              new TextEncoder().encode(JSON.stringify({ time_stamp: '1', sign_text: 's' })),
              new TextEncoder().encode('G%.g7"Y&Nf^40Ee<'),
            ),
          ),
        ),
      }),
  });

  it('requests a sign then fetches the synth audio with the vid', async () => {
    state.fetch.mockResolvedValueOnce(signResponse()).mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'audio/mpeg' }),
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    });
    const audio = await fetchXunfeiTTSAudio({ text: '你#好', voiceCode: '130048_4' });
    expect(audio.byteLength).toBe(3);
    expect(state.fetch).toHaveBeenCalledTimes(2);
    const [signUrl, signInit] = state.fetch.mock.calls[0]!;
    expect(signUrl).toBe('https://peiyin.xunfei.cn/web-server/1.0/works_synth_sign');
    expect(signInit.method).toBe('POST');
    const [synthUrl] = state.fetch.mock.calls[1]!;
    expect(synthUrl).toContain('https://peiyin.xunfei.cn/synth?ts=1&sign=s&sid=&vid=130048');
    expect(synthUrl).toContain('&volume=0&speed=0');
    expect(synthUrl).toContain(`&content=${encodeURIComponent('[em4:0]你井号好')}`);
    expect(synthUrl).toContain('&listen=0');
  });

  it('maps a failed sign request to a transport error', async () => {
    state.fetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      headers: new Headers(),
      text: async () => 'overloaded',
    });
    await expect(fetchXunfeiTTSAudio({ text: '测', voiceCode: '575071068' })).rejects.toThrow(
      XunfeiTTSError,
    );
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });

  it('treats a non-audio 200 body as an error', async () => {
    state.fetch.mockResolvedValueOnce(signResponse()).mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => '{"error":"quota"}',
    });
    await expect(fetchXunfeiTTSAudio({ text: '测', voiceCode: '575071068' })).rejects.toThrow(
      XunfeiTTSError,
    );
  });
});
