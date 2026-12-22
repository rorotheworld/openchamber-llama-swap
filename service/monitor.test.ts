import { expect, test } from 'bun:test';
import { createMonitor, handleSseFrame, sseFrameWakesMonitor } from './monitor';
import type { InflightRecord, Snapshot } from '../shared/snapshot';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const text = (value: string, status = 200) => new Response(value, { status });

const activity = { data: [
  { id: 9, timestamp: '2026-12-18T09:00:00Z', model: 'test-model', task: 'chat',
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

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function inflightFrame(id: string): string {
  return `data:${JSON.stringify({
    type: 'inflight',
    data: JSON.stringify({
      operation: 'snapshot',
      requests: [{
        id,
        timestamp: '2026-12-18T09:00:00Z',
        model: 'test-model',
        req_path: '/v1/chat/completions',
        method: 'POST',
        resp_bytes: 12,
      }],
    }),
  })}\n\n`;
}

function modelStatusFrame(id = 'test-model', state = 'ready'): string {
  return `data:${JSON.stringify({
    type: 'modelStatus',
    data: JSON.stringify([{ id, state }]),
  })}\n\n`;
}

// SSE stream whose send() resolves only after the monitor has processed that chunk.
function controlledSse() {
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let waiter: (() => void) | null = null;
  let sent = 0;
  let delivered = 0;
  let processedCount = 0;
  const waiters: Array<{ target: number; resolve: () => void }> = [];
  const settle = () => {
    while (waiters.length > 0 && waiters[0].target <= processedCount) {
      waiters.shift()!.resolve();
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start() {},
    pull(controller) {
      if (delivered > processedCount) {
        processedCount = delivered;
        settle();
      }
      if (chunks.length > 0) {
        controller.enqueue(encoder.encode(chunks.shift()!));
        delivered += 1;
        return;
      }
      return new Promise<void>((resolve) => {
        waiter = () => {
          waiter = null;
          const next = chunks.shift();
          if (next === undefined) {
            resolve();
            return;
          }
          controller.enqueue(encoder.encode(next));
          delivered += 1;
          resolve();
        };
      });
    },
  });

  function send(text: string): Promise<void> {
    sent += 1;
    const processed = new Promise<void>((resolve) => {
      waiters.push({ target: sent, resolve });
    });
    chunks.push(text);
    waiter?.();
    return processed;
  }

  return { stream, send };
}

test('refresh builds a metrics-backed snapshot', async () => {
  const base = 'http://swap.test';
  const fetchImpl = fakeFetch({
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [
      { model: 'test-model', state: 'ready', proxy: 'http://model-a.test:9001', ttl: 600 },
      { model: 'embed-model', state: 'ready', proxy: 'http://model-b.test:9002', ttl: 600 },
    ] }),
    [`${base}/v1/models`]: () => json({ data: [
      { status: { value: 'loaded' } }, { status: { value: 'loaded' } }, { status: { value: 'unloaded' } },
    ] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json(activity),
    [`${base}/api/performance`]: () => json({ series: [
      { device: 'pci:0', metric: 'gpu.util', v: [10, 20] },
    ], waitingForModel: [] }),
    'http://model-a.test:9001/metrics': () => text(metricsText),
    'http://model-b.test:9002/metrics': () => text('llamacpp:predicted_tokens_seconds 0\nllamacpp:prompt_tokens_seconds 0\nllamacpp:requests_processing 0\nllamacpp:requests_deferred 0\n'),
  });
  const monitor = createMonitor({ baseUrl: base, fetchImpl });
  const s = await monitor.refresh(10_000);
  expect(s.ok).toBe(true);
  expect(s.version).toBe('v284');
  expect(s.running.map((r) => r.model)).toEqual(['test-model', 'embed-model']);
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
      { model: 'test-model', state: 'ready', proxy: 'http://model-a.test:9001', ttl: 600 },
    ] }),
    [`${base}/v1/models`]: () => json({ data: [{ status: { value: 'loaded' } }] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json(activity),
    [`${base}/api/performance`]: () => json({ series: [], waitingForModel: [] }),
    'http://model-a.test:9001/metrics': () => text('not enabled', 501),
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
      { device: 'pci:0', metric: 'gpu.util', v: [10, 20] },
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
  expect(s.hardware?.gpu?.utilPercent).toBe(20);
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

test('concurrent refresh calls share one in-flight refresh', async () => {
  const base = 'http://swap.test';
  let runningCalls = 0;
  let releaseRunning!: () => void;
  const gate = new Promise<void>((resolve) => { releaseRunning = resolve; });
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/v1/models`]: () => json({ data: [] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/running`) {
      runningCalls += 1;
      await gate;
      return json({ running: [] });
    }
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl });
  const first = monitor.refresh(1000);
  const second = monitor.refresh(2000);
  expect(runningCalls).toBe(1);
  releaseRunning();
  const [one, two] = await Promise.all([first, second]);
  expect(one).toBe(two);
  expect(one.ok).toBe(true);
  expect(runningCalls).toBe(1);
});

test('stop aborts the in-flight refresh and suppresses updates', async () => {
  const base = 'http://swap.test';
  let releaseRunning!: () => void;
  const gate = new Promise<void>((resolve) => { releaseRunning = resolve; });
  const signals: Array<AbortSignal | undefined> = [];
  const updates: Snapshot[] = [];
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/v1/models`]: () => json({ data: [] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    signals.push(init?.signal ?? undefined);
    if (url === `${base}/running`) {
      await gate;
      return json({ running: [] });
    }
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, onUpdate: (s) => updates.push(s) });
  const pending = monitor.refresh(1000);
  await Promise.resolve();
  monitor.stop();
  expect(signals.some((signal) => signal?.aborted === true)).toBe(true);
  releaseRunning();
  await pending;
  expect(updates).toHaveLength(0);
});

test('SSE frame parsing applies inflight events and ignores other events', () => {
  const map = new Map<string, InflightRecord>();
  const frame = [
    'event:message',
    `data:${JSON.stringify({
      type: 'inflight',
      data: JSON.stringify({
        operation: 'snapshot',
        requests: [{
          id: 'req-1',
          timestamp: '2026-12-18T09:00:00Z',
          model: 'test-model',
          req_path: '/v1/chat/completions',
          method: 'POST',
          resp_bytes: 12,
        }],
      }),
    })}`,
  ].join('\n');
  expect(handleSseFrame(frame, map)).toBe(true);
  expect([...map.keys()]).toEqual(['req-1']);
  expect(map.get('req-1')?.model).toBe('test-model');
  expect(handleSseFrame(frame, map)).toBe(false);
  expect(handleSseFrame('data:{"type":"modelStatus","data":"[]"}', map)).toBe(false);
  expect(handleSseFrame('data:{"type":"inflight","data":"{}"}', map)).toBe(false);
  expect(handleSseFrame('data:not-json', map)).toBe(false);
  expect([...map.keys()]).toEqual(['req-1']);
});

test('start opens the event stream and stop aborts it', async () => {
  const base = 'http://swap.test';
  let sseSignal: AbortSignal | undefined;
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [] }),
    [`${base}/v1/models`]: () => json({ data: [] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      sseSignal = init?.signal ?? undefined;
      return new Response(new ReadableStream({ start() {} }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, pollMs: 1000 });
  monitor.start();
  await waitFor(() => sseSignal !== undefined);
  expect(sseSignal).toBeDefined();
  monitor.stop();
  expect(sseSignal?.aborted).toBe(true);
});

test('monitor recovers after llama-swap goes down', async () => {
  const base = 'http://swap.test';
  let failing = false;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    if (failing) throw new Error('down');
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) return json({ running: [] });
    if (url === `${base}/v1/models`) return json({ data: [] });
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) return json({ series: [] });
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl });
  expect((await monitor.refresh(1000)).ok).toBe(true);
  failing = true;
  const down = await monitor.refresh(2000);
  expect(down.ok).toBe(false);
  expect(down.error).toContain('not reachable');
  failing = false;
  const up = await monitor.refresh(3000);
  expect(up.ok).toBe(true);
  expect(up.hardware).not.toBeNull();
});

test('metrics 501 with empty activity reports no live throughput', async () => {
  const base = 'http://swap.test';
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [
      { model: 'test-model', state: 'ready', proxy: 'http://model-a.test:9001', ttl: 600 },
    ] }),
    [`${base}/v1/models`]: () => json({ data: [{ status: { value: 'loaded' } }] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
    'http://model-a.test:9001/metrics': () => text('not enabled', 501),
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;

  const s = await createMonitor({ baseUrl: base, fetchImpl }).refresh(10_000);
  expect(s.throughput).toEqual({ source: 'none', decodeTps: null, promptTps: null, processing: null, deferred: null });
});

test('counters-only metrics fall back to activity or none', async () => {
  const base = 'http://swap.test';
  let activityPayload: unknown = activity;
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [
      { model: 'test-model', state: 'ready', proxy: 'http://model-a.test:9001', ttl: 600 },
    ] }),
    [`${base}/v1/models`]: () => json({ data: [{ status: { value: 'loaded' } }] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json(activityPayload),
    [`${base}/api/performance`]: () => json({ series: [] }),
    'http://model-a.test:9001/metrics': () => text('llamacpp:requests_processing 1\n'),
  };
  const fetchImpl = fakeFetch(routes);

  const fromActivity = await createMonitor({ baseUrl: base, fetchImpl }).refresh(10_000);
  expect(fromActivity.throughput).toEqual({
    source: 'activity',
    decodeTps: 80,
    promptTps: 500,
    processing: null,
    deferred: null,
  });

  activityPayload = { data: [] };
  const none = await createMonitor({ baseUrl: base, fetchImpl }).refresh(10_000);
  expect(none.throughput).toEqual({
    source: 'none',
    decodeTps: null,
    promptTps: null,
    processing: null,
    deferred: null,
  });
});

test('models total is null when /v1/models fails but /running works', async () => {
  const base = 'http://swap.test';
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [
      { model: 'test-model', state: 'ready', proxy: 'http://model-a.test:9001', ttl: 600 },
    ] }),
    [`${base}/v1/models`]: () => text('fail', 500),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
    'http://model-a.test:9001/metrics': () => text('not enabled', 501),
  };
  const s = await createMonitor({ baseUrl: base, fetchImpl: fakeFetch(routes) }).refresh(10_000);
  expect(s.ok).toBe(true);
  expect(s.models).toEqual({ loaded: 1, total: null });
});

test('unreachable refresh clears stale inflight rows', async () => {
  const base = 'http://swap.test';
  const encoder = new TextEncoder();
  let sseController!: ReadableStreamDefaultController<Uint8Array>;
  let runningFails = false;
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/v1/models`]: () => json({ data: [] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      return new Response(new ReadableStream({
        start(controller) { sseController = controller; },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === `${base}/running`) {
      if (runningFails) throw new Error('down');
      return json({ running: [] });
    }
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, pollMs: 60_000 });
  try {
    monitor.start();
    await waitFor(() => monitor.getSnapshot().ok && sseController !== undefined);
    sseController.enqueue(encoder.encode(inflightFrame('req-1')));
    await waitFor(() => monitor.getSnapshot().inflight.some((item) => item.id === 'req-1'));
    const healthy = await monitor.refresh(2000);
    expect(healthy.inflight.map((item) => item.id)).toEqual(['req-1']);
    runningFails = true;
    const down = await monitor.refresh(3000);
    expect(down.ok).toBe(false);
    expect(down.inflight).toEqual([]);
  } finally {
    monitor.stop();
  }
});

test('failed performance fetch retries on the next refresh', async () => {
  const base = 'http://swap.test';
  let performanceCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) return json({ running: [] });
    if (url === `${base}/v1/models`) return json({ data: [] });
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) {
      performanceCalls += 1;
      if (performanceCalls === 1) return text('fail', 500);
      return json({ series: [{ device: 'pci:0', metric: 'gpu.util', v: [5, 25] }] });
    }
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl });
  const first = await monitor.refresh(1000);
  expect(first.hardware).toBeNull();
  expect(performanceCalls).toBe(1);
  const second = await monitor.refresh(3000);
  expect(performanceCalls).toBe(2);
  expect(second.hardware?.gpu?.utilPercent).toBe(25);
});

