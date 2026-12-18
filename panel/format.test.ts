import { expect, test } from 'bun:test';
import { formatBytes, formatDuration, formatRate, serviceErrorCopy, sparklinePoints } from './format';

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
