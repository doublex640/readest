import { describe, expect, it, vi } from 'vitest';
import type { XRayEntity } from '@/services/xray/types';
import { xrayCharactersFrom } from '@/services/tts/roleXRay';

const entity = (name: string, aliases: string[] = [], type: XRayEntity['type'] = 'character') =>
  ({ name, aliases, type, description: '', facts: [], quotes: [] }) as XRayEntity;

describe('X-Ray character import', () => {
  it('keeps only new character entities, in order, with their aliases', () => {
    const found = xrayCharactersFrom(
      [
        entity('Tom'),
        entity('Anna', ['Nan']),
        entity('London', [], 'location'),
        entity('Thomas', ['Tom']),
        entity(' Anna ', [' Nan ']),
      ],
      [{ name: 'Tom', aliases: ['Thomas'] }],
    );
    expect(found).toEqual([{ name: 'Anna', aliases: ['Nan'] }]);
  });

  it('does not import an entity whose alias is already an existing name', () => {
    const found = xrayCharactersFrom(
      [entity('Mrs. Baker', ['Anna']), entity('Tommy', ['Anna'])],
      [{ name: 'Anna', aliases: [] }],
    );
    expect(found).toEqual([]);
  });

  it('leaves existing cards untouched and returns nothing for non-character X-Ray data', () => {
    expect(xrayCharactersFrom([entity('Anna')], [{ name: 'Anna', aliases: [] }])).toEqual([]);
    expect(xrayCharactersFrom([entity('London', [], 'location')], [])).toEqual([]);
  });
});

vi.mock('@/services/xray/xrayService', () => ({
  isXRayAvailable: vi.fn(() => true),
  getBookXRay: vi.fn(async () => ({
    entities: [entity('Tom'), entity('Anna', ['Nan']), entity('London', [], 'location')],
    relationships: [],
    events: [],
  })),
}));
vi.mock('@/services/xray/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xray/snapshot')>()),
}));

import { loadXRayCharacters } from '@/services/tts/roleXRay';

describe('loadXRayCharacters', () => {
  it('reads the open book X-Ray and filters clearly invalid names', async () => {
    const found = await loadXRayCharacters('book-hash', [{ name: 'Tom', aliases: [] }]);
    expect(found).toEqual([{ name: 'Anna', aliases: ['Nan'] }]);
  });
});
