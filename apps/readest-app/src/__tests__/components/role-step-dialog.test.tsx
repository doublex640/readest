// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StepDialog } from '@/app/reader/components/roles/roleStepDialog';
import type { StepPlan } from '@/app/reader/components/roles/roleStepDialog';

// LOCAL CUSTOMIZATION (L196): the five per-card step dialogs pick their buttons
// from the plan's mode — fresh scan (Start Scan), partial scan (Skip / Rescan),
// complete scan (Rescan), plain run (Run), or an empty card (Create & run).

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, vars?: Record<string, unknown>) =>
    vars ? key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? '')) : key,
}));

afterEach(cleanup);

const plan = (over: Partial<StepPlan> = {}): StepPlan => ({
  step: 'extract',
  title: 'Extract Characters',
  scope: 'Scope: the whole book (all 27 sections).',
  detail: 'Find names.',
  requests: 27,
  batch: 60,
  model: 'Qwen4',
  timeoutSec: 180,
  ...over,
});

const renderDialog = (over: Partial<StepPlan> = {}) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(<StepDialog plan={plan(over)} busy={false} onConfirm={onConfirm} onCancel={onCancel} />);
  return { onConfirm, onCancel };
};

describe('StepDialog', () => {
  it('keeps Cancel / Run for a plain step', () => {
    const { onConfirm } = renderDialog({ step: 'clean', mode: 'run' });
    expect(screen.queryByText('Skip Already Scanned')).toBeNull();
    expect(screen.queryByText('Rescan')).toBeNull();
    fireEvent.click(screen.getByText('Run'));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it('offers only Start Scan when nothing has been scanned', () => {
    const { onConfirm } = renderDialog({ mode: 'scan-fresh' });
    expect(screen.queryByText('Skip Already Scanned')).toBeNull();
    expect(screen.queryByText('Rescan')).toBeNull();
    fireEvent.click(screen.getByText('Start Scan'));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it('offers Skip Already Scanned and Rescan when partly scanned', () => {
    const { onConfirm } = renderDialog({ mode: 'scan-partial' });
    fireEvent.click(screen.getByText('Skip Already Scanned'));
    expect(onConfirm).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByText('Rescan'));
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('offers only Rescan when every section is scanned', () => {
    const { onConfirm } = renderDialog({ mode: 'scan-complete' });
    expect(screen.queryByText('Skip Already Scanned')).toBeNull();
    expect(screen.queryByText('Start Scan')).toBeNull();
    fireEvent.click(screen.getByText('Rescan'));
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('uses the custom primary label for an empty-card create step', () => {
    const { onConfirm } = renderDialog({
      step: 'gender',
      mode: 'create-run',
      primaryLabel: 'Create Characters & Fill Genders',
    });
    expect(screen.queryByText('Run')).toBeNull();
    fireEvent.click(screen.getByText('Create Characters & Fill Genders'));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });
});
