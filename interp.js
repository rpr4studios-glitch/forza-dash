// Lap samples are rows of [distance m, time s, km/h, throttle 0-1, brake 0-1, gear, x, z, rpm].
// Laps saved before the replay page existed have no rpm.
export const D = 0, T = 1, KMH = 2, THR = 3, BRK = 4, GEAR = 5, X = 6, Z = 7, RPM = 8;

// Row at or before `v` in column `key` (distance or time; both only ever rise).
export function rowIndex(samples, v, key = D) {
  let lo = 0, hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid][key] <= v) lo = mid; else hi = mid;
  }
  return lo;
}

// Value of column `col` where `key` equals `v`, or null outside the lap.
export function at(samples, v, col, key = D) {
  if (!samples.length || v < samples[0][key] || v > samples.at(-1)[key]) return null;
  const i = rowIndex(samples, v, key), a = samples[i], b = samples[i + 1] ?? a;
  const span = b[key] - a[key];
  return span ? a[col] + (b[col] - a[col]) * (v - a[key]) / span : a[col];
}
