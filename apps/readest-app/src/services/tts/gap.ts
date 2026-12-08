// The default gaps live here, in a module with no imports, because
// services/constants.ts needs them for the default view settings and every
// server API route imports constants.ts: taking them from TTSController or
// BufferedTTSClient loaded the whole TTS engine on each cold Worker start.

// Natural pause between sentences at 1.0x, replacing the silence Edge bakes
// into every utterance: measured at ~0.18s leading and ~0.8s trailing, so ~1s
// of dead air per sentence if it is played as-is (see #5414). The rate scaling
// happens once, before the value reaches BufferedTTSClient (see
// scaleGapForRate); what arrives there is wall-clock seconds of silence. Note
// the native path only cuts the trailing silence, so its audible gap also
// carries the next utterance's ~0.18s of leading silence.
export const DEFAULT_SENTENCE_GAP_SEC = 0.15;

// Silence inserted between paragraphs when auto-advancing during continuous
// playback. The synthesized voices get it (scheduled as silence, or slept by
// TTSController's #delayParagraphGap): their next paragraph is often already
// synthesized, so the transition would otherwise read as no pause at all.
// Recorded narration keeps its narrator's pauses, and a system voice's own
// start-up time per utterance is already a pause (#8037).
export const DEFAULT_PARAGRAPH_GAP_SEC = 0.3;

// The one place a TTS pause is scaled for the playback rate.
//
// Pauses have to shrink as the voice speeds up or they dominate the reading,
// but dividing by the rate shrinks them faster than the speech itself
// compresses, and sentences run together at 2x (#2033 asked for the opposite:
// gaps that scale at all). The exponent below keeps a gentler curve —
// 0.15s at 1.0x, 0.12s at 1.5x, 0.10s at 2.0x.
//
// Everything downstream treats the result as wall-clock seconds of silence and
// must NOT scale it again: doing it here AND at schedule time gave
// base/rate^1.6, which is 0.60s at 0.5x and 0.085s at 2x (#5750).
const RATE_EXPONENT = 0.6;

export const scaleGapForRate = (baseGapSec: number, rate: number): number => {
  if (!(rate > 0)) return baseGapSec;
  // Two decimals: the gaps are sub-second by design, so rounding to a whole
  // number floors every one of them to 0 and silently removes the pauses along
  // with any way to get them back (#5414).
  return Math.round((baseGapSec / Math.pow(rate, RATE_EXPONENT)) * 100) / 100;
};

// A question, exclamation or trailing-off ellipsis gets a longer pause than a
// period, the way a narrator lets it land (#6412). The factor applies to the
// already rate-scaled gap, so it shrinks with the rate like the gap itself.
// Closing quotes and brackets are skipped so `"Really?"` still counts.
const EMPHATIC_END_RE = /(?:[?!…‽？！]|\.\.\.)["'”’»›)\]}）」』》\s]*$/u;
const EMPHATIC_GAP_FACTOR = 2;

export const gapAfterSentence = (gapSec: number, text: string): number =>
  EMPHATIC_END_RE.test(text) ? gapSec * EMPHATIC_GAP_FACTOR : gapSec;

// LOCAL CUSTOMIZATION (L94): a mark cut in the MIDDLE of a breath.
//
// The attribution split turns `“带达力上医院，”弗农姨父咆哮起来，“…”` into three
// marks, and the first one ends on a comma with its closing quote — it is the
// first half of a sentence, not a sentence. Each mark is synthesized on its own,
// so the gap between them is what the ear hears as the seam: giving it the full
// sentence pause makes the dialogue stop dead right after 「院」 and then the
// tag starts again, which reads as the audio being cut.
//
// Closing quotes / brackets are stripped first: `，”` and `。”` must be judged
// by the punctuation before them.
const CLOSING_ONLY_RE = /["'”’」』)）\]】》\s]+$/u;
const CLAUSE_END_RE = /[，,、；;：:]$/u;
// A clause ends and the next mark continues the same breath: barely a beat,
// just enough to keep the two synthesized pieces from running into each other.
const CLAUSE_GAP_FACTOR = 0.25;

export const isClauseCut = (text: string): boolean =>
  CLAUSE_END_RE.test(String(text ?? '').replace(CLOSING_ONLY_RE, ''));

export const gapAfterMark = (gapSec: number, text: string): number =>
  isClauseCut(text)
    ? Math.max(0.02, Math.round(gapSec * CLAUSE_GAP_FACTOR * 100) / 100)
    : gapAfterSentence(gapSec, text);
