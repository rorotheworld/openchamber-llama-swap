import type {
  ActivitySummary,
  InflightRecord,
  InflightView,
  RecentRequest,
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

function toInflightRecord(raw: unknown, nowMs: number): InflightRecord | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : '';
  if (!id) return null;

  const startedAt = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : Number.NaN;
  return {
    id,
    model: asString(raw.model),
    method: asString(raw.method),
    path: asString(raw.req_path),
    startedAt: Number.isFinite(startedAt) ? startedAt : nowMs,
    respBytes: asNonNegativeNumber(raw.resp_bytes),
  };
}

// Apply one llama-swap SSE inflight operation to the live request map.
export function applyInflightEvent(
  map: Map<string, InflightRecord>,
  payload: unknown,
  nowMs: number,
): void {
  if (!isObject(payload)) return;

  if (payload.operation === 'snapshot') {
    map.clear();
    if (Array.isArray(payload.requests)) {
      for (const raw of payload.requests) {
        const record = toInflightRecord(raw, nowMs);
        if (record) map.set(record.id, record);
      }
    }
    return;
  }

  if (payload.operation === 'upsert') {
    const record = toInflightRecord(payload.request, nowMs);
    if (record) map.set(record.id, record);
    return;
  }

  if (payload.operation === 'remove' && typeof payload.id === 'string') {
    map.delete(payload.id);
  }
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
