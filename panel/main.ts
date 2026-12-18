import { connectHost, HostRequestError } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import type { RecentRequest, Snapshot } from '../shared/snapshot';
import {
  formatBytes,
  formatDuration,
  formatModelCount,
  formatRate,
  hardwareTileValues,
  sparklinePoints,
} from './format';
import {
  planInitialError,
  planInitialResponse,
  showDashboardView,
  showLoadingView,
  showUnavailableView,
  shouldApplySnapshot,
} from './view';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('Missing #root element');

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

type Tile = {
  root: HTMLDivElement;
  value: HTMLDivElement;
  sub: HTMLDivElement | null;
};

function makeTile(labelText: string, withSub = false): Tile {
  const tileRoot = el('div', 'tile');
  const label = el('div', 'tile-label', labelText);
  const value = el('div', 'tile-value', '-');
  tileRoot.append(label, value);
  let sub: HTMLDivElement | null = null;
  if (withSub) {
    sub = el('div', 'tile-sub', '');
    tileRoot.append(sub);
  }
  return { root: tileRoot, value, sub };
}

function formatTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (!timestamp || Number.isNaN(date.getTime())) return timestamp || '-';
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

// Shown until the first snapshot renders or the initial request fails.
const loadingView = el('div', 'page');
const loadingCard = el('section', 'card');
loadingCard.append(
  el('div', 'title', 'llama-swap Monitor'),
  el('div', 'empty', 'Connecting...'),
);
loadingView.append(loadingCard);

// Error view shown when the local service has not been approved or started.
const errorView = el('div', 'page');
errorView.hidden = true;
const errorCard = el('section', 'card error-card');
errorCard.append(el('div', 'title', 'Monitor unavailable'));
const errorBody = el('div', 'empty', '');
errorCard.append(errorBody);
errorView.append(errorCard);

// Main dashboard. Every value below is written with textContent, never innerHTML.
const dashboard = el('div', 'page');
dashboard.hidden = true;

const errorLine = el('div', 'error-line');
errorLine.hidden = true;
dashboard.append(errorLine);

const header = el('div', 'header');
const titleWrap = el('div', 'title');
const stateDot = el('span', 'state-dot');
const titleText = el('span', '', 'llama-swap');
titleWrap.append(stateDot, titleText);
const modelsText = el('div', 'summary', 'Models 0/0');
header.append(titleWrap, modelsText);
dashboard.append(header);

const runningLine = el('div', 'summary', 'No model loaded');
dashboard.append(runningLine);

const liveCard = el('section', 'card');
liveCard.append(el('h2', '', 'Live now'));
const liveList = el('div', 'live-list');
const liveEmpty = el('div', 'empty', 'Nothing in flight');
const waitingLine = el('div', 'summary', '');
waitingLine.hidden = true;
liveCard.append(liveList, liveEmpty, waitingLine);
dashboard.append(liveCard);

const throughputCard = el('section', 'card');
throughputCard.append(el('h2', '', 'Throughput'));
const throughputTiles = el('div', 'tiles');
const decodeTile = makeTile('Decode', true);
const promptTile = makeTile('Prompt', true);
const processingTile = makeTile('Processing');
const deferredTile = makeTile('Deferred');
throughputTiles.append(
  decodeTile.root,
  promptTile.root,
  processingTile.root,
  deferredTile.root,
);
throughputCard.append(throughputTiles);

const sparkSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
sparkSvg.setAttribute('class', 'sparkline');
sparkSvg.setAttribute('viewBox', '0 0 240 36');
sparkSvg.setAttribute('preserveAspectRatio', 'none');
sparkSvg.style.display = 'none';
const sparkLine = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
sparkLine.setAttribute('fill', 'none');
sparkLine.setAttribute('stroke', 'currentColor');
sparkLine.setAttribute('stroke-width', '1.5');
sparkLine.setAttribute('vector-effect', 'non-scaling-stroke');
sparkLine.setAttribute('points', '');
sparkSvg.append(sparkLine);
throughputCard.append(sparkSvg);

