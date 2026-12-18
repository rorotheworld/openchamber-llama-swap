import { serviceErrorCopy } from './format';

type VisibilityTarget = { hidden: boolean };
type TextTarget = { textContent: string | null };

// Show the error card and its guidance instead of the dashboard.
export function showUnavailableView(
  dashboard: VisibilityTarget,
  errorView: VisibilityTarget,
  errorBody: TextTarget,
  code?: string,
): void {
  dashboard.hidden = true;
  errorView.hidden = false;
  errorBody.textContent = serviceErrorCopy(code);
}
