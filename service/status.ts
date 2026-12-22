import type { GuestStatusChip, GuestStatusView } from '@openchamber/sdk';
import { formatBytes, formatBytesPair } from '../shared/format';
import type { Snapshot } from '../shared/snapshot';

function capitalize(value: string): string {
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}

function modelStateText(running: Snapshot['running']): string {
  const states = [...new Set(running.map((item) => item.state).filter(Boolean))];
  return states.length > 0 ? states.map(capitalize).join(', ') : 'Running';
}

function modelValue(running: Snapshot['running']): string {
  const names = running.map((item) => item.model || 'model');
  if (names.length === 0) return '';
  if (names.length === 1) return clip(names[0], 80);
  const suffix = ` +${names.length - 1} more`;
  const room = 80 - suffix.length;
  const first = room > 0 ? clip(names[0], room) : '';
  return clip(`${first}${suffix}`, 80);
}

function modelCountText(models: Snapshot['models']): string {
  // Compact "loaded/total" keeps the Work Status row readable at narrow widths.
  const total = models.total === null ? '?' : String(models.total);
  return `${models.loaded}/${total}`;
}

function rateValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '-';
  return `${value.toFixed(1)} tok/s`;
}

type LineRow = Extract<GuestStatusView['rows'][number], { kind: 'line' }>;

function gpuRow(snapshot: Snapshot): LineRow {
  if (!snapshot.ok) {
    return {
      kind: 'line',
      id: 'gpu',
      label: 'GPU',
      dot: 'muted',
      value: 'Unavailable',
      valueTone: 'muted',
    };
  }
  if (snapshot.waitingForModel.length > 0) {
    return {
      kind: 'line',
      id: 'gpu',
      label: 'GPU',
      dot: 'warning',
      content: { kind: 'text', text: 'Paused until loaded', tone: 'warning' },
      tooltip: 'GPU monitor paused until a model loads',
      value: '-',
      valueTone: 'muted',
    };
  }

  const gpu = snapshot.hardware?.gpu ?? null;
  if (!gpu) {
    return {
      kind: 'line',
      id: 'gpu',
      label: 'GPU',
      dot: 'muted',
      value: 'Unavailable',
      valueTone: 'muted',
    };
  }

  const util = gpu.utilPercent !== null ? `${gpu.utilPercent.toFixed(1)}%` : null;
  const vram = formatBytesPair(gpu.memUsedBytes, gpu.memTotalBytes);
  const base = util && vram !== '-' ? `${util} · ${vram}` : util ?? (vram !== '-' ? vram : '-');
  // Append the combined weight file size when known, using the same separator as the other parts.
  const weights = snapshot.weightsBytes !== null ? formatBytes(snapshot.weightsBytes) : null;
  const value = weights === null ? base : base === '-' ? weights : `${base} · ${weights}`;
  const vramPercent =
    gpu.memUsedBytes !== null && gpu.memTotalBytes !== null && gpu.memTotalBytes > 0
      ? Math.max(0, Math.min(100, (gpu.memUsedBytes / gpu.memTotalBytes) * 100))
      : null;

  const row: LineRow = {
    kind: 'line',
    id: 'gpu',
    label: 'GPU',
    value,
  };
  if (vramPercent !== null) {
    row.content = { kind: 'bar', value: Math.round(vramPercent), tone: 'accent' };
  }
  if (util === null && vram === '-') row.valueTone = 'muted';
  return row;
}

export function buildStatusView(snapshot: Snapshot): GuestStatusView {
  const rows: GuestStatusView['rows'] = [];

  if (!snapshot.ok) {
    rows.push({
      kind: 'line',
      id: 'model',
      label: 'Model',
      dot: 'error',
      value: 'Unreachable',
      valueTone: 'error',
    });
  } else if (snapshot.running.length > 0) {
    rows.push({
      kind: 'line',
      id: 'model',
      label: 'Model',
      dot: 'success',
      content: {
        kind: 'text',
        text: clip(`${modelStateText(snapshot.running)} · ${modelCountText(snapshot.models)}`, 200),
      },
      value: modelValue(snapshot.running),
    });
  } else {
    rows.push({
      kind: 'line',
      id: 'model',
      label: 'Model',
      dot: 'muted',
      content: {
        kind: 'text',
        text: clip(`Idle · ${modelCountText(snapshot.models)}`, 200),
      },
      value: 'No model loaded',
      valueTone: 'muted',
    });
  }

  const chartValues = snapshot.sparkline.slice(-120);
  const hasSamples = snapshot.ok && chartValues.length > 0;
  const throughputRow: LineRow = {
    kind: 'line',
    id: 'throughput',
    label: 'Throughput',
    value: hasSamples ? rateValue(snapshot.throughput.decodeTps) : '-',
  };
  if (hasSamples) {
    throughputRow.content = {
      kind: 'chart',
      values: chartValues,
      max: Math.max(1, ...chartValues),
      ...(snapshot.throughput.source === 'metrics' ? { step: 2 } : {}),
      tone: 'accent',
    };
  }
  if (throughputRow.value === '-') throughputRow.valueTone = 'muted';
  rows.push(throughputRow);

  rows.push(gpuRow(snapshot));

  const chips: GuestStatusChip[] = [];
  if (snapshot.inflight.length > 0) {
    chips.push({ id: 'inflight', label: `${snapshot.inflight.length} in flight`, tone: 'info' });
  }
  if (snapshot.throughput.processing !== null && snapshot.throughput.processing > 0) {
    chips.push({
      id: 'processing',
      label: `${snapshot.throughput.processing} processing`,
      tone: 'accent',
    });
  }
  if (snapshot.throughput.deferred !== null && snapshot.throughput.deferred > 0) {
    chips.push({
      id: 'deferred',
      label: `${snapshot.throughput.deferred} deferred`,
      tone: 'warning',
    });
  }
  if (chips.length > 0) {
    rows.push({
      kind: 'line',
      id: 'requests',
      label: 'Requests',
      content: { kind: 'chips', chips },
    });
  }

  return { rows };
}
