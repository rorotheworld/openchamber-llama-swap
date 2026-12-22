// Format two byte values in one shared unit so paired readouts never wrap mid-value.
export function formatBytesPair(used: number | null, total: number | null): string {
  if (
    used === null ||
    total === null ||
    !Number.isFinite(used) ||
    !Number.isFinite(total) ||
    used < 0 ||
    total <= 0
  ) {
    return '-';
  }
  const max = Math.max(used, total);
  if (max < 1024) return `${Math.round(used)} / ${Math.round(total)} B`;

  const units = ['KB', 'MB', 'GB', 'TB'];
  let usedScaled = used;
  let totalScaled = total;
  let unit = units[units.length - 1];
  for (let index = 0; index < units.length; index += 1) {
    usedScaled /= 1024;
    totalScaled /= 1024;
    unit = units[index];
    if (Math.max(usedScaled, totalScaled) < 1024 || index === units.length - 1) break;
  }
  return `${usedScaled.toFixed(1)} / ${totalScaled.toFixed(1)} ${unit}`;
}

// Format one byte value with the largest unit that keeps the number below 1024.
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
