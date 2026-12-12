import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useTranslation } from '@/hooks/useTranslation';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import type { TTSVoice, TTSVoicesGroup } from '@/services/tts/types';
import {
  playVoicePreview,
  primeVoicePreview,
  READEST_TTS_ENGINE,
  suspendReadingForPreview,
} from '@/services/tts/voicePreview';
import { eventDispatcher } from '@/utils/event';
import { navigateToLogin } from '@/utils/nav';

export type VoicePreviewStatus = 'loading' | 'playing';

const previewKey = (group: TTSVoicesGroup, voice: TTSVoice) => `${group.engine}\u0000${voice.id}`;

// One preview at a time: starting another, or tapping the playing one, stops
// it, and so does leaving the list. A reading session playing at the time is
// stopped first; `pausedReading` says whether a preview did that since reading
// last played (the caller clears it with `clearPausedReading`). `onLeave` runs
// just before a preview leaves for sign-in instead of playing.
export const useVoicePreview = (
  getText: (voice: TTSVoice) => { text: string; lang: string },
  onLeave?: () => void,
) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { user } = useAuth();
  // `owner` is the row that started the preview. A voice library row is
  // identified by its voice, but a character row is not: several characters
  // routinely share one voice (batch assignment picks by gender), so matching
  // on `key` alone painted the spinner on every row that happened to carry the
  // same voice. Voice-only callers leave it null and keep the old behaviour.
  const [active, setActive] = useState<{
    key: string;
    owner: string | null;
    status: VoicePreviewStatus;
  } | null>(null);
  const [pausedReading, setPausedReading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setActive(null);
  }, []);

  useEffect(() => stop, [stop]);

  const toggle = (group: TTSVoicesGroup, voice: TTSVoice, owner?: string) => {
    const key = previewKey(group, voice);
    const row = owner ?? null;
    const wasActive = active?.key === key && active.owner === row;
    stop();
    if (wasActive || !group.engine) return;
    // Readest Voice previews are synthesized for the reader's account.
    if (group.engine === READEST_TTS_ENGINE && !user) {
      onLeave?.();
      navigateToLogin(router);
      return;
    }
    primeVoicePreview();
    const controller = new AbortController();
    abortRef.current = controller;
    setActive({ key, owner: row, status: 'loading' });
    const { text, lang } = getText(voice);
    (async () => {
      try {
        if (await suspendReadingForPreview()) setPausedReading(true);
        await playVoicePreview(
          { engine: group.engine!, voiceId: voice.id, lang, text },
          controller.signal,
          {
            onStart: () =>
              !controller.signal.aborted && setActive({ key, owner: row, status: 'playing' }),
            customServices: getEnabledCustomTTSServices,
          },
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        const code = error instanceof Error ? error.message : '';
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message:
            code === 'DAILY_QUOTA_EXCEEDED'
              ? _("You have used today's voice previews. Try again tomorrow")
              : code === 'NOT_AUTHENTICATED'
                ? _('Please log in to use advanced TTS features')
                : code === 'BUSY'
                  ? _('Voices are busy right now. Try again in a moment')
                  : _("Couldn't play this voice"),
        });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setActive(null);
        }
      }
    })();
  };

  const statusOf = (
    group: TTSVoicesGroup,
    voice: TTSVoice,
    owner?: string,
  ): VoicePreviewStatus | null =>
    active && active.key === previewKey(group, voice) && active.owner === (owner ?? null)
      ? active.status
      : null;

  const clearPausedReading = useCallback(() => setPausedReading(false), []);

  // The active key is already in hand; exposing it lets a long list answer
  // "is this row playing?" without resolving each row's FlatVoice first. With
  // a thousand voices the resolve is O(n) per row, i.e. a quadratic mount.
  return {
    toggle,
    stop,
    statusOf,
    activeKey: active?.key ?? null,
    activeOwner: active?.owner ?? null,
    activeStatus: active?.status ?? null,
    pausedReading,
    clearPausedReading,
  };
};