test('applying an SSE inflight event publishes without waiting for a poll tick', async () => {
  const base = 'http://swap.test';
  const sse = controlledSse();
  const updates: Snapshot[] = [];
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/running`]: () => json({ running: [] }),
    [`${base}/v1/models`]: () => json({ data: [] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      return new Response(sse.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;

  const monitor = createMonitor({
    baseUrl: base,
    fetchImpl,
    pollMs: 60_000,
    onUpdate: (snapshot) => updates.push(snapshot),
  });
  try {
    monitor.start();
    await waitFor(() => updates.length === 1 && updates[0].ok);
    await sse.send('data:{"type":"modelStatus","data":"[]"}\n\n');
    expect(updates).toHaveLength(1);
    await sse.send(inflightFrame('req-1'));
    expect(updates).toHaveLength(2);
    expect(updates[1].inflight[0]?.id).toBe('req-1');
    await sse.send(inflightFrame('req-1'));
    expect(updates).toHaveLength(2);
  } finally {
    monitor.stop();
  }
});

test('SSE inflight during in-flight poll keeps published polledAt monotonic', async () => {
  const base = 'http://swap.test';
  const encoder = new TextEncoder();
  let sseController!: ReadableStreamDefaultController<Uint8Array>;
  let runningCalls = 0;
  let releasePoll!: () => void;
  let notifyPollStarted!: () => void;
  const pollGate = new Promise<void>((resolve) => { releasePoll = resolve; });
  const pollStarted = new Promise<void>((resolve) => { notifyPollStarted = resolve; });
  const updates: Snapshot[] = [];
  const routes: Record<string, () => Response> = {
    [`${base}/api/version`]: () => json({ version: 'v284' }),
    [`${base}/v1/models`]: () => json({ data: [] }),
    [`${base}/api/metrics/activity?limit=25`]: () => json({ data: [] }),
    [`${base}/api/performance`]: () => json({ series: [] }),
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      return new Response(new ReadableStream({
        start(controller) { sseController = controller; },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === `${base}/running`) {
      runningCalls += 1;
      if (runningCalls === 1) return json({ running: [] });
      notifyPollStarted();
      await pollGate;
      return json({ running: [{ model: 'poll-model', state: 'ready', proxy: '', ttl: null }] });
    }
    const make = routes[url];
    if (!make) throw new Error(`unexpected url ${url}`);
    return make();
  }) as typeof fetch;

  const monitor = createMonitor({
    baseUrl: base,
    fetchImpl,
    pollMs: 60_000,
    onUpdate: (snapshot) => updates.push(snapshot),
  });
  try {
    monitor.start();
    await waitFor(() => updates.length > 0 && updates[0].ok && sseController !== undefined);
    const slowPoll = monitor.refresh(5000);
    await pollStarted;
    sseController.enqueue(encoder.encode(inflightFrame('req-2')));
    await waitFor(() => updates.some((snapshot) => snapshot.inflight[0]?.id === 'req-2'));
    const sseUpdate = updates.find((snapshot) => snapshot.inflight[0]?.id === 'req-2');
    expect(sseUpdate).toBeDefined();
    const updatesBeforePoll = updates.length;
    releasePoll();
    const pollResult = await slowPoll;
    expect(updates.length).toBe(updatesBeforePoll + 1);
    const last = updates.at(-1);
    expect(last?.running[0]?.model).toBe('poll-model');
    expect(last?.polledAt).toBeGreaterThanOrEqual(sseUpdate?.polledAt ?? 0);
    expect(pollResult.polledAt).toBeGreaterThanOrEqual(sseUpdate?.polledAt ?? 0);
    expect(monitor.getSnapshot().polledAt).toBeGreaterThanOrEqual(sseUpdate?.polledAt ?? 0);
  } finally {
    monitor.stop();
  }
});

test('sparkline uses live metric samples and clears when no model is loaded', async () => {
  const base = 'http://swap.test';
  let running = true;
  let metricValue = 10;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) {
      return json({
        running: running
          ? [{ model: 'test-model', state: 'ready', proxy: 'http://model-a.test:9001', ttl: null }]
          : [],
      });
    }
    if (url === `${base}/v1/models`) {
      return json({ data: [{ status: { value: running ? 'loaded' : 'unloaded' } }] });
    }
    if (url === `${base}/api/metrics/activity?limit=25`) return json(activity);
    if (url === `${base}/api/performance`) return json({ series: [], waitingForModel: [] });
    if (url === 'http://model-a.test:9001/metrics') {
      return text(`llamacpp:predicted_tokens_seconds ${metricValue}\nllamacpp:prompt_tokens_seconds 500\n`);
    }
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl });
  const first = await monitor.refresh(1000);
  expect(first.throughput.source).toBe('metrics');
  expect(first.sparkline).toEqual([10]);

  metricValue = 20;
  const second = await monitor.refresh(3000);
  expect(second.sparkline).toEqual([10, 20]);

  for (let index = 0; index < 35; index += 1) {
    metricValue = 30 + index;
    await monitor.refresh(5000 + index * 2000);
  }
  expect(monitor.getSnapshot().sparkline).toHaveLength(30);
  expect(monitor.getSnapshot().sparkline.at(-1)).toBe(64);

  running = false;
  const idle = await monitor.refresh(200_000);
  expect(idle.sparkline).toEqual([]);
});

test('polling stops while no model is loaded and resumes from modelStatus SSE', async () => {
  const base = 'http://swap.test';
  const sse = controlledSse();
  let loaded = false;
  let runningCalls = 0;
  let activityCalls = 0;
  let performanceCalls = 0;
  let versionCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      return new Response(sse.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === `${base}/api/version`) {
      versionCalls += 1;
      return json({ version: 'v284' });
    }
    if (url === `${base}/running`) {
      runningCalls += 1;
      return json({
        running: loaded
          ? [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }]
          : [],
      });
    }
    if (url === `${base}/v1/models`) {
      return json({ data: [{ status: { value: loaded ? 'loaded' : 'unloaded' } }] });
    }
    if (url === `${base}/api/metrics/activity?limit=25`) {
      activityCalls += 1;
      return json({ data: [] });
    }
    if (url === `${base}/api/performance`) {
      performanceCalls += 1;
      return json({ series: [], waitingForModel: [] });
    }
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, pollMs: 15 });
  try {
    monitor.start();
    await waitFor(() => runningCalls === 1 && monitor.getSnapshot().ok);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect({ versionCalls, runningCalls, activityCalls, performanceCalls }).toEqual({
      versionCalls: 1,
      runningCalls: 1,
      activityCalls: 1,
      performanceCalls: 1,
    });

    loaded = true;
    await sse.send(modelStatusFrame('test-model', 'ready'));
    await waitFor(() => monitor.getSnapshot().running.length === 1);
    await waitFor(() => runningCalls >= 3 && activityCalls >= 3);

    loaded = false;
    await sse.send(modelStatusFrame('test-model', 'stopped'));
    await waitFor(() => monitor.getSnapshot().running.length === 0);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const stoppedCounts = { versionCalls, runningCalls, activityCalls, performanceCalls };
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect({ versionCalls, runningCalls, activityCalls, performanceCalls }).toEqual(stoppedCounts);
  } finally {
    monitor.stop();
  }
});

test('modelStatus and activity SSE frames wake the monitor; inflight and malformed do not', () => {
  expect(sseFrameWakesMonitor(modelStatusFrame())).toBe(true);
  expect(sseFrameWakesMonitor(`data:${JSON.stringify({ type: 'activity', data: '{}' })}\n\n`)).toBe(true);
  expect(sseFrameWakesMonitor(inflightFrame('req-1'))).toBe(false);
  expect(sseFrameWakesMonitor('data:not-json')).toBe(false);
});

test('model unload refreshes performance within the hardware interval', async () => {
  const base = 'http://swap.test';
  let loaded = true;
  let performanceCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) {
      return json({
        running: loaded
          ? [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }]
          : [],
      });
    }
    if (url === `${base}/v1/models`) {
      return json({ data: [{ status: { value: loaded ? 'loaded' : 'unloaded' } }] });
    }
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) {
      performanceCalls += 1;
      return json({
        series: [{ device: 'pci:0', metric: 'gpu.util', v: [10, 20] }],
        waitingForModel: loaded ? [] : ['gpu-monitor'],
      });
    }
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl });
  const first = await monitor.refresh(1000);
  expect(first.waitingForModel).toEqual([]);
  expect(performanceCalls).toBe(1);

  loaded = false;
  const second = await monitor.refresh(3000);
  expect(performanceCalls).toBe(2);
  expect(second.waitingForModel).toEqual(['gpu-monitor']);
  expect(second.sparkline).toEqual([]);
});

test('a transient refresh failure keeps polling while a model is running', async () => {
  const base = 'http://swap.test';
  const sse = controlledSse();
  let runningCalls = 0;
  let failOnCall = 2;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      return new Response(sse.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) {
      runningCalls += 1;
      if (runningCalls === failOnCall) {
        failOnCall = -1;
        throw new Error('timeout');
      }
      return json({
        running: [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }],
      });
    }
    if (url === `${base}/v1/models`) {
      return json({ data: [{ status: { value: 'loaded' } }] });
    }
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) return json({ series: [], waitingForModel: [] });
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, pollMs: 15 });
  try {
    monitor.start();
    await waitFor(() => runningCalls >= 2);
    await waitFor(() => monitor.getSnapshot().ok && runningCalls >= 3, 1500);
    expect(monitor.getSnapshot().running[0]?.model).toBe('test-model');
  } finally {
    monitor.stop();
  }
});

test('a failed performance refresh on unload retries until the paused state is known', async () => {
  const base = 'http://swap.test';
  const sse = controlledSse();
  let loaded = true;
  let performanceCalls = 0;
  let failNextIdlePerformance = true;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      return new Response(sse.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) {
      return json({
        running: loaded
          ? [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }]
          : [],
      });
    }
    if (url === `${base}/v1/models`) {
      return json({ data: [{ status: { value: loaded ? 'loaded' : 'unloaded' } }] });
    }
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) {
      performanceCalls += 1;
      if (!loaded && failNextIdlePerformance) {
        failNextIdlePerformance = false;
        return text('fail', 500);
      }
      return json({
        series: [{ device: 'pci:0', metric: 'gpu.util', v: [10, 20] }],
        waitingForModel: loaded ? [] : ['gpu-monitor'],
      });
    }
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, pollMs: 15 });
  try {
    monitor.start();
    await waitFor(
      () => monitor.getSnapshot().ok && monitor.getSnapshot().running.length === 1 && performanceCalls === 1,
    );
    loaded = false;
    await sse.send(modelStatusFrame('test-model', 'stopped'));
    await waitFor(() => monitor.getSnapshot().waitingForModel.includes('gpu-monitor'), 1500);
    expect(performanceCalls).toBeGreaterThanOrEqual(3);
  } finally {
    monitor.stop();
  }
});

test('a stale refresh completing after stop and start does not stop the new poll timer', async () => {
  const base = 'http://swap.test';
  const sse = controlledSse();
  let runningCalls = 0;
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/events`) {
      return new Response(sse.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) {
      runningCalls += 1;
      if (runningCalls === 2) {
        await slowGate;
        return json({ running: [] });
      }
      return json({
        running: [{ model: 'test-model', state: 'ready', proxy: '', ttl: null }],
      });
    }
    if (url === `${base}/v1/models`) {
      return json({ data: [{ status: { value: 'loaded' } }] });
    }
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) return json({ series: [], waitingForModel: [] });
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, pollMs: 150 });
  try {
    monitor.start();
    await waitFor(() => runningCalls === 1 && monitor.getSnapshot().ok);
    await sse.send(modelStatusFrame('test-model', 'ready'));
    await waitFor(() => runningCalls === 2);

    monitor.stop();
    monitor.start();
    await waitFor(
      () => runningCalls === 3 && monitor.getSnapshot().ok && monitor.getSnapshot().running.length === 1,
    );
    releaseSlow();
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(runningCalls).toBeGreaterThanOrEqual(4);
  } finally {
    monitor.stop();
  }
});

