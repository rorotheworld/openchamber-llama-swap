import type { Snapshot } from '../shared/snapshot';
import { serviceErrorCopy } from './format';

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

  let snapshot: Snapshot;
  try {
    snapshot = JSON.parse(body) as Snapshot;
  } catch {
    return lastPolledAt === null ? { action: 'error' } : { action: 'ignore' };
  }

  if (!shouldApplySnapshot(lastPolledAt, snapshot.polledAt)) {
    return { action: 'ignore' };
  }
  return { action: 'render', snapshot };
}

// Decide what to do when the first GET /snapshot request throws.
export function planInitialError(lastPolledAt: number | null): InitialLoadPlan {
  return lastPolledAt === null ? { action: 'error' } : { action: 'ignore' };
}
