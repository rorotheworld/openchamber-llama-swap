import { expect, test } from 'bun:test';
import { applyInflightEvent, summarizeActivity, toInflightViews } from './derive';
import type { InflightRecord } from '../shared/snapshot';

test('summarizeActivity maps newest-first records, totals, sparkline and fallback', () => {
  const payload = { data: [
    { id: 2, timestamp: '2026-12-18T09:00:00Z', model: 'qwen3.5-4b', task: 'chat',
      req_path: '/v1/chat/completions', resp_status_code: 200, duration_ms: 2000,
      tokens: { input_tokens: 100, output_tokens: 20, cache_tokens: 5,
        prompt_per_second: 1000, tokens_per_second: 80 } },
    { id: 1, timestamp: '2026-12-18T08:59:00Z', model: 'qwen3.5-4b', task: 'chat',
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
  applyInflightEvent(map, { operation: 'snapshot', requests: [
    { id: '1', timestamp: '2026-12-18T09:00:00Z', model: 'a', req_path: '/v1/chat', method: 'POST', resp_bytes: 10 },
  ] }, Date.parse('2026-12-18T09:00:02Z'));
  expect([...map.keys()]).toEqual(['1']);
  applyInflightEvent(map, { operation: 'upsert', request: {
    id: '2', timestamp: '2026-12-18T09:00:01Z', model: 'b', req_path: '/v1/chat', method: 'POST', resp_bytes: 20,
  } }, Date.parse('2026-12-18T09:00:03Z'));
  expect(map.get('2')?.model).toBe('b');
  applyInflightEvent(map, { operation: 'remove', id: '1' }, Date.parse('2026-12-18T09:00:04Z'));
  expect([...map.keys()]).toEqual(['2']);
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
