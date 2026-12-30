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

// ---- lap analysis, shared by the comparison and the insights page
// Later laps also hold steering (-1 to 1), engine power in kW, and balance:
// front minus rear slip angle, so above zero the front is sliding more (understeer).
// The last column is height in metres.
export const STEER = 9, KW = 10, BAL = 11, Y = 12;

export const isClean = l => !l.rewound && !l.pit;
export const median = list => {
  const s = [...list].sort((a, b) => a - b), m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null;
};

// Corners are the places where the car clearly slows down. Each one runs from the fastest point before it to the fastest after.
const SLOWDOWN = 12; // km/h, less than this is still the same corner
export function corners(samples) {
  const out = [];
  let peak = samples[0], low = null, from = samples[0][D];
  for (const s of samples) {
    if (!low) {
      if (s[KMH] > peak[KMH]) peak = s;
      else if (s[KMH] < peak[KMH] - SLOWDOWN) low = s;
    } else if (s[KMH] < low[KMH]) low = s;
    else if (s[KMH] > low[KMH] + SLOWDOWN) {
      if (out.length) out.at(-1).to = from = peak[D];
      out.push({ from, apex: low[D] });
      low = null; peak = s;
    }
  }
  if (low) { if (out.length) out.at(-1).to = from = peak[D]; out.push({ from, apex: low[D] }); }
  if (out.length) { out[0].from = 0; out.at(-1).to = Infinity; }
  return out.map((c, i) => ({ n: i + 1, ...c }));
}

const clockAt = (lap, d) => d <= 0 ? 0 : d >= lap.samples.at(-1)[D] ? lap.time : at(lap.samples, d, T);

// How one lap took one corner, or null if that part was not recorded.
export function pass(lap, corner) {
  const s = lap.samples, end = Math.min(corner.to, s.at(-1)[D]);
  if (s[0][D] > corner.from + 20 || s.at(-1)[D] < corner.apex + 20) return null;
  let slowest = Infinity, brakeAt = null, powerAt = null, low = 0;
  const first = rowIndex(s, corner.from), last = rowIndex(s, end);
  for (let i = first; i <= last; i++) if (s[i][KMH] < slowest) { slowest = s[i][KMH]; low = i; }
  // Back through the slowing down, which can begin before `from` when this lap braked earlier than the one the corners came from.
  for (let i = low, top = slowest; i >= 0 && s[i][KMH] > top - SLOWDOWN; i--) {
    top = Math.max(top, s[i][KMH]);
    if (s[i][BRK] > 0.1) brakeAt = s[i][D];
  }
  for (let i = low; i <= last && powerAt === null; i++) if (s[i][THR] > 0.9) powerAt = s[i][D];
  return { time: clockAt(lap, corner.to) - clockAt(lap, corner.from), slowest, brakeAt, powerAt };
}

// What `mine` did differently from `other` that fits the time it lost or gained, largest first.
export function reasons(mine, other, speed = v => v, unit = 'km/h') {
  const way = Math.sign(mine.time - other.time), list = []; // 1 when mine was slower
  const add = (diff, limit, slowerSign, text) => {
    // Points far apart belong to different moments, such as a lift or a slide, not to the same braking zone.
    if (Math.abs(diff) >= limit && Math.sign(diff) === way * slowerSign && Math.abs(diff) <= 150) list.push([Math.abs(diff) / limit, text]);
  };
  const slow = mine.slowest - other.slowest, brake = mine.brakeAt - other.brakeAt, power = mine.powerAt - other.powerAt;
  add(slow, 3, -1, `${Math.round(Math.abs(speed(slow)))} ${unit} ${slow < 0 ? 'slower' : 'faster'} at the slowest point`);
  if (mine.brakeAt !== null && other.brakeAt !== null) add(brake, 8, -1, `braked ${Math.round(Math.abs(brake))} m ${brake < 0 ? 'earlier' : 'later'}`);
  if (mine.powerAt !== null && other.powerAt !== null) add(power, 10, 1, `full throttle ${Math.round(Math.abs(power))} m ${power < 0 ? 'earlier' : 'later'}`);
  return list.sort((a, b) => b[0] - a[0]).map(r => r[1]);
}

// Forza does not send its own sector times, so the lap is cut into three equal lengths.
export const thirds = lap => {
  const end = lap.samples.at(-1)[D], a = clockAt(lap, end / 3), b = clockAt(lap, end * 2 / 3);
  return [a, b - a, lap.time - b];
};

const inGear = s => s[GEAR] >= 1 && s[GEAR] <= 10;

// Typical full-throttle power for each 200 rpm: [[rpm, kW], ...]
export function powerCurve(laps) {
  const bins = new Map();
  for (const lap of laps) for (const s of lap.samples) {
    if (!(s[KW] > 0) || s[THR] < 0.98 || s[BRK] > 0 || !inGear(s)) continue;
    const k = Math.round(s[RPM] / 200) * 200;
    bins.set(k, [...bins.get(k) ?? [], s[KW]]);
  }
  return [...bins].filter(b => b[1].length >= 4).map(([rpm, kw]) => [rpm, median(kw)]).sort((a, b) => a[0] - b[0]);
}

// Revs at which the next gear starts pulling harder than the current one, averaged over the gears used.
export function shiftPoint(laps, curve) {
  if (curve.length < 6) return null;
  const ratios = new Map();
  for (const lap of laps) for (const s of lap.samples) if (inGear(s) && s[KMH] > 40 && s[THR] > 0.98) ratios.set(s[GEAR], [...ratios.get(s[GEAR]) ?? [], s[RPM] / s[KMH]]);
  const power = rpm => at(curve, rpm, 1, 0), points = [];
  for (const [gear, list] of ratios) {
    const next = ratios.get(gear + 1);
    if (list.length < 8 || !next || next.length < 8) continue;
    const drop = median(next) / median(list);
    // Never better within the revs seen: hold the gear to the top of them.
    points.push((curve.find(([rpm, kw]) => power(rpm * drop) !== null && power(rpm * drop) >= kw) ?? curve.at(-1))[0]);
  }
  return points.length ? points.reduce((a, b) => a + b) / points.length : null;
}

