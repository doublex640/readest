import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MdGraphicEq, MdHeadphones, MdStop } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useVoicePreview } from '@/hooks/useVoicePreview';
import { isCustomTTSAllowed } from '@/utils/access';
import { loadVoiceLibrary } from '@/services/tts/voiceLibrary';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import type { TTSVoice, TTSVoicesGroup } from '@/services/tts/types';

interface ReplaceTestRowProps {
  lang: string;
  text: string;
  onTextChange: (text: string) => void;
  /** The draft's own rule applied to `text`, computed by the caller. */
  result: string;
  /** Fill of the input box: matches the surface the row is dropped onto. */
  surface?: 'base-200' | 'base-300';
  className?: string;
}

interface VoicePicker {
  group: TTSVoicesGroup;
  voice: TTSVoice;
}

// "Test" + "Result" rows shared by the add form and the inline editor: typing
// shows what the rule under edit would do to that text, and the headphone
// button speaks the result with the current default voice. It only ever
// demonstrates the one rule in the form — stacking every enabled rule here
// would make a wrong pattern indistinguishable from a shadowed one.
const ReplaceTestRow: React.FC<ReplaceTestRowProps> = ({
  lang,
  text,
  onTextChange,
  result,
  surface = 'base-200',
  className,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { token } = useAuth();
  const hasPremium = isCustomTTSAllowed(token);
  const [picker, setPicker] = useState<VoicePicker | null>(null);

  // The hook captures this once; a ref keeps it reading the latest result.
  const resultRef = useRef(result);
  resultRef.current = result;

  const preview = useVoicePreview((voice) => ({ text: resultRef.current, lang: voice.lang }));
  const status = picker ? preview.statusOf(picker.group, picker.voice) : null;
  const playing = status === 'loading' || status === 'playing';

  useEffect(() => {
    let cancelled = false;
    // Same resolution the voice library uses: the reader's default for this
    // language, falling back to the first voice of the first engine.
    loadVoiceLibrary({
      appService,
      customServices: getEnabledCustomTTSServices,
      customAllowed: hasPremium,
    })
      .then(async (library) => {
        const groups = await library.getVoices(lang);
        const chosen = TTSUtils.getDefaultVoice(lang);
        const group = (chosen && groups.find((item) => item.engine === chosen.engine)) || groups[0];
        const voice =
          (chosen && group?.voices.find((item) => item.id === chosen.voiceId)) || group?.voices[0];
        if (!cancelled && group && voice) setPicker({ group, voice });
      })
      .catch((err) => console.warn('[replace-rules] voice library failed', err));
    return () => {
      cancelled = true;
    };
    // envConfig participates in the identity of appService across platforms.
  }, [appService, envConfig, lang, hasPremium]);

  const canPreview = useMemo(() => !!picker && result.trim().length > 0, [picker, result]);

  const handlePreview = () => {
    if (!picker || !canPreview) return;
    preview.toggle(picker.group, picker.voice);
  };

  return (
    <div className={clsx('flex flex-col', className)}>
      <div className='flex items-center gap-3 px-4 py-2.5'>
        <span className='w-[84px] shrink-0 text-sm'>{_('Test')}</span>
        <div
          className={clsx(
            'flex min-w-0 flex-1 items-center gap-1.5 rounded-md',
            surface === 'base-300' ? 'bg-base-300' : 'bg-base-200',
            'py-1 pe-1.5 ps-3',
          )}
        >
          <input
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
            placeholder={_('Type something to test...')}
            spellCheck={false}
            className={clsx(
              'input settings-content h-8 min-w-0 flex-1 border-0 bg-transparent px-0',
              'focus:shadow-none focus:outline-hidden',
            )}
          />
          {text.trim().length > 0 && (
            <button
              type='button'
              onClick={handlePreview}
              disabled={!canPreview}
              title={playing ? _('Stop') : _('Preview with the current voice')}
              className={clsx(
                'eink-inverted flex h-7 w-7 shrink-0 items-center justify-center rounded-md',
                'text-base-content/70 hover:text-base-content hover:bg-base-300/60',
                'transition-colors duration-150',
              )}
            >
              {status === 'loading' ? (
                <MdGraphicEq className='h-4 w-4 animate-pulse' />
              ) : playing ? (
                <MdStop className='h-4 w-4' />
              ) : (
                <MdHeadphones className='h-4 w-4' />
              )}
            </button>
          )}
        </div>
      </div>
      <div className='flex items-start gap-3 px-4 pb-3.5'>
        <span className='w-[84px] shrink-0 pt-1 text-sm'>{_('Result')}</span>
        <div
          className={clsx(
            'settings-content min-w-0 flex-1 py-1 ps-3 text-sm leading-relaxed',
            'break-words',
            result ? 'text-base-content' : 'text-base-content/40',
          )}
        >
          {result || _('The result appears here')}
        </div>
      </div>
    </div>
  );
};

export default ReplaceTestRow;
