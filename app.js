import { at, rowIndex, D, T, KMH, THR, BRK, GEAR, X, Z, RPM } from './interp.js';

const $ = id => document.getElementById(id);
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const color = Object.fromEntries(['ink', 'dim', 'line', 'good', 'bad', 'warn', 'a', 'b'].map(n => [n, css(`--${n}`)]));
const store = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const stored = k => { try { return localStorage.getItem(k); } catch { return null; } };
const time = s => s > 0 ? `${Math.floor(Math.round(s * 1000) / 60000)}:${((Math.round(s * 1000) % 60000) / 1000).toFixed(3).padStart(6, '0')}` : '–';
const signed = s => `${s < 0 ? '−' : '+'}${Math.abs(s).toFixed(2)}`;
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const getJson = async url => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); };

// ---- settings
let mph = stored('mph') === '1';
let shiftCar = 0; // 0 until a car is on track; its setting is the starting point for new cars
let shiftPct;
const shiftKey = car => car ? `shiftPct:${car}` : 'shiftPct';
function loadShift(car) {
  shiftCar = car;
  shiftPct = Number(stored(shiftKey(car)) ?? stored('shiftPct')) || 90;
  $('shift-pct').value = shiftPct;
}
loadShift(0);
const showSettings = () => {
  $('shift-out').textContent = `${shiftPct}%`;
  $('units').textContent = $('speed-unit').textContent = mph ? 'mph' : 'km/h';
};
showSettings();
$('shift-pct').oninput = e => { shiftPct = Number(e.target.value); store(shiftKey(shiftCar), shiftPct); showSettings(); };
$('units').onclick = () => { mph = !mph; store('mph', mph ? 1 : 0); showSettings(); refresh(); };
const speed = kmh => mph ? kmh / 1.609344 : kmh;

let audio = null, beepOn = false; // browsers only allow sound after a tap, so this is never remembered
$('beep').onclick = () => {
  audio ??= new AudioContext();
  audio.resume();
  beepOn = !beepOn;
  $('beep').setAttribute('aria-pressed', beepOn);
  if (beepOn) beep();
};
function beep() {
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = 1250;
  g.gain.setValueAtTime(0.25, audio.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.1);
  o.connect(g).connect(audio.destination);
  o.start(); o.stop(audio.currentTime + 0.1);
}

// ---- pages
// The same files run on the computer beside the Xbox and as a website. Only the first has live data.
const live = await getJson('info').then(() => true, () => false);
const pages = live ? ['home', 'drive', 'laps', 'setup'] : ['home', 'laps', 'setup'];
$('nav-drive').hidden = !live;
let tab;
function route() {
  const name = location.hash.slice(1);
  tab = pages.includes(name) ? name : live ? 'drive' : 'home';
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.hash === `#${tab}`);
  $('drive-tools').hidden = $('session').hidden = tab !== 'drive';
  if (tab !== 'home') setPlaying(false);
  showPage();
  refresh();
}
// ---- live data
let data = null, dirty = false, seenShift = 0, wasShifting = false, connected = true;
const history = []; // [ms, throttle, brake]
const HISTORY_MS = 8000;
// Drive shows the setup steps until the Xbox is sending.
function showPage() {
  const waiting = tab === 'drive' && (data === null || !connected);
  for (const p of ['home', 'drive', 'laps', 'setup']) $(p).hidden = p !== (waiting ? 'setup' : tab);
  $('wait-title').textContent = waiting ? waitTitle : 'Connect your Xbox';
  $('wait-note').textContent = waiting ? waitNote : live ? '' : 'Live driving runs on your own computer, because the Xbox only sends its data over your home network. This website shows the laps you have saved.';
}
let waitTitle = 'Waiting for Forza', waitNote = '';

