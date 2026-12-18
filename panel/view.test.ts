import { expect, test } from 'bun:test';
import {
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
