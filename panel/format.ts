function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function formatBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return '-';
  if (value < 1024) return `${Math.round(value)} B`;

  const units = ['KB', 'MB', 'GB', 'TB'];
  let scaled = value;
  let unit = units[units.length - 1];
  for (let index = 0; index < units.length; index += 1) {
    scaled /= 1024;
    unit = units[index];
    if (scaled < 1024 || index === units.length - 1) break;
  }
  return `${scaled.toFixed(1)} ${unit}`;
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

export function sparklinePoints(values: number[], width: number, height: number): string {
  if (values.length === 0) return '';

  const min = Math.min(...values);
  const max = Math.max(...values);
  const flat = max === min || max <= 0;
  const span = max - min;

  return values
    .map((value, index) => {
      const x = values.length === 1 ? width / 2 : (index / (values.length - 1)) * width;
      const y = flat ? height : height - ((value - min) / span) * height;
      return `${round1(x)},${round1(y)}`;
    })
    .join(' ');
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