let lastData = 0;
// Forza sends even in its menus, so silence means the connection is gone.
function checkSilence() {
  if (data === null || performance.now() - lastData < 3000) return;
  data = null;
  dirty = false;
  document.body.classList.remove('shift');
  waitTitle = 'Lost the Xbox';
  waitNote = 'Data stopped arriving. If the Xbox is still on, check the address below.';
  showPage();
  loadInfo();
}
async function loadInfo() {
  try {
    const { ips, udpPort } = await getJson('info');
    const old = stored('xboxIp'); // the address that worked last time
    $('w-ip').textContent = ips.join(' or ') || 'No network found';
    $('w-port').textContent = udpPort;
    $('ip-changed').hidden = !old || !ips.length || ips.includes(old);
    $('ip-changed').textContent = `This computer's address has changed from ${old}. Enter the new one below on your Xbox.`;
    return ips;
  } catch (e) { console.error(e); return []; }
}

for (let i = 0; i < 30; i++) $('revs').append(el('i', { className: i >= 22 ? 'near' : '' }));
const tyres = [...document.querySelectorAll('.tyre')].map((box, i) => {
  const temp = el('b'), wear = el('span'), slide = el('span', { className: 'slide' });
  box.append(el('span', {}, ['Front left', 'Front right', 'Rear left', 'Rear right'][i]), temp, wear, slide);
  return { box, temp, wear, slide };
});

if (live) {
const events = new EventSource('events');
events.addEventListener('data', e => {
  if (data === null) loadInfo().then(ips => { if (ips.length) { store('xboxIp', ips[0]); $('ip-changed').hidden = true; } });
  data = JSON.parse(e.data);
  lastData = performance.now();
  if (data.raceOn) history.push([performance.now(), data.throttle, data.brake]);
  while (history.length && history[0][0] < performance.now() - HISTORY_MS) history.shift();
  if (data.raceOn && data.car !== shiftCar) { loadShift(data.car); showSettings(); }
  const shifting = isShifting(data);
  if (shifting && !wasShifting && beepOn) beep(); // here, not on redraw, so it is never late
  wasShifting = shifting;
  if ($('drive').hidden && tab === 'drive') showPage();
  dirty = true;
});
events.addEventListener('format', e => {
  waitTitle = 'Almost there';
  waitNote = JSON.parse(e.data).sled
    ? 'Forza is connected but sending the Sled format. Change Packet Format to Dash.'
    : 'Data is arriving, but not in the Forza Motorsport Dash format. Check the Packet Format setting.';
  showPage();
});
events.addEventListener('lap', e => { laps.push(JSON.parse(e.data)); listLaps(); mapKey = ''; if (tab === 'home' && !replay) refresh(); });
events.onopen = () => { connected = true; waitTitle = 'Waiting for Forza'; showPage(); loadLaps(); };
events.onerror = () => { connected = false; waitTitle = 'The dashboard program has stopped'; showPage(); };
}

const topGear = p => p.gear >= 1 && p.gear <= 10;
const isShifting = p => p.raceOn && topGear(p) && p.maxRpm > 0 && p.rpm >= p.maxRpm * shiftPct / 100;

// shortcut: fixed temperature bands for every tyre, make them per compound if they mislead
const tempClass = f => f < 150 ? 'cold' : f > 230 ? 'hot' : 'good';
const tempWord = { cold: 'cold', good: '', hot: 'hot' };

