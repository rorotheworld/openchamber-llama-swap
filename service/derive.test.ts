import { expect, test } from 'bun:test';
import { applyInflightEvent, combineMetrics, parseModelPaths, parseUpstreamMetrics, reducePerformance, summarizeActivity, toInflightViews } from './derive';
import type { InflightRecord } from '../shared/snapshot';

test('summarizeActivity maps newest-first records, totals, sparkline and fallback', () => {
  const payload = { data: [
    { id: 2, timestamp: '2026-12-18T09:00:00Z', model: 'test-model', task: 'chat',
      req_path: '/v1/chat/completions', resp_status_code: 200, duration_ms: 2000,
      tokens: { input_tokens: 100, output_tokens: 20, cache_tokens: 5,
        prompt_per_second: 1000, tokens_per_second: 80 } },
    { id: 1, timestamp: '2026-12-18T08:59:00Z', model: 'test-model', task: 'chat',
      req_path: '/v1/chat/completions', resp_status_code: 200, duration_ms: 1200,
      tokens: { input_tokens: 50, output_tokens: 10, cache_tokens: 0,
        prompt_per_second: 900, tokens_per_second: 50 } },
  ] };
  const s = summarizeActivity(payload);
  expect(s.recent.map((r) => r.id)).toEqual([2, 1]);
  expect(s.recent[0].decodeTps).toBe(80);
  expect(s.totals).toEqual({ input: 150, output: 30, cache: 5 });
  expect(s.sparkline).toEqual([50, 80]);
  expect(s.fallback).toEqual({ decodeTps: 80, promptTps: 1000 });
  expect(summarizeActivity(payload, 1).recent).toHaveLength(1);
  expect(summarizeActivity({}).recent).toEqual([]);
});

test('negative and missing token values become zero counts and null rates', () => {
  const s = summarizeActivity({ data: [{ id: 1, timestamp: 't', model: 'm', task: 'chat',
    req_path: '/x', resp_status_code: 500, duration_ms: 0,
    tokens: { input_tokens: -1, output_tokens: -1, cache_tokens: -1,
      prompt_per_second: -1, tokens_per_second: -1 } }] });
  expect(s.recent[0].inputTokens).toBe(0);
  expect(s.recent[0].decodeTps).toBeNull();
  expect(s.sparkline).toEqual([]);
});

test('applyInflightEvent handles snapshot, upsert and remove', () => {
  const map = new Map<string, InflightRecord>();
  const snapshot = { operation: 'snapshot', requests: [
    { id: '1', timestamp: '2026-12-18T09:00:00Z', model: 'a', req_path: '/v1/chat', method: 'POST', resp_bytes: 10 },
  ] };
  const upsert = { operation: 'upsert', request: {
    id: '2', timestamp: '2026-12-18T09:00:01Z', model: 'b', req_path: '/v1/chat', method: 'POST', resp_bytes: 20,
  } };
  const now = Date.parse('2026-12-18T09:00:04Z');
  expect(applyInflightEvent(map, snapshot, now)).toBe(true);
  expect([...map.keys()]).toEqual(['1']);
  expect(applyInflightEvent(map, snapshot, now)).toBe(false);
  expect(applyInflightEvent(map, upsert, now)).toBe(true);
  expect(map.get('2')?.model).toBe('b');
  expect(applyInflightEvent(map, upsert, now)).toBe(false);
  expect(applyInflightEvent(map, { operation: 'remove', id: 'missing' }, now)).toBe(false);
  expect(applyInflightEvent(map, { operation: 'remove', id: '1' }, now)).toBe(true);
  expect(applyInflightEvent(map, { operation: 'remove', id: '1' }, now)).toBe(false);
  expect(applyInflightEvent(map, { operation: 'unknown' }, now)).toBe(false);
  expect(applyInflightEvent(map, null, now)).toBe(false);
  expect([...map.keys()]).toEqual(['2']);
});

test('snapshot without requests clears inflight; non-array requests is ignored', () => {
  const map = new Map<string, InflightRecord>([
    ['keep', { id: 'keep', model: 'm', method: 'POST', path: '/x', startedAt: 1000, respBytes: 1 }],
  ]);
  const before = [...map.entries()];
  expect(applyInflightEvent(map, { operation: 'snapshot', requests: 'bad' }, 2000)).toBe(false);
  expect([...map.entries()]).toEqual(before);
  expect(applyInflightEvent(map, { operation: 'snapshot' }, 2000)).toBe(true);
  expect(map.size).toBe(0);
  expect(applyInflightEvent(map, { operation: 'snapshot' }, 3000)).toBe(false);
});

