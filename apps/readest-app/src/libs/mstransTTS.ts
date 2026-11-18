// Microsoft Translator TTS ("mstrans") transport, as spoken by MultiTTS 1.8.3
// (its f6 package, reverse-engineered 2026-11-17). It is a two-step HTTPS flow:
//
//   1. POST https://dev.microsofttranslator.com/apps/endpoint?api-version=1.0
//      with an HMAC-SHA256 signature header -> { r: region, t: JWT }.
//   2. POST https://<region>.tts.speech.microsoft.com/cognitiveservices/v1
//      with Bearer token + SSML body -> audio/mpeg (MP3).
//
// The signing key is a fixed constant baked into the app (the public client
// credential of the Microsoft Translator Android app), as are the client id,
// version and user id headers. No per-user login is involved. The token is a
// short-lived JWT, cached until near expiry so consecutive utterances reuse it.
//
// Unlike the Edge transport this is plain HTTP (no WebSocket subprotocol
// dance); both steps were verified live on 2026-11-17 (endpoint 200 -> region
// + JWT, synthesis 200 -> MP3).

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { isTauriAppPlatform } from '@/services/environment';

const ENDPOINT_URL = 'https://dev.microsofttranslator.com/apps/endpoint?api-version=1.0';
const SIGNING_KEY_B64 =
  'oik6PdDdMnOXemTbwvMn9de/h9lFnfBaCWbGMMZqqoSaQaqUOqjVGm5NqsmjcBI1x+sS9ugjB55HEJWRiFXYFw==';
const APP_ID = 'MSTranslatorAndroidApp';
const CLIENT_VERSION = '4.0.542a 2b44c0ba7';
const USER_ID = '697359b46d2cc641';
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
const UA_ANDROID = 'okhttp/4.5.0';
const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';
// Refresh the JWT a minute before it expires; a failed/undecodable token is
// treated as immediately stale.
const TOKEN_EXPIRY_SKEW_MS = 60_000;

export interface MstransTTSOptions {
  text: string;
  // The SSML <voice name>, e.g. zh-CN-XiaoxiaoNeural.
  voice: string;
  // The SSML xml:lang, e.g. zh-CN (derived from the voice by default).
  lang?: string;
  // Speech rate as a percentage (-100..100); 0 is the voice's natural rate.
  rate?: number;
  // Speaking style for voices that support mstts:express-as (e.g. 'cheerful');
  // 'Default' or absent reads with the voice's natural style.
  style?: string;
  // Style strength (0.01..2.0, 1 = the style's natural strength); only
  // meaningful together with a style.
  styleDegree?: number;
  signal?: AbortSignal;
}

interface AuthInfo {
  region: string;
  token: string;
  expiresAt: number;
}

// The cached app token, shared by all utterances in this process.
let authCache: AuthInfo | null = null;

const base64ToBytes = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

// Standard base64 from bytes (btoa reads binary "characters"). The noble
// hashes package has no base64 helper, so the platform primitives are used.
const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

// RFC 7231 IMF-fixdate, lowercased, as the app's SimpleDateFormat emits.
const httpDate = (date: Date): string =>
  date.toUTCString().replace(/GMT$/, '').trim().toLowerCase() + 'GMT';

// Build the X-MT-Signature header. The HMAC is over the four app fields
// CONCATENATED with no separator (String.format("%s%s%s%s", ...) in the app),
// lowercased as a whole; "::" is only used to assemble the returned header.
// Getting the separator wrong here yields a valid-looking but rejected 401.
export const buildSignature = (date: Date, uuid: string): string => {
  const encoded = encodeURIComponent(ENDPOINT_URL.split('://')[1]!).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const time = httpDate(date);
  const body = `${APP_ID}${encoded}${time}${uuid}`.toLowerCase();
  // noble's signature is hmac(hash, KEY, MESSAGE) — key first, message second.
  const sig = bytesToBase64(
    hmac(sha256, base64ToBytes(SIGNING_KEY_B64), new TextEncoder().encode(body)),
  );
  return `${APP_ID}::${sig}::${time}::${uuid}`;
};

