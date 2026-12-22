import type {
  ActivitySummary,
  InflightRecord,
  InflightView,
  PerformanceSummary,
  RecentRequest,
  UpstreamMetrics,
} from '../shared/snapshot';

// Small helpers so malformed data from llama-swap never breaks the page.
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

// A throughput of zero or less means "no measurement" in llama-swap data.
function asOptionalRate(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function asId(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

// Turn the /api/metrics/activity payload into the compact shape the panel needs.
export function summarizeActivity(payload: unknown, limit = 25): ActivitySummary {
  const rows = isObject(payload) && Array.isArray(payload.data) ? payload.data : [];
  const recent = rows.slice(0, Math.max(0, limit)).map((row): RecentRequest => {
    const item = isObject(row) ? row : {};
    const tokens = isObject(item.tokens) ? item.tokens : {};
    return {
      id: asId(item.id),
      timestamp: asString(item.timestamp),
      model: asString(item.model),
      task: asString(item.task),
      path: asString(item.req_path),
      status: asNonNegativeNumber(item.resp_status_code),
      inputTokens: asNonNegativeNumber(tokens.input_tokens),
      outputTokens: asNonNegativeNumber(tokens.output_tokens),
      cacheTokens: asNonNegativeNumber(tokens.cache_tokens),
      decodeTps: asOptionalRate(tokens.tokens_per_second),
      promptTps: asOptionalRate(tokens.prompt_per_second),
      durationMs: asNonNegativeNumber(item.duration_ms),
    };
  });

  const totals = recent.reduce(
    (sum, item) => ({
      input: sum.input + item.inputTokens,
      output: sum.output + item.outputTokens,
      cache: sum.cache + item.cacheTokens,
    }),
    { input: 0, output: 0, cache: 0 },
  );

  // The API returns newest first; the sparkline is drawn oldest to newest.
  const sparkline = [...recent]
    .reverse()
    .map((item) => item.decodeTps)
    .filter((value): value is number => value !== null);

  const newestMeasured = recent.find(
    (item) => item.decodeTps !== null || item.promptTps !== null,
  );
  const fallback = {
    decodeTps: newestMeasured?.decodeTps ?? null,
    promptTps: newestMeasured?.promptTps ?? null,
  };

  return { recent, totals, sparkline, fallback };
}

function toInflightRecord(
  raw: unknown,
  nowMs: number,
  existingMap?: Map<string, InflightRecord>,
): InflightRecord | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : '';
  if (!id) return null;

  const parsedStartedAt =
    typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : Number.NaN;
  const existing = existingMap?.get(id);
  return {
    id,
    model: asString(raw.model),
    method: asString(raw.method),
    path: asString(raw.req_path),
    startedAt: Number.isFinite(parsedStartedAt)
      ? parsedStartedAt
      : existing?.startedAt ?? nowMs,
    respBytes: asNonNegativeNumber(raw.resp_bytes),
  };
}

function sameInflightRecord(a: InflightRecord, b: InflightRecord): boolean {
  return (
    a.id === b.id &&
    a.model === b.model &&
    a.method === b.method &&
    a.path === b.path &&
    a.startedAt === b.startedAt &&
    a.respBytes === b.respBytes
  );
}

// Apply one llama-swap SSE inflight operation to the live request map.
// Returns true only when the map actually changed.
export function applyInflightEvent(
  map: Map<string, InflightRecord>,
  payload: unknown,
  nowMs: number,
): boolean {
  if (!isObject(payload)) return false;

  if (payload.operation === 'snapshot') {
    const rawRequests = payload.requests;
    if (rawRequests !== undefined && !Array.isArray(rawRequests)) return false;
    const next = new Map<string, InflightRecord>();
    const requests = Array.isArray(rawRequests) ? rawRequests : [];
    for (const raw of requests) {
      const record = toInflightRecord(raw, nowMs, map);
      if (record) next.set(record.id, record);
    }
    if (next.size === map.size) {
      let same = true;
      for (const [id, record] of next) {
        const current = map.get(id);
        if (!current || !sameInflightRecord(current, record)) {
          same = false;
          break;
        }
      }
      if (same) return false;
    }
    map.clear();
    for (const [id, record] of next) map.set(id, record);
    return true;
  }

  if (payload.operation === 'upsert') {
    const record = toInflightRecord(payload.request, nowMs, map);
    if (!record) return false;
    const current = map.get(record.id);
    if (current && sameInflightRecord(current, record)) return false;
    map.set(record.id, record);
    return true;
  }

  if (payload.operation === 'remove' && typeof payload.id === 'string') {
    return map.delete(payload.id);
  }

  return false;
}

// Convert the live map into rows for the panel, oldest request first.
export function toInflightViews(map: Map<string, InflightRecord>, nowMs: number): InflightView[] {
  return [...map.values()]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((record) => ({
      id: record.id,
      model: record.model,
      method: record.method,
      path: record.path,
      elapsedMs: Math.max(0, nowMs - record.startedAt),
      respBytes: record.respBytes,
    }));
}

// llama-server exposes a small set of Prometheus gauges when started with --metrics.
export function parseUpstreamMetrics(text: string): UpstreamMetrics | null {
  const result: UpstreamMetrics = {
    decodeTps: null,
    promptTps: null,
    processing: null,
    deferred: null,
  };
  const linePattern = /^llamacpp:([a-z0-9_]+)(?:\{[^}]*\})?\s+(\S+)\s*$/;
  let sawLlamacppMetric = false;

  for (const line of text.split(/\r?\n/)) {
    const match = line.match(linePattern);
    if (!match) continue;
    sawLlamacppMetric = true;
    const name = match[1];
    const value = Number(match[2]);
    if (!Number.isFinite(value) || value < 0) continue;

    if (name === 'predicted_tokens_seconds') result.decodeTps = value;
    else if (name === 'prompt_tokens_seconds') result.promptTps = value;
    else if (name === 'requests_processing') result.processing = value;
    else if (name === 'requests_deferred') result.deferred = value;
  }

  return sawLlamacppMetric ? result : null;
}

