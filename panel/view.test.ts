import { expect, test } from 'bun:test';
import { showUnavailableView } from './view';

test('shows guidance when the local service is missing or disabled', () => {
  for (const code of ['NO_SERVICE', 'DISABLED', 'SERVICE_FAILED', 'REQUEST_FAILED']) {
    const dashboard = { hidden: false };
    const errorView = { hidden: true };
    const errorBody = { textContent: null as string | null };
    showUnavailableView(dashboard, errorView, errorBody, code);
    expect(dashboard.hidden).toBe(true);
    expect(errorView.hidden).toBe(false);
    expect(errorBody.textContent).toBe('Allow the local service in Settings -> Extensions.');
  }
});

test('shows generic monitoring copy for other failures', () => {
  const dashboard = { hidden: false };
  const errorView = { hidden: true };
  const errorBody = { textContent: null as string | null };
  showUnavailableView(dashboard, errorView, errorBody, 'SOMETHING_ELSE');
  expect(dashboard.hidden).toBe(true);
  expect(errorView.hidden).toBe(false);
  expect(errorBody.textContent).toBe('Could not load monitoring data.');
});
