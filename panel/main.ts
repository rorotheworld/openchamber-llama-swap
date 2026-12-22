import { connectHost, HostRequestError } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import type { RecentRequest, Snapshot } from '../shared/snapshot';
import {
  formatBytes,
  formatDuration,
  formatModelCount,
  formatRate,
  formatRateParts,
  hardwareTileValues,
  sparklineGeometry,
  statusTone,
  weightsChipText,
} from './format';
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

function svgEl(tag: string): SVGElement {
  return document.createElementNS('http://www.w3.org/2000/svg', tag);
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

const topline = el('div', 'topline');
const brand = el('div', 'brand');
const stateDot = el('span', 'dot idle');
const brandText = el('span', '', 'llama-swap');
const brandVersion = el('span', 'muted mono', '');
brand.append(stateDot, brandText, brandVersion);
const modelsText = el('span', 'meta', 'Models 0/0');
topline.append(brand, modelsText);
dashboard.append(topline);

const hero = el('div', 'hero');
const heroTitle = el('div', 'hero-title', 'No model loaded');
const heroSub = el('div', 'subline', '');
hero.append(heroTitle, heroSub);
dashboard.append(hero);

const liveStrip = el('section', 'strip');
const liveMain = el('div', 'live-main');
const liveIdle = el('span', 'strip-left');
const liveIdleDot = el('span', 'dot idle');
const liveEmpty = el('span', '', 'Nothing in flight');
liveIdle.append(liveIdleDot, liveEmpty);
const liveList = el('div', 'live-list');
liveList.hidden = true;
liveMain.append(liveIdle, liveList);
liveStrip.append(liveMain);
dashboard.append(liveStrip);

const throughputCard = el('section', 'card');
const throughputHead = el('div', 'sechead');
const sourcePill = el('span', 'pill', '');
throughputHead.append(el('h2', '', 'Throughput'), sourcePill);
throughputCard.append(throughputHead);

const metricRow = el('div', 'metric-row');
const metricMain = el('div', 'metric-main');
const decodeLine = el('div', 'big-line');
const decodeValue = el('span', 'big', '-');
const decodeUnit = el('span', 'unit', 'tok/s');
decodeLine.append(decodeValue, decodeUnit);
metricMain.append(decodeLine, el('div', 'label', 'Decode tok/s'));

const metricSide = el('div', 'metric-side');
const promptLine = el('div', 'mid-line');
const promptValue = el('span', 'mid', '-');
const promptUnit = el('span', 'unit', 'tok/s');
promptLine.append(promptValue, promptUnit);
metricSide.append(promptLine, el('div', 'label', 'Prompt'));
metricRow.append(metricMain, metricSide);
throughputCard.append(metricRow);

const chartBox = el('div', 'chart');
const sparkSvg = svgEl('svg');
sparkSvg.setAttribute('class', 'spark-svg');
sparkSvg.setAttribute('viewBox', '0 0 300 54');
sparkSvg.setAttribute('preserveAspectRatio', 'none');
sparkSvg.style.display = 'none';
const sparkDefs = svgEl('defs');
const sparkGradient = svgEl('linearGradient');
sparkGradient.setAttribute('id', 'sparkFill');
sparkGradient.setAttribute('x1', '0');
sparkGradient.setAttribute('y1', '0');
sparkGradient.setAttribute('x2', '0');
sparkGradient.setAttribute('y2', '1');
const sparkStopTop = svgEl('stop');
sparkStopTop.setAttribute('offset', '0');
sparkStopTop.setAttribute('class', 'spark-stop');
sparkStopTop.setAttribute('stop-opacity', '0.24');
const sparkStopBottom = svgEl('stop');
sparkStopBottom.setAttribute('offset', '1');
sparkStopBottom.setAttribute('class', 'spark-stop');
sparkStopBottom.setAttribute('stop-opacity', '0');
sparkGradient.append(sparkStopTop, sparkStopBottom);
sparkDefs.append(sparkGradient);
const sparkArea = svgEl('path');
sparkArea.setAttribute('class', 'spark-area');
sparkArea.setAttribute('d', '');
const sparkLine = svgEl('polyline');
sparkLine.setAttribute('class', 'spark-line');
sparkLine.setAttribute('points', '');
const sparkDot = svgEl('circle');
sparkDot.setAttribute('class', 'spark-dot');
sparkDot.setAttribute('r', '2.6');
sparkDot.setAttribute('display', 'none');
sparkSvg.append(sparkDefs, sparkArea, sparkLine, sparkDot);
const chartEmpty = el('div', 'chart-empty', 'No decode samples yet');
chartBox.append(sparkSvg, chartEmpty);
const chartMeta = el('div', 'chart-meta');
const chartMetaLeft = el('span', '', 'Recent decode tok/s');
const chartMetaRight = el('span', '', '');
chartMeta.append(chartMetaLeft, chartMetaRight);
chartBox.append(chartMeta);
throughputCard.append(chartBox);

const miniMeta = el('div', 'mini-meta');
const processingMeta = el('span');
const processingValue = el('b', '', '-');
processingMeta.append('Processing ', processingValue);
const deferredMeta = el('span');
const deferredValue = el('b', '', '-');
deferredMeta.append('Deferred ', deferredValue);
miniMeta.append(processingMeta, deferredMeta);
throughputCard.append(miniMeta);

const totalsRow = el('div', 'totals');
const totalInValue = el('b', '', '0');
const totalOutValue = el('b', '', '0');
const totalCacheValue = el('b', '', '0');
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
const hardwareHead = el('div', 'sechead');
const gpuName = el('span', 'muted small', '');
gpuName.hidden = true;
hardwareHead.append(el('h2', '', 'GPU'), gpuName);
const hardwareEmpty = el('div', 'empty', 'GPU data unavailable');
hardwareEmpty.hidden = true;
const gpuPaused = el('div', 'paused');
gpuPaused.hidden = true;
const gpuPausedText = el('div');
gpuPausedText.append(
  el('div', 'paused-title', 'GPU monitor paused'),
  el('div', 'paused-sub', 'Stats resume when a request loads a model.'),
);
gpuPaused.append(el('span', 'dot warn'), gpuPausedText);
const hardwareBody = el('div', 'gpu-body');
const gpuTop = el('div', 'gpu-top');
const gpuUtilBlock = el('div');
const gpuUtil = el('div', 'big2', '-');
gpuUtilBlock.append(gpuUtil, el('div', 'label', 'Utilization'));
const vramBlock = el('div', 'vram');
const vramLine = el('div', 'vram-line');
const vramValue = el('span', 'v mono', '-');
vramLine.append(el('span', 'label', 'VRAM'), vramValue);
const vramBar = el('div', 'bar');
const vramBarFill = el('span');
vramBarFill.style.width = '0%';
vramBar.append(vramBarFill);
vramBlock.append(vramBar, vramLine);
gpuTop.append(gpuUtilBlock, vramBlock);
const chips = el('div', 'chips');
const tempChip = el('span', 'chip');
const tempChipValue = el('b', '', '-');
tempChip.append('Temp ', tempChipValue);
const fanChip = el('span', 'chip');
const fanChipValue = el('b', '', '-');
fanChip.append('Fan ', fanChipValue);
// Weights chip shows the combined on-disk size of loaded model files; hidden when unknown.
const weightsChip = el('span', 'chip');
weightsChip.title = 'Combined size of loaded model files on disk. Not VRAM usage.';
weightsChip.hidden = true;
chips.append(tempChip, fanChip, weightsChip);
hardwareBody.append(gpuTop, chips);
hardwareCard.append(hardwareHead, hardwareEmpty, gpuPaused, hardwareBody);
dashboard.append(hardwareCard);

const recentCard = el('section', 'card');
const recentHead = el('div', 'sechead');
const recentCount = el('span', 'muted small', '');
recentCount.hidden = true;
recentHead.append(el('h2', '', 'Recent requests'), recentCount);
const recentList = el('div', 'req-list');
const recentEmpty = el('div', 'empty', 'No requests yet');
recentCard.append(recentHead, recentList, recentEmpty);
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

function renderLive(snapshot: Snapshot): void {
  const active = snapshot.inflight.length > 0;
  liveStrip.className = active ? 'strip active' : 'strip';
  liveIdle.hidden = active;
  liveList.hidden = !active;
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
}

function renderThroughput(snapshot: Snapshot): void {
  const source = snapshot.throughput.source;
  sourcePill.textContent =
    source === 'metrics' ? 'Live' : source === 'activity' ? 'Last request' : 'No data';
  sourcePill.className = source === 'metrics' ? 'pill ok' : 'pill';

  const decode = formatRateParts(snapshot.throughput.decodeTps);
  decodeValue.textContent = decode.value;
  decodeUnit.textContent = decode.unit;
  decodeUnit.hidden = decode.value === '-';

  const prompt = formatRateParts(snapshot.throughput.promptTps);
  promptValue.textContent = prompt.value;
  promptUnit.textContent = prompt.unit;
  promptUnit.hidden = prompt.value === '-';

  processingValue.textContent =
    snapshot.throughput.processing === null ? '-' : String(snapshot.throughput.processing);
  deferredValue.textContent =
    snapshot.throughput.deferred === null ? '-' : String(snapshot.throughput.deferred);

  const geometry = sparklineGeometry(snapshot.sparkline, 296, 48);
  const hasSamples = snapshot.sparkline.length > 0;
  chartMetaLeft.textContent = !hasSamples
    ? 'Decode tok/s'
    : source === 'metrics'
      ? 'Live decode tok/s'
      : 'Recent request decode';
  sparkSvg.style.display = hasSamples ? 'block' : 'none';
  chartEmpty.hidden = hasSamples;
  sparkArea.setAttribute('d', geometry.area);
  sparkLine.setAttribute('points', geometry.line);
  if (geometry.end) {
    sparkDot.setAttribute('cx', String(geometry.end.x));
    sparkDot.setAttribute('cy', String(geometry.end.y));
    sparkDot.removeAttribute('display');
  } else {
    sparkDot.setAttribute('display', 'none');
  }
  chartMetaRight.textContent = hasSamples
    ? `${snapshot.sparkline.length} sample${snapshot.sparkline.length === 1 ? '' : 's'}`
    : '';

  totalInValue.textContent = numberFormat.format(snapshot.totals.input);
  totalOutValue.textContent = numberFormat.format(snapshot.totals.output);
  totalCacheValue.textContent = numberFormat.format(snapshot.totals.cache);
}

function renderHardware(snapshot: Snapshot): void {
  const name = snapshot.hardware?.gpu?.name?.trim() ?? '';
  gpuName.textContent = name;
  gpuName.hidden = name === '';

  const state = gpuCardState(snapshot);
  if (state === 'paused') {
    hardwareEmpty.hidden = true;
    gpuPaused.hidden = false;
    hardwareBody.hidden = true;
    return;
  }
  gpuPaused.hidden = true;

  const values = state === 'live' ? hardwareTileValues(snapshot.hardware) : null;
  if (!values) {
    hardwareEmpty.hidden = false;
    hardwareBody.hidden = true;
    return;
  }

  hardwareEmpty.hidden = true;
  hardwareBody.hidden = false;
  gpuUtil.textContent = values.gpu;
  vramValue.textContent = values.vram;
  vramBar.hidden = values.vramPercent === null;
  vramBarFill.style.width = values.vramPercent !== null ? `${values.vramPercent}%` : '0%';
  tempChipValue.textContent = values.temp;
  fanChipValue.textContent = values.fan;
  const weightsText = weightsChipText(snapshot.weightsBytes);
  weightsChip.hidden = weightsText === null;
  weightsChip.textContent = weightsText ?? '';
}

function renderRecent(recent: RecentRequest[]): void {
  recentList.replaceChildren();
  const rows = recent.slice(0, 12);
  for (const item of rows) {
    const row = el('div', 'req');
    const top = el('div', 'req-top');
    top.append(
      el('span', 'time mono', formatTime(item.timestamp)),
      el('span', 'model', item.model || '-'),
    );
    const tone = statusTone(item.status);
    top.append(
      el('span', tone === 'neutral' ? 'pill' : `pill ${tone}`, item.status ? String(item.status) : '-'),
    );
    const sub = el('div', 'req-sub');
    sub.append(
      el('span', '', `${item.inputTokens} → ${item.outputTokens} tokens`),
      el('span', '', item.task || '-'),
      el('span', item.decodeTps !== null ? 'tps' : '', formatRate(item.decodeTps)),
      el('span', '', formatDuration(item.durationMs)),
    );
    row.append(top, sub);
    recentList.append(row);
  }
  recentList.hidden = rows.length === 0;
  recentEmpty.hidden = rows.length > 0;
  recentCount.hidden = rows.length === 0;
  recentCount.textContent = rows.length > 0 ? `${rows.length} shown` : '';
}

function renderSnapshot(snapshot: Snapshot): void {
  if (!shouldApplySnapshot(lastRenderedPolledAt, snapshot.polledAt)) return;
  lastRenderedPolledAt = snapshot.polledAt;
  showDashboardView(surfaces);

  if (snapshot.ok) {
    stateDot.className = 'dot ok';
    brandVersion.hidden = !snapshot.version;
    brandVersion.textContent = snapshot.version ?? '';
  } else {
    stateDot.className = 'dot error';
    brandVersion.hidden = true;
    brandVersion.textContent = '';
  }

  const message = snapshot.error ?? (snapshot.ok ? '' : 'llama-swap is not reachable');
  errorLine.hidden = message === '';
  errorLine.textContent = message;
  modelsText.textContent = formatModelCount(snapshot.models);

  if (!snapshot.ok) {
    heroTitle.textContent = 'llama-swap unreachable';
    heroSub.textContent = '';
  } else if (snapshot.running.length > 0) {
    heroTitle.textContent = snapshot.running.map((item) => item.model || 'model').join(', ');
    const states = [...new Set(snapshot.running.map((item) => item.state).filter(Boolean))];
    heroSub.textContent = states.length > 0 ? `Running · ${states.join(', ')}` : 'Running';
  } else {
    heroTitle.textContent = 'No model loaded';
    heroSub.textContent = 'Idle';
  }

  renderLive(snapshot);
  renderThroughput(snapshot);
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
  if (topic === 'snapshot' && isSnapshotValue(data)) {
    renderSnapshot(data);
  }
});

void loadInitial();
window.addEventListener('beforeunload', () => host.dispose());
