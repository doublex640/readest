import clsx from 'clsx';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  PiCheckCircle,
  PiWarningCircle,
  PiArrowsClockwise,
  PiSpinner,
  PiCaretDown,
} from 'react-icons/pi';

import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useEnv } from '@/context/EnvContext';
import ModalPortal from '@/components/ModalPortal';
import { getAIProvider } from '@/services/ai/providers';
import {
  fetchOpenRouterModels,
  type OpenRouterModelInfo,
} from '@/services/ai/providers/OpenRouterProvider';
import { DEFAULT_AI_SETTINGS, GATEWAY_MODELS, MODEL_PRICING } from '@/services/ai/constants';
import { ollamaRootUrl } from '@/services/ai/utils/ollamaUrl';
import { getAIFetch } from '@/services/ai/utils/httpFetch';
import type { AISettings, AIProviderName } from '@/services/ai/types';
import {
  DEFAULT_PROFILE_ID,
  NEW_PROFILE_ID,
  fieldsFromState,
  fieldsOfProfile,
  makeProfile,
  newProfileId,
  profileNameError,
  removeProfile,
  upsertProfile,
  type ProfileFields,
} from '@/services/ai/profiles';
import { eventDispatcher } from '@/utils/event';
import { exportReedyMetricsBundle } from '@/services/reedy/instrumentation';
import { isTauriAppPlatform } from '@/services/environment';
import {
  ROLE_BATCH_DEFAULT,
  ROLE_BATCH_MAX,
  ROLE_BATCH_MIN,
  ROLE_MAX_CHARACTERS_DEFAULT,
  ROLE_MAX_CHARACTERS_MAX,
  ROLE_MAX_CHARACTERS_MIN,
  ROLE_TIMEOUT_DEFAULT_SEC,
  ROLE_VOICE_TEMPERATURE_DEFAULT,
  ROLE_VOICE_TEMPERATURE_MAX,
  ROLE_VOICE_TEMPERATURE_MIN,
  roleBatchOf,
  roleMaxCharactersOf,
  roleTimeoutOf,
  voiceTemperatureOf,
} from '@/services/tts/roleAi';
import { BoxedList, SettingLabel, SettingsRow, SettingsSwitchRow } from './primitives';

type ConnectionStatus = 'idle' | 'testing' | 'success' | 'error';
type CustomModelStatus = 'idle' | 'validating' | 'valid' | 'invalid';

const CUSTOM_MODEL_VALUE = '__custom__';

interface ModelOption {
  id: string;
  label: string;
  inputCost: string;
  outputCost: string;
}

const getModelOptions = (): ModelOption[] => [
  {
    id: GATEWAY_MODELS.GEMINI_FLASH_LITE,
    label: 'Gemini 2.5 Flash Lite',
    inputCost: MODEL_PRICING[GATEWAY_MODELS.GEMINI_FLASH_LITE]?.input ?? '?',
    outputCost: MODEL_PRICING[GATEWAY_MODELS.GEMINI_FLASH_LITE]?.output ?? '?',
  },
  {
    id: GATEWAY_MODELS.GPT_5_NANO,
    label: 'GPT-5 Nano',
    inputCost: MODEL_PRICING[GATEWAY_MODELS.GPT_5_NANO]?.input ?? '?',
    outputCost: MODEL_PRICING[GATEWAY_MODELS.GPT_5_NANO]?.output ?? '?',
  },
  {
    id: GATEWAY_MODELS.LLAMA_4_SCOUT,
    label: 'Llama 4 Scout',
    inputCost: MODEL_PRICING[GATEWAY_MODELS.LLAMA_4_SCOUT]?.input ?? '?',
    outputCost: MODEL_PRICING[GATEWAY_MODELS.LLAMA_4_SCOUT]?.output ?? '?',
  },
  {
    id: GATEWAY_MODELS.GROK_4_1_FAST,
    label: 'Grok 4.1 Fast',
    inputCost: MODEL_PRICING[GATEWAY_MODELS.GROK_4_1_FAST]?.input ?? '?',
    outputCost: MODEL_PRICING[GATEWAY_MODELS.GROK_4_1_FAST]?.output ?? '?',
  },
  {
    id: GATEWAY_MODELS.DEEPSEEK_V3_2,
    label: 'DeepSeek V3.2',
    inputCost: MODEL_PRICING[GATEWAY_MODELS.DEEPSEEK_V3_2]?.input ?? '?',
    outputCost: MODEL_PRICING[GATEWAY_MODELS.DEEPSEEK_V3_2]?.output ?? '?',
  },
  {
    id: GATEWAY_MODELS.QWEN_3_235B,
    label: 'Qwen 3 235B',
    inputCost: MODEL_PRICING[GATEWAY_MODELS.QWEN_3_235B]?.input ?? '?',
    outputCost: MODEL_PRICING[GATEWAY_MODELS.QWEN_3_235B]?.output ?? '?',
  },
];

