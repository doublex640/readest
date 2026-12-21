import { describe, expect, it } from 'vitest';
import {
  ROLE_RUN_STEPS,
  ROLE_RUN_STEP_ORDER,
  makeRoleRunProgress,
  parseSinglePhaseProgress,
  roleRunPercent,
} from '@/services/tts/roleRunProgress';

describe('role run progress (L196)', () => {
  it('uses the agreed weighted step order', () => {
    expect(ROLE_RUN_STEP_ORDER).toEqual(['extract', 'clean', 'speaker', 'gender', 'voices']);
    expect(ROLE_RUN_STEPS.map((item) => item.weight)).toEqual([30, 10, 35, 5, 20]);
    expect(ROLE_RUN_STEPS.reduce((sum, item) => sum + item.weight, 0)).toBe(100);
  });

  it('maps each step into its own band and completes at 100', () => {
    expect(roleRunPercent('extract', 0, 27)).toBe(0);
    expect(roleRunPercent('extract', 27, 27)).toBe(30);
    expect(roleRunPercent('clean', 0, 0)).toBe(30);
    expect(roleRunPercent('speaker', 0, 27)).toBe(40);
    expect(roleRunPercent('speaker', 27, 27)).toBe(75);
    expect(roleRunPercent('gender', 0, 0)).toBe(75);
    expect(roleRunPercent('voices', 0, 0)).toBe(80);
    expect(roleRunPercent('voices', 1, 1)).toBe(100);
  });

  it('never moves backwards across steps or inner counter switches', () => {
    const bookKey = 'b1';
    let progress = makeRoleRunProgress(null, {
      bookKey,
      step: 'extract',
      done: 27,
      total: 27,
      detail: 'read',
    });
    expect(progress.percent).toBe(30);
    // Reading -> model batches resets the inner counter; the bar must hold.
    progress = makeRoleRunProgress(progress, {
      bookKey,
      step: 'extract',
      done: 1,
      total: 10,
      detail: 'recognise',
    });
    expect(progress.percent).toBe(30);
    expect(progress.index).toBe(0);
    expect(progress.total).toBe(5);
    progress = makeRoleRunProgress(progress, { bookKey, step: 'clean', detail: 'cleaning' });
    expect(progress.percent).toBe(30);
    progress = makeRoleRunProgress(progress, {
      bookKey,
      step: 'speaker',
      done: 4,
      total: 27,
    });
    expect(progress.percent).toBeCloseTo(45.2, 1);
    progress = makeRoleRunProgress(progress, { bookKey, step: 'gender', detail: 'judging' });
    expect(progress.percent).toBe(75);
    progress = makeRoleRunProgress(progress, { bookKey, step: 'voices' });
    expect(progress.percent).toBe(80);
    progress = makeRoleRunProgress(progress, { bookKey, step: 'voices', done: 1, total: 1 });
    expect(progress.percent).toBe(100);
  });

  it('maps a standalone pass to its own 0..100 bar', () => {
    const progress = makeRoleRunProgress(null, {
      bookKey: 'b1',
      step: 'speaker',
      flow: 'step',
      done: 4,
      total: 27,
    });
    expect(progress.flow).toBe('step');
    expect(progress.total).toBe(1);
    expect(progress.percent).toBeCloseTo(14.8, 1);
  });
});

describe('parseSinglePhaseProgress (L197)', () => {
  it('reads the trailing done/total out of a translated step caption', () => {
    expect(parseSinglePhaseProgress('Reading the whole book… 3/27')).toEqual({
      done: 3,
      total: 27,
      percent: 11,
    });
    expect(parseSinglePhaseProgress('Scanning the whole book… 27/27')).toEqual({
      done: 27,
      total: 27,
      percent: 100,
    });
    expect(parseSinglePhaseProgress('正在读取全书… 1/4')).toEqual({
      done: 1,
      total: 4,
      percent: 25,
    });
  });

  it('returns null for plain-text phases so the bar stays indeterminate', () => {
    expect(parseSinglePhaseProgress('Judging genders…')).toBeNull();
    expect(parseSinglePhaseProgress('正在判断性别…')).toBeNull();
    expect(parseSinglePhaseProgress('')).toBeNull();
    expect(parseSinglePhaseProgress('done / total')).toBeNull();
  });

  it('ignores a zero total and clamps the percent into 0..100', () => {
    expect(parseSinglePhaseProgress('Reading… 3/0')).toBeNull();
    expect(parseSinglePhaseProgress('Reading… 0/10')).toEqual({
      done: 0,
      total: 10,
      percent: 0,
    });
    expect(parseSinglePhaseProgress('Reading… 12/10')).toEqual({
      done: 12,
      total: 10,
      percent: 100,
    });
  });
});
