import type { TTSRoleCharacter } from '@/types/book';
import { xrayKey } from '@/services/xray/snapshot';
import type { XRayEntity } from '@/services/xray/types';
import { getBookXRay, isXRayAvailable } from '@/services/xray/xrayService';

// LOCAL CUSTOMIZATION (not upstream): import the book's X-Ray characters into
// a role table. X-Ray is built from what the reader has already read, so it
// adds no model request and gives the cast a starting point before any AI
// recognition. The rules mirror the upstream merged version: a character whose
// own name is already present, or whose alias matches an existing name, is not
// imported again.

export interface XRayCharacterImport {
  name: string;
  aliases: string[];
}

/** The X-Ray characters not already represented in `characters`. */
export const xrayCharactersFrom = (
  entities: readonly XRayEntity[],
  characters: readonly Pick<TTSRoleCharacter, 'name' | 'aliases'>[],
): XRayCharacterImport[] => {
  const names = new Set(characters.map(({ name }) => xrayKey(name)).filter(Boolean));
  const all = new Set([
    ...names,
    ...characters.flatMap(({ aliases }) => aliases.map(xrayKey)).filter(Boolean),
  ]);
  const seen = new Set<string>();
  const out: XRayCharacterImport[] = [];
  for (const { type, name, aliases } of entities) {
    if (type !== 'character') continue;
    const key = xrayKey(name);
    if (!key || all.has(key) || seen.has(key)) continue;
    if (aliases.some((alias) => names.has(xrayKey(alias)))) continue;
    seen.add(key);
    const trimmed = name.trim();
    if (!trimmed) continue;
    out.push({
      name: trimmed,
      aliases: [
        ...new Set(aliases.map((alias) => alias.trim()).filter((alias) => alias.length > 0)),
      ],
    });
  }
  return out;
};

/** Read the open book's X-Ray and return the characters it has met so far. */
export const loadXRayCharacters = async (
  bookKey: string,
  characters: readonly Pick<TTSRoleCharacter, 'name' | 'aliases'>[],
): Promise<XRayCharacterImport[]> => {
  if (!bookKey || !isXRayAvailable()) return [];
  const xray = await getBookXRay(bookKey);
  return xrayCharactersFrom(xray?.entities ?? [], characters);
};
