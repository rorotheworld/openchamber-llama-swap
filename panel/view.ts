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
