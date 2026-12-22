import { expect, test } from 'bun:test';
import type { Snapshot } from '../shared/snapshot';
import {
  gpuCardState,
  isSnapshotValue,
  planInitialError,
  planInitialResponse,
  showDashboardView,
  showLoadingView,
  showUnavailableView,
  shouldApplySnapshot,
} from './view';

function makeSurfaces() {
  return {
    loading: { hidden: true },
    dashboard: { hidden: false },
    errorView: { hidden: true },
    errorBody: { textContent: null as string | null },
  };
}

test('loading, dashboard and unavailable views toggle visibility', () => {
  const surfaces = makeSurfaces();
  showLoadingView(surfaces);
  expect(surfaces).toEqual({
    loading: { hidden: false },
    dashboard: { hidden: true },
    errorView: { hidden: true },
    errorBody: { textContent: null },
  });

  showDashboardView(surfaces);
  expect(surfaces.loading.hidden).toBe(true);
  expect(surfaces.dashboard.hidden).toBe(false);
  expect(surfaces.errorView.hidden).toBe(true);

  showUnavailableView(surfaces, 'NO_SERVICE');
  expect(surfaces.loading.hidden).toBe(true);
  expect(surfaces.dashboard.hidden).toBe(true);
  expect(surfaces.errorView.hidden).toBe(false);
  expect(surfaces.errorBody.textContent).toBe('Allow the local service in Settings -> Extensions.');
});

test('unavailable copy covers disabled and generic failures', () => {
  const surfaces = makeSurfaces();
  showUnavailableView(surfaces, 'DISABLED');
  expect(surfaces.errorBody.textContent).toBe('Allow the local service in Settings -> Extensions.');
  showUnavailableView(surfaces, 'SOMETHING_ELSE');
  expect(surfaces.errorBody.textContent).toBe('Could not load monitoring data.');
});

test('stale snapshots are ignored by polledAt', () => {
  expect(shouldApplySnapshot(null, 100)).toBe(true);
  expect(shouldApplySnapshot(100, 100)).toBe(true);
  expect(shouldApplySnapshot(100, 101)).toBe(true);
  expect(shouldApplySnapshot(100, 99)).toBe(false);
});

function snapshotAt(polledAt: number): Snapshot {
  return {
    ok: true, error: null, polledAt, version: null, running: [],
    models: { loaded: 0, total: 0 }, waitingForModel: [], inflight: [],
    throughput: { source: 'none', decodeTps: null, promptTps: null, processing: null, deferred: null },
    totals: { input: 0, output: 0, cache: 0 }, sparkline: [], hardware: null, recent: [],
    weightsBytes: null,
  };
}

test('initial response plan renders, errors or ignores older results', () => {
  const fresh = snapshotAt(100);
  expect(planInitialResponse(null, 200, JSON.stringify(fresh))).toEqual({ action: 'render', snapshot: fresh });
  expect(planInitialResponse(null, 500, '')).toEqual({ action: 'error' });
  expect(planInitialResponse(null, 200, 'not json')).toEqual({ action: 'error' });
  expect(planInitialResponse(100, 500, '')).toEqual({ action: 'ignore' });
  expect(planInitialResponse(100, 200, 'not json')).toEqual({ action: 'ignore' });
  expect(planInitialResponse(100, 200, JSON.stringify(snapshotAt(90)))).toEqual({ action: 'ignore' });
  const newer = snapshotAt(110);
  expect(planInitialResponse(100, 200, JSON.stringify(newer))).toEqual({ action: 'render', snapshot: newer });
});

test('initial error plan shows error only when nothing rendered', () => {
  expect(planInitialError(null)).toEqual({ action: 'error' });
  expect(planInitialError(100)).toEqual({ action: 'ignore' });
});

test('malformed JSON shapes are rejected as snapshot values', () => {
  expect(isSnapshotValue(snapshotAt(1))).toBe(true);
  for (const value of [null, {}, [], 42, 'x', { polledAt: 1 }, { polledAt: 'x' }]) {
    expect(isSnapshotValue(value)).toBe(false);
  }
  for (const body of ['null', '{}', '[]', '42', '"x"', '{"polledAt":"x"}']) {
    expect(planInitialResponse(null, 200, body)).toEqual({ action: 'error' });
    expect(planInitialResponse(100, 200, body)).toEqual({ action: 'ignore' });
  }
});

test('snapshot guard accepts gpu-only hardware shape', () => {
  const gpu = { name: 'Example GPU', utilPercent: 1, memUsedBytes: 2, memTotalBytes: 3, tempC: 4, fanPercent: 5 };
  expect(isSnapshotValue({ ...snapshotAt(1), hardware: { gpu } })).toBe(true);
  expect(isSnapshotValue({ ...snapshotAt(1), hardware: { gpu: null } })).toBe(true);
  expect(isSnapshotValue({ ...snapshotAt(1), hardware: { gpu: { ...gpu, name: null } } })).toBe(true);
  expect(isSnapshotValue({ ...snapshotAt(1), hardware: { gpu: { utilPercent: 1 } } })).toBe(false);
  expect(isSnapshotValue({ ...snapshotAt(1), waitingForModel: ['gpu-monitor'] })).toBe(true);
  expect(isSnapshotValue({ ...snapshotAt(1), waitingForModel: [1] })).toBe(false);
});

test('GPU card state pauses cached readings while a monitor waits for a model', () => {
  const gpu = { name: null, utilPercent: 1, memUsedBytes: 2, memTotalBytes: 3, tempC: 4, fanPercent: 5 };
  expect(gpuCardState({ waitingForModel: ['gpu-monitor'], hardware: { gpu } })).toBe('paused');
  expect(gpuCardState({ waitingForModel: [], hardware: { gpu } })).toBe('live');
  expect(gpuCardState({ waitingForModel: [], hardware: { gpu: null } })).toBe('unavailable');
  expect(gpuCardState({ waitingForModel: [], hardware: null })).toBe('unavailable');
});

// weightsBytes is the combined on-disk size of the running models' weight files.
// The guard must accept a finite number, null, or a missing field (older snapshots), and reject any other type.
test('snapshot guard accepts weightsBytes number, null or missing', () => {
  expect(isSnapshotValue({ ...snapshotAt(1), weightsBytes: 123 })).toBe(true);
  expect(isSnapshotValue({ ...snapshotAt(1), weightsBytes: null })).toBe(true);
  expect(isSnapshotValue({ ...snapshotAt(1), weightsBytes: 'abc' })).toBe(false);
  const missing = { ...snapshotAt(1) } as Record<string, unknown>;
  delete missing.weightsBytes;
  expect(isSnapshotValue(missing)).toBe(true);
});