const totalsRow = el('div', 'totals');
const totalInValue = el('span', 'mono', '0');
const totalOutValue = el('span', 'mono', '0');
const totalCacheValue = el('span', 'mono', '0');
const totalIn = el('span');
totalIn.append('In ', totalInValue);
const totalOut = el('span');
totalOut.append('Out ', totalOutValue);
const totalCache = el('span');
totalCache.append('Cache ', totalCacheValue);
totalsRow.append(totalIn, totalOut, totalCache);
throughputCard.append(totalsRow);
dashboard.append(throughputCard);

const hardwareCard = el('section', 'card');
hardwareCard.append(el('h2', '', 'Hardware'));
const hardwareEmpty = el('div', 'empty', 'Hardware data unavailable');
const hardwareTiles = el('div', 'tiles');
const gpuTile = makeTile('GPU');
const vramTile = makeTile('VRAM');
const tempTile = makeTile('GPU temp');
const fanTile = makeTile('GPU fan');
const cpuTile = makeTile('CPU');
const ramTile = makeTile('RAM');
hardwareTiles.append(
  gpuTile.root,
  vramTile.root,
  tempTile.root,
  fanTile.root,
  cpuTile.root,
  ramTile.root,
);
hardwareCard.append(hardwareTiles, hardwareEmpty);
dashboard.append(hardwareCard);

const recentCard = el('section', 'card');
recentCard.append(el('h2', '', 'Recent requests'));
const recentWrap = el('div', 'recent-wrap');
const recentTable = el('table', 'recent');
const recentHead = el('thead');
const headRow = el('tr');
for (const label of ['Time', 'Model', 'Task', 'Tokens', 'tok/s', 'Duration', 'Status']) {
  headRow.append(el('th', '', label));
}
recentHead.append(headRow);
const recentBody = el('tbody');
recentTable.append(recentHead, recentBody);
recentWrap.append(recentTable);
const recentEmpty = el('div', 'empty', 'No requests yet');
recentCard.append(recentWrap, recentEmpty);
dashboard.append(recentCard);

root.append(loadingView, errorView, dashboard);

const surfaces = {
  loading: loadingView,
  dashboard,
  errorView,
  errorBody,
};
showLoadingView(surfaces);

const numberFormat = new Intl.NumberFormat();
let lastRenderedPolledAt: number | null = null;

function showUnavailable(code?: string): void {
  showUnavailableView(surfaces, code);
}

function renderHardware(snapshot: Snapshot): void {
  const values = hardwareTileValues(snapshot.hardware);
  if (!values) {
    hardwareEmpty.hidden = false;
    hardwareTiles.hidden = true;
    return;
  }

  hardwareEmpty.hidden = true;
  hardwareTiles.hidden = false;
  gpuTile.value.textContent = values.gpu;
  vramTile.value.textContent = values.vram;
  tempTile.value.textContent = values.temp;
  fanTile.value.textContent = values.fan;
  cpuTile.value.textContent = values.cpu;
  ramTile.value.textContent = values.ram;
}

function renderRecent(recent: RecentRequest[]): void {
  recentBody.replaceChildren();
  const rows = recent.slice(0, 12);
  for (const item of rows) {
    const row = el('tr');
    const cells = [
      formatTime(item.timestamp),
      item.model || '-',
      item.task || '-',
      `${item.inputTokens} -> ${item.outputTokens}`,
      formatRate(item.decodeTps),
      formatDuration(item.durationMs),
      item.status ? String(item.status) : '-',
    ];
    for (const text of cells) row.append(el('td', '', text));
    recentBody.append(row);
  }
  recentWrap.hidden = rows.length === 0;
  recentEmpty.hidden = rows.length > 0;
}

