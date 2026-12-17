import { describe, expect, it } from 'vitest';
import {
  ROLE_RUN_STEPS,
  ROLE_RUN_STEP_ORDER,
  makeRoleRunProgress,
  roleRunPercent,
} from '@/services/tts/roleRunProgress';

describe('role run progress (L196)', () => {
  it('uses the agreed weighted step order', () => {
    expect(ROLE_RUN_STEP_ORDER).toEqual(['extract', 'clean', 'gender', 'speaker', 'voices']);
    expect(ROLE_RUN_STEPS.map((item) => item.weight)).toEqual([30, 10, 5, 35, 20]);
    expect(ROLE_RUN_STEPS.reduce((sum, item) => sum + item.weight, 0)).toBe(100);
  });

  it('maps each step into its own band and completes at 100', () => {
    expect(roleRunPercent('extract', 0, 27)).toBe(0);
    expect(roleRunPercent('extract', 27, 27)).toBe(30);
    expect(roleRunPercent('clean', 0, 0)).toBe(30);
    expect(roleRunPercent('gender', 0, 0)).toBe(40);
    expect(roleRunPercent('speaker', 0, 27)).toBe(45);
    expect(roleRunPercent('speaker', 27, 27)).toBe(80);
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
    progress = makeRoleRunProgress(progress, { bookKey, step: 'gender', detail: 'judging' });
    expect(progress.percent).toBe(40);
    progress = makeRoleRunProgress(progress, {
      bookKey,
      step: 'speaker',
      done: 4,
      total: 27,
    });
    expect(progress.percent).toBeCloseTo(50.2, 1);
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
