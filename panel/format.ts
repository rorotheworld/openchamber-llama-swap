import { formatBytes, formatBytesPair } from '../shared/format';
import type { Hardware } from '../shared/snapshot';

export { formatBytes, formatBytesPair };

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function formatModelCount(models: { loaded: number; total: number | null }): string {
  return `Models ${models.loaded}/${models.total ?? '?'}`;
}

export type HardwareTileValues = {
  gpu: string;
  vram: string;
  vramPercent: number | null;
  temp: string;
  fan: string;
};

// Turn the latest GPU sample into the strings shown in the GPU card.
export function hardwareTileValues(hardware: Hardware | null): HardwareTileValues | null {
  if (!hardware || !hardware.gpu) return null;
  const gpu = hardware.gpu;
  const vramPercent =
    gpu.memUsedBytes !== null && gpu.memTotalBytes !== null && gpu.memTotalBytes > 0
      ? Math.max(0, Math.min(100, (gpu.memUsedBytes / gpu.memTotalBytes) * 100))
      : null;
  return {
    gpu: gpu.utilPercent !== null ? `${gpu.utilPercent.toFixed(1)}%` : '-',
    vram: formatBytesPair(gpu.memUsedBytes, gpu.memTotalBytes),
    vramPercent,
    temp: gpu.tempC !== null ? `${Math.round(gpu.tempC)} C` : '-',
    fan: gpu.fanPercent !== null ? `${Math.round(gpu.fanPercent)}%` : '-',
  };
}

// Chip label for the combined on-disk size of the loaded model weight files, or null when unknown.
export function weightsChipText(weightsBytes: number | null): string | null {
  if (weightsBytes === null) return null;
  return `Weights ${formatBytes(weightsBytes)}`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function formatRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '-';
  return `${value.toFixed(1)} tok/s`;
}

export function formatRateParts(value: number | null): { value: string; unit: string } {
  if (value === null || !Number.isFinite(value)) return { value: '-', unit: 'tok/s' };
  return { value: value.toFixed(1), unit: 'tok/s' };
}

export function statusTone(status: number): 'ok' | 'warn' | 'error' | 'neutral' {
  if (!Number.isFinite(status) || status <= 0) return 'neutral';
  if (status >= 200 && status < 300) return 'ok';
  if (status >= 400 && status < 500) return 'warn';
  if (status >= 500) return 'error';
  return 'neutral';
}

type SparkPoint = { x: number; y: number };

function sparkPoints(values: number[], width: number, height: number): SparkPoint[] {
  if (values.length === 0) return [];
  const max = Math.max(...values);
  const flat = max <= 0;
  return values.map((value, index) => ({
    x: values.length === 1 ? width / 2 : (index / (values.length - 1)) * width,
    y: flat ? height : height - (Math.max(0, value) / max) * height,
  }));
}

export function sparklinePoints(values: number[], width: number, height: number): string {
  return sparkPoints(values, width, height)
    .map((point) => `${round1(point.x)},${round1(point.y)}`)
    .join(' ');
}

export function sparklineGeometry(
  values: number[],
  width: number,
  height: number,
): { line: string; area: string; end: SparkPoint | null } {
  const points = sparkPoints(values, width, height);
  if (points.length === 0) return { line: '', area: '', end: null };

  const line = points.map((point) => `${round1(point.x)},${round1(point.y)}`).join(' ');
  const first = points[0];
  const last = points[points.length - 1];
  const area = `M${round1(first.x)},${round1(height)} L${points
    .map((point) => `${round1(point.x)},${round1(point.y)}`)
    .join(' L')} L${round1(last.x)},${round1(height)} Z`;
  return {
    line,
    area,
    end: { x: round1(last.x), y: round1(last.y) },
  };
}

export function serviceErrorCopy(code?: string): string {
  if (
    code === 'NO_SERVICE' ||
    code === 'DISABLED' ||
    code === 'SERVICE_FAILED' ||
    code === 'REQUEST_FAILED'
  ) {
    return 'Allow the local service in Settings -> Extensions.';
  }
  return 'Could not load monitoring data.';
}