function render() {
  const p = data;
  if (!p.raceOn) { document.body.classList.remove('shift'); $('session').textContent = 'Paused or in menus'; return; }
  document.body.classList.toggle('shift', isShifting(p));
  // The bar starts at half revs so the useful range fills the screen.
  const target = p.maxRpm * shiftPct / 100, from = p.maxRpm * 0.5;
  const lit = Math.max(0, (p.rpm - from) / (target - from)) * 30;
  [...$('revs').children].forEach((seg, i) => seg.classList.toggle('on', i < lit));
  $('gear').textContent = p.gear === 0 ? 'R' : p.gear > 10 ? 'N' : p.gear;
  $('speed').textContent = Math.round(speed(p.kmh));
  $('rpm').textContent = Math.round(p.rpm);

  if (p.shift && p.shift.n !== seenShift) {
    seenShift = p.shift.n;
    const off = p.shift.rpm / p.maxRpm * 100 - shiftPct;
    const verdict = off < -4 ? 'early' : off > 4 ? 'late' : 'good';
    $('coach').className = verdict;
    $('coach').textContent = `${p.shift.from} to ${p.shift.to} at ${Math.round(p.shift.rpm)} rpm: ${verdict === 'good' ? 'on time' : verdict}`;
  }

  tyres.forEach(({ box, temp, wear, slide }, i) => {
    const kind = tempClass(p.tempF[i]);
    box.className = `tyre ${kind}`;
    temp.textContent = mph ? `${Math.round(p.tempF[i])}°F` : `${Math.round((p.tempF[i] - 32) / 1.8)}°C`;
    wear.textContent = `${Math.round(p.wear[i] * 100)}% worn`;
    slide.textContent = Math.abs(p.slip[i]) > 1 ? 'sliding' : tempWord[kind] || '\u00a0';
  });

  $('delta').textContent = p.delta === null ? '–' : signed(p.delta);
  $('delta').className = p.delta === null ? '' : p.delta <= 0 ? 'up' : 'down';
  $('t-cur').textContent = time(p.lapTime);
  $('t-last').textContent = time(p.last);
  $('t-best').textContent = time(p.refTime ?? p.best);
  $('lap').textContent = p.lap + 1;
  $('pos').textContent = p.position || '–';
  $('fuel').textContent = p.fuelLaps === null ? `${Math.round(p.fuel * 100)}%` : `${p.fuelLaps.toFixed(1)} laps`;
  $('session').textContent = `${p.trackName}, ${p.carName}`;
  drawTrace();
  drawMap(p);
}

function canvas(c) {
  const r = devicePixelRatio, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
  const g = c.getContext('2d');
  g.setTransform(r, 0, 0, r, 0, 0);
  g.clearRect(0, 0, w, h);
  g.lineWidth = 2; g.lineJoin = 'round';
  return { g, w, h };
}
function line(g, points, stroke) {
  g.strokeStyle = stroke;
  g.beginPath();
  for (const [x, y] of points) g.lineTo(x, y);
  g.stroke();
}
function drawTrace() {
  const { g, w, h } = canvas($('trace'));
  const now = performance.now();
  for (const [col, stroke] of [[1, color.good], [2, color.bad]])
    line(g, history.map(s => [w - (now - s[0]) / HISTORY_MS * w, h - 2 - s[col] * (h - 4)]), stroke);
}