// Average balance while turning into, through and out of corners. Null where there is too little to judge.
export function balance(laps) {
  const parts = { entry: [], middle: [], exit: [] };
  for (const lap of laps) for (const s of lap.samples) {
    if (s[BAL] === undefined || Math.abs(s[STEER]) < 0.1 || s[KMH] < 40) continue;
    parts[s[BRK] > 0.1 ? 'entry' : s[THR] > 0.5 ? 'exit' : 'middle'].push(s[BAL]);
  }
  return Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.length < 20 ? null : v.reduce((a, b) => a + b) / v.length]));
}

// Fewest-stop plan. Fuel, wear and limit are shares of a full tank or a tyre's life.
export function racePlan({ laps, lapTime, fuel, wear, limit, pit }) {
  const stint = Math.min(fuel > 0 ? Math.floor(1 / fuel + 1e-9) : Infinity, wear > 0 ? Math.floor(limit / wear + 1e-9) : Infinity);
  if (!(laps >= 1) || !(lapTime > 0) || stint < 1) return null;
  const count = Math.max(1, Math.ceil(laps / stint));
  const stints = Array.from({ length: count }, (_, i) => Math.floor(laps / count) + (i < laps % count ? 1 : 0));
  return { stints, stint, fuel: stints.map(n => n * fuel), total: laps * lapTime + (count - 1) * pit };
}

// ---- braking coach
const STEP_M = 10, TRY_M = 5; // small on purpose: laps are saved every 5 m, and a big jump ends in the gravel

// The next braking point to aim for in one corner. `passes` run oldest to newest: [{ time, brakeAt }]
export function nextBrake(passes) {
  const middle = median(passes.map(p => p.brakeAt).filter(v => v !== null));
  if (middle === null) return null;
  // Far from the rest is a different moment, such as a slide, not another braking point.
  const list = passes.filter(p => p.brakeAt !== null && Math.abs(p.brakeAt - middle) <= 150), recent = list.slice(-5), points = recent.map(p => p.brakeAt);
  if (!list.length) return null;
  const best = list.reduce((a, b) => (b.time < a.time ? b : a)), usual = median(points), gap = best.brakeAt - usual;
  const out = { best: best.brakeAt, usual, spread: Math.max(...points) - Math.min(...points), lost: median(recent.map(p => p.time)) - best.time, mark: best.brakeAt };
  if (list.length < 3) return { ...out, kind: 'learn' };
  if (out.spread > 25) return { ...out, kind: 'steady' };
  if (Math.abs(gap) >= 5) return { ...out, kind: 'match', mark: usual + Math.max(-STEP_M, Math.min(STEP_M, gap)) };
  if (list.filter(p => p.brakeAt >= best.brakeAt + TRY_M).length >= 2) return { ...out, kind: 'hold' };
  return { ...out, kind: 'later', mark: best.brakeAt + TRY_M };
}

// Braking marks for every corner of one track and car. Only the three costliest corners change at a time; the rest keep your best point.
export function coachPlan(laps) {
  if (!laps.length) return null;
  const good = laps.filter(isClean), use = good.length ? good : laps, ref = use.reduce((a, b) => (b.time < a.time ? b : a));
  const list = corners(ref.samples).map(c => ({ ...c, slowest: at(ref.samples, c.apex, KMH), ...nextBrake(use.map(l => pass(l, c)).filter(Boolean)) }));
  const work = list.filter(c => c.kind && c.kind !== 'hold' && c.kind !== 'learn').sort((a, b) => b.lost - a.lost).slice(0, 3);
  for (const c of list) {
    c.focus = work.includes(c);
    if (c.kind && !c.focus && c.kind !== 'learn') { c.mark = c.best; c.kind = 'hold'; }
  }
  return { ref, count: good.length, corners: list };
}

// One lap joined from the quickest pass of each part of the track. `cuts` are the distances where parts meet.
// shortcut: speeds do not have to match where two laps meet, so this is a little optimistic; it needs a model of the car to do better
const BLEND = 80; // metres over which the car moves from one lap's line to the next
export function bestParts(laps, cuts) {
  const start = Math.max(...laps.map(l => l.samples[0][D])), end = Math.min(...laps.map(l => l.samples.at(-1)[D]));
  const marks = [start, ...cuts.filter(d => d > start && d < end).sort((a, b) => a - b), end], samples = [];
  let clock = 0, before = null;
  for (let i = 0; i < marks.length - 1; i++) {
    const from = marks[i], to = marks[i + 1], last = i === marks.length - 2;
    const took = l => (last ? l.time : at(l.samples, to, T)) - (i ? at(l.samples, from, T) : 0);
    const lap = laps.reduce((a, b) => (took(b) < took(a) ? b : a)), s = lap.samples, began = i ? at(s, from, T) : 0;
    for (let d = from; d < to; d += 5) {
      const row = [...s[rowIndex(s, d)]], mix = before && before !== lap ? Math.min(1, (d - from) / BLEND) : 1;
      for (const k of [KMH, THR, BRK]) row[k] = at(s, d, k);
      for (const k of [X, Z]) row[k] = at(s, d, k) * mix + (mix < 1 ? at(before.samples, d, k) * (1 - mix) : 0);
      row[D] = d; row[T] = clock + at(s, d, T) - began;
      samples.push(row);
    }
    clock += took(lap); before = lap;
  }
  return { samples, time: clock };
}
