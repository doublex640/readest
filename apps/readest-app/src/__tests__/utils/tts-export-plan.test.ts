import { describe, expect, test, vi } from 'vitest';

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
}));

import { buildExportPlans, sanitizeFileSegment } from '@/services/tts/exportAudio';
import type { DownloadChapter } from '@/services/tts/downloadChapters';

const chapters: DownloadChapter[] = [
  { key: 'a', label: '第一章 科学的方法', depth: 0, startSection: 0, endSection: 1 },
  { key: 'b', label: '第二章: 龙鳞', depth: 0, startSection: 1, endSection: 2 },
  { key: 'c', label: '第三章', depth: 1, startSection: 2, endSection: 3 },
];

describe('sanitizeFileSegment', () => {
  test('replaces characters no file system accepts', () => {
    expect(sanitizeFileSegment('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
  });

  test('collapses whitespace and trims', () => {
    expect(sanitizeFileSegment('  Chapter    One  ')).toBe('Chapter One');
  });

  test('never returns an empty name', () => {
    expect(sanitizeFileSegment('///')).toBe('audio');
    expect(sanitizeFileSegment('')).toBe('audio');
  });

  test('caps runaway titles', () => {
    expect(sanitizeFileSegment('x'.repeat(200)).length).toBe(80);
  });
});

describe('buildExportPlans', () => {
  test('follows reading order, not click order', () => {
    const plans = buildExportPlans(chapters, new Set(['c', 'a']));
    expect(plans.map((plan) => plan.key)).toEqual(['a', 'c']);
  });

  test('numbers files to the width of the selection', () => {
    const plans = buildExportPlans(chapters, new Set(['a', 'b', 'c']));
    expect(plans.map((plan) => plan.fileName)).toEqual([
      '1 - 第一章 科学的方法.mp3',
      '2 - 第二章 龙鳞.mp3',
      '3 - 第三章.mp3',
    ]);
  });

  test('pads the numbers once the selection reaches ten', () => {
    const many: DownloadChapter[] = Array.from({ length: 12 }, (_, i) => ({
      key: `k${i}`,
      label: `Chapter ${i + 1}`,
      depth: 0,
      startSection: i,
      endSection: i + 1,
    }));
    const plans = buildExportPlans(many, new Set(many.map((c) => c.key)));
    expect(plans[0]!.fileName).toBe('01 - Chapter 1.mp3');
    expect(plans[11]!.fileName).toBe('12 - Chapter 12.mp3');
  });

  test('ignores keys that no longer exist', () => {
    expect(buildExportPlans(chapters, new Set(['gone'])).length).toBe(0);
  });
});