// Turns track coordinates into canvas pixels, on its side when that fills the space better.
function fit(samples, w, h, pad) {
  const xs = samples.map(s => s[X]), zs = samples.map(s => s[Z]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const scale = (a, b) => Math.min((w - 2 * pad) / (a || 1), (h - 2 * pad) / (b || 1));
  const upright = scale(x1 - x0, z1 - z0), side = scale(z1 - z0, x1 - x0);
  return side > upright
    ? (x, z) => [w / 2 + (z - (z0 + z1) / 2) * side, h / 2 + (x - (x0 + x1) / 2) * side]
    : (x, z) => [w / 2 + (x - (x0 + x1) / 2) * upright, h / 2 - (z - (z0 + z1) / 2) * upright];
}

// The map is drawn from the best saved lap here, so it appears after your first full lap.
let mapKey = '', mapLap = null;
async function loadMap(p) {
  mapLap = null;
  const lap = laps.filter(l => l.track === p.track).sort((a, b) => a.time - b.time)[0];
  if (lap) try { mapLap = await fullLap(lap.id); } catch (e) { console.error(e); }
}
function drawMap(p) {
  if (mapKey !== `${p.track}`) { mapKey = `${p.track}`; loadMap(p); }
  const { g, w, h } = canvas($('map'));
  if (!mapLap) {
    g.fillStyle = color.dim; g.font = '13px sans-serif'; g.textAlign = 'center';
    g.fillText('Track map after one full lap', w / 2, h / 2);
    return;
  }
  const to = fit(mapLap.samples, w, h, 8);
  line(g, [...mapLap.samples, mapLap.samples[0]].map(s => to(s[X], s[Z])), color.dim);
  g.fillStyle = color.warn;
  g.beginPath(); g.arc(...to(p.x, p.z), 6, 0, 7); g.fill();
}
(function frame() {
  if (dirty && tab === 'drive') { dirty = false; render(); }
  requestAnimationFrame(frame);
})();

// ---- laps
let laps = [];
const cache = new Map();
const picked = { a: null, b: null };
async function fullLap(id) {
  if (!cache.has(id)) cache.set(id, await getJson(live ? `laps/${id}` : `laps/${id}.json`));
  return cache.get(id);
}
async function loadLaps() {
  try {
    laps = await getJson(live ? 'laps' : 'laps.json');
    mapKey = '';
    listLaps();
    refresh();
  } catch (e) { console.error(e); $('home-empty').hidden = false; $('home-empty').textContent = 'Could not load the saved laps. Try refreshing the page.'; }
}
function listLaps() {
  const groups = Map.groupBy([...laps].sort((a, b) => b.date - a.date), l => `${l.track}|${l.car}`);
  $('lap-list').replaceChildren(...(laps.length ? [] : [el('p', { textContent: 'No laps yet. Every full lap you drive is saved here.' })]),
    ...[...groups.values()].flatMap(group => [
      el('h3', { textContent: group[0].trackName }),
      el('p', { className: 'car', textContent: group[0].carName }),
      ...group.sort((a, b) => a.time - b.time).map((l, i) => el('div', { className: 'lap' },
        el('b', { textContent: time(l.time) }),
        el('span', { textContent: [i === 0 ? 'Fastest' : `+${(l.time - group[0].time).toFixed(3)}`, l.rewound && 'rewind used', new Date(l.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })].filter(Boolean).join(', ') }),
        el('button', { className: 'watch', textContent: 'Play', ariaLabel: `Play ${time(l.time)}`, onclick: () => { openReplay(l.id); location.hash = 'home'; } }),
        ...['a', 'b'].map(k => {
          const b = el('button', { className: k, textContent: k.toUpperCase(), onclick: () => pick(k, l.id) });
          b.setAttribute('aria-pressed', picked[k]?.id === l.id);
          b.setAttribute('aria-label', `Use ${time(l.time)} as lap ${k.toUpperCase()}`);
          return b;
        }))),
    ]));
}
async function pick(k, id) {
  try {
    picked[k] = await fullLap(id);
    const other = k === 'a' ? 'b' : 'a';
    if (picked[other] && picked[other].track !== picked[k].track) picked[other] = null; // different tracks cannot line up
  } catch (e) { $('cmp-title').textContent = 'Could not load that lap. Is the dashboard program running?'; return; }
  hover = null;
  listLaps();
  drawCompare();
}

