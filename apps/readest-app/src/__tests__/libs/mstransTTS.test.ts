import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The transport uses only fetch + Web Crypto (both present in happy-dom/node).
// Intercept fetch so no real Microsoft endpoint is contacted; the signature
// and SSML are asserted from the recorded requests.
const state = vi.hoisted(() => ({
  fetch: vi.fn(),
}));

vi.stubGlobal('fetch', state.fetch);

import { buildSignature, fetchMstransTTSAudio, resetMstransAuthCache } from '@/libs/mstransTTS';

const jwt = (expSeconds: number) => {
  const header = btoa(JSON.stringify({ alg: 'ES256' }));
  const payload = btoa(JSON.stringify({ region: 'eastasia', exp: expSeconds })).replace(/=/g, '');
  return `${header}.${payload}.sig`;
};

const okJson = (token: string) =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ r: 'eastasia', t: token }),
    text: async () => '',
  }) as unknown as Response;

const okAudio = () =>
  ({
    ok: true,
    status: 200,
    arrayBuffer: async () => new Uint8Array([0xff, 0xf3, 0x64, 0xc4]).buffer,
    text: async () => '',
  }) as unknown as Response;

const errResponse = (status: number) =>
  ({
    ok: false,
    status,
    text: async () => 'denied',
    arrayBuffer: async () => new Uint8Array().buffer,
  }) as unknown as Response;

const reqAt = (call: number) => state.fetch.mock.calls[call] as [string, RequestInit];

describe('mstransTTS transport', () => {
  beforeEach(() => {
    resetMstransAuthCache();
    state.fetch.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Regression: the HMAC input is the four fields CONCATENATED with no "::".
  // This exact signature was captured live from MultiTTS's own signing method
  // (F6.b.i); using "::" in the HMAC input returns HTTP 401.
  it('HMACs the fields concatenated without separators (live-captured vector)', () => {
    const sig = buildSignature(
      new Date('2026-11-17T15:37:22Z'),
      'a525ccfc44c54d1285571fa94abfdd66',
    );
    expect(sig).toBe(
      'MSTranslatorAndroidApp::Y4Vs7rb8a1l85GHJMqhiNCo5yy9SWzxXxKTm86hQ1jU=::' +
        'tue, 17 nov 2026 15:37:22GMT::a525ccfc44c54d1285571fa94abfdd66',
    );
  });

  it('signs the endpoint request and synthesizes SSML with a Bearer token', async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    state.fetch.mockResolvedValueOnce(okJson(token)).mockResolvedValueOnce(okAudio());

    const audio = await fetchMstransTTSAudio({ text: '你好<A&B>', voice: 'zh-CN-XiaoxiaoNeural' });

    expect(new Uint8Array(audio)).toEqual(new Uint8Array([0xff, 0xf3, 0x64, 0xc4]));
    const [authUrl, authInit] = reqAt(0);
    expect(authUrl).toContain('dev.microsofttranslator.com/apps/endpoint');
    expect(authInit.method).toBe('POST');
    const authHeaders = authInit.headers as Record<string, string>;
    expect(authHeaders['X-MT-Signature']).toMatch(
      /^MSTranslatorAndroidApp::[A-Za-z0-9+/=]+::[a-z]{3}, \d{2} [a-z]{3} \d{4} \d{2}:\d{2}:\d{2}GMT::[0-9a-f]{32}$/,
    );
    expect(authHeaders['X-UserId']).toBe('697359b46d2cc641');

    const [ttsUrl, ttsInit] = reqAt(1);
    expect(ttsUrl).toBe('https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1');
    const ttsHeaders = ttsInit.headers as Record<string, string>;
    expect(ttsHeaders['Authorization']).toBe(`Bearer ${token}`);
    expect(ttsHeaders['X-Microsoft-OutputFormat']).toBe('audio-24khz-48kbitrate-mono-mp3');
    expect(ttsInit.body).toContain('<voice name="zh-CN-XiaoxiaoNeural">');
    expect(ttsInit.body).toContain('xml:lang="zh-CN"');
    expect(ttsInit.body).toContain('你好&lt;A&amp;B&gt;');
  });

  it('wraps the text in mstts:express-as when a style is set', async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    state.fetch.mockResolvedValueOnce(okJson(token)).mockResolvedValueOnce(okAudio());

    await fetchMstransTTSAudio({
      text: '你好',
      voice: 'zh-CN-XiaoxiaoNeural',
      style: 'cheerful',
      styleDegree: 1.5,
    });

    const [, ttsInit] = reqAt(1);
    expect(ttsInit.body).toContain(
      '<mstts:express-as style="cheerful" styledegree="1.5">你好</mstts:express-as>',
    );
  });

  it('omits express-as for the Default style and styledegree at strength 1', async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    state.fetch
      .mockResolvedValueOnce(okJson(token))
      .mockResolvedValueOnce(okAudio())
      .mockResolvedValueOnce(okAudio());

    await fetchMstransTTSAudio({
      text: '默认',
      voice: 'zh-CN-XiaoxiaoNeural',
      style: 'Default',
      styleDegree: 2,
    });
    await fetchMstransTTSAudio({
      text: '自然强度',
      voice: 'zh-CN-XiaoxiaoNeural',
      style: 'sad',
      styleDegree: 1,
    });

    const [, firstInit] = reqAt(1);
    expect(firstInit.body).not.toContain('express-as');
    const [, secondInit] = reqAt(2);
    expect(secondInit.body).toContain('<mstts:express-as style="sad">');
    expect(secondInit.body).not.toContain('styledegree');
  });

  it('caches the token until near expiry, so consecutive utterances reuse it', async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    state.fetch
      .mockResolvedValueOnce(okJson(token))
      .mockResolvedValueOnce(okAudio())
      .mockResolvedValueOnce(okAudio());

    await fetchMstransTTSAudio({ text: '一', voice: 'zh-CN-XiaoxiaoNeural' });
    await fetchMstransTTSAudio({ text: '二', voice: 'zh-CN-XiaoxiaoNeural' });

    expect(state.fetch).toHaveBeenCalledTimes(3);
    expect(reqAt(0)[0]).toContain('/apps/endpoint');
    expect(reqAt(1)[0]).toContain('/cognitiveservices/v1');
    expect(reqAt(2)[0]).toContain('/cognitiveservices/v1');
  });

  it('renews the token once on HTTP 401', async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    state.fetch
      .mockResolvedValueOnce(okJson(token))
      .mockResolvedValueOnce(errResponse(401))
      .mockResolvedValueOnce(okJson(token))
      .mockResolvedValueOnce(okAudio());

    await fetchMstransTTSAudio({ text: '重试', voice: 'zh-CN-XiaoxiaoNeural' });

    expect(state.fetch).toHaveBeenCalledTimes(4);
    expect(reqAt(2)[0]).toContain('/apps/endpoint');
    expect(reqAt(3)[0]).toContain('/cognitiveservices/v1');
  });

  it('surfaces HTTP errors as MstransTTSError with the status', async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    state.fetch.mockResolvedValueOnce(okJson(token)).mockResolvedValueOnce(errResponse(400));

    await expect(
      fetchMstransTTSAudio({ text: 'x', voice: 'zh-CN-XiaoxiaoNeural' }),
    ).rejects.toMatchObject({ name: 'MstransTTSError', status: 400 });
  });
});
