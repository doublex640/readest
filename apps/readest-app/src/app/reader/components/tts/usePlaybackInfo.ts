import { useCallback, useEffect, useRef, useState } from 'react';
import { eventDispatcher } from '@/utils/event';

export type TTSPlaybackInfo = {
  position: number;
  duration: number;
  measuredFraction: number;
  exact?: boolean;
};

// Suppress poll updates briefly after a seek so the optimistic thumb never
// snaps back while the cold-seek fetch completes.
const SEEK_SUPPRESS_MS = 2000;
// Small backward drifts come from bookkeeping corrections (a measured duration
// shorter than the estimate), not playback — keep the displayed position
// monotonic; larger jumps are deliberate (seek, chapter).
const MONOTONIC_SLACK_SEC = 3;
// LOCAL CUSTOMIZATION (L82): while a monotonic hold is active, keep walking at
// real seconds instead of freezing — the countdown used to stall until real
// playback caught up with the held value. Never chase more than this far per
// poll (a throttled background tab must not fast-forward the display).
const MAX_CHASE_STEP_SEC = 2;

type UsePlaybackInfoOptions = {
  bookKey: string;
  isEink: boolean;
  onGetPlaybackInfo: () => TTSPlaybackInfo | null;
};

export const usePlaybackInfo = ({ bookKey, isEink, onGetPlaybackInfo }: UsePlaybackInfoOptions) => {
  const [info, setInfo] = useState<TTSPlaybackInfo | null>(null);
  const [stale, setStale] = useState(true);
  const [displayTotal, setDisplayTotal] = useState<number | null>(null);
  const pausedRef = useRef(false);
  const suppressUntilRef = useRef(0);
  const lastPositionRef = useRef(0);
  // Wall time of the previous applied poll; drives the chase step (L82).
  const lastChaseAtRef = useRef(0);
  // True while the display is deliberately ahead of the bookkeeping (L82):
  // a chase in progress keeps chasing even as the gap grows past the slack.
  const chasingRef = useRef(false);

  const refresh = useCallback(() => {
    if (pausedRef.current) return;
    if (Date.now() < suppressUntilRef.current) return;
    const next = onGetPlaybackInfo();
    if (!next) {
      // Keep the last-known values rendered (stale) across chapter
      // transitions and while the lazy timeline builds — no row blink.
      setStale(true);
      return;
    }
    const now = Date.now();
    const chaseStep = lastChaseAtRef.current
      ? Math.min((now - lastChaseAtRef.current) / 1000, MAX_CHASE_STEP_SEC)
      : 0;
    lastChaseAtRef.current = now;
    let position = next.position;
    const last = lastPositionRef.current;
    if (
      !next.exact &&
      position < last &&
      (chasingRef.current || last - position < MONOTONIC_SLACK_SEC)
    ) {
      // LOCAL CUSTOMIZATION (L82): the bookkeeping shrank (an estimate was
      // corrected shorter). Holding still stalled the countdown until real
      // playback caught up; instead keep walking at real seconds and let the
      // bookkeeping rejoin us — the display never jumps back mid-playback.
      // The walk is capped at slack seconds ahead of the bookkeeping, so a
      // stalled clock (a pause, a synthesis wait) costs at most that much
      // before the display holds again instead of drifting forever.
      chasingRef.current = true;
      position = Math.max(
        position,
        Math.min(last + chaseStep, position + MONOTONIC_SLACK_SEC, next.duration),
      );
    } else {
      // Caught up (or a deliberate jump, or an exact recording clock): honest again.
      chasingRef.current = false;
    }
    lastPositionRef.current = position;
    setInfo({ ...next, position });
    setStale(false);
    // Quantize the displayed total: only follow estimate drift when it moves
    // by more than 2%, so the chapter length reads stable, not twitchy.
    setDisplayTotal((prev) =>
      prev === null || Math.abs(next.duration - prev) / prev > 0.02 ? next.duration : prev,
    );
  }, [onGetPlaybackInfo]);

  useEffect(() => {
    refresh();
    if (isEink) {
      // No 1s repaints on e-ink: follow sentence-level position events only.
      const handler = (event: CustomEvent) => {
        const detail = event.detail as { bookKey?: string; kind?: string };
        if (detail.bookKey === bookKey && detail.kind === 'sentence') refresh();
      };
      eventDispatcher.on('tts-position', handler);
      return () => eventDispatcher.off('tts-position', handler);
    }
    const interval = setInterval(refresh, 1000);
    return () => clearInterval(interval);
  }, [refresh, isEink, bookKey]);

  const setRefreshPaused = useCallback((paused: boolean) => {
    pausedRef.current = paused;
    // Paused time must not count as chase time (L82).
    lastChaseAtRef.current = 0;
  }, []);

  // Optimistic seek: land on the target immediately and hold it while the
  // seek resolves. Returns a rollback for the failure path so a silent
  // snap-back never happens — the caller restores visibly and says why.
  const applySeek = useCallback((seconds: number) => {
    const previous = lastPositionRef.current;
    suppressUntilRef.current = Date.now() + SEEK_SUPPRESS_MS;
    lastPositionRef.current = seconds;
    // The suppression window must not count as chase time (L82).
    lastChaseAtRef.current = 0;
    setInfo((prev) => (prev ? { ...prev, position: seconds } : prev));
    return () => {
      suppressUntilRef.current = 0;
      lastPositionRef.current = previous;
      setInfo((prev) => (prev ? { ...prev, position: previous } : prev));
    };
  }, []);

  const total = displayTotal ?? info?.duration ?? 0;
  return {
    ready: info !== null && total > 0,
    stale,
    position: info?.position ?? 0,
    total,
    measuredFraction: info?.measuredFraction ?? 0,
    setRefreshPaused,
    applySeek,
  };
};
