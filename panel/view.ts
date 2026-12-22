import type { Snapshot } from '../shared/snapshot';
import { serviceErrorCopy } from './format';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

// Runtime guard so malformed host/service payloads cannot partially render or throw.
export function isSnapshotValue(value: unknown): value is Snapshot {
  if (!isRecord(value)) return false;
  if (typeof value.ok !== 'boolean' || !isFiniteNumber(value.polledAt)) return false;
  if (value.error !== null && typeof value.error !== 'string') return false;
  if (value.version !== null && typeof value.version !== 'string') return false;
  // weightsBytes may be missing entirely in older snapshots, so only validate it when present.
  if (value.weightsBytes !== undefined && !isNumberOrNull(value.weightsBytes)) return false;
  if (
    !Array.isArray(value.waitingForModel) ||
    !value.waitingForModel.every((item) => typeof item === 'string')
  ) {
    return false;
  }

  if (!isRecord(value.models)) return false;
  if (!isFiniteNumber(value.models.loaded)) return false;
  if (!(value.models.total === null || isFiniteNumber(value.models.total))) return false;

  if (!Array.isArray(value.running)) return false;
  for (const item of value.running) {
    if (
      !isRecord(item) ||
      typeof item.model !== 'string' ||
      typeof item.state !== 'string' ||
      typeof item.proxy !== 'string' ||
      !isNumberOrNull(item.ttl)
    ) {
      return false;
    }
  }

  if (!Array.isArray(value.inflight)) return false;
  for (const item of value.inflight) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      typeof item.model !== 'string' ||
      typeof item.method !== 'string' ||
      typeof item.path !== 'string' ||
      !isFiniteNumber(item.elapsedMs) ||
      !isFiniteNumber(item.respBytes)
    ) {
      return false;
    }
  }

  if (!isRecord(value.throughput)) return false;
  const throughput = value.throughput;
  if (
    throughput.source !== 'metrics' &&
    throughput.source !== 'activity' &&
    throughput.source !== 'none'
  ) {
    return false;
  }
  if (
    !isNumberOrNull(throughput.decodeTps) ||
    !isNumberOrNull(throughput.promptTps) ||
    !isNumberOrNull(throughput.processing) ||
    !isNumberOrNull(throughput.deferred)
  ) {
    return false;
  }

  if (!isRecord(value.totals)) return false;
  if (
    !isFiniteNumber(value.totals.input) ||
    !isFiniteNumber(value.totals.output) ||
    !isFiniteNumber(value.totals.cache)
  ) {
    return false;
  }

  if (!Array.isArray(value.sparkline) || !value.sparkline.every(isFiniteNumber)) return false;

  if (value.hardware !== null) {
    if (!isRecord(value.hardware)) return false;
    const hardware = value.hardware;
    if (
      !(
        hardware.gpu === null ||
        (isRecord(hardware.gpu) &&
          (hardware.gpu.name === null || typeof hardware.gpu.name === 'string') &&
          isNumberOrNull(hardware.gpu.utilPercent) &&
          isNumberOrNull(hardware.gpu.memUsedBytes) &&
          isNumberOrNull(hardware.gpu.memTotalBytes) &&
          isNumberOrNull(hardware.gpu.tempC) &&
          isNumberOrNull(hardware.gpu.fanPercent))
      )
    ) {
      return false;
    }
  }

  if (!Array.isArray(value.recent)) return false;
  for (const item of value.recent) {
    if (
      !isRecord(item) ||
      !isFiniteNumber(item.id) ||
      typeof item.timestamp !== 'string' ||
      typeof item.model !== 'string' ||
      typeof item.task !== 'string' ||
      typeof item.path !== 'string' ||
      !isFiniteNumber(item.status) ||
      !isFiniteNumber(item.inputTokens) ||
      !isFiniteNumber(item.outputTokens) ||
      !isFiniteNumber(item.cacheTokens) ||
      !isNumberOrNull(item.decodeTps) ||
      !isNumberOrNull(item.promptTps) ||
      !isFiniteNumber(item.durationMs)
    ) {
      return false;
    }
  }

  return true;
}

export type VisibilityTarget = { hidden: boolean };
export type TextTarget = { textContent: string | null };

export type PanelSurfaces = {
  loading: VisibilityTarget;
  dashboard: VisibilityTarget;
  errorView: VisibilityTarget;
  errorBody: TextTarget;
};

// Show Connecting... until the first response or error arrives.
export function showLoadingView(surfaces: PanelSurfaces): void {
  surfaces.loading.hidden = false;
  surfaces.dashboard.hidden = true;
  surfaces.errorView.hidden = true;
}

export function showDashboardView(surfaces: PanelSurfaces): void {
  surfaces.loading.hidden = true;
  surfaces.errorView.hidden = true;
  surfaces.dashboard.hidden = false;
}

// Show the error card and its guidance instead of the dashboard.
export function showUnavailableView(surfaces: PanelSurfaces, code?: string): void {
  surfaces.loading.hidden = true;
  surfaces.dashboard.hidden = true;
  surfaces.errorView.hidden = false;
  surfaces.errorBody.textContent = serviceErrorCopy(code);
}

// Ignore an older snapshot that resolves after a newer pushed event.
export function shouldApplySnapshot(
  lastPolledAt: number | null,
  nextPolledAt: number,
): boolean {
  return lastPolledAt === null || nextPolledAt >= lastPolledAt;
}

// GPU card shows live values unless llama-swap paused its performance monitor.
export function gpuCardState(
  snapshot: Pick<Snapshot, 'waitingForModel' | 'hardware'>,
): 'paused' | 'live' | 'unavailable' {
  if (snapshot.waitingForModel.length > 0) return 'paused';
  return snapshot.hardware?.gpu ? 'live' : 'unavailable';
}

export type InitialLoadPlan =
  | { action: 'ignore' }
  | { action: 'error' }
  | { action: 'render'; snapshot: Snapshot };

// Decide what to do with the first GET /snapshot response.
export function planInitialResponse(
  lastPolledAt: number | null,
  status: number,
  body: string,
): InitialLoadPlan {
  if (status !== 200) {
    return lastPolledAt === null ? { action: 'error' } : { action: 'ignore' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return lastPolledAt === null ? { action: 'error' } : { action: 'ignore' };
  }
  if (!isSnapshotValue(parsed)) {
    return lastPolledAt === null ? { action: 'error' } : { action: 'ignore' };
  }

  if (!shouldApplySnapshot(lastPolledAt, parsed.polledAt)) {
    return { action: 'ignore' };
  }
  return { action: 'render', snapshot: parsed };
}

// Decide what to do when the first GET /snapshot request throws.
export function planInitialError(lastPolledAt: number | null): InitialLoadPlan {
  return lastPolledAt === null ? { action: 'error' } : { action: 'ignore' };
}