// Sum the gauges from each co-resident model; null fields stay null when no model reports them.
export function combineMetrics(values: Array<UpstreamMetrics | null>): UpstreamMetrics | null {
  const present = values.filter((value): value is UpstreamMetrics => value !== null);
  if (present.length === 0) return null;

  const sum = (key: keyof UpstreamMetrics): number | null => {
    let total = 0;
    let any = false;
    for (const item of present) {
      const value = item[key];
      if (value !== null) {
        total += value;
        any = true;
      }
    }
    return any ? total : null;
  };

  return {
    decodeTps: sum('decodeTps'),
    promptTps: sum('promptTps'),
    processing: sum('processing'),
    deferred: sum('deferred'),
  };
}

type PerfSeries = { device: string; metric: string; v: unknown[] };

// Reduce llama-swap's 60-minute performance series to the newest values.
export function reducePerformance(payload: unknown): PerformanceSummary | null {
  if (!isObject(payload) || !Array.isArray(payload.series)) return null;

  const entries: PerfSeries[] = payload.series
    .filter(isObject)
    .map((raw) => ({
      device: asString(raw.device),
      metric: asString(raw.metric),
      v: Array.isArray(raw.v) ? raw.v : [],
    }))
    .filter((series) => series.metric !== '');

  const latest = (metric: string, device?: string): number | null => {
    const series = entries.find(
      (entry) => entry.metric === metric && (device === undefined || entry.device === device),
    );
    if (!series || series.v.length === 0) return null;
    const value = series.v[series.v.length - 1];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };

  const gpuDevice =
    entries.find((entry) => entry.metric === 'gpu.util')?.device ??
    entries.find((entry) => entry.metric.startsWith('gpu.'))?.device ??
    null;
  let gpuName: string | null = null;
  if (gpuDevice && Array.isArray(payload.devices)) {
    const device = payload.devices.find(
      (candidate) => isObject(candidate) && asString(candidate.id) === gpuDevice,
    );
    if (isObject(device) && typeof device.name === 'string' && device.name !== '') {
      gpuName = device.name;
    }
  }
  const gpu = gpuDevice
    ? {
        name: gpuName,
        utilPercent: latest('gpu.util', gpuDevice),
        memUsedBytes: latest('gpu.mem.used', gpuDevice),
        memTotalBytes: latest('gpu.mem.total', gpuDevice),
        tempC: latest('gpu.temp', gpuDevice),
        fanPercent: latest('gpu.fan', gpuDevice),
      }
    : null;

  const waitingForModel = Array.isArray(payload.waitingForModel)
    ? payload.waitingForModel.filter((item): item is string => typeof item === 'string')
    : [];

  return { waitingForModel, hardware: { gpu } };
}

// Extract every --model file path from a /running cmd string. The path is either
// double-quoted or a bare token, and the cmd string can span multiple lines.
export function parseModelPaths(cmd: string): string[] {
  const paths: string[] = [];
  const pattern = /--model\s+(?:"([^"]+)"|(\S+))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(cmd)) !== null) {
    paths.push(match[1] ?? match[2]);
  }
  return paths;
}