// JWT exp is in seconds since epoch; a missing/invalid exp means "stale now".
const tokenExpiry = (token: string): number => {
  try {
    const payload = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
    const json = JSON.parse(new TextDecoder().decode(base64ToBytes(padded))) as { exp?: number };
    return json.exp ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
};

const randomHex = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

// The Microsoft endpoints send no CORS headers for the app's origin, so the
// Tauri WebView's fetch is blocked. Like shareImport, the app uses the native
// HTTP plugin (which ignores CORS); web builds keep the page's fetch.
const httpFetch = async (url: string, init: RequestInit): Promise<Response> => {
  if (isTauriAppPlatform()) {
    const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
    return tauriFetch(url, init as Parameters<typeof tauriFetch>[1]);
  }
  return fetch(url, init);
};

// Fetch a fresh region + token with a new signature (the date/uuid are unique
// per request, so tokens are never fetched concurrently with the same header).
async function requestAuth(signal?: AbortSignal): Promise<AuthInfo> {
  const date = new Date();
  const headers: Record<string, string> = {
    'Accept-Language': 'en-US',
    'X-ClientVersion': CLIENT_VERSION,
    'X-UserId': USER_ID,
    'X-HomeGeographicRegion': 'US',
    'X-ClientTraceId': crypto.randomUUID(),
    'X-MT-Signature': buildSignature(date, randomHex()),
    'User-Agent': UA_ANDROID,
    'Content-Type': 'application/json; charset=utf-8',
  };
  const res = await httpFetch(ENDPOINT_URL, { method: 'POST', headers, body: '', signal });
  if (!res.ok) throw new Error(`Microsoft TTS auth failed: HTTP ${res.status}`);
  const json = (await res.json()) as { r?: string; t?: string };
  if (!json.r || !json.t) throw new Error('Microsoft TTS auth returned no region/token.');
  return { region: json.r, token: json.t, expiresAt: tokenExpiry(json.t) };
}

async function getAuth(signal?: AbortSignal): Promise<AuthInfo> {
  const now = Date.now();
  if (authCache && authCache.expiresAt - TOKEN_EXPIRY_SKEW_MS > now) return authCache;
  const auth = await requestAuth(signal);
  authCache = auth;
  return auth;
}

export class MstransTTSError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(`Microsoft TTS error ${status}: ${detail}`);
    this.name = 'MstransTTSError';
    this.status = status;
  }
}

// Escape text for use inside an SSML element (the caller's sample text is
// plain prose but may contain XML-significant characters).
const escapeXml = (text: string): string =>
  text.replace(/[<>&"']/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c === '"' ? '&quot;' : '&apos;',
  );

const buildSSML = (opts: MstransTTSOptions): string => {
  const lang = opts.lang ?? opts.voice.split('-').slice(0, 2).join('-');
  const rate = Math.round(opts.rate ?? 0);
  // A non-default style wraps the text in mstts:express-as; the endpoint
  // ignores unknown styles (falls back to the voice's default) and clamps
  // styledegree, so neither can break synthesis. styledegree is only
  // meaningful with a style and 1 is its natural strength, so it is sent
  // only when it differs.
  let inner = escapeXml(opts.text);
  const style = opts.style && opts.style !== 'Default' ? escapeXml(opts.style) : '';
  if (style) {
    const degree =
      opts.styleDegree != null && opts.styleDegree > 0 && opts.styleDegree !== 1
        ? ` styledegree="${opts.styleDegree}"`
        : '';
    inner = `<mstts:express-as style="${style}"${degree}>${inner}</mstts:express-as>`;
  }
  return (
    `<speak xmlns="http://www.w3.org/2001/10/synthesis" ` +
    `xmlns:mstts="http://www.w3.org/2001/mstts" version="1.0" xml:lang="${lang}">` +
    `<voice name="${opts.voice}"><prosody rate="${rate}%" pitch="0%" volume="100">` +
    `${inner}</prosody></voice></speak>`
  );
};

// Synthesize one utterance to MP3. A 401 invalidates the cached token and the
// request is retried once with a fresh signature/token (tokens can be revoked
// server-side before their exp).
export async function fetchMstransTTSAudio(opts: MstransTTSOptions): Promise<ArrayBuffer> {
  const ssml = buildSSML(opts);
  const synthesize = async (auth: AuthInfo, signal?: AbortSignal) => {
    const url = `https://${auth.region}.tts.speech.microsoft.com/cognitiveservices/v1`;
    return httpFetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'X-Microsoft-OutputFormat': OUTPUT_FORMAT,
        'Content-Type': 'application/ssml+xml',
        'User-Agent': UA_BROWSER,
      },
      body: ssml,
      signal,
    });
  };

  let auth = await getAuth(opts.signal);
  let res = await synthesize(auth, opts.signal);
  if (res.status === 401) {
    authCache = null;
    auth = await getAuth(opts.signal);
    res = await synthesize(auth, opts.signal);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    throw new MstransTTSError(res.status, detail);
  }
  return res.arrayBuffer();
}

// Exported for tests: reset the module-level token cache.
export const resetMstransAuthCache = () => {
  authCache = null;
};
