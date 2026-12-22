export type RunningModel = { model: string; state: string; proxy: string; ttl: number | null };

export type InflightView = {
  id: string; model: string; method: string; path: string; elapsedMs: number; respBytes: number;
};

export type ThroughputSource = 'metrics' | 'activity' | 'none';

export type Throughput = {
  source: ThroughputSource;
  decodeTps: number | null;
  promptTps: number | null;
  processing: number | null;
  deferred: number | null;
};

export type RecentRequest = {
  id: number; timestamp: string; model: string; task: string; path: string; status: number;
  inputTokens: number; outputTokens: number; cacheTokens: number;
  decodeTps: number | null; promptTps: number | null; durationMs: number;
};

export type Hardware = {
  gpu: {
    name: string | null;
    utilPercent: number | null; memUsedBytes: number | null; memTotalBytes: number | null;
    tempC: number | null; fanPercent: number | null;
  } | null;
};

export type Snapshot = {
  ok: boolean;
  error: string | null;
  polledAt: number;
  version: string | null;
  running: RunningModel[];
  models: { loaded: number; total: number | null };
  waitingForModel: string[];
  inflight: InflightView[];
  throughput: Throughput;
  totals: { input: number; output: number; cache: number };
  sparkline: number[];
  hardware: Hardware | null;
  recent: RecentRequest[];
  // Combined on-disk size in bytes of the running models' weight files, or null when unknown.
  weightsBytes: number | null;
};

export type InflightRecord = {
  id: string; model: string; method: string; path: string; startedAt: number; respBytes: number;
};

export type ActivitySummary = {
  recent: RecentRequest[];
  totals: { input: number; output: number; cache: number };
  sparkline: number[];
  fallback: { decodeTps: number | null; promptTps: number | null };
};

export type UpstreamMetrics = {
  promptTps: number | null; decodeTps: number | null;
  processing: number | null; deferred: number | null;
};

export type PerformanceSummary = { hardware: Hardware; waitingForModel: string[] };