// weightsBytes sums the on-disk sizes of the running models' --model files and is
// recomputed only when the running model set changes, the same trigger that clears the sparkline.
test('refresh publishes weightsBytes from model file stats and recomputes on model-set change', async () => {
  const base = 'http://swap.test';
  let runningPayload: unknown = { running: [
    { model: 'bge-m3', state: 'ready', proxy: '', ttl: null,
      cmd: 'llama-server --model "C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf" --port 8080' },
  ] };
  const statCalls: string[] = [];
  const statSizes: Record<string, number> = { 'C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf': 634553856 };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) return json(runningPayload);
    if (url === `${base}/v1/models`) return json({ data: [] });
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) return json({ series: [], waitingForModel: [] });
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;
  const statFn = async (path: string): Promise<number | null> => {
    statCalls.push(path);
    return statSizes[path] ?? null;
  };

  const monitor = createMonitor({ baseUrl: base, fetchImpl, statFn });
  const first = await monitor.refresh(1000);
  expect(first.weightsBytes).toBe(634553856);
  expect(statCalls).toEqual(['C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf']);

  // Same model set: no new stat calls, the cached value carries over.
  const second = await monitor.refresh(2000);
  expect(second.weightsBytes).toBe(634553856);
  expect(statCalls).toHaveLength(1);

  // Model set changes: stats run again and the sum updates.
  statSizes['C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf'] = 700000000;
  statSizes['C:/AI/local-models/qwen/qwen.gguf'] = 100000000;
  runningPayload = { running: [
    { model: 'bge-m3', state: 'ready', proxy: '', ttl: null,
      cmd: 'llama-server --model "C:/AI/local-models/bge-m3/bge-m3-Q8_0.gguf" --port 8080' },
    { model: 'qwen', state: 'ready', proxy: '', ttl: null,
      cmd: 'llama-server --model C:/AI/local-models/qwen/qwen.gguf --port 8081' },
  ] };
  const third = await monitor.refresh(3000);
  expect(third.weightsBytes).toBe(800000000);
  expect(statCalls).toHaveLength(3);
});

