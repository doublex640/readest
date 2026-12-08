import { describe, test, expect } from 'vitest';
import {
  isLocalClientHost,
  isLoopbackHttpUrl,
  relayRequestUrl,
  RELAY_PATH,
} from '@/services/ai/utils/localLlmRelay';

// LOCAL CUSTOMIZATION (L94): the web build forwards loopback AI calls through
// our own origin. These guards decide what may be relayed and who may use the
// relay — getting them wrong turns the route into an open proxy.

describe('isLoopbackHttpUrl', () => {
  test('accepts this machine', () => {
    expect(isLoopbackHttpUrl('http://127.0.0.1:8080/v1')).toBe(true);
    expect(isLoopbackHttpUrl('http://localhost:11434/api/tags')).toBe(true);
    expect(isLoopbackHttpUrl('http://[::1]:8080/v1/models')).toBe(true);
    expect(isLoopbackHttpUrl('https://127.0.0.1/v1')).toBe(true);
  });

  test('rejects everything else', () => {
    expect(isLoopbackHttpUrl('https://openrouter.ai/api/v1')).toBe(false);
    expect(isLoopbackHttpUrl('http://192.168.1.5:8080/v1')).toBe(false);
    expect(isLoopbackHttpUrl('http://10.0.0.9:8080/v1')).toBe(false);
    expect(isLoopbackHttpUrl('http://127.0.0.1.evil.com:8080/v1')).toBe(false);
    expect(isLoopbackHttpUrl('ftp://127.0.0.1/v1')).toBe(false);
    expect(isLoopbackHttpUrl('not-a-url')).toBe(false);
    expect(isLoopbackHttpUrl('')).toBe(false);
  });
});

describe('isLocalClientHost', () => {
  test('accepts loopback hosts with or without a port', () => {
    expect(isLocalClientHost('localhost:3000')).toBe(true);
    expect(isLocalClientHost('127.0.0.1:3000')).toBe(true);
    expect(isLocalClientHost('[::1]:3000')).toBe(true);
  });

  test('accepts private LAN hosts (phone on the same Wi-Fi)', () => {
    expect(isLocalClientHost('192.168.1.105:3000')).toBe(true);
    expect(isLocalClientHost('10.1.2.3')).toBe(true);
    expect(isLocalClientHost('172.16.0.4:3000')).toBe(true);
    expect(isLocalClientHost('172.31.255.1')).toBe(true);
    expect(isLocalClientHost('desktop-pc:3000')).toBe(true);
  });

  test('rejects public hosts', () => {
    expect(isLocalClientHost('readest.com')).toBe(false);
    expect(isLocalClientHost('app.readest.com:443')).toBe(false);
    expect(isLocalClientHost('172.32.0.1')).toBe(false);
    expect(isLocalClientHost('')).toBe(false);
    expect(isLocalClientHost(null)).toBe(false);
  });
});

describe('relayRequestUrl', () => {
  test('encodes the target into a same-origin path', () => {
    const url = relayRequestUrl('http://127.0.0.1:8080/v1/chat/completions');
    expect(url.startsWith(`${RELAY_PATH}?url=`)).toBe(true);
    const encoded = url.slice(url.indexOf('url=') + 4);
    expect(decodeURIComponent(encoded)).toBe('http://127.0.0.1:8080/v1/chat/completions');
    // Must stay relative so it resolves against the current origin.
    expect(url.startsWith('/')).toBe(true);
  });
});
