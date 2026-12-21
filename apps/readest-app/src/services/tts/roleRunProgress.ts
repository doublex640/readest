// LOCAL CUSTOMIZATION (L196): one monotonic progress model for role runs.
//
// The old bar mixed a fake per-phase percent (+15 per phase, capped at 90)
// during the preparation passes with the real scan frame (0/27) once the
// whole-book scan started, so it jumped from ~70% back to ~10%. Here the
// one-stop 「AI 识别」 pipeline has fixed weights and each step occupies its own
// band; the published percentage is clamped to never go backwards.

import type { RoleRunProgress, RoleRunStep } from '@/types/book';

/** Ordered steps of the one-stop 「AI 识别」 flow and their share of the bar. */
export const ROLE_RUN_STEPS: readonly { step: RoleRunStep; weight: number }[] = [
  { step: 'extract', weight: 30 },
  { step: 'clean', weight: 10 },
  { step: 'speaker', weight: 35 },
  { step: 'gender', weight: 5 },
  { step: 'voices', weight: 20 },
];

export const ROLE_RUN_STEP_ORDER: readonly RoleRunStep[] = ROLE_RUN_STEPS.map((item) => item.step);

export interface RoleRunProgressInput {
  bookKey: string;
  step: RoleRunStep;
  flow?: RoleRunProgress['flow'];
  done?: number;
  total?: number;
  detail?: string;
}

/** Weighted percent for `step` at `done / total` inside that step's band. */
export const roleRunPercent = (step: RoleRunStep, done: number, total: number): number => {
  let before = 0;
  for (const item of ROLE_RUN_STEPS) {
    if (item.step === step) {
      const ratio = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
      return Math.round((before + item.weight * ratio) * 10) / 10;
    }
    before += item.weight;
  }
  return 100;
};

/**
 * Build the next progress frame. Steps in the one-stop flow get their band of
 * the weighted overall bar; standalone steps map their own ratio to 0..100.
 * `percent` is clamped against the previous frame for the same book + flow so
 * switching inner counters (e.g. read sections → model batches) never moves
 * the bar backwards.
 */
export const makeRoleRunProgress = (
  prev: RoleRunProgress | null,
  input: RoleRunProgressInput,
): RoleRunProgress => {
  const flow = input.flow ?? prev?.flow ?? 'recognize';
  const done = Math.max(0, input.done ?? 0);
  const totalInner = Math.max(0, input.total ?? 0);
  const index = flow === 'recognize' ? Math.max(0, ROLE_RUN_STEP_ORDER.indexOf(input.step)) : 0;
  const total = flow === 'recognize' ? ROLE_RUN_STEP_ORDER.length : 1;
  const computed =
    flow === 'recognize'
      ? roleRunPercent(input.step, done, totalInner)
      : totalInner > 0
        ? Math.round((Math.min(1, done / totalInner) * 100 + Number.EPSILON) * 10) / 10
        : 0;
  const prevPercent =
    prev && prev.bookKey === input.bookKey && prev.flow === flow ? prev.percent : 0;
  const percent = Math.min(100, Math.max(prevPercent, computed));
  return {
    bookKey: input.bookKey,
    flow,
    step: input.step,
    index,
    total,
    done,
    totalInner,
    detail: input.detail ?? '',
    percent,
  };
};

/**
 * Standalone step buttons publish only a translated `singlePhase` caption
 * (e.g. `Reading the whole book… 3/27`) instead of a RoleRunProgress. Pull the
 * trailing `done/total` out of that caption so the step card can draw the same
 * determinate bar as ScanBar. Plain-text phases return null and render an
 * indeterminate bar instead of a fabricated percentage.
 */
export const parseSinglePhaseProgress = (
  phase: string,
): { done: number; total: number; percent: number } | null => {
  const match = /(\d+)\s*\/\s*(\d+)\s*$/.exec(String(phase || ''));
  if (!match) return null;
  const done = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return null;
  const percent = Math.min(100, Math.max(0, Math.round((done / total) * 100)));
  return { done, total, percent };
};