function renderSnapshot(snapshot: Snapshot): void {
  if (!shouldApplySnapshot(lastRenderedPolledAt, snapshot.polledAt)) return;
  lastRenderedPolledAt = snapshot.polledAt;
  showDashboardView(surfaces);

  if (snapshot.ok) {
    stateDot.className = 'state-dot ok';
    titleText.textContent = snapshot.version ? `llama-swap ${snapshot.version}` : 'llama-swap';
  } else {
    stateDot.className = 'state-dot error';
    titleText.textContent = 'llama-swap unreachable';
  }

  const message = snapshot.error ?? (snapshot.ok ? '' : 'llama-swap is not reachable');
  errorLine.hidden = message === '';
  errorLine.textContent = message;

  modelsText.textContent = formatModelCount(snapshot.models);
  runningLine.textContent =
    snapshot.running.length > 0
      ? `Running: ${snapshot.running
          .map((item) => (item.state ? `${item.model} (${item.state})` : item.model))
          .join(', ')}`
      : 'No model loaded';

  liveList.replaceChildren();
  for (const item of snapshot.inflight) {
    const row = el('div', 'live-row');
    row.append(
      el('span', 'live-model', item.model || '-'),
      el('span', 'mono', `${item.method} ${item.path}`.trim()),
      el('span', 'mono live-meta', formatDuration(item.elapsedMs)),
      el('span', 'mono live-meta', formatBytes(item.respBytes)),
    );
    liveList.append(row);
  }
  liveEmpty.hidden = snapshot.inflight.length > 0;
  waitingLine.hidden = snapshot.waiting <= 0;
  if (snapshot.waiting > 0) waitingLine.textContent = `${snapshot.waiting} waiting`;

  const sourceLabel =
    snapshot.throughput.source === 'metrics'
      ? 'Live'
      : snapshot.throughput.source === 'activity'
        ? 'Last request'
        : 'No data';
  decodeTile.value.textContent = formatRate(snapshot.throughput.decodeTps);
  promptTile.value.textContent = formatRate(snapshot.throughput.promptTps);
  if (decodeTile.sub) decodeTile.sub.textContent = sourceLabel;
  if (promptTile.sub) promptTile.sub.textContent = sourceLabel;
  processingTile.value.textContent =
    snapshot.throughput.processing === null ? '-' : String(snapshot.throughput.processing);
  deferredTile.value.textContent =
    snapshot.throughput.deferred === null ? '-' : String(snapshot.throughput.deferred);

  const points = sparklinePoints(snapshot.sparkline, 240, 36);
  sparkLine.setAttribute('points', points);
  sparkSvg.style.display = points ? 'block' : 'none';

  totalInValue.textContent = numberFormat.format(snapshot.totals.input);
  totalOutValue.textContent = numberFormat.format(snapshot.totals.output);
  totalCacheValue.textContent = numberFormat.format(snapshot.totals.cache);

  renderHardware(snapshot);
  renderRecent(snapshot.recent);
}

function errorCode(error: unknown): string | undefined {
  if (error instanceof HostRequestError) return error.code;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

async function loadInitial(): Promise<void> {
  try {
    const response = await host.serviceRequest({ method: 'GET', path: '/snapshot' });
    const plan = planInitialResponse(lastRenderedPolledAt, response.status, response.body);
    if (plan.action === 'render') renderSnapshot(plan.snapshot);
    else if (plan.action === 'error') showUnavailable();
  } catch (error) {
    const plan = planInitialError(lastRenderedPolledAt);
    if (plan.action === 'error') showUnavailable(errorCode(error));
  }
}

host.onReady((context) => {
  applyHostReady(context, document.documentElement);
});

host.onServiceEvent(({ topic, data }) => {
  if (topic === 'snapshot' && typeof data === 'object' && data !== null) {
    renderSnapshot(data as Snapshot);
  }
});

void loadInitial();
window.addEventListener('beforeunload', () => host.dispose());