// weightsBytes stays null when no model runs, when no cmd carries a --model path,
// or when every file stat fails.
test('weightsBytes is null when nothing can be sized', async () => {
  const base = 'http://swap.test';
  let runningPayload: unknown = { running: [] };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${base}/api/version`) return json({ version: 'v284' });
    if (url === `${base}/running`) return json(runningPayload);
    if (url === `${base}/v1/models`) return json({ data: [] });
    if (url === `${base}/api/metrics/activity?limit=25`) return json({ data: [] });
    if (url === `${base}/api/performance`) return json({ series: [], waitingForModel: [] });
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;
  const statFn = async (): Promise<number | null> => null;

  const monitor = createMonitor({ baseUrl: base, fetchImpl, statFn });
  expect((await monitor.refresh(1000)).weightsBytes).toBeNull();

  runningPayload = { running: [
    { model: 'test-model', state: 'ready', proxy: '', ttl: null, cmd: 'llama-server --port 8080' },
  ] };
  expect((await monitor.refresh(2000)).weightsBytes).toBeNull();

  runningPayload = { running: [
    { model: 'other-model', state: 'ready', proxy: '', ttl: null,
      cmd: 'llama-server --model "C:/AI/local-models/missing.gguf" --port 8080' },
  ] };
  expect((await monitor.refresh(3000)).weightsBytes).toBeNull();
});
