import { stat } from 'node:fs/promises';
import type {
  InflightRecord,
  PerformanceSummary,
  RunningModel,
  Snapshot,
  Throughput,
} from '../shared/snapshot';
import {
  applyInflightEvent,
  combineMetrics,
  parseModelPaths,
  parseUpstreamMetrics,
  reducePerformance,
  summarizeActivity,
  toInflightViews,
} from './derive';

export type MonitorOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  pollMs?: number;
  hardwareMs?: number;
  // Injectable file-size lookup so tests can fake fs.stat; defaults to a real stat that returns null on error.
  statFn?: (path: string) => Promise<number | null>;
  onUpdate?: (snapshot: Snapshot) => void;
};

export type Monitor = {
  start(): void;
  stop(): void;
  refresh(now?: number): Promise<Snapshot>;
  getSnapshot(): Snapshot;
};

type Result<T> = { ok: true; value: T } | { ok: false };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function trimBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

function noneThroughput(): Throughput {
  return { source: 'none', decodeTps: null, promptTps: null, processing: null, deferred: null };
}

// Default size lookup: stat the model file and return its byte size, or null when the file cannot be read.
async function defaultStatFn(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.size;
  } catch {
    return null;
  }
}

// Pull the cmd string of each running model out of the raw /running payload.
function parseRunningCmds(value: unknown): string[] {
  if (!isObject(value) || !Array.isArray(value.running)) return [];
  return value.running
    .map((raw) => (isObject(raw) ? asString(raw.cmd) : ''))
    .filter((cmd) => cmd !== '');
}

function emptySnapshot(now: number): Snapshot {
  return {
    ok: false,
    error: 'Waiting for llama-swap',
    polledAt: now,
    version: null,
    running: [],
    models: { loaded: 0, total: 0 },
    waitingForModel: [],
    inflight: [],
    throughput: noneThroughput(),
    totals: { input: 0, output: 0, cache: 0 },
    sparkline: [],
    hardware: null,
    recent: [],
    weightsBytes: null,
  };
}

function settle<T>(promise: Promise<T>): Promise<Result<T>> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    () => ({ ok: false as const }),
  );
}

function parseRunning(value: unknown): RunningModel[] {
  if (!isObject(value) || !Array.isArray(value.running)) return [];
  return value.running.map((raw): RunningModel => {
    const item = isObject(raw) ? raw : {};
    const ttl = typeof item.ttl === 'number' && Number.isFinite(item.ttl) ? item.ttl : null;
    return {
      model: asString(item.model),
      state: asString(item.state),
      proxy: asString(item.proxy),
      ttl,
    };
  });
}

function countModels(value: unknown): { loaded: number; total: number } | null {
  if (!isObject(value) || !Array.isArray(value.data)) return null;
  let loaded = 0;
  for (const raw of value.data) {
    if (!isObject(raw) || !isObject(raw.status)) continue;
    if (raw.status.value === 'loaded') loaded += 1;
  }
  return { loaded, total: value.data.length };
}

type ParsedSseEvent = { type: string; data: string };

function parseSseEvent(frame: string): ParsedSseEvent | null {
  const dataLines = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart());
  if (dataLines.length === 0) return null;

  let outer: unknown;
  try {
    outer = JSON.parse(dataLines.join('\n'));
  } catch {
    return null;
  }
  if (!isObject(outer) || typeof outer.type !== 'string') return null;
  return { type: outer.type, data: typeof outer.data === 'string' ? outer.data : '' };
}

// Parse one SSE frame and apply inflight operations if this frame is one.
export function handleSseFrame(frame: string, inflightMap: Map<string, InflightRecord>): boolean {
  const event = parseSseEvent(frame);
  if (!event || event.type !== 'inflight' || event.data === '') return false;

  let inner: unknown;
  try {
    inner = JSON.parse(event.data);
  } catch {
    return false;
  }
  return applyInflightEvent(inflightMap, inner, Date.now());
}

