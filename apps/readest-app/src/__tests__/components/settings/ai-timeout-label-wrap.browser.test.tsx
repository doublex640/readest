/**
 * LOCAL CUSTOMIZATION: regression guard for the AI-recognition settings rows.
 *
 * On a phone (`settings-content` is 16px) the longest label — 「单次 AI 请求超时（秒）」
 * / "Timeout per AI request (seconds)" — used to wrap its tail onto a second
 * line while the shorter labels stayed on one line, making the card ragged.
 * Those four rows now pass `labelNowrap`; the label must occupy one line on a
 * phone width and the number field must keep its 64px box. A plain row without
 * the prop must still use the two-line clamp (no collateral change).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';

import SettingsRow from '@/components/settings/primitives/SettingsRow';
import '@/styles/globals.css';

const ZH = ['分配音色温度', '单次 AI 请求超时（秒）', '每本书角色上限', '每次请求的段数'];
const EN = [
  'Voice assignment temperature',
  'Timeout per AI request (seconds)',
  'Character limit per book',
  'Paragraphs per request',
];

afterEach(cleanup);

const measure = async (labels: string[], nowrap: boolean, width = 393) => {
  await page.viewport(width, 852);
  document.documentElement.setAttribute('data-theme', 'default-light');
  render(
    <div className='settings-content' style={{ width: width - 32 }}>
      <div className='card border-base-200 border bg-base-100'>
        <div className='divide-base-200 divide-y ps-4'>
          {labels.map((text) => (
            <SettingsRow
              key={text}
              labelNowrap={nowrap}
              label={text}
              description='hint text that is clamped to a single line'
            >
              <input
                type='number'
                className='input input-sm role-setting-number w-16'
                defaultValue={180}
              />
            </SettingsRow>
          ))}
        </div>
      </div>
    </div>,
  );
  return [...document.querySelectorAll('.settings-content .card > div > *')].map((row) => {
    const label = row.querySelector('span.line-clamp-2, span.whitespace-nowrap') as HTMLElement;
    const input = row.querySelector('input') as HTMLInputElement;
    const range = document.createRange();
    range.selectNodeContents(label);
    const rects = [...range.getClientRects()].filter((r) => r.height > 0);
    return {
      text: label.textContent,
      lines: Math.max(1, rects.length),
      nowrap: getComputedStyle(label).whiteSpace === 'nowrap',
      inputWidth: Math.round(input.getBoundingClientRect().width),
    };
  });
};

describe('AI recognition settings labels', () => {
  it('keeps every zh-CN label on one line at phone width', async () => {
    const rows = await measure(ZH, true);
    for (const row of rows) {
      expect(row.nowrap, `"${row.text}" must opt into nowrap`).toBe(true);
      expect(row.lines, `"${row.text}" should stay on one line`).toBe(1);
      expect(row.inputWidth, 'number field keeps its 64px box').toBe(64);
    }
  });

  it('keeps every en label on one line at phone width', async () => {
    const rows = await measure(EN, true);
    for (const row of rows) {
      expect(row.lines, `"${row.text}" should stay on one line`).toBe(1);
    }
  });

  it('leaves plain rows on the two-line clamp (no collateral change)', async () => {
    const rows = await measure(['单次 AI 请求超时（秒）'], false, 320);
    expect(rows[0]!.nowrap).toBe(false);
  });
});