let hover = null; // distance in metres
const charts = [...document.querySelectorAll('[data-chart]')];
function drawCompare() {
  const { a, b } = picked;
  const ready = a && b;
  $('charts').hidden = !ready;
  $('cmp-title').textContent = ready ? a.trackName : a || b ? 'Now pick the other lap' : 'Pick two laps to compare';
  if (!ready) { $('cmp-read').textContent = laps.length < 2 ? 'You need two saved laps from the same track. Drive another and it will appear here.' : 'Tap A on one lap and B on another from the same track.'; return; }
  const length = Math.max(a.samples.at(-1)[D], b.samples.at(-1)[D]);
  const gap = a.samples.map(s => [s[D], at(b.samples, s[D], T)]).map(([d, t], i) => [d, t === null ? null : t - a.samples[i][T]]).filter(s => s[1] !== null);
  const top = Math.max(...a.samples.map(s => s[KMH]), ...b.samples.map(s => s[KMH])) * 1.05;
  const range = Math.max(0.1, ...gap.map(s => Math.abs(s[1]))) * 1.15;

  for (const c of charts) {
    const { g, w, h } = canvas(c);
    const x = d => d / length * w;
    const scale = (lo, hi) => v => h - 2 - (v - lo) / (hi - lo) * (h - 4);
    const kind = c.dataset.chart;
    g.lineWidth = 1;
    if (kind === 'gap') {
      const y = scale(-range, range);
      line(g, [[0, y(0)], [w, y(0)]], color.line);
      g.lineWidth = 2;
      line(g, gap.map(s => [x(s[0]), y(s[1])]), color.ink);
    } else {
      const [col, y] = kind === 'speed' ? [KMH, scale(0, top)] : [kind === 'throttle' ? THR : BRK, scale(0, 1)];
      g.fillStyle = color.dim; g.font = '12px sans-serif';
      const ticks = kind === 'speed' ? [100, 200, 300].filter(v => (mph ? v * 1.609344 : v) < top) : [0];
      for (const v of ticks) {
        const py = y(kind === 'speed' && mph ? v * 1.609344 : v);
        line(g, [[0, py], [w, py]], color.line);
        if (kind === 'speed') g.fillText(v, 2, py - 3);
      }
      g.lineWidth = 2;
      for (const [lap, stroke] of [[a, color.a], [b, color.b]]) line(g, lap.samples.map(s => [x(s[D]), y(s[col])]), stroke);
    }
    if (hover !== null) { g.lineWidth = 1; line(g, [[x(hover), 0], [x(hover), h]], color.dim); }
  }

  const read = (lap, name) => {
    const v = hover === null ? null : at(lap.samples, hover, KMH);
    return `Lap ${name}: ${time(lap.time)}${v === null ? '' : `, ${Math.round(speed(v))} ${mph ? 'mph' : 'km/h'}`}`;
  };
  const gapHere = hover === null ? null : gap.findLast(s => s[0] <= hover)?.[1];
  const where = hover === null ? 'Move along a chart to read any point.' : `At ${Math.round(hover)} m${gapHere == null ? '' : `, B is ${Math.abs(gapHere).toFixed(2)} s ${gapHere > 0 ? 'behind' : 'ahead'}`}.`;
  const mark = k => { const i = el('i'); i.style.background = color[k]; return i; };
  $('cmp-read').replaceChildren(mark('a'), read(a, 'A'), '\u2003', mark('b'), read(b, 'B'), el('br'), where);
}
for (const c of charts) {
  c.onpointermove = c.onpointerdown = e => {
    const length = Math.max(picked.a.samples.at(-1)[D], picked.b.samples.at(-1)[D]);
    hover = Math.max(0, Math.min(1, e.offsetX / c.clientWidth)) * length;
    drawCompare();
  };
  c.onpointerleave = () => { hover = null; drawCompare(); };
}
// ---- replay
let replay = null, clock = 0, playing = false, rate = 1, tick = 0, toCar = null;
const speedRamp = ['#0f4a96', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd']; // slow to fast
const setText = (id, v) => { $(id).textContent = v; };
const unit = () => mph ? 'mph' : 'km/h';

async function openReplay(id) {
  try { replay = await fullLap(id); } catch (e) { console.error(e); return; }
  clock = 0;
  setPlaying(false);
  refresh();
}
function setPlaying(on) {
  playing = on;
  tick = performance.now();
  setText('r-play', on ? 'Pause' : 'Play');
}
$('r-play').onclick = () => { if (clock >= replay.samples.at(-1)[T]) clock = 0; setPlaying(!playing); };
$('r-rate').onclick = () => { rate = rate === 8 ? 1 : rate * 2; setText('r-rate', `${rate}×`); };
$('r-seek').oninput = e => { clock = Number(e.target.value); drawMoment(); };

function drawReplay() {
  $('home-empty').hidden = laps.length > 0;
  $('replay').hidden = !replay;
  if (!replay) { if (laps.length) openReplay(laps.reduce((a, b) => (b.date > a.date ? b : a)).id); return; }
  const s = replay.samples, speeds = s.map(r => r[KMH]);
  const min = Math.min(...speeds), max = Math.max(...speeds), end = s.at(-1);
  const share = test => { let sum = 0; for (let i = 1; i < s.length; i++) if (test(s[i])) sum += s[i][T] - s[i - 1][T]; return `${Math.round(sum / end[T] * 100)}%`; };
  setText('r-time', time(replay.time));
  setText('r-track', replay.trackName);
  setText('r-carname', [replay.carName, replay.rewound && 'rewind used'].filter(Boolean).join(', '));
  setText('f-top', `${Math.round(speed(max))} ${unit()}`);
  setText('f-min', `${Math.round(speed(min))} ${unit()}`);
  setText('f-avg', `${Math.round(speed(end[D] / end[T] * 3.6))} ${unit()}`);
  setText('f-flat', share(r => r[THR] > 0.98));
  setText('f-brake', share(r => r[BRK] > 0.05));
  setText('r-slow', `${Math.round(speed(min))}`);
  setText('r-fast', `${Math.round(speed(max))} ${unit()}`);
  $('r-seek').max = end[T];
  const newest = Math.max(...laps.map(l => l.date));
  setText('foot', live ? '' : `Laps saved up to ${new Date(newest).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.`);

  const { g, w, h } = canvas($('r-line'));
  toCar = fit(s, w, h, 26);
  g.lineWidth = 5; g.lineCap = 'round';
  // One stroke per run of the same colour keeps this quick on phones.
  const step = r => Math.min(speedRamp.length - 1, Math.floor((r[KMH] - min) / (max - min || 1) * speedRamp.length));
  for (let i = 0; i < s.length - 1;) {
    const c = step(s[i]), run = [s[i]];
    do run.push(s[++i]); while (i < s.length - 1 && step(s[i]) === c);
    line(g, run.map(r => toCar(r[X], r[Z])), speedRamp[c]);
  }
  drawMoment();
}
function drawMoment() {
  const s = replay.samples, t = Math.max(s[0][T], Math.min(clock, s.at(-1)[T]));
  let i = rowIndex(s, t, T);
  const now = col => at(s, t, col, T);
  $('r-seek').value = t;
  setText('r-clock', `${time(t)} of ${time(replay.time)}`);
  setText('r-speed', Math.round(speed(now(KMH))));
  setText('r-unit', unit());
  const hasRpm = s[0][RPM] !== undefined;
  setText('r-rpm', hasRpm ? Math.round(now(RPM)) : '');
  setText('r-rpm-unit', hasRpm ? 'rpm' : 'Revs not saved for this lap');
  while (i > 0 && s[i][GEAR] > 10) i--; // neutral only flickers by during a shift
  setText('r-gear', s[i][GEAR] === 0 ? 'R' : s[i][GEAR] > 10 ? 'N' : s[i][GEAR]);
  $('r-thr').style.width = `${now(THR) * 100}%`;
  $('r-brk').style.width = `${now(BRK) * 100}%`;
  const { g } = canvas($('r-car'));
  g.beginPath(); g.arc(...toCar(now(X), now(Z)), 9, 0, 7);
  g.fillStyle = color.warn; g.fill();
  g.lineWidth = 3; g.strokeStyle = css('--bg'); g.stroke();
}
(function play() {
  if (playing) {
    const now = performance.now();
    clock += (now - tick) / 1000 * rate;
    tick = now;
    if (clock >= replay.samples.at(-1)[T]) { clock = replay.samples.at(-1)[T]; setPlaying(false); }
    drawMoment();
  }
  requestAnimationFrame(play);
})();

function refresh() {
  if (tab === 'home') drawReplay();
  if (tab === 'laps') drawCompare();
  dirty = data !== null;
}
addEventListener('resize', refresh);
addEventListener('hashchange', route);

if (live) {
  // Repeated because the computer's address can change while this screen is open.
  loadInfo();
  setInterval(checkSilence, 1000);
  setInterval(() => { if (!$('setup').hidden) loadInfo(); }, 5000);
}
route();
if (!live) loadLaps();