// Model status changes and completed activity should wake an idle monitor.
export function sseFrameWakesMonitor(frame: string): boolean {
  const event = parseSseEvent(frame);
  return event !== null && (event.type === 'modelStatus' || event.type === 'activity');
}

const LIVE_SAMPLE_LIMIT = 30;

export function createMonitor(options: MonitorOptions): Monitor {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = trimBaseUrl(options.baseUrl);
  const pollMs = options.pollMs ?? 2000;
  const hardwareMs = options.hardwareMs ?? 10_000;
  const statFn = options.statFn ?? defaultStatFn;

  const inflightMap = new Map<string, InflightRecord>();
  let latest = emptySnapshot(Date.now());
  let lastEmitted = '';
  let lastPublishedPolledAt = 0;
  let cachedHardware: Snapshot['hardware'] = null;
  let cachedWaitingForModel: string[] = [];
  let lastHardwareAt: number | null = null;
  let lastKnownRunning = 0;
  let pendingHardwareRetries = 0;
  let liveSparkline: number[] = [];
  let liveModelKey = '';
  let cachedWeightsBytes: number | null = null;

  let started = false;
  let stopped = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshQueued = false;
  let eventController: AbortController | null = null;
  let refreshController: AbortController | null = null;
  let refreshInFlight: Promise<Snapshot> | null = null;
  let refreshGeneration = 0;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let sleepDone: (() => void) | null = null;

  function requestSignal(stopSignal: AbortSignal): AbortSignal {
    if (typeof AbortSignal.timeout !== 'function') return stopSignal;
    const timeout = AbortSignal.timeout(3000);
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([stopSignal, timeout]);
    return timeout;
  }

  async function fetchJson(url: string, stopSignal: AbortSignal): Promise<unknown> {
    const init: RequestInit = { signal: requestSignal(stopSignal) };
    const response = await fetchImpl(url, init);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  }

  async function fetchMetricsText(proxy: string, stopSignal: AbortSignal): Promise<string | null> {
    const init: RequestInit = { signal: requestSignal(stopSignal) };
    const response = await fetchImpl(`${proxy.replace(/\/+$/, '')}/metrics`, init);
    if (!response.ok) return null;
    return await response.text();
  }

  function publish(snapshot: Snapshot): Snapshot {
    if (stopped) return snapshot;
    // Polls and SSE both publish; keep polledAt monotonic so the panel ordering
    // guard never drops a fresh poll that finishes after an SSE event.
    const polledAt = Math.max(snapshot.polledAt, lastPublishedPolledAt);
    const next = polledAt === snapshot.polledAt ? snapshot : { ...snapshot, polledAt };
    lastPublishedPolledAt = polledAt;
    latest = next;
    const serialized = JSON.stringify(next);
    if (serialized === lastEmitted) return next;
    lastEmitted = serialized;
    if (!options.onUpdate) return next;
    try {
      options.onUpdate(next);
    } catch {
      // A listener failure must not break monitoring for later refreshes.
    }
    return next;
  }

  function publishInflightUpdate(): void {
    if (stopped || !latest.ok) return;
    const now = Date.now();
    publish({ ...latest, polledAt: now, inflight: toInflightViews(inflightMap, now) });
  }

// Sum the on-disk sizes of the running models' weight files. Models whose file
  // cannot be stat'ed contribute nothing; null when no size could be read at all.
  async function computeWeightsBytes(cmds: string[]): Promise<number | null> {
    const paths = cmds.flatMap((cmd) => parseModelPaths(cmd));
    if (paths.length === 0) return null;
    const sizes = await Promise.all(paths.map((path) => statFn(path)));
    const known = sizes.filter((size): size is number => size !== null);
    return known.length === 0 ? null : known.reduce((sum, size) => sum + size, 0);
  }

  async function performRefresh(
    now: number,
    stopSignal: AbortSignal,
    generation: number,
  ): Promise<Snapshot> {
    const [versionR, runningR, modelsR, activityR] = await Promise.all([
      settle(fetchJson(`${baseUrl}/api/version`, stopSignal)),
      settle(fetchJson(`${baseUrl}/running`, stopSignal)),
      settle(fetchJson(`${baseUrl}/v1/models`, stopSignal)),
      settle(fetchJson(`${baseUrl}/api/metrics/activity?limit=25`, stopSignal)),
    ]);
    if (stopped || generation !== refreshGeneration) return latest;

    if (!runningR.ok) {
      // Requests cannot be alive when llama-swap itself is unreachable.
      inflightMap.clear();
      liveSparkline = [];
      liveModelKey = '';
      cachedWeightsBytes = null;
      const failed: Snapshot = {
        ok: false,
        error: 'llama-swap is not reachable',
        polledAt: now,
        version: null,
        running: [],
        models: { loaded: 0, total: 0 },
        waitingForModel: [],
        inflight: toInflightViews(inflightMap, now),
        throughput: noneThroughput(),
        totals: { input: 0, output: 0, cache: 0 },
        sparkline: [],
        hardware: cachedHardware,
        recent: [],
        weightsBytes: null,
      };
      if (!stopped && generation === refreshGeneration) return publish(failed);
      return failed;
    }

    const running = parseRunning(runningR.value);
    lastKnownRunning = running.length;
    const modelKey = running.map((item) => item.model).sort().join('|');
    const modelSetChanged = modelKey !== liveModelKey;
    if (modelSetChanged) {
      liveModelKey = modelKey;
      liveSparkline = [];
      // Weight file sizes only change when the running model set changes.
      cachedWeightsBytes = await computeWeightsBytes(parseRunningCmds(runningR.value));
    }
    const shouldFetchHardware =
      lastHardwareAt === null ||
      now - lastHardwareAt >= hardwareMs ||
      modelSetChanged ||
      pendingHardwareRetries > 0;
    if (shouldFetchHardware) {
      const perfR = await settle(fetchJson(`${baseUrl}/api/performance`, stopSignal));
      if (stopped || generation !== refreshGeneration) return latest;
      if (perfR.ok) {
        lastHardwareAt = now;
        const summary: PerformanceSummary | null = reducePerformance(perfR.value);
        if (summary) {
          cachedHardware = summary.hardware;
          cachedWaitingForModel = summary.waitingForModel;
        }
        pendingHardwareRetries = 0;
      } else if (modelSetChanged) {
        pendingHardwareRetries = 2;
      } else if (pendingHardwareRetries > 0) {
        pendingHardwareRetries -= 1;
      }
    }

    const modelCount = modelsR.ok ? countModels(modelsR.value) : null;
    const models = modelCount ?? { loaded: running.length, total: null };
    const activity = summarizeActivity(activityR.ok ? activityR.value : undefined);
    const version =
      versionR.ok && isObject(versionR.value) && typeof versionR.value.version === 'string'
        ? versionR.value.version
        : null;

    // Fetch each loaded model's llama-server metrics from its proxy URL.
    const metricResults = await Promise.all(
      running
        .filter((item) => /^https?:\/\//i.test(item.proxy))
        .map(async (item) => {
          try {
            const text = await fetchMetricsText(item.proxy, stopSignal);
            return text === null ? null : parseUpstreamMetrics(text);
          } catch {
            return null;
          }
        }),
    );
    const combined = combineMetrics(metricResults);
    if (stopped || generation !== refreshGeneration) return latest;

    let throughput: Throughput;
    if (combined && (combined.decodeTps !== null || combined.promptTps !== null)) {
      throughput = {
        source: 'metrics',
        decodeTps: combined.decodeTps,
        promptTps: combined.promptTps,
        processing: combined.processing,
        deferred: combined.deferred,
      };
    } else if (activity.fallback.decodeTps !== null || activity.fallback.promptTps !== null) {
      throughput = {
        source: 'activity',
        decodeTps: activity.fallback.decodeTps,
        promptTps: activity.fallback.promptTps,
        processing: null,
        deferred: null,
      };
    } else {
      throughput = noneThroughput();
    }

    if (throughput.source === 'metrics' && running.length > 0) {
      liveSparkline.push(throughput.decodeTps ?? 0);
      if (liveSparkline.length > LIVE_SAMPLE_LIMIT) liveSparkline.shift();
    }
    const sparkline =
      running.length === 0
        ? []
        : throughput.source === 'metrics'
          ? [...liveSparkline]
          : activity.sparkline;

    const snapshot: Snapshot = {
      ok: true,
      error: null,
      polledAt: now,
      version,
      running,
      models,
      waitingForModel: cachedWaitingForModel,
      inflight: toInflightViews(inflightMap, now),
      throughput,
      totals: activity.totals,
      sparkline,
      hardware: cachedHardware,
      recent: activity.recent,
      weightsBytes: cachedWeightsBytes,
    };
    if (!stopped && generation === refreshGeneration) return publish(snapshot);
    return snapshot;
  }

  function refresh(now = Date.now()): Promise<Snapshot> {
    // Coalesce concurrent calls so a poll tick never stacks another refresh.
    if (refreshInFlight) return refreshInFlight;
    const controller = new AbortController();
    const generation = ++refreshGeneration;
    refreshController = controller;
    let tracked!: Promise<Snapshot>;
    tracked = performRefresh(now, controller.signal, generation).finally(() => {
      if (refreshController === controller) refreshController = null;
      if (refreshInFlight === tracked) refreshInFlight = null;
    });
    refreshInFlight = tracked;
    return tracked;
  }

  function cancelWait(): void {
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    if (sleepDone) {
      const done = sleepDone;
      sleepDone = null;
      done();
    }
  }

  function wait(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      sleepDone = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        sleepDone = null;
        resolve();
      }, ms);
    });
  }

  async function runEventStream(): Promise<void> {
    while (!stopped) {
      const controller = new AbortController();
      eventController = controller;
      try {
        const response = await fetchImpl(`${baseUrl}/api/events`, {
          headers: { Accept: 'text/event-stream' },
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';
          let applied = false;
          let wake = false;
          for (const frame of frames) {
            if (handleSseFrame(frame, inflightMap)) applied = true;
            if (sseFrameWakesMonitor(frame)) wake = true;
          }
          if (applied) publishInflightUpdate();
          if (wake) requestRefresh();
        }
      } catch {
        // Connection failed or was aborted; retry below unless stopped.
      }
      if (eventController === controller) eventController = null;
      if (stopped) break;
      await wait(2000);
    }
  }

  function afterRefresh(snapshot: Snapshot, generation: number): void {
    if (stopped || generation !== refreshGeneration) return;
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    const continuePolling = snapshot.ok
      ? snapshot.running.length > 0 || pendingHardwareRetries > 0
      : lastKnownRunning > 0 || pendingHardwareRetries > 0;
    if (continuePolling) {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        requestRefresh();
      }, pollMs);
    }
  }

  function drainQueuedRefresh(): void {
    if (stopped || !refreshQueued) return;
    refreshQueued = false;
    requestRefresh();
  }

  function requestRefresh(): void {
    if (stopped) return;
    if (refreshInFlight) {
      refreshQueued = true;
      void refreshInFlight.then(drainQueuedRefresh, drainQueuedRefresh);
      return;
    }
    const pending = refresh();
    const generation = refreshGeneration;
    void pending.then((snapshot) => afterRefresh(snapshot, generation), () => {});
  }

  return {
    start(): void {
      if (started) return;
      started = true;
      stopped = false;
      refreshQueued = false;
      requestRefresh();
      void runEventStream();
    },
    stop(): void {
      stopped = true;
      started = false;
      refreshQueued = false;
      liveSparkline = [];
      liveModelKey = '';
      cachedWeightsBytes = null;
      lastKnownRunning = 0;
      pendingHardwareRetries = 0;
      refreshGeneration += 1;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      refreshController?.abort();
      refreshController = null;
      refreshInFlight = null;
      cancelWait();
      eventController?.abort();
      eventController = null;
    },
    refresh,
    getSnapshot(): Snapshot {
      return latest;
    },
  };
}
