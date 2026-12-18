import { expect, test } from 'bun:test';
import { formatBytes, formatDuration, formatModelCount, formatRate, hardwareTileValues, serviceErrorCopy, sparklinePoints } from './format';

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
  expect(sparklinePoints([5, 5], 100, 20)).toBe('0,20 100,20');
});

test('service error copy guides to the extension settings', () => {
  expect(serviceErrorCopy('NO_SERVICE')).toBe('Allow the local service in Settings -> Extensions.');
  expect(serviceErrorCopy('DISABLED')).toBe('Allow the local service in Settings -> Extensions.');
  expect(serviceErrorCopy('SOMETHING_ELSE')).toBe('Could not load monitoring data.');
  expect(serviceErrorCopy()).toBe('Could not load monitoring data.');
});

test('formats unknown model totals and hardware tiles with fan', () => {
  expect(formatModelCount({ loaded: 1, total: null })).toBe('Models 1/?');
  expect(formatModelCount({ loaded: 1, total: 7 })).toBe('Models 1/7');
  const tiles = hardwareTileValues({
    gpu: { utilPercent: 15, memUsedBytes: 5 * 1024 ** 3, memTotalBytes: 10 * 1024 ** 3, tempC: 45, fanPercent: 25 },
    ramUsedBytes: 4 * 1024 ** 3, ramTotalBytes: 16 * 1024 ** 3, cpuAveragePercent: 30,
  });
  expect(tiles?.gpu).toBe('15.0%');
  expect(tiles?.fan).toBe('25%');
  expect(tiles?.temp).toBe('45 C');
  expect(tiles?.vram).toBe('5.0 GB / 10.0 GB');
  expect(tiles?.cpu).toBe('30.0%');
  expect(tiles?.ram).toBe('4.0 GB / 16.0 GB');
  expect(hardwareTileValues(null)).toBeNull();
  const noGpu = hardwareTileValues({ gpu: null, ramUsedBytes: null, ramTotalBytes: null, cpuAveragePercent: null });
  expect(noGpu?.fan).toBe('-');
  expect(noGpu?.gpu).toBe('-');
});
