import React, { useEffect, useMemo, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useAppRouter } from '@/hooks/useAppRouter';
import { isCustomTTSAllowed } from '@/utils/access';
import { navigateToLogin, navigateToProfile } from '@/utils/nav';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useResetViewSettings } from '@/hooks/useResetSettings';
import { useTranslation } from '@/hooks/useTranslation';
import { saveViewSettings } from '@/helpers/settings';
import { getLocale } from '@/utils/misc';
import { getBookLanguages } from '@/utils/book';
import { SettingsPanelPanelProp } from './SettingsDialog';
import {
  TTSHighlightGranularity,
  TTSMediaMetadataMode,
  TTSPlayerStyle,
} from '@/services/tts/types';
import {
  getTTSSynthesisConfig,
  setTTSSynthesisConfig,
  MAX_MAX_PRELOAD_AHEAD,
  MAX_PRELOAD_CONCURRENCY,
  MAX_REQUEST_TIMEOUT_SEC,
  MAX_RETRY_COUNT,
  MAX_SENTENCE_GAP_MS,
  MIN_MAX_PRELOAD_AHEAD,
  MIN_PRELOAD_CONCURRENCY,
  MIN_REQUEST_TIMEOUT_SEC,
  MIN_RETRY_COUNT,
  MIN_SENTENCE_GAP_MS,
  SENTENCE_GAP_STEP_MS,
  type TTSSynthesisConfig,
} from '@/services/tts/synthesisConfig';
import { getTTSCacheConfig, setTTSCacheConfig } from '@/services/tts/providers/bookCacheStore';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { loadVoiceLibrary, type VoiceLibrary } from '@/services/tts/voiceLibrary';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { getVoiceLanguageName } from '@/components/tts/VoiceList';
import {
  BoxedList,
  NavigationRow,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from './primitives';
import NumberInput from './NumberInput';
import CustomTTSServices from './CustomTTSServices';
import VoicePlugins from './VoicePlugins';
import TTSVoicesPage from './TTSVoicesPage';
import TTSReplaceRulesPage from './ttsReplace/TTSReplaceRulesPage';
import { useTTSReplaceStore } from '@/store/ttsReplaceStore';
import TTSHighlightStyleEditor, { TTSHighlightStyle } from './theme/TTSHighlightStyleEditor';

// Set when the voice library leaves for sign-in or the plans page, to the
// engine it had on show, so coming back reopens it instead of this panel. It
// lives for this app run only, like SettingsDialog's savedScroll: a full page
// load closes Settings anyway.
let returnToVoices: string | null = null;

const TTSPanel: React.FC<SettingsPanelPanelProp> = ({ bookKey, onRegisterReset }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const router = useAppRouter();
  const { token, user } = useAuth();
  const hasPremium = isCustomTTSAllowed(token);
  const [showCustomServices, setShowCustomServices] = useState(false);
  // Imported voice engines: a sub-page of their own, and a counter that
  // rebuilds the voice library when one is imported or deleted.
  const [showVoicePlugins, setShowVoicePlugins] = useState(false);
  const [showReplaceRules, setShowReplaceRules] = useState(false);
  // Only the counters are read here (the entry row's status); the page itself
  // owns the editing state.
  const replaceGroups = useTTSReplaceStore((state) => state.groups);
  const replaceRules = useTTSReplaceStore((state) => state.rules);
  const replaceLoaded = useTTSReplaceStore((state) => state.loaded);
  const loadReplaceRules = useTTSReplaceStore((state) => state.load);
  const [voiceLibraryVersion, setVoiceLibraryVersion] = useState(0);
  const [returnTo, setReturnTo] = useState(() => returnToVoices);
  const [showVoices, setShowVoices] = useState(returnTo !== null);
  // Spent on this mount: a later open of Settings starts on this panel again.
  useEffect(() => {
    returnToVoices = null;
  }, []);
  const [voiceLibrary, setVoiceLibrary] = useState<VoiceLibrary | null>(null);
  const [defaultVoiceName, setDefaultVoiceName] = useState<string | null>(null);
  const { getBookData } = useBookDataStore();
  const book = bookKey ? getBookData(bookKey)?.book : null;
  // With a book open, its language; else the UI language.
  const voiceLang = book?.primaryLanguage || getLocale().split('-')[0]!;
  // LOCAL CUSTOMIZATION (not upstream): every language the book declares, so
  // the voice library can offer a voice for each of them (a bilingual book is
  // read with a Chinese voice and an English one, taking turns by paragraph).
  const bookLanguages = useMemo(
    () => getBookLanguages(book?.metadata?.language ?? book?.primaryLanguage),
    [book],
  );
  const { getViewSettings } = useReaderStore();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;
  const showInlineReadings = ['ja', 'ko'].includes(getLocale().toLowerCase().split('-')[0]!);

  const [ttsMediaMetadata, setTtsMediaMetadata] = useState<TTSMediaMetadataMode>(
    viewSettings.ttsMediaMetadata ?? 'sentence',
  );
  const [ttsPlayerStyle, setTtsPlayerStyle] = useState<TTSPlayerStyle>(
    viewSettings.ttsPlayerStyle ?? 'full',
  );
  const [ttsHighlightGranularity, setTtsHighlightGranularity] = useState<TTSHighlightGranularity>(
    viewSettings.ttsHighlightGranularity ?? 'word',
  );
  const [ttsSkipInlineAnnotations, setTtsSkipInlineAnnotations] = useState(
    viewSettings.ttsSkipInlineAnnotations ?? false,
  );
  const ttsHideTextAhead = viewSettings.ttsHideTextAhead ?? false;
  const [ttsHighlightStyle, setTtsHighlightStyle] = useState(
    viewSettings.ttsHighlightOptions.style,
  );
  const [ttsHighlightColor, setTtsHighlightColor] = useState(
    viewSettings.ttsHighlightOptions.color,
  );
  const [customTtsHighlightColors, setCustomTtsHighlightColors] = useState(
    settings.globalReadSettings.customTtsHighlightColors || [],
  );

  const [ttsCacheConfig, setTtsCacheConfigState] = useState(getTTSCacheConfig());

  const updateTTSCacheConfig = (config: typeof ttsCacheConfig) => {
    setTtsCacheConfigState(config);
    setTTSCacheConfig(config);
  };

  // LOCAL CUSTOMIZATION (L259): per-request timeout and failure retry count.
  const [synthesisConfig, setSynthesisConfigState] = useState<TTSSynthesisConfig>(() =>
    getTTSSynthesisConfig(),
  );

  const updateSynthesisConfig = (config: TTSSynthesisConfig) => {
    setSynthesisConfigState(config);
    setTTSSynthesisConfig(config);
  };

  const resetToDefaults = useResetViewSettings();

  const handleReset = () => {
    resetToDefaults({
      ttsMediaMetadata: setTtsMediaMetadata as React.Dispatch<React.SetStateAction<string>>,
      ttsPlayerStyle: setTtsPlayerStyle as React.Dispatch<React.SetStateAction<string>>,
      ttsHighlightGranularity: setTtsHighlightGranularity as React.Dispatch<
        React.SetStateAction<string>
      >,
      ttsSkipInlineAnnotations: setTtsSkipInlineAnnotations,
    });
    saveViewSettings(envConfig, bookKey, 'ttsHideTextAhead', false, false, false);
  };

  useEffect(() => {
    onRegisterReset(handleReset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ttsMediaMetadata === viewSettings.ttsMediaMetadata) return;
    saveViewSettings(envConfig, bookKey, 'ttsMediaMetadata', ttsMediaMetadata, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsMediaMetadata]);

  useEffect(() => {
    if (ttsPlayerStyle === viewSettings.ttsPlayerStyle) return;
    saveViewSettings(envConfig, bookKey, 'ttsPlayerStyle', ttsPlayerStyle, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsPlayerStyle]);

  useEffect(() => {
    if (ttsHighlightGranularity === viewSettings.ttsHighlightGranularity) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'ttsHighlightGranularity',
      ttsHighlightGranularity,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsHighlightGranularity]);

  useEffect(() => {
    if (ttsSkipInlineAnnotations === viewSettings.ttsSkipInlineAnnotations) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'ttsSkipInlineAnnotations',
      ttsSkipInlineAnnotations,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsSkipInlineAnnotations]);

  // Android Back / Esc steps back to this panel instead of closing Settings:
  // each sub-page header registers itself on the Settings back stack.

  // The replace-rule counters in the entry row come from the store; load it
  // here so the row is right before the sub-page was ever opened.
  useEffect(() => {
    if (!replaceLoaded) loadReplaceRules();
  }, [replaceLoaded, loadReplaceRules]);
  const handleHideTextAheadChange = (next: boolean) => {
    saveViewSettings(envConfig, bookKey, 'ttsHideTextAhead', next, false, false);
  };

  // Every engine's voices, for the Voices page and to name the default here.
  useEffect(() => {
    let current = true;
    loadVoiceLibrary({
      appService,
      customServices: getEnabledCustomTTSServices,
      customAllowed: hasPremium,
    }).then((library) => current && setVoiceLibrary(library));
    return () => {
      current = false;
    };
  }, [appService, hasPremium, voiceLibraryVersion]);

  const refreshDefaultVoiceName = async () => {
    const chosen = TTSUtils.getDefaultVoice(voiceLang);
    if (!voiceLibrary || !chosen) return setDefaultVoiceName(null);
    const voice = (await voiceLibrary.getVoices(voiceLang))
      .filter((group) => group.engine === chosen.engine)
      .flatMap((group) => group.voices)
      .find((v) => v.id === chosen.voiceId);
    setDefaultVoiceName(voice ? (voice.literalName ? voice.name : _(voice.name)) : null);
  };

  useEffect(() => {
    void refreshDefaultVoiceName();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceLibrary, voiceLang]);

  // Custom TTS services are premium: everyone else is routed to the plans page
  // (or sign-in) instead of the sub-page.
  const handleOpenCustomServices = () => {
    if (hasPremium) setShowCustomServices(true);
    else if (user) navigateToProfile(router);
    else navigateToLogin(router);
  };

  const handleTTSStyleChange = (style: TTSHighlightStyle) => {
    setTtsHighlightStyle(style);
    saveViewSettings(envConfig, bookKey, 'ttsHighlightOptions', {
      style,
      color: ttsHighlightColor,
    });
  };

  const handleTTSColorChange = (color: string) => {
    setTtsHighlightColor(color);
    saveViewSettings(envConfig, bookKey, 'ttsHighlightOptions', {
      style: ttsHighlightStyle,
      color,
    });
  };

  const handleCustomTtsColorsChange = (colors: string[]) => {
    setCustomTtsHighlightColors(colors);
    const { settings: current } = useSettingsStore.getState();
    // Account sync publishes when the settings reference changes.
    const next = {
      ...current,
      globalReadSettings: { ...current.globalReadSettings, customTtsHighlightColors: colors },
    };
    setSettings(next);
    void saveSettings(envConfig, next);
  };

  const handleMediaMetadataChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setTtsMediaMetadata(event.target.value as TTSMediaMetadataMode);
  };

  const handlePlayerStyleChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setTtsPlayerStyle(event.target.value as TTSPlayerStyle);
  };

  const handleTTSGranularityChange = (granularity: TTSHighlightGranularity) => {
    setTtsHighlightGranularity(granularity);
  };

  if (showVoices) {
    return (
      <div className='w-full'>
        <TTSVoicesPage
          library={voiceLibrary}
          lang={voiceLang}
          bookKey={bookKey || null}
          bookLanguages={bookLanguages}
          onBack={() => {
            // The restored visit is over: the next one starts on every engine.
            setReturnTo(null);
            setShowVoices(false);
          }}
          onDefaultChange={refreshDefaultVoiceName}
          initialSection={returnTo ?? undefined}
          onLeave={(section) => {
            returnToVoices = section;
          }}
        />
      </div>
    );
  }

  if (showCustomServices) {
    return (
      <div className='w-full'>
        <CustomTTSServices onBack={() => setShowCustomServices(false)} />
      </div>
    );
  }

  if (showVoicePlugins) {
    return (
      <div className='w-full'>
        <VoicePlugins
          onBack={() => setShowVoicePlugins(false)}
          onChanged={() => setVoiceLibraryVersion((version) => version + 1)}
        />
      </div>
    );
  }

  if (showReplaceRules) {
    return (
      <div className='w-full'>
        <TTSReplaceRulesPage onBack={() => setShowReplaceRules(false)} />
      </div>
    );
  }

  return (
    <div className='my-4 w-full space-y-6'>
      <BoxedList title={_('Voices')} cardClassName='overflow-hidden'>
        <NavigationRow
          title={_('Voice Library')}
          status={`${getVoiceLanguageName(voiceLang)} · ${defaultVoiceName ?? _('Automatic')}`}
          onClick={() => setShowVoices(true)}
          data-setting-id='settings.tts.voices'
        />
        <NavigationRow
          title={_('Custom TTS Services')}
          status={_('Use your own OpenAI-compatible speech service')}
          badge={hasPremium ? undefined : _('Premium')}
          onClick={handleOpenCustomServices}
          data-setting-id='settings.tts.customServices'
        />
        <NavigationRow
          title={_('Manage Voice Engines')}
          status={_('Import voice engine packages (.rvoice)')}
          onClick={() => setShowVoicePlugins(true)}
          data-setting-id='settings.tts.voicePlugins'
        />
        <NavigationRow
          title={_('Replace Rules')}
          status={
            replaceLoaded
              ? _('{{groups}} groups · {{rules}} rules', {
                  groups: replaceGroups.length,
                  rules: replaceRules.length,
                })
              : _('Rewrite text before it is spoken')
          }
          onClick={() => {
            if (!replaceLoaded) loadReplaceRules();
            setShowReplaceRules(true);
          }}
          data-setting-id='settings.tts.replaceRules'
        />
      </BoxedList>

      <TTSHighlightStyleEditor
        granularity={ttsHighlightGranularity}
        style={ttsHighlightStyle}
        color={ttsHighlightColor}
        customColors={customTtsHighlightColors}
        onGranularityChange={handleTTSGranularityChange}
        onStyleChange={handleTTSStyleChange}
        onColorChange={handleTTSColorChange}
        onCustomColorsChange={handleCustomTtsColorsChange}
        hideTextAhead={ttsHideTextAhead}
        onHideTextAheadChange={handleHideTextAheadChange}
        data-setting-id='settings.tts.ttsHighlightStyle'
      />

      {showInlineReadings && (
        <BoxedList title={_('Speech')} data-setting-id='settings.tts.speech'>
          <SettingsSwitchRow
            label={_('Skip Parenthetical Readings')}
            description={_('Do not speak readings or Hanja glosses in parentheses after a word')}
            checked={ttsSkipInlineAnnotations}
            onChange={() => setTtsSkipInlineAnnotations(!ttsSkipInlineAnnotations)}
            data-setting-id='settings.tts.skipInlineAnnotations'
          />
        </BoxedList>
      )}

      <BoxedList title={_('Media Info')} data-setting-id='settings.tts.mediaMetadata'>
        <SettingsRow label={_('Player Style')} data-setting-id='settings.tts.playerStyle'>
          <SettingsSelect
            value={ttsPlayerStyle}
            onChange={handlePlayerStyleChange}
            ariaLabel={_('Player Style')}
            options={[
              { value: 'full', label: _('Full') },
              { value: 'minimal', label: _('Minimal') },
            ]}
          />
        </SettingsRow>
        <SettingsRow label={_('Update Frequency')}>
          <SettingsSelect
            value={ttsMediaMetadata}
            onChange={handleMediaMetadataChange}
            ariaLabel={_('Update Frequency')}
            options={[
              { value: 'sentence', label: _('Every Sentence') },
              { value: 'paragraph', label: _('Every Paragraph') },
              { value: 'chapter', label: _('Every Chapter') },
            ]}
          />
        </SettingsRow>
      </BoxedList>

      <BoxedList title={_('Synthesis Requests')} data-setting-id='settings.tts.synthesisRequests'>
        <NumberInput
          label={_('Request Timeout (sec)')}
          value={synthesisConfig.requestTimeoutSec}
          onChange={(value) =>
            updateSynthesisConfig({ ...synthesisConfig, requestTimeoutSec: value })
          }
          min={MIN_REQUEST_TIMEOUT_SEC}
          max={MAX_REQUEST_TIMEOUT_SEC}
          step={1}
          data-setting-id='settings.tts.requestTimeout'
        />
        <NumberInput
          label={_('Failure Retry Count')}
          value={synthesisConfig.retryCount}
          onChange={(value) => updateSynthesisConfig({ ...synthesisConfig, retryCount: value })}
          min={MIN_RETRY_COUNT}
          max={MAX_RETRY_COUNT}
          step={1}
          data-setting-id='settings.tts.retryCount'
        />
        <NumberInput
          label={_('Pre-synthesis Concurrency')}
          value={synthesisConfig.preloadConcurrency}
          onChange={(value) =>
            updateSynthesisConfig({ ...synthesisConfig, preloadConcurrency: value })
          }
          min={MIN_PRELOAD_CONCURRENCY}
          max={MAX_PRELOAD_CONCURRENCY}
          step={1}
          data-setting-id='settings.tts.preloadConcurrency'
        />
        <NumberInput
          label={_('Preload Cache Limit (sentences)')}
          value={synthesisConfig.maxPreloadAhead}
          onChange={(value) =>
            updateSynthesisConfig({ ...synthesisConfig, maxPreloadAhead: value })
          }
          min={MIN_MAX_PRELOAD_AHEAD}
          max={MAX_MAX_PRELOAD_AHEAD}
          step={1}
          data-setting-id='settings.tts.maxPreloadAhead'
        />
        <NumberInput
          label={_('Inter-sentence Pause (ms)')}
          value={synthesisConfig.sentenceGapMs}
          onChange={(value) => updateSynthesisConfig({ ...synthesisConfig, sentenceGapMs: value })}
          min={MIN_SENTENCE_GAP_MS}
          max={MAX_SENTENCE_GAP_MS}
          step={SENTENCE_GAP_STEP_MS}
          data-setting-id='settings.tts.sentenceGapMs'
        />
      </BoxedList>

      <BoxedList title={_('Audio Cache')} data-setting-id='settings.tts.audioCache'>
        <SettingsSwitchRow
          label={_('Cache Synthesized Audio')}
          description={_('Reuse generated speech across sessions without refetching')}
          checked={ttsCacheConfig.enabled}
          onChange={() =>
            updateTTSCacheConfig({ ...ttsCacheConfig, enabled: !ttsCacheConfig.enabled })
          }
          data-setting-id='settings.tts.audioCacheEnabled'
        />
        <SettingsRow label={_('Storage Limit')}>
          <SettingsSelect
            value={String(ttsCacheConfig.budgetMB)}
            onChange={(event) =>
              updateTTSCacheConfig({
                ...ttsCacheConfig,
                budgetMB: Number(event.target.value),
              })
            }
            ariaLabel={_('Storage Limit')}
            disabled={!ttsCacheConfig.enabled}
            options={[
              { value: '50', label: '50 MB' },
              { value: '100', label: '100 MB' },
              { value: '200', label: '200 MB' },
              { value: '500', label: '500 MB' },
              { value: '1024', label: '1 GB' },
            ]}
          />
        </SettingsRow>
      </BoxedList>
    </div>
  );
};

export default TTSPanel;
