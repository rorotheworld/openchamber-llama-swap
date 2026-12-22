import { expect, test } from 'bun:test';
import { guestStatusViewSchema } from '@openchamber/sdk/schemas';
import { buildStatusView } from './status';
import type { Snapshot } from '../shared/snapshot';

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    ok: true,
    error: null,
    polledAt: 1,
    version: 'v284',
    running: [],
    models: { loaded: 0, total: 7 },
    waitingForModel: [],
    inflight: [],
    throughput: { source: 'none', decodeTps: null, promptTps: null, processing: null, deferred: null },
    totals: { input: 0, output: 0, cache: 0 },
    sparkline: [],
    hardware: null,
    recent: [],
    weightsBytes: null,
    ...overrides,
  };
}

const gpu = {
  name: 'Example GPU',
  utilPercent: 5.8,
  memUsedBytes: 6.8 * 1024 ** 3,
  memTotalBytes: 12 * 1024 ** 3,
  tempC: 38,
  fanPercent: 23,
};

test('builds schema-valid rows for a loaded model with live throughput and GPU data', () => {
  const view = buildStatusView(snapshot({
    running: [{ model: 'test-model', state: 'ready', proxy: 'http://model-a.test:9001', ttl: 600 }],
    models: { loaded: 1, total: 7 },
    throughput: { source: 'metrics', decodeTps: 42, promptTps: 12, processing: 0, deferred: 0 },
    sparkline: [0, 20, 42],
    hardware: { gpu },
  }));

  expect(() => guestStatusViewSchema.parse(view)).not.toThrow();
  expect(view.rows).toEqual([
    {
      kind: 'line',
      id: 'model',
      label: 'Model',
      dot: 'success',
      content: { kind: 'text', text: 'Ready · 1/7' },
      value: 'test-model',
    },
    {
      kind: 'line',
      id: 'throughput',
      label: 'Throughput',
      content: { kind: 'chart', values: [0, 20, 42], max: 42, step: 2, tone: 'accent' },
      value: '42.0 tok/s',
    },
    {
      kind: 'line',
      id: 'gpu',
      label: 'GPU',
      content: { kind: 'bar', value: 57, tone: 'accent' },
      value: '5.8% · 6.8 / 12.0 GB',
    },
  ]);
});

test('adds a Requests row with only non-zero chips', () => {
  const view = buildStatusView(snapshot({
    running: [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }],
    models: { loaded: 1, total: 7 },
    inflight: [{ id: 'req-1', model: 'test-model', method: 'POST', path: '/v1/chat', elapsedMs: 100, respBytes: 5 }],
    throughput: { source: 'metrics', decodeTps: 42, promptTps: 12, processing: 1, deferred: 2 },
    hardware: { gpu },
  }));

  expect(() => guestStatusViewSchema.parse(view)).not.toThrow();
  expect(view.rows.at(-1)).toEqual({
    kind: 'line',
    id: 'requests',
    label: 'Requests',
    content: {
      kind: 'chips',
      chips: [
        { id: 'inflight', label: '1 in flight', tone: 'info' },
        { id: 'processing', label: '1 processing', tone: 'accent' },
        { id: 'deferred', label: '2 deferred', tone: 'warning' },
      ],
    },
  });
});

test('shows idle and paused states when no model is loaded', () => {
  const view = buildStatusView(snapshot({
    waitingForModel: ['gpu-monitor'],
    throughput: { source: 'activity', decodeTps: 3.7, promptTps: 20, processing: null, deferred: null },
    hardware: { gpu },
  }));

  expect(() => guestStatusViewSchema.parse(view)).not.toThrow();
  expect(view.rows).toEqual([
    {
      kind: 'line',
      id: 'model',
      label: 'Model',
      dot: 'muted',
      content: { kind: 'text', text: 'Idle · 0/7' },
      value: 'No model loaded',
      valueTone: 'muted',
    },
    { kind: 'line', id: 'throughput', label: 'Throughput', value: '-', valueTone: 'muted' },
    {
      kind: 'line',
      id: 'gpu',
      label: 'GPU',
      dot: 'warning',
      content: { kind: 'text', text: 'Paused until loaded', tone: 'warning' },
      tooltip: 'GPU monitor paused until a model loads',
      value: '-',
      valueTone: 'muted',
    },
  ]);
});

test('shows an unreachable model row and unavailable GPU while llama-swap is down', () => {
  const view = buildStatusView(snapshot({
    ok: false,
    error: 'llama-swap is not reachable',
    hardware: { gpu },
  }));

  expect(() => guestStatusViewSchema.parse(view)).not.toThrow();
  expect(view.rows[0]).toEqual({
    kind: 'line',
    id: 'model',
    label: 'Model',
    dot: 'error',
    value: 'Unreachable',
    valueTone: 'error',
  });
  expect(view.rows[2]).toEqual({
    kind: 'line',
    id: 'gpu',
    label: 'GPU',
    dot: 'muted',
    value: 'Unavailable',
    valueTone: 'muted',
  });
});

test('truncates long or multi-model names to schema limits', () => {
  const longModels = snapshot({
    running: [
      { model: 'long-model-alpha-1', state: 'ready', proxy: '', ttl: null },
      { model: 'long-model-beta-2', state: 'ready', proxy: '', ttl: null },
      { model: 'test-model', state: 'ready', proxy: '', ttl: null },
      { model: 'test-model-2', state: 'ready', proxy: '', ttl: null },
    ],
    models: { loaded: 4, total: 7 },
    hardware: { gpu },
  });
  const multi = buildStatusView(longModels);
  expect(() => guestStatusViewSchema.parse(multi)).not.toThrow();
  const multiValue = (multi.rows[0] as { value?: string }).value ?? '';
  expect(multiValue.length).toBeLessThanOrEqual(80);
  expect(multiValue).toContain('+3 more');

  const singleLong = buildStatusView(snapshot({
    running: [{ model: 'm'.repeat(120), state: 'ready', proxy: '', ttl: null }],
    models: { loaded: 1, total: 7 },
    hardware: { gpu },
  }));
  expect(() => guestStatusViewSchema.parse(singleLong)).not.toThrow();
  expect(((singleLong.rows[0] as { value?: string }).value ?? '').length).toBeLessThanOrEqual(80);
});

test('omits chart step for activity fallback samples', () => {
  const view = buildStatusView(snapshot({
    running: [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }],
    models: { loaded: 1, total: 7 },
    throughput: { source: 'activity', decodeTps: 42, promptTps: 12, processing: null, deferred: null },
    sparkline: [10, 42],
    hardware: { gpu },
  }));
  expect(() => guestStatusViewSchema.parse(view)).not.toThrow();
  expect((view.rows[1] as { content?: unknown }).content).toEqual({
    kind: 'chart',
    values: [10, 42],
    max: 42,
    tone: 'accent',
  });
});

// The GPU row appends the combined weight file size when known, within the 32 character row budget.
test('GPU row includes weights text within the width budget', () => {
  const running = [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }];
  const withWeights = buildStatusView(snapshot({ running, weightsBytes: 634553856, hardware: { gpu } }));
  const gpuRow = withWeights.rows[2] as { value?: string };
  expect(gpuRow.value).toBe('5.8% · 6.8 / 12.0 GB · 605.2 MB');
  expect((gpuRow.value ?? '').length).toBeLessThanOrEqual(32);

  const withoutWeights = buildStatusView(snapshot({ running, hardware: { gpu } }));
  const plainRow = withoutWeights.rows[2] as { value?: string };
  expect(plainRow.value).toBe('5.8% · 6.8 / 12.0 GB');
});
