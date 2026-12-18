import { expect, test } from 'bun:test';
import { createMonitor } from './monitor';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const text = (value: string, status = 200) => new Response(value, { status });

const activity = { data: [
  { id: 9, timestamp: '2026-12-18T09:00:00Z', model: 'qwen3.5-4b', task: 'chat',
    req_path: '/v1/chat/completions', resp_status_code: 200, duration_ms: 1000,
    tokens: { input_tokens: 10, output_tokens: 5, cache_tokens: 0,
      prompt_per_second: 500, tokens_per_second: 80 } },
] };
const metricsText = [
  'llamacpp:predicted_tokens_seconds 42',
  'llamacpp:prompt_tokens_seconds 800',
  'llamacpp:requests_processing 1',
  'llamacpp:requests_deferred 0',
].join('\n');

function fakeFetch(routes: Record<string, () => Response>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;
}

test('refresh builds a metrics-backed snapshot', async () => {
  const base = 'http://swap.test';
  const fetchImpl = fakeFetch({
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [
      { model: 'qwen3.5-4b', state: 'ready', proxy: 'http://localhost:5805', ttl: 600 },
      { model: 'bge-m3', state: 'ready', proxy: 'http://localhost:5806', ttl: 600 },
    ] }),
    [`${base}/v1/models`]: () => json({ data: [
      { status: { value: 'loaded' } }, { status: { value: 'loaded' } }, { status: { value: 'unloaded' } },
    ] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json(activity),
    [`${base}/api/performance`]: () => json({ series: [
      { device: 'pci:0', metric: 'gpu.util', v: [10, 20] },
    ], waitingForModel: [] }),
    'http://localhost:5805/metrics': () => text(metricsText),
    'http://localhost:5806/metrics': () => text('llamacpp:predicted_tokens_seconds 0\nllamacpp:prompt_tokens_seconds 0\nllamacpp:requests_processing 0\nllamacpp:requests_deferred 0\n'),
  });
  const monitor = createMonitor({ baseUrl: base, fetchImpl });
  const s = await monitor.refresh(10_000);
  expect(s.ok).toBe(true);
  expect(s.version).toBe('v284');
  expect(s.running.map((r) => r.model)).toEqual(['qwen3.5-4b', 'bge-m3']);
  expect(s.models).toEqual({ loaded: 2, total: 3 });
  expect(s.throughput).toEqual({ source: 'metrics', decodeTps: 42, promptTps: 800, processing: 1, deferred: 0 });
  expect(s.totals).toEqual({ input: 10, output: 5, cache: 0 });
  expect(s.recent).toHaveLength(1);
  expect(s.hardware?.gpu?.utilPercent).toBe(20);
});

test('refresh falls back to activity when upstream metrics are disabled', async () => {
  const base = 'http://swap.test';
  const fetchImpl = fakeFetch({
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [
      { model: 'qwen3.5-4b', state: 'ready', proxy: 'http://localhost:5805', ttl: 600 },
    ] }),
    [`${base}/v1/models`]: () => json({ data: [{ status: { value: 'loaded' } }] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json(activity),
    [`${base}/api/performance`]: () => json({ series: [], waitingForModel: [] }),
    'http://localhost:5805/metrics': () => text('not enabled', 501),
  });
  const s = await createMonitor({ baseUrl: base, fetchImpl }).refresh(10_000);
  expect(s.throughput).toEqual({ source: 'activity', decodeTps: 80, promptTps: 500, processing: null, deferred: null });
});

test('refresh with no running models returns hardware and does not call upstream metrics', async () => {
  const base = 'http://swap.test';
  const requested: string[] = [];
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [] }),
    [`${base}/v1/models`]: () => json({ data: [{ status: { value: 'unloaded' } }] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [
      { device: 'system', metric: 'mem.used', v: [512] },
      { device: 'system', metric: 'mem.total', v: [1024] },
    ], waitingForModel: [] }),
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    requested.push(url);
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;
  const s = await createMonitor({ baseUrl: base, fetchImpl }).refresh(10_000);
  expect(s.ok).toBe(true);
  expect(s.running).toEqual([]);
  expect(s.models).toEqual({ loaded: 0, total: 1 });
  expect(s.throughput).toEqual({ source: 'none', decodeTps: null, promptTps: null, processing: null, deferred: null });
  expect(s.hardware?.ramUsedBytes).toBe(512);
  expect(requested.some((url) => url.endsWith('/metrics'))).toBe(false);
});

test('refresh reports llama-swap unreachable without throwing', async () => {
  const fetchImpl = (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch;
  const s = await createMonitor({ baseUrl: 'http://swap.test', fetchImpl }).refresh(10_000);
  expect(s.ok).toBe(false);
  expect(s.error).toContain('not reachable');
  expect(s.running).toEqual([]);
  expect(s.throughput.source).toBe('none');
});