const AIPanel: React.FC = () => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();

  const aiSettings: AISettings = settings?.aiSettings ?? DEFAULT_AI_SETTINGS;

  const [enabled, setEnabled] = useState(aiSettings.enabled);
  const [reedyEnabled, setReedyEnabled] = useState(aiSettings.reedy?.enabled ?? false);
  const [reedyAgentRuntime, setReedyAgentRuntime] = useState(
    (aiSettings.reedy?.runtime ?? 'mvp') === 'agent',
  );
  const [provider, setProvider] = useState<AIProviderName>(aiSettings.provider);
  const [ollamaUrl, setOllamaUrl] = useState(aiSettings.ollamaBaseUrl);
  const [ollamaModel, setOllamaModel] = useState(aiSettings.ollamaModel);
  const [ollamaEmbeddingModel, setOllamaEmbeddingModel] = useState(aiSettings.ollamaEmbeddingModel);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  // Why the last probe failed (HTTP status / network / CORS). The bare
  // "No models detected" left the user guessing whether the port was wrong.
  const [ollamaModelsError, setOllamaModelsError] = useState('');
  // Set when the URL turns out to be an OpenAI-compatible server rather than a
  // native Ollama one (llama.cpp / llama-swap / LM Studio / vLLM). Holds the
  // `/v1` base URL to carry over if the user accepts the switch.
  const [ollamaAltServer, setOllamaAltServer] = useState('');
  const [gatewayKey, setGatewayKey] = useState(aiSettings.aiGatewayApiKey ?? '');

  // ---- OpenRouter (OpenAI-compatible) state ----
  const [openrouterKey, setOpenrouterKey] = useState(aiSettings.openrouterApiKey ?? '');
  const [openrouterUrl, setOpenrouterUrl] = useState(
    aiSettings.openrouterBaseUrl ?? DEFAULT_AI_SETTINGS.openrouterBaseUrl ?? '',
  );
  const [openrouterModel, setOpenrouterModel] = useState(aiSettings.openrouterModel ?? '');
  const [openrouterEmbeddingModel, setOpenrouterEmbeddingModel] = useState(
    aiSettings.openrouterEmbeddingModel ?? '',
  );
  const [openrouterModels, setOpenrouterModels] = useState<OpenRouterModelInfo[]>([]);
  const [openrouterFetchingModels, setOpenrouterFetchingModels] = useState(false);
  const [openrouterModelsError, setOpenrouterModelsError] = useState('');

  // ---- Provider profiles (LOCAL CUSTOMIZATION, not upstream) ----
  // The built-in default is a snapshot of the fields as they were when the
  // panel opened; it is never persisted and can never be deleted. Saved
  // profiles live in aiSettings.profiles and carry their own full setup.
  const savedProfiles = aiSettings.profiles ?? [];
  const initialActiveProfileId = aiSettings.activeProfileId ?? DEFAULT_PROFILE_ID;
  const [activeProfileId, setActiveProfileId] = useState(initialActiveProfileId);
  const [profileName, setProfileName] = useState('');
  // In-app confirmation instead of appService.ask: the native dialog is a
  // Windows-style box that breaks the settings surface (same as VoicePlugins).
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    isDanger?: boolean;
    onConfirm: () => void;
  } | null>(null);
  const profileDropdownRef = useRef<HTMLDivElement>(null);
  // The menu's visibility is React state rather than daisyUI's `:focus-within`:
  // clicking a row moves focus to that row's <button> (WebView2 does), so the
  // wrapper keeps `:focus-within` and a focus-driven menu never closes.
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  // LOCAL CUSTOMIZATION: the multi-role recognition block. Timeout, batch size
  // and the character cap are all global AI settings — the cap is the per-book
  // ceiling the recognizer builds up to, so it stays one number for every book.
  const [roleTimeout, setRoleTimeout] = useState(
    Math.round(roleTimeoutOf(aiSettings) / 1000) || ROLE_TIMEOUT_DEFAULT_SEC,
  );
  const [roleBatch, setRoleBatch] = useState(roleBatchOf(aiSettings));
  const [roleMax, setRoleMax] = useState(roleMaxCharactersOf(aiSettings));
  const [voiceTemperature, setVoiceTemperature] = useState(voiceTemperatureOf(aiSettings));
  const defaultFieldsRef = useRef<ProfileFields | null>(null);
  if (!defaultFieldsRef.current) {
    defaultFieldsRef.current = fieldsFromState({
      provider: aiSettings.provider,
      ollamaBaseUrl: aiSettings.ollamaBaseUrl,
      ollamaModel: aiSettings.ollamaModel,
      ollamaEmbeddingModel: aiSettings.ollamaEmbeddingModel,
      aiGatewayApiKey: aiSettings.aiGatewayApiKey ?? '',
      aiGatewayModel: aiSettings.aiGatewayModel ?? '',
      aiGatewayCustomModel: aiSettings.aiGatewayCustomModel ?? '',
      openrouterApiKey: aiSettings.openrouterApiKey ?? '',
      openrouterBaseUrl:
        aiSettings.openrouterBaseUrl ?? DEFAULT_AI_SETTINGS.openrouterBaseUrl ?? '',
      openrouterModel: aiSettings.openrouterModel ?? '',
      openrouterEmbeddingModel: aiSettings.openrouterEmbeddingModel ?? '',
    });
  }
  const toast = (message: string, type: 'info' | 'error' | 'success' = 'info') =>
    eventDispatcher.dispatch('toast', { message, type, timeout: 2500 });

  const savedCustomModel = aiSettings.aiGatewayCustomModel ?? '';
  const savedModel = aiSettings.aiGatewayModel ?? DEFAULT_AI_SETTINGS.aiGatewayModel ?? '';
  const isCustomModelSaved = savedCustomModel.length > 0;

  const [selectedModel, setSelectedModel] = useState(
    isCustomModelSaved ? CUSTOM_MODEL_VALUE : savedModel,
  );
  const [customModelInput, setCustomModelInput] = useState(savedCustomModel);
  const [customModelStatus, setCustomModelStatus] = useState<CustomModelStatus>(
    isCustomModelSaved ? 'valid' : 'idle',
  );
  const [customModelPricing, setCustomModelPricing] = useState<{
    input: string;
    output: string;
  } | null>(isCustomModelSaved ? { input: '?', output: '?' } : null);
  const [customModelError, setCustomModelError] = useState('');

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('idle');
  const [errorMessage, setErrorMessage] = useState('');

  const isMounted = useRef(false);
  const modelOptions = getModelOptions();

  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Keep the multi-role boxes in step when settings change elsewhere (profile
  // switch, import, reset) — but only those fields, so typing is not clobbered.
  useEffect(() => {
    setRoleTimeout(Math.round(roleTimeoutOf(aiSettings) / 1000) || ROLE_TIMEOUT_DEFAULT_SEC);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiSettings.roleTimeoutSec]);

  useEffect(() => {
    setRoleBatch(roleBatchOf(aiSettings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiSettings.roleBatchSize]);

  useEffect(() => {
    setRoleMax(roleMaxCharactersOf(aiSettings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiSettings.roleMaxCharacters]);

  useEffect(() => {
    setVoiceTemperature(voiceTemperatureOf(aiSettings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiSettings.voiceTemperature]);

  const saveAiSetting = useCallback(
    async (key: keyof AISettings, value: AISettings[keyof AISettings]) => {
      const currentSettings = settingsRef.current;
      if (!currentSettings) return;
      const currentAiSettings: AISettings = currentSettings.aiSettings ?? DEFAULT_AI_SETTINGS;
      const newAiSettings: AISettings = { ...currentAiSettings, [key]: value };
      const newSettings = { ...currentSettings, aiSettings: newAiSettings };

      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    },
    [envConfig, setSettings, saveSettings],
  );

  // Write a whole provider setup in one shot. The per-field effects below
  // compare state against aiSettings, so once this lands they see equal values
  // and skip their own writes — no interleaved saves, no lost profile list.
  const saveProfileBatch = useCallback(
    async (fields: ProfileFields, activeId: string, profiles?: AISettings['profiles']) => {
      const current = settingsRef.current;
      if (!current) return;
      const currentAi: AISettings = current.aiSettings ?? DEFAULT_AI_SETTINGS;
      const customModel = fields.aiGatewayCustomModel;
      const newAi: AISettings = {
        ...currentAi,
        provider: fields.provider,
        ollamaBaseUrl: fields.ollamaBaseUrl,
        ollamaModel: fields.ollamaModel,
        ollamaEmbeddingModel: fields.ollamaEmbeddingModel,
        aiGatewayApiKey: fields.aiGatewayApiKey,
        aiGatewayModel: customModel || fields.aiGatewayModel,
        aiGatewayCustomModel: customModel,
        openrouterApiKey: fields.openrouterApiKey,
        openrouterBaseUrl: fields.openrouterBaseUrl,
        openrouterModel: fields.openrouterModel,
        openrouterEmbeddingModel: fields.openrouterEmbeddingModel,
        activeProfileId: activeId,
      };
      if (profiles) newAi.profiles = profiles;
      const newSettings = { ...current, aiSettings: newAi };
      settingsRef.current = newSettings;
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    },
    [envConfig, setSettings, saveSettings],
  );

  const collectFields = useCallback((): ProfileFields => {
    const customModel =
      selectedModel === CUSTOM_MODEL_VALUE && customModelStatus === 'valid' ? customModelInput : '';
    return fieldsFromState({
      provider,
      ollamaBaseUrl: ollamaUrl,
      ollamaModel,
      ollamaEmbeddingModel,
      aiGatewayApiKey: gatewayKey,
      aiGatewayModel: customModel || selectedModel,
      aiGatewayCustomModel: customModel,
      openrouterApiKey: openrouterKey,
      openrouterBaseUrl: openrouterUrl,
      openrouterModel,
      openrouterEmbeddingModel,
    });
  }, [
    provider,
    ollamaUrl,
    ollamaModel,
    ollamaEmbeddingModel,
    gatewayKey,
    selectedModel,
    customModelStatus,
    customModelInput,
    openrouterKey,
    openrouterUrl,
    openrouterModel,
    openrouterEmbeddingModel,
  ]);

  const applyFieldsToState = useCallback((fields: ProfileFields) => {
    setProvider(fields.provider);
    setOllamaUrl(fields.ollamaBaseUrl);
    setOllamaModel(fields.ollamaModel);
    setOllamaEmbeddingModel(fields.ollamaEmbeddingModel);
    setGatewayKey(fields.aiGatewayApiKey);
    if (fields.aiGatewayCustomModel) {
      setSelectedModel(CUSTOM_MODEL_VALUE);
      setCustomModelInput(fields.aiGatewayCustomModel);
      setCustomModelStatus('valid');
      setCustomModelPricing({ input: '?', output: '?' });
    } else {
      setSelectedModel(fields.aiGatewayModel || DEFAULT_AI_SETTINGS.aiGatewayModel || '');
      setCustomModelInput('');
      setCustomModelStatus('idle');
      setCustomModelPricing(null);
    }
    setCustomModelError('');
    setOpenrouterKey(fields.openrouterApiKey);
    setOpenrouterUrl(fields.openrouterBaseUrl);
    setOpenrouterModel(fields.openrouterModel);
    setOpenrouterEmbeddingModel(fields.openrouterEmbeddingModel);
  }, []);

  const closeProfileDropdown = useCallback(() => setProfileMenuOpen(false), []);

  const handleSelectProfile = useCallback(
    async (id: string) => {
      closeProfileDropdown();
      let fields: ProfileFields;
      if (id === DEFAULT_PROFILE_ID) {
        const snapshot = defaultFieldsRef.current;
        if (!snapshot) return;
        fields = snapshot;
      } else {
        const target = savedProfiles.find((p) => p.id === id);
        if (!target) return;
        fields = fieldsOfProfile(target);
        setProfileName(target.name);
      }
      applyFieldsToState(fields);
      setActiveProfileId(id);
      if (id === DEFAULT_PROFILE_ID) setProfileName('');
      await saveProfileBatch(fields, id);
    },
    [closeProfileDropdown, savedProfiles, applyFieldsToState, saveProfileBatch],
  );

  const handleNewProfile = () => {
    closeProfileDropdown();
    setActiveProfileId(NEW_PROFILE_ID);
    setProfileName('');
  };

  // Same dismissal contract as the library search history: a pointer press
  // outside the menu (or Escape) closes it, so it never lingers over the panel.
  // Escape is claimed in the capture phase while the menu is open — otherwise
  // the dialog behind it reads the same key as "step back" and closes the page
  // the user was only trying to clear the menu on.
  useEffect(() => {
    if (!profileMenuOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileDropdownRef.current?.contains(event.target)) {
        setProfileMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setProfileMenuOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [profileMenuOpen]);

  const handleSaveProfile = useCallback(async () => {
    const name = profileName.trim();
    const isNew = activeProfileId === NEW_PROFILE_ID || activeProfileId === DEFAULT_PROFILE_ID;
    const id = isNew ? newProfileId() : activeProfileId;
    const error = profileNameError(name, savedProfiles, id);
    if (error) {
      toast(
        error === 'empty'
          ? _('Enter a profile name')
          : _('A profile with this name already exists'),
        'error',
      );
      return;
    }
    const previous = savedProfiles.find((p) => p.id === id);
    const renaming = !!previous && previous.name !== name;
    const message = renaming
      ? _('Rename profile "{{old}}" to "{{name}}"?', { old: previous!.name, name })
      : _('Save the current settings as profile "{{name}}"?', { name });
    setPendingConfirm({
      title: renaming ? _('Rename profile') : _('Save profile'),
      message,
      confirmLabel: renaming ? _('Rename') : _('Save'),
      onConfirm: () => {
        const fields = collectFields();
        const profile = makeProfile(id, name, fields);
        const next = upsertProfile(savedProfiles, profile);
        setActiveProfileId(id);
        void saveProfileBatch(fields, id, next).then(() => toast(_('Profile saved'), 'success'));
      },
    });
  }, [profileName, activeProfileId, savedProfiles, collectFields, saveProfileBatch]);

  const handleDeleteProfile = useCallback(() => {
    if (activeProfileId === DEFAULT_PROFILE_ID || activeProfileId === NEW_PROFILE_ID) return;
    const profile = savedProfiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    setPendingConfirm({
      title: _('Delete profile'),
      message: _('Delete profile "{{name}}"?', { name: profile.name }),
      confirmLabel: _('Delete'),
      isDanger: true,
      onConfirm: () => {
        const next = removeProfile(savedProfiles, activeProfileId);
        const fields = defaultFieldsRef.current!;
        applyFieldsToState(fields);
        setActiveProfileId(DEFAULT_PROFILE_ID);
        setProfileName('');
        void saveProfileBatch(fields, DEFAULT_PROFILE_ID, next).then(() =>
          toast(_('Profile deleted'), 'success'),
        );
      },
    });
  }, [activeProfileId, savedProfiles, applyFieldsToState, saveProfileBatch]);

  const fetchOllamaModels = useCallback(async () => {
    if (!ollamaUrl || !enabled) return;

    setFetchingModels(true);
    setOllamaModelsError('');
    setOllamaAltServer('');
    try {
      // A pasted `/v1` base URL (the OpenAI-compatible form) must not end up as
      // `/v1/api/tags` — that 404 is what showed "No models detected".
      const response = await getAIFetch()(`${ollamaRootUrl(ollamaUrl)}/api/tags`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const models = data.models?.map((m: { name: string }) => m.name) || [];

      setOllamaModels(models);
      if (models.length > 0 && !models.includes(ollamaModel)) {
        setOllamaModel(models[0]!);
      }
    } catch (err) {
      setOllamaModels([]);
      let hint = (err as Error)?.message || 'request failed';
      // A browser build cannot reach a localhost server that sends no CORS
      // headers — a TypeError surfaces only as "Failed to fetch", which reads
      // like a typo in the URL. Name the real cause for the web build.
      if (/failed to fetch|networkerror|load failed/i.test(hint)) {
        hint = _(
          'Cannot reach the server: the web build blocks cross-origin localhost requests. Use the desktop app, or enable CORS on the server.',
        );
      }
      // A local llama.cpp / llama-swap / LM Studio server answers /v1/models
      // but has no native /api/tags. Say so, instead of leaving the user with
      // a bare "No models detected" on the wrong provider tab.
      try {
        const root = ollamaRootUrl(ollamaUrl);
        const alt = await getAIFetch()(`${root}/v1/models`, {
          signal: AbortSignal.timeout(5000),
        });
        if (alt.ok) {
          const data = await alt.json();
          const names = (data?.data ?? [])
            .map((model: { id?: string }) => model.id)
            .filter(Boolean)
            .slice(0, 2);
          setOllamaAltServer(`${root}/v1`);
          hint = _(
            'OpenAI-compatible server detected ({{models}}). Switch the provider to "OpenAI Compatible".',
            { models: names.join(', ') || 'model' },
          );
        }
      } catch {
        // Keep the original error: the alternative endpoint is unreachable too.
      }
      setOllamaModelsError(hint);
    } finally {
      setFetchingModels(false);
    }
  }, [ollamaUrl, ollamaModel, enabled]);

  useEffect(() => {
    if (provider === 'ollama' && enabled) {
      fetchOllamaModels();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, enabled, ollamaUrl]);

  // ---- OpenRouter: fetch /models list ----
  const fetchOpenrouterModelList = useCallback(async () => {
    if (!enabled || !openrouterUrl) {
      setOpenrouterModels([]);
      return;
    }
    setOpenrouterFetchingModels(true);
    setOpenrouterModelsError('');
    try {
      const models = await fetchOpenRouterModels(openrouterUrl, openrouterKey);
      // Sort by id for a stable picker. Keep raw entries — UI uses
      // `name || id` so OpenRouter's friendly labels still show up.
      models.sort((a, b) => a.id.localeCompare(b.id));
      setOpenrouterModels(models);
      if (models.length > 0 && !models.some((m) => m.id === openrouterModel)) {
        setOpenrouterModel(models[0]!.id);
      }
    } catch (e) {
      setOpenrouterModels([]);
      let hint = (e as Error).message || _('Failed to fetch models');
      // Same cause as on the Ollama tab: a browser build cannot reach a
      // keyless localhost server that sends no CORS headers.
      if (/failed to fetch|networkerror|load failed/i.test(hint)) {
        hint = _(
          'Cannot reach the server: the web build blocks cross-origin localhost requests. Use the desktop app, or enable CORS on the server.',
        );
      }
      setOpenrouterModelsError(hint);
    } finally {
      setOpenrouterFetchingModels(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, openrouterUrl, openrouterKey, openrouterModel]);

  useEffect(() => {
    if (provider === 'openrouter' && enabled && openrouterUrl) {
      fetchOpenrouterModelList();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, enabled, openrouterKey, openrouterUrl]);

  useEffect(() => {
    isMounted.current = true;
  }, []);

  useEffect(() => {
    if (!isMounted.current) return;
    if (enabled !== aiSettings.enabled) {
      saveAiSetting('enabled', enabled);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (provider !== aiSettings.provider) {
      saveAiSetting('provider', provider);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (ollamaUrl !== aiSettings.ollamaBaseUrl) {
      saveAiSetting('ollamaBaseUrl', ollamaUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ollamaUrl]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (ollamaModel !== aiSettings.ollamaModel) {
      saveAiSetting('ollamaModel', ollamaModel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ollamaModel]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (ollamaEmbeddingModel !== aiSettings.ollamaEmbeddingModel) {
      saveAiSetting('ollamaEmbeddingModel', ollamaEmbeddingModel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ollamaEmbeddingModel]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (gatewayKey !== (aiSettings.aiGatewayApiKey ?? '')) {
      saveAiSetting('aiGatewayApiKey', gatewayKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gatewayKey]);

  // ---- OpenRouter save effects ----
  useEffect(() => {
    if (!isMounted.current) return;
    if (openrouterKey !== (aiSettings.openrouterApiKey ?? '')) {
      saveAiSetting('openrouterApiKey', openrouterKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openrouterKey]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (openrouterUrl !== (aiSettings.openrouterBaseUrl ?? '')) {
      saveAiSetting('openrouterBaseUrl', openrouterUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openrouterUrl]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (openrouterModel !== (aiSettings.openrouterModel ?? '')) {
      saveAiSetting('openrouterModel', openrouterModel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openrouterModel]);

  useEffect(() => {
    if (!isMounted.current) return;
    if (openrouterEmbeddingModel !== (aiSettings.openrouterEmbeddingModel ?? '')) {
      saveAiSetting('openrouterEmbeddingModel', openrouterEmbeddingModel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openrouterEmbeddingModel]);

  // Get the effective model ID to use (either selected or custom)
  const getEffectiveModelId = useCallback(() => {
    if (selectedModel === CUSTOM_MODEL_VALUE && customModelStatus === 'valid') {
      return customModelInput;
    }
    return selectedModel;
  }, [selectedModel, customModelStatus, customModelInput]);

  // Save model selection when it changes
  useEffect(() => {
    if (!isMounted.current) return;
    const effectiveModel = getEffectiveModelId();
    if (effectiveModel !== aiSettings.aiGatewayModel) {
      saveAiSetting('aiGatewayModel', effectiveModel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedModel, customModelStatus, customModelInput]);

  // Save custom model separately
  useEffect(() => {
    if (!isMounted.current) return;
    const customToSave =
      selectedModel === CUSTOM_MODEL_VALUE && customModelStatus === 'valid' ? customModelInput : '';
    if (customToSave !== (aiSettings.aiGatewayCustomModel ?? '')) {
      saveAiSetting('aiGatewayCustomModel', customToSave);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedModel, customModelStatus, customModelInput]);

  const handleModelChange = (value: string) => {
    setSelectedModel(value);
    if (value !== CUSTOM_MODEL_VALUE) {
      setCustomModelStatus('idle');
      setCustomModelError('');
      setCustomModelPricing(null);
    }
  };

  const validateCustomModel = async () => {
    if (!customModelInput.trim()) {
      setCustomModelError(_('Please enter a model ID'));
      setCustomModelStatus('invalid');
      return;
    }

    setCustomModelStatus('validating');
    setCustomModelError('');

    try {
      // Simple validation: try to make a minimal request to verify model exists
      // This uses the AI Gateway to check if the model is available
      const testSettings: AISettings = {
        ...aiSettings,
        provider: 'ai-gateway',
        aiGatewayApiKey: gatewayKey,
        aiGatewayModel: customModelInput.trim(),
      };

      const aiProvider = getAIProvider(testSettings);
      const isAvailable = await aiProvider.isAvailable();

      if (isAvailable) {
        setCustomModelStatus('valid');
        // Set unknown pricing for custom models
        setCustomModelPricing({ input: '?', output: '?' });
      } else {
        setCustomModelStatus('invalid');
        setCustomModelError(_('Model not available or invalid'));
      }
    } catch (_err) {
      setCustomModelStatus('invalid');
      setCustomModelError(_('Failed to validate model'));
    }
  };

  const handleTestConnection = async () => {
    if (!enabled) return;
    setConnectionStatus('testing');
    setErrorMessage('');

    try {
      const effectiveModel = getEffectiveModelId();
      const testSettings: AISettings = {
        ...aiSettings,
        provider,
        ollamaBaseUrl: ollamaUrl,
        ollamaModel,
        ollamaEmbeddingModel,
        aiGatewayApiKey: gatewayKey,
        aiGatewayModel: effectiveModel,
        openrouterApiKey: openrouterKey,
        openrouterBaseUrl: openrouterUrl,
        openrouterModel,
        openrouterEmbeddingModel,
      };
      const aiProvider = getAIProvider(testSettings);
      const isHealthy = await aiProvider.healthCheck();
      if (isHealthy) {
        setConnectionStatus('success');
      } else {
        setConnectionStatus('error');
        setErrorMessage(
          provider === 'ollama'
            ? _("Couldn't connect to Ollama. Is it running?")
            : _('Invalid API key or connection failed'),
        );
      }
    } catch (error) {
      setConnectionStatus('error');
      setErrorMessage((error as Error).message || _('Connection failed'));
    }
  };

  const disabledSection = !enabled ? 'opacity-50 pointer-events-none select-none' : '';

  return (
    <div className='my-4 w-full space-y-6'>
      <BoxedList title={_('AI Assistant')}>
        <SettingsSwitchRow
          label={_('Enable AI Assistant')}
          checked={enabled}
          onChange={() => setEnabled(!enabled)}
        />
        {/* LOCAL CUSTOMIZATION: the same switch the roles page carries, so it
            can be found here too. Only role recognition honours it today. */}
        <SettingsSwitchRow
          label={_('Disable thinking mode')}
          description={_('Skips the reasoning step — much faster for reasoning models')}
          checked={!!aiSettings.disableThinking}
          disabled={!enabled}
          onChange={() => saveAiSetting('disableThinking', !aiSettings.disableThinking)}
        />
      </BoxedList>

      {/* LOCAL CUSTOMIZATION (not upstream): named provider profiles. The
          dropdown sits above the provider radios so switching is one action. */}
      <BoxedList
        title={_('Saved profiles')}
        description={_('Save the current provider setup and switch between setups quickly.')}
        className={disabledSection}
      >
        {/* `ps-4` comes from BoxedList's inner wrapper; adding it again here
            pushed the whole group one indent to the right of every other row
            (「当前方案」 started 32px in while 「启用 AI 助手」 started at 16px). */}
        <div className='flex flex-col gap-2 pe-4 py-3'>
          <div className='flex w-full items-center justify-between gap-2'>
            <SettingLabel>{_('Active profile')}</SettingLabel>
            <span className='text-base-content/60 text-xs'>
              {_('{{count}} saved', { count: savedProfiles.length })}
            </span>
          </div>
          {/* LOCAL CUSTOMIZATION (not upstream): a plain button plus an absolutely
              positioned list. daisyUI's `.dropdown` sets `pointer-events: none` on
              its first [tabindex] child as soon as it is open, which in WebView2
              swallowed the press that was meant to open it; `.select` also paints
              its own arrow, so the hand-written one showed up twice. Neither class
              is used now. */}
          <div ref={profileDropdownRef} className='relative w-full'>
            <button
              type='button'
              data-testid='profile-trigger'
              aria-haspopup='listbox'
              aria-expanded={profileMenuOpen}
              className='input input-sm flex w-full cursor-pointer items-center justify-between gap-2 text-start'
              onClick={() => setProfileMenuOpen((open) => !open)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  setProfileMenuOpen(true);
                }
              }}
            >
              <span className='truncate'>
                {activeProfileId === DEFAULT_PROFILE_ID
                  ? _('Default profile')
                  : activeProfileId === NEW_PROFILE_ID
                    ? _('New profile')
                    : (savedProfiles.find((p) => p.id === activeProfileId)?.name ??
                      _('Default profile'))}
              </span>
              <PiCaretDown aria-hidden='true' className='size-4 shrink-0' />
            </button>
            {profileMenuOpen && (
              <ul
                role='listbox'
                // `bgcolor-base-200` only paints when paired with daisyUI's
                // `.dropdown-content` (globals.css), so it was transparent here.
                className='menu bg-base-200 border-base-300 eink-bordered absolute inset-x-0 top-full z-50 mt-1 max-h-64 flex-nowrap overflow-y-auto rounded-box border shadow-2xl'
              >
                <li>
                  <button
                    className={clsx(activeProfileId === DEFAULT_PROFILE_ID && 'active')}
                    onClick={() => void handleSelectProfile(DEFAULT_PROFILE_ID)}
                  >
                    {_('Default profile')}
                  </button>
                </li>
                {savedProfiles.map((p) => (
                  <li key={p.id}>
                    <button
                      className={clsx(activeProfileId === p.id && 'active')}
                      onClick={() => void handleSelectProfile(p.id)}
                    >
                      {p.name}
                    </button>
                  </li>
                ))}
                <li className='border-base-300 border-t'>
                  <button onClick={handleNewProfile}>＋ {_('New profile')}</button>
                </li>
              </ul>
            )}
          </div>
        </div>
      </BoxedList>

      <BoxedList title={_('Provider')} className={disabledSection}>
        <SettingsRow label={_('Ollama (Local)')} asLabel>
          <input
            type='radio'
            name='ai-provider'
            className='radio'
            checked={provider === 'ollama'}
            onChange={() => setProvider('ollama')}
            disabled={!enabled}
          />
        </SettingsRow>
        <SettingsRow label={_('AI Gateway (Cloud)')} asLabel>
          <input
            type='radio'
            name='ai-provider'
            className='radio'
            checked={provider === 'ai-gateway'}
            onChange={() => setProvider('ai-gateway')}
            disabled={!enabled}
          />
        </SettingsRow>
        <SettingsRow label={_('OpenAI Compatible')} asLabel>
          <input
            type='radio'
            name='ai-provider'
            className='radio'
            checked={provider === 'openrouter'}
            onChange={() => setProvider('openrouter')}
            disabled={!enabled}
          />
        </SettingsRow>
      </BoxedList>

      {provider === 'ollama' && (
        <BoxedList title={_('Ollama Configuration')} className={disabledSection}>
          {/* Stacked-content rows: label-on-top, input below — used when the
              control is too wide to fit alongside the label (full-width text
              inputs, long selects). Custom <div> rather than <SettingsRow>
              since SettingsRow assumes label-left/control-right. */}
          <div className='flex flex-col gap-2 py-3 pe-4'>
            <div className='flex w-full items-center justify-between'>
              <SettingLabel>{_('Server URL')}</SettingLabel>
              <button
                className='hover:bg-base-200 inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150'
                onClick={fetchOllamaModels}
                disabled={!enabled || fetchingModels}
                title={_('Refresh Models')}
                aria-label={_('Refresh Models')}
              >
                <PiArrowsClockwise className='size-4' />
              </button>
            </div>
            <input
              type='text'
              dir='ltr'
              className='input input-sm w-full rtl:text-right'
              value={ollamaUrl}
              onChange={(e) => setOllamaUrl(e.target.value)}
              placeholder='http://127.0.0.1:11434'
              disabled={!enabled}
            />
          </div>
          {ollamaModels.length > 0 ? (
            <>
              <div className='flex flex-col gap-2 py-3 pe-4'>
                <SettingLabel>{_('AI Model')}</SettingLabel>
                <select
                  className='select select-sm bg-base-100 text-base-content w-full'
                  value={ollamaModel}
                  onChange={(e) => setOllamaModel(e.target.value)}
                  disabled={!enabled}
                >
                  {ollamaModels.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </div>
              <div className='flex flex-col gap-2 py-3 pe-4'>
                <SettingLabel>{_('Embedding Model')}</SettingLabel>
                <select
                  className='select select-sm bg-base-100 text-base-content w-full'
                  value={ollamaEmbeddingModel}
                  onChange={(e) => setOllamaEmbeddingModel(e.target.value)}
                  disabled={!enabled}
                >
                  {ollamaModels.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : !fetchingModels ? (
            <>
              <SettingsRow
                label={
                  <span className='text-warning text-sm'>
                    {ollamaModelsError
                      ? `${_('No models detected')} (${ollamaModelsError})`
                      : _('No models detected')}
                  </span>
                }
              />
              {/* The URL is an OpenAI-compatible server, not native Ollama.
                  Carrying the address over saves the user from retyping it. */}
              {ollamaAltServer && (
                <SettingsRow
                  label={
                    <button
                      className='btn btn-sm btn-primary h-8'
                      onClick={() => {
                        setOpenrouterUrl(ollamaAltServer);
                        setOpenrouterKey('');
                        setOpenrouterModelsError('');
                        setProvider('openrouter');
                      }}
                    >
                      {_('Use it as OpenAI Compatible')}
                    </button>
                  }
                />
              )}
            </>
          ) : null}
        </BoxedList>
      )}

      {provider === 'ai-gateway' && (
        <BoxedList
          title={_('AI Gateway Configuration')}
          description={_(
            'Choose from a selection of high-quality, economical AI models. You can also bring your own model by selecting "Custom Model" below.',
          )}
          className={disabledSection}
        >
          <div className='flex flex-col gap-2 pe-4 py-3'>
            <div className='flex w-full items-center justify-between'>
              <SettingLabel>{_('API Key')}</SettingLabel>
              <a
                href='https://vercel.com/docs/ai/ai-gateway'
                target='_blank'
                rel='noopener noreferrer'
                className={clsx('link text-xs', !enabled && 'pointer-events-none')}
              >
                {_('Get Key')}
              </a>
            </div>
            <input
              type='password'
              className='input input-sm w-full'
              value={gatewayKey}
              onChange={(e) => setGatewayKey(e.target.value)}
              placeholder='vck_...'
              disabled={!enabled}
            />
          </div>
          <div className='flex flex-col gap-2 pe-4 py-3'>
            <SettingLabel>{_('Model')}</SettingLabel>
            <select
              className='select select-sm bg-base-100 text-base-content w-full'
              value={selectedModel}
              onChange={(e) => handleModelChange(e.target.value)}
              disabled={!enabled}
            >
              {modelOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label} — ${opt.inputCost}/M in, ${opt.outputCost}/M out
                </option>
              ))}
              <option value={CUSTOM_MODEL_VALUE}>{_('Custom Model...')}</option>
            </select>
          </div>

          {selectedModel === CUSTOM_MODEL_VALUE && (
            <div className='flex flex-col gap-2 pe-4 py-3'>
              <SettingLabel>{_('Custom Model ID')}</SettingLabel>
              <div className='flex w-full gap-2'>
                <input
                  type='text'
                  className='input input-sm flex-1'
                  value={customModelInput}
                  onChange={(e) => {
                    setCustomModelInput(e.target.value);
                    setCustomModelStatus('idle');
                    setCustomModelError('');
                  }}
                  placeholder='provider/model-name'
                  disabled={!enabled}
                />
                <button
                  className='btn btn-outline btn-sm'
                  onClick={validateCustomModel}
                  disabled={!enabled || customModelStatus === 'validating'}
                >
                  {customModelStatus === 'validating' ? (
                    <PiSpinner className='size-4 animate-spin' />
                  ) : (
                    _('Validate')
                  )}
                </button>
              </div>
              {customModelStatus === 'valid' && customModelPricing && (
                <span className='text-success flex items-center gap-1 text-sm'>
                  <PiCheckCircle />
                  {_('Model available')} · ${customModelPricing.input}/M in, $
                  {customModelPricing.output}/M out
                </span>
              )}
              {customModelStatus === 'invalid' && (
                <span className='text-error text-sm'>{customModelError}</span>
              )}
            </div>
          )}
        </BoxedList>
      )}

      {provider === 'openrouter' && (
        <BoxedList
          title={_('OpenAI Compatible Configuration')}
          description={_(
            'Bring your own API key for OpenAI or any OpenAI-compatible endpoint. Also works with Together / Groq / vLLM / OpenRouter and other OpenAI-compatible services. The model list is fetched live from the endpoint you configure.',
          )}
          className={disabledSection}
        >
          {/* Profile name — sits above the API key so a new setup can be
              named before it is saved into the dropdown above. */}
          <div className='flex flex-col gap-2 pe-4 py-3'>
            <SettingLabel>{_('Profile name')}</SettingLabel>
            <input
              type='text'
              className='input input-sm w-full'
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              placeholder={_('Name this setup')}
              disabled={!enabled}
              autoComplete='off'
            />
            <span className='text-base-content/60 text-xs'>
              {_('Saving keeps the current provider, keys and models together.')}
            </span>
          </div>

          {/* API key */}
          <div className='flex flex-col gap-2 pe-4 py-3'>
            <div className='flex w-full items-center justify-between'>
              <SettingLabel>{_('API Key')}</SettingLabel>
              <a
                href='https://openrouter.ai/keys'
                target='_blank'
                rel='noopener noreferrer'
                className={clsx('link text-xs', !enabled && 'pointer-events-none')}
              >
                {_('Get Key')}
              </a>
            </div>
            <input
              type='password'
              className='input input-sm w-full'
              value={openrouterKey}
              onChange={(e) => setOpenrouterKey(e.target.value)}
              placeholder='sk-or-...'
              disabled={!enabled}
              autoComplete='off'
            />
          </div>

          {/* Base URL + refresh */}
          <div className='flex flex-col gap-2 pe-4 py-3'>
            <div className='flex w-full items-center justify-between'>
              <SettingLabel>{_('Base URL')}</SettingLabel>
              <button
                className='hover:bg-base-200 inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150'
                onClick={fetchOpenrouterModelList}
                disabled={!enabled || openrouterFetchingModels}
                title={_('Refresh Models')}
                aria-label={_('Refresh Models')}
              >
                {openrouterFetchingModels ? (
                  <PiSpinner className='size-4 animate-spin' />
                ) : (
                  <PiArrowsClockwise className='size-4' />
                )}
              </button>
            </div>
            <input
              type='text'
              dir='ltr'
              className='input input-sm w-full rtl:text-right'
              value={openrouterUrl}
              onChange={(e) => setOpenrouterUrl(e.target.value)}
              placeholder='https://openrouter.ai/api/v1'
              disabled={!enabled}
            />
          </div>

          {/* Model picker — populated from the endpoint's /models */}
          <div className='flex flex-col gap-2 pe-4 py-3'>
            <SettingLabel>{_('LLM Model')}</SettingLabel>
            {openrouterModels.length > 0 ? (
              <select
                className='select select-sm bg-base-100 text-base-content w-full'
                value={openrouterModel}
                onChange={(e) => setOpenrouterModel(e.target.value)}
                disabled={!enabled}
              >
                {openrouterModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name ? `${m.name} (${m.id})` : m.id}
                  </option>
                ))}
              </select>
            ) : (
              // Fallback: free-text input when /models isn't reachable yet,
              // so the user isn't locked out before refreshing succeeds.
              <input
                type='text'
                className='input input-sm w-full'
                value={openrouterModel}
                onChange={(e) => setOpenrouterModel(e.target.value)}
                placeholder='openai/gpt-4o-mini'
                disabled={!enabled}
              />
            )}
            {openrouterModelsError && (
              <span className='text-error text-xs'>{openrouterModelsError}</span>
            )}
            {!openrouterModelsError && openrouterModels.length === 0 && (
              <span className='text-base-content/60 text-xs'>
                {_(
                  'Press refresh to load available models. No API key is needed for a local server.',
                )}
              </span>
            )}
          </div>

          {/* Embedding model — same /models listing as the LLM picker.
              OpenAI's /v1/models doesn't tag chat vs embedding, so the two
              selects share one list and the user picks the right one.
              Falls back to free text when the list isn't loaded yet, so
              the user can still type a known ID before refreshing. */}
          <div className='flex flex-col gap-2 pe-4 py-3'>
            <SettingLabel>{_('Embedding Model')}</SettingLabel>
            {openrouterModels.length > 0 ? (
              <select
                className='select select-sm bg-base-100 text-base-content w-full'
                value={openrouterEmbeddingModel}
                onChange={(e) => setOpenrouterEmbeddingModel(e.target.value)}
                disabled={!enabled}
              >
                <option value=''>{_('None (disable RAG)')}</option>
                {openrouterModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name ? `${m.name} (${m.id})` : m.id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type='text'
                className='input input-sm w-full'
                value={openrouterEmbeddingModel}
                onChange={(e) => setOpenrouterEmbeddingModel(e.target.value)}
                placeholder='openai/text-embedding-3-small'
                disabled={!enabled}
              />
            )}
            <span className='text-base-content/60 text-xs'>
              {_(
                'Optional. Leave blank if your endpoint does not support embeddings — chat will still work but RAG features will be unavailable.',
              )}
            </span>
          </div>

          {/* Save / delete row — bottom-right, next to each other. */}
          <div className='flex items-center justify-end gap-2 px-4 py-3'>
            <button
              className='btn btn-outline btn-sm'
              onClick={() => void handleDeleteProfile()}
              disabled={
                !enabled ||
                activeProfileId === DEFAULT_PROFILE_ID ||
                activeProfileId === NEW_PROFILE_ID
              }
              title={_('Delete profile')}
            >
              {_('Delete profile')}
            </button>
            <button
              className='btn btn-primary btn-sm'
              onClick={() => void handleSaveProfile()}
              disabled={!enabled}
            >
              {_('Save profile')}
            </button>
          </div>
        </BoxedList>
      )}

      <BoxedList
        title={_('Reedy Retrieval (Beta)')}
        className={disabledSection}
        description={
          isTauriAppPlatform()
            ? _(
                'Uses Turso vector search + CFI-anchored citations. The model decides when to look up passages instead of getting them stuffed into the system prompt.',
              )
            : _('Reedy is desktop-only in this beta. Use the Readest desktop app to try it.')
        }
      >
        <SettingsSwitchRow
          label={_('Use Reedy retrieval')}
          checked={reedyEnabled}
          disabled={!enabled || !isTauriAppPlatform()}
          onChange={() => {
            const next = !reedyEnabled;
            setReedyEnabled(next);
            saveAiSetting('reedy', {
              enabled: next,
              runtime: reedyAgentRuntime ? 'agent' : 'mvp',
            });
          }}
        />
        <SettingsSwitchRow
          label={_('Use agent runtime (experimental)')}
          checked={reedyAgentRuntime}
          disabled={!enabled || !reedyEnabled || !isTauriAppPlatform()}
          onChange={() => {
            const next = !reedyAgentRuntime;
            setReedyAgentRuntime(next);
            saveAiSetting('reedy', {
              enabled: reedyEnabled,
              runtime: next ? 'agent' : 'mvp',
            });
          }}
        />
        <div className='flex min-h-14 items-center justify-between gap-3 pe-4'>
          <div className='flex min-w-0 flex-col gap-0.5'>
            <SettingLabel>{_('Send Reedy feedback')}</SettingLabel>
          </div>
          <button
            className='btn btn-outline btn-sm'
            disabled={!enabled || !isTauriAppPlatform() || !appService}
            onClick={async () => {
              if (!appService) return;
              try {
                const bundle = await exportReedyMetricsBundle(appService);
                const blob = new Blob([bundle], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `reedy-feedback-${new Date().toISOString().slice(0, 10)}.json`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
              } catch (err) {
                console.error('[Reedy] feedback export failed', err);
              }
            }}
          >
            {_('Download')}
          </button>
        </div>
      </BoxedList>

      <BoxedList title={_('Connection')} className={disabledSection}>
        <div className='flex min-h-14 items-center justify-between gap-3 pe-4'>
          <button
            className='btn btn-outline btn-sm'
            onClick={handleTestConnection}
            disabled={!enabled || connectionStatus === 'testing'}
          >
            {_('Test Connection')}
          </button>
          <div>
            {connectionStatus === 'success' && (
              <span className='text-success flex items-center gap-1 text-sm'>
                <PiCheckCircle className='size-4 shrink-0' />
                {_('Connected')}
              </span>
            )}
            {connectionStatus === 'error' && (
              <span className='text-error flex items-center gap-1 text-sm'>
                <PiWarningCircle className='size-4 shrink-0' />
                {errorMessage || _('Failed')}
              </span>
            )}
          </div>
        </div>
      </BoxedList>

      {/* LOCAL CUSTOMIZATION: the multi-role recognition block, right under
          「测试连接」. These settings are read by every role AI step (the
          「AI 识别」 flow, the whole-book scan and the five per-book buttons),
          so they live here beside the connection rather than in the multi-role
          panel next to the switch. The caption under the title was dropped:
          it named only two of the entry points and was therefore misleading. */}
      <BoxedList title={_('Multi-role narration AI recognition')}>
        <SettingsRow
          labelNowrap
          label={_('Voice assignment temperature')}
          description={_(
            '0 = same voices every time; higher = a fresh mix on re-assignment. Other AI steps stay at 0.',
          )}
        >
          <input
            type='number'
            className='input input-sm role-setting-number w-16'
            min={ROLE_VOICE_TEMPERATURE_MIN}
            max={ROLE_VOICE_TEMPERATURE_MAX}
            step={0.1}
            value={voiceTemperature}
            aria-label={_('Voice assignment temperature')}
            onChange={(event) => setVoiceTemperature(Number(event.target.value) || 0)}
            onBlur={() =>
              saveAiSetting(
                'voiceTemperature',
                Math.max(
                  ROLE_VOICE_TEMPERATURE_MIN,
                  Math.min(
                    ROLE_VOICE_TEMPERATURE_MAX,
                    voiceTemperature || ROLE_VOICE_TEMPERATURE_DEFAULT,
                  ),
                ),
              )
            }
          />
        </SettingsRow>

        <SettingsRow
          labelNowrap
          label={_('Timeout per AI request (seconds)')}
          description={_('A local model can take longer; a timeout stops the run')}
        >
          <input
            type='number'
            className='input input-sm role-setting-number w-16'
            min={30}
            max={900}
            step={10}
            value={roleTimeout}
            aria-label={_('Timeout per AI request (seconds)')}
            onChange={(event) => setRoleTimeout(Number(event.target.value) || 0)}
            onBlur={() =>
              saveAiSetting(
                'roleTimeoutSec',
                Math.max(30, Math.min(900, roleTimeout || ROLE_TIMEOUT_DEFAULT_SEC)),
              )
            }
          />
        </SettingsRow>

        <SettingsRow
          labelNowrap
          label={_('Character limit per book')}
          description={_('Further names are not created; their lines read as generic dialogue')}
        >
          <input
            type='number'
            className='input input-sm role-setting-number w-16'
            min={ROLE_MAX_CHARACTERS_MIN}
            max={ROLE_MAX_CHARACTERS_MAX}
            step={5}
            value={roleMax}
            aria-label={_('Character limit per book')}
            onChange={(event) => setRoleMax(Number(event.target.value) || 0)}
            onBlur={() =>
              saveAiSetting(
                'roleMaxCharacters',
                Math.max(
                  ROLE_MAX_CHARACTERS_MIN,
                  Math.min(ROLE_MAX_CHARACTERS_MAX, roleMax || ROLE_MAX_CHARACTERS_DEFAULT),
                ),
              )
            }
          />
        </SettingsRow>

        <SettingsRow
          labelNowrap
          label={_('Paragraphs per request')}
          description={_('Fewer paragraphs per call means more calls')}
        >
          <input
            type='number'
            className='input input-sm role-setting-number w-16'
            min={ROLE_BATCH_MIN}
            max={ROLE_BATCH_MAX}
            step={10}
            value={roleBatch}
            aria-label={_('Paragraphs per request')}
            onChange={(event) => setRoleBatch(Number(event.target.value) || 0)}
            onBlur={() =>
              saveAiSetting(
                'roleBatchSize',
                Math.max(ROLE_BATCH_MIN, Math.min(ROLE_BATCH_MAX, roleBatch || ROLE_BATCH_DEFAULT)),
              )
            }
          />
        </SettingsRow>
      </BoxedList>

      {pendingConfirm && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-md'>
              <h3 className='text-base font-semibold'>{pendingConfirm.title}</h3>
              <p className='mt-3 text-sm whitespace-pre-line'>{pendingConfirm.message}</p>
              <div className='modal-action'>
                <button
                  type='button'
                  className='btn btn-ghost btn-sm'
                  onClick={() => setPendingConfirm(null)}
                >
                  {_('Cancel')}
                </button>
                <button
                  type='button'
                  className={clsx(
                    'btn btn-sm',
                    pendingConfirm.isDanger ? 'btn-error' : 'btn-primary',
                  )}
                  onClick={() => {
                    const action = pendingConfirm.onConfirm;
                    setPendingConfirm(null);
                    action();
                  }}
                >
                  {pendingConfirm.confirmLabel}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setPendingConfirm(null)}
            />
          </dialog>
        </ModalPortal>
      )}
    </div>
  );
};

export default AIPanel;