test('missing timestamps preserve existing startedAt for duplicate detection', () => {
  const map = new Map<string, InflightRecord>();
  const snapshot = { operation: 'snapshot', requests: [
    { id: '1', model: 'm', req_path: '/x', method: 'POST', resp_bytes: 1 },
  ] };
  const upsert = { operation: 'upsert', request: {
    id: '1', model: 'm', req_path: '/x', method: 'POST', resp_bytes: 2,
  } };
  expect(applyInflightEvent(map, snapshot, 1000)).toBe(true);
  expect(map.get('1')?.startedAt).toBe(1000);
  expect(applyInflightEvent(map, snapshot, 2000)).toBe(false);
  expect(map.get('1')?.startedAt).toBe(1000);
  expect(applyInflightEvent(map, upsert, 3000)).toBe(true);
  expect(map.get('1')?.respBytes).toBe(2);
  expect(map.get('1')?.startedAt).toBe(1000);
  expect(applyInflightEvent(map, upsert, 4000)).toBe(false);
  expect(map.get('1')?.startedAt).toBe(1000);
});

test('toInflightViews computes elapsed from timestamp and sorts by start time', () => {
  const map = new Map<string, InflightRecord>([
    ['b', { id: 'b', model: 'm', method: 'POST', path: '/b', startedAt: 2000, respBytes: 5 }],
    ['a', { id: 'a', model: 'm', method: 'POST', path: '/a', startedAt: 1000, respBytes: 1 }],
  ]);
  const view = toInflightViews(map, 3500);
  expect(view.map((v) => v.id)).toEqual(['a', 'b']);
  expect(view[0].elapsedMs).toBe(2500);
});

test('parseUpstreamMetrics reads llama-server gauges and ignores comments', () => {
  const text = [
    '# HELP llamacpp:predicted_tokens_seconds Average generation throughput',
    '# TYPE llamacpp:predicted_tokens_seconds gauge',
    'llamacpp:predicted_tokens_seconds 41.25',
    'llamacpp:prompt_tokens_seconds 812.5',
    'llamacpp:requests_processing 1',
    'llamacpp:requests_deferred 0',
    'llamacpp:tokens_predicted_total 999',
  ].join('\n');
  expect(parseUpstreamMetrics(text)).toEqual({
    decodeTps: 41.25, promptTps: 812.5, processing: 1, deferred: 0,
  });
  expect(parseUpstreamMetrics('<html>not metrics</html>')).toBeNull();
  expect(parseUpstreamMetrics('llamacpp:requests_processing 2')).toEqual({
    decodeTps: null, promptTps: null, processing: 2, deferred: null,
  });
  expect(parseUpstreamMetrics('llamacpp:predicted_tokens_seconds -5\nllamacpp:prompt_tokens_seconds 10')).toEqual({
    decodeTps: null, promptTps: 10, processing: null, deferred: null,
  });
});

test('combineMetrics sums co-resident models and ignores nulls', () => {
  const a = { decodeTps: 10, promptTps: 100, processing: 1, deferred: 0 };
  const b = { decodeTps: 20, promptTps: 200, processing: 2, deferred: 1 };
  expect(combineMetrics([a, b])).toEqual({ decodeTps: 30, promptTps: 300, processing: 3, deferred: 1 });
  expect(combineMetrics([null, null])).toBeNull();
  expect(combineMetrics([a, null])).toEqual(a);
});

test('reducePerformance takes latest series values and preserves waiting monitor names', () => {
  const payload = {
    waitingForModel: ['gpu-monitor', 'sys-monitor'],
    devices: [{ id: 'pci:0', kind: 'gpu', name: 'Example GPU' }],
    series: [
      { device: 'system', metric: 'mem.used', v: [1, 2048] },
      { device: 'system', metric: 'mem.total', v: [1, 4096] },
      { device: 'cpu:0', metric: 'cpu.util', v: [10, 20] },
      { device: 'cpu:1', metric: 'cpu.util', v: [10, 40] },
      { device: 'pci:0', metric: 'gpu.util', v: [5, 15] },
      { device: 'pci:0', metric: 'gpu.mem.used', v: [100, 200] },
      { device: 'pci:0', metric: 'gpu.mem.total', v: [500, 600] },
      { device: 'pci:0', metric: 'gpu.temp', v: [40, 45] },
      { device: 'pci:0', metric: 'gpu.fan', v: [20, 25] },
    ],
  };
  expect(reducePerformance(payload)).toEqual({
    waitingForModel: ['gpu-monitor', 'sys-monitor'],
    hardware: {
      gpu: {
        name: 'Example GPU',
        utilPercent: 15, memUsedBytes: 200, memTotalBytes: 600, tempC: 45, fanPercent: 25,
      },
    },
  });
  expect(reducePerformance({ series: [] })).toEqual({
    waitingForModel: [],
    hardware: { gpu: null },
  });
  expect(reducePerformance({})).toBeNull();
});

// parseModelPaths pulls the --model file path out of a /running cmd string,
// whether the path is double-quoted or a bare token, anywhere in the command.
test('parseModelPaths extracts quoted, bare and missing --model paths', () => {
  const multiLine = [
    'llama-server --jinja',
    '  --model "C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf"',
    '  --port 8080',
  ].join('\n');
  expect(parseModelPaths(multiLine)).toEqual(['C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf']);
  expect(parseModelPaths('--model C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf --port 8080')).toEqual([
    'C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf',
  ]);
  expect(parseModelPaths('--port 8080')).toEqual([]);
});
