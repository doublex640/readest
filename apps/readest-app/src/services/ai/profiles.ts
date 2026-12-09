import type { AIProviderProfile, AISettings } from './types';

/**
 * LOCAL CUSTOMIZATION (not upstream): pure helpers for named provider profiles.
 * Kept separate from the React panel so the save / switch / rename / delete
 * rules can be unit-tested without mounting settings UI.
 *
 * A profile captures ONLY provider setup fields. Global AI behaviour flags
 * (`enabled`, `disableThinking`, `roleSystemPrompt`, `reedy`, …) are deliberately
 * excluded: switching a provider profile must never flip unrelated switches.
 */

export const DEFAULT_PROFILE_ID = '__default__';
export const NEW_PROFILE_ID = '__new__';

export interface ProfileFields {
  provider: AISettings['provider'];
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaEmbeddingModel: string;
  aiGatewayApiKey: string;
  aiGatewayModel: string;
  aiGatewayCustomModel: string;
  openrouterApiKey: string;
  openrouterBaseUrl: string;
  openrouterModel: string;
  openrouterEmbeddingModel: string;
}

/** Read the provider setup out of live panel state. */
export function fieldsFromState(state: ProfileFields): ProfileFields {
  return {
    provider: state.provider,
    ollamaBaseUrl: state.ollamaBaseUrl,
    ollamaModel: state.ollamaModel,
    ollamaEmbeddingModel: state.ollamaEmbeddingModel,
    aiGatewayApiKey: state.aiGatewayApiKey,
    aiGatewayModel: state.aiGatewayModel,
    aiGatewayCustomModel: state.aiGatewayCustomModel,
    openrouterApiKey: state.openrouterApiKey,
    openrouterBaseUrl: state.openrouterBaseUrl,
    openrouterModel: state.openrouterModel,
    openrouterEmbeddingModel: state.openrouterEmbeddingModel,
  };
}

/** Build a profile from current fields. `id` is '' only for the built-in default. */
export function makeProfile(id: string, name: string, fields: ProfileFields): AIProviderProfile {
  return {
    id,
    name,
    provider: fields.provider,
    ollamaBaseUrl: fields.ollamaBaseUrl,
    ollamaModel: fields.ollamaModel,
    ollamaEmbeddingModel: fields.ollamaEmbeddingModel,
    aiGatewayApiKey: fields.aiGatewayApiKey,
    aiGatewayModel: fields.aiGatewayModel,
    aiGatewayCustomModel: fields.aiGatewayCustomModel,
    openrouterApiKey: fields.openrouterApiKey,
    openrouterBaseUrl: fields.openrouterBaseUrl,
    openrouterModel: fields.openrouterModel,
    openrouterEmbeddingModel: fields.openrouterEmbeddingModel,
  };
}

/** The AISettings patch applied when a profile is selected. */
export function fieldsOfProfile(profile: AIProviderProfile): ProfileFields {
  return {
    provider: profile.provider,
    ollamaBaseUrl: profile.ollamaBaseUrl,
    ollamaModel: profile.ollamaModel,
    ollamaEmbeddingModel: profile.ollamaEmbeddingModel,
    aiGatewayApiKey: profile.aiGatewayApiKey ?? '',
    aiGatewayModel: profile.aiGatewayModel ?? '',
    aiGatewayCustomModel: profile.aiGatewayCustomModel ?? '',
    openrouterApiKey: profile.openrouterApiKey ?? '',
    openrouterBaseUrl: profile.openrouterBaseUrl ?? '',
    openrouterModel: profile.openrouterModel ?? '',
    openrouterEmbeddingModel: profile.openrouterEmbeddingModel ?? '',
  };
}

/** Insert or replace a profile, keeping list order stable on rename/save. */
export function upsertProfile(
  profiles: AIProviderProfile[],
  profile: AIProviderProfile,
): AIProviderProfile[] {
  const index = profiles.findIndex((p) => p.id === profile.id);
  if (index < 0) return [...profiles, profile];
  const next = [...profiles];
  next[index] = profile;
  return next;
}

/** Remove a profile; the built-in default can never be removed. */
export function removeProfile(profiles: AIProviderProfile[], id: string): AIProviderProfile[] {
  if (id === DEFAULT_PROFILE_ID) return profiles;
  return profiles.filter((p) => p.id !== id);
}

/**
 * Validate a proposed name. Returns an error key, or '' when acceptable.
 * Uniqueness is by display name only — the built-in default is identified by
 * `DEFAULT_PROFILE_ID`, not by its translated label, so a user name that
 * happens to read "默认方案" in another locale is harmless.
 */
export function profileNameError(
  name: string,
  profiles: AIProviderProfile[],
  editingId: string,
): string {
  const trimmed = name.trim();
  if (!trimmed) return 'empty';
  if (
    profiles.some(
      (p) => p.id !== editingId && p.name.trim().toLowerCase() === trimmed.toLowerCase(),
    )
  ) {
    return 'duplicate';
  }
  return '';
}

/** Stable id for a newly saved profile. */
export function newProfileId(): string {
  return `profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
