import { expect, test } from 'bun:test';
import { formatBytes, formatBytesPair, formatDuration, formatModelCount, formatRate, formatRateParts, hardwareTileValues, serviceErrorCopy, sparklineGeometry, sparklinePoints, statusTone, weightsChipText } from './format';

test('formats bytes, durations and rates', () => {
  expect(formatBytes(null)).toBe('-');
  expect(formatBytes(512)).toBe('512 B');
  expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB');
  expect(formatDuration(2400)).toBe('2.4 s');
  expect(formatDuration(65_000)).toBe('1m 5s');
  expect(formatRate(93.26)).toBe('93.3 tok/s');
  expect(formatRate(null)).toBe('-');
});

test('sparkline maps values into a width by height box', () => {
  expect(sparklinePoints([], 100, 20)).toBe('');
  expect(sparklinePoints([0, 10], 100, 20)).toBe('0,20 100,0');
  expect(sparklinePoints([5, 5], 100, 20)).toBe('0,0 100,0');
  expect(sparklinePoints([0, 0], 100, 20)).toBe('0,20 100,20');
});

test('service error copy guides to the extension settings', () => {
  expect(serviceErrorCopy('NO_SERVICE')).toBe('Allow the local service in Settings -> Extensions.');
  expect(serviceErrorCopy('DISABLED')).toBe('Allow the local service in Settings -> Extensions.');
  expect(serviceErrorCopy('SOMETHING_ELSE')).toBe('Could not load monitoring data.');
  expect(serviceErrorCopy()).toBe('Could not load monitoring data.');
});

test('formats unknown model totals and GPU tiles with fan', () => {
  expect(formatModelCount({ loaded: 1, total: null })).toBe('Models 1/?');
  expect(formatModelCount({ loaded: 1, total: 7 })).toBe('Models 1/7');
  const tiles = hardwareTileValues({
    gpu: { name: 'Example GPU', utilPercent: 15, memUsedBytes: 5 * 1024 ** 3, memTotalBytes: 10 * 1024 ** 3, tempC: 45, fanPercent: 25 },
  });
  expect(tiles?.gpu).toBe('15.0%');
  expect(tiles?.fan).toBe('25%');
  expect(tiles?.temp).toBe('45 C');
  expect(tiles?.vram).toBe('5.0 / 10.0 GB');
  expect(tiles?.vramPercent).toBe(50);
  expect(hardwareTileValues(null)).toBeNull();
  expect(hardwareTileValues({ gpu: null })).toBeNull();
});

test('formats rate parts, compact byte pairs, status tones and chart geometry', () => {
  expect(formatRateParts(93.26)).toEqual({ value: '93.3', unit: 'tok/s' });
  expect(formatRateParts(null)).toEqual({ value: '-', unit: 'tok/s' });
  expect(formatBytesPair(5 * 1024 ** 3, 10 * 1024 ** 3)).toBe('5.0 / 10.0 GB');
  expect(formatBytesPair(512, 1024)).toBe('0.5 / 1.0 KB');
  expect(formatBytesPair(null, 1024)).toBe('-');
  expect(formatBytesPair(1, 0)).toBe('-');
  expect(statusTone(200)).toBe('ok');
  expect(statusTone(429)).toBe('warn');
  expect(statusTone(500)).toBe('error');
  expect(statusTone(0)).toBe('neutral');
  const geometry = sparklineGeometry([0, 10], 100, 20);
  expect(geometry.line).toBe('0,20 100,0');
  expect(geometry.end).toEqual({ x: 100, y: 0 });
  expect(geometry.area).toBe('M0,20 L0,20 L100,0 L100,20 Z');
  expect(sparklineGeometry([], 100, 20)).toEqual({ line: '', area: '', end: null });
  expect(sparklineGeometry([5], 100, 20).end).toEqual({ x: 50, y: 0 });
});

// weightsChipText labels the combined on-disk size of the loaded model weight files,
// or returns null when the size is unknown so the chip can hide.
test('weightsChipText formats the weights chip label or hides it', () => {
  expect(weightsChipText(634553856)).toBe('Weights 605.2 MB');
  expect(weightsChipText(null)).toBeNull();
});
