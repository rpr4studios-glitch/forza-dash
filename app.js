import { at, rowIndex, D, T, KMH, THR, BRK, GEAR, X, Z, RPM, corners, pass, reasons, thirds, powerCurve, shiftPoint, balance, racePlan, median, isClean, coachPlan, bestParts, Y } from './interp.js';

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
function beep(pitch = 1250, length = 0.1) {
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = pitch;
  g.gain.setValueAtTime(0.25, audio.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + length);
  o.connect(g).connect(audio.destination);
  o.start(); o.stop(audio.currentTime + length);
}

// The race engineer: speaks lap times, and warns once when fuel or tyres are nearly gone.
let voiceOn = false, warnedFor = '';
const say = text => { if (voiceOn) speechSynthesis.speak(new SpeechSynthesisUtterance(text)); };
$('voice').hidden = !('speechSynthesis' in window);
$('voice').onclick = () => {
  voiceOn = !voiceOn;
  $('voice').setAttribute('aria-pressed', voiceOn);
  if (voiceOn) say('Race engineer on'); else speechSynthesis.cancel();
};
function sayLap(lap) {
  const best = Math.min(...laps.filter(l => l !== lap && l.track === lap.track && l.car === lap.car && isClean(l)).map(l => l.time));
  const t = Math.round(lap.time * 10) / 10, m = Math.floor(t / 60), gap = Math.abs(lap.time - best).toFixed(1);
  const note = !isClean(lap) || best === Infinity ? '' : lap.time < best ? `New best, by ${gap}.` : `${gap} off your best.`;
  say(`${m ? `${m} ` : ''}${(t - m * 60).toFixed(1)}. ${note}`);
}
function warnPit(p) {
  const left = Math.min(p.fuelLaps ?? Infinity, p.tyreLaps ?? Infinity);
  if (left >= 2) { warnedFor = ''; return; }
  const stage = left < 1 ? 'now' : 'soon';
  if (warnedFor === stage) return;
  warnedFor = stage;
  const what = (p.fuelLaps ?? Infinity) <= (p.tyreLaps ?? Infinity) ? 'Fuel' : 'Tyres';
  say(stage === 'now' ? `${what} for less than one lap. Box this lap.` : `${what} for less than two laps.`);
}

// ---- pages
// The same files run on the computer beside the Xbox and as a website. Only the first has live data.
const live = await getJson('info').then(() => true, () => false);
const pages = live ? ['home', 'drive', 'laps', 'insights', 'coaching', 'setup'] : ['home', 'laps', 'insights', 'coaching', 'setup'];
$('nav-drive').hidden = !live;
let tab;
function route() {
  const name = location.hash.slice(1);
  tab = pages.includes(name) ? name : live ? 'drive' : 'home';
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.hash === `#${tab}`);
  $('drive-tools').hidden = $('session').hidden = tab !== 'drive';
  $('full').hidden = tab !== 'drive' || !document.fullscreenEnabled;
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
  for (const p of ['home', 'drive', 'laps', 'insights', 'coaching', 'setup']) $(p).hidden = p !== (waiting ? 'setup' : tab);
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
  document.body.classList.remove('shift', 'brake');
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

for (let i = 0; i < 15; i++) { const led = el('i'); led.style.setProperty('--i', i); $('revs').append(led); }

// ---- full screen, for using the computer as the car's display
const isFull = () => !!document.fullscreenElement;
const toggleFull = () => (isFull() ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(console.error);
$('full').onclick = toggleFull;
addEventListener('keydown', e => { if (e.key === 'f' && tab === 'drive' && document.fullscreenEnabled && !e.metaKey && !e.ctrlKey && !e.altKey) toggleFull(); });
document.addEventListener('fullscreenchange', () => refresh());
const tyres = [...document.querySelectorAll('.tyre')].map((box, i) => {
  const temp = el('b'), wear = el('span'), slide = el('span', { className: 'slide' });
  box.append(el('span', {}, ['Front left', 'Front right', 'Rear left', 'Rear right'][i]), temp, wear, slide);
  return { box, temp, wear, slide };
});

const sectorBoxes = [...document.querySelectorAll('.sectors div')];

if (live) {
const events = new EventSource('events');
events.addEventListener('data', e => {
  if (data === null) {
    document.body.classList.add('start'); // the lights sweep once, as when a car is switched on
    setTimeout(() => document.body.classList.remove('start'), 1600);
  }
  if (data === null) loadInfo().then(ips => { if (ips.length) { store('xboxIp', ips[0]); $('ip-changed').hidden = true; } });
  data = JSON.parse(e.data);
  lastData = performance.now();
  if (data.raceOn) history.push([performance.now(), data.throttle, data.brake]);
  while (history.length && history[0][0] < performance.now() - HISTORY_MS) history.shift();
  if (data.raceOn && data.car !== shiftCar) { loadShift(data.car); showSettings(); }
  const shifting = isShifting(data);
  if (shifting && !wasShifting && beepOn) beep(); // here, not on redraw, so it is never late
  wasShifting = shifting;
  if (voiceOn && data.raceOn) warnPit(data);
  if (data.raceOn) watchBraking(data);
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
events.addEventListener('lap', e => {
  const lap = JSON.parse(e.data);
  laps.push(lap); sayLap(lap); listLaps(); mapKey = '';
  if (['insights', 'coaching'].includes(tab) || (tab === 'home' && !replay)) refresh();
});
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
  document.body.classList.toggle('idle', !p.raceOn);
  if (!p.raceOn) { document.body.classList.remove('shift', 'brake'); $('session').textContent = 'Paused or in menus'; return; }
  document.body.classList.toggle('shift', isShifting(p));
  // The lights only cover the last quarter before the shift point, as in a race car.
  const target = p.maxRpm * shiftPct / 100, from = target * 0.75;
  const lit = Math.max(0, (p.rpm - from) / (target - from)) * 15;
  [...$('revs').children].forEach((seg, i) => seg.classList.toggle('on', i < lit));
  $('gear').textContent = p.gear === 0 ? 'R' : p.gear > 10 ? 'N' : p.gear;
  $('speed').textContent = Math.round(speed(p.kmh));
  drawTach(p, target);

  const newShift = p.shift && p.shift.n !== seenShift;
  if (newShift) seenShift = p.shift.n;
  if (showBraking(p)) { /* braking matters more than how the last shift went */ } else if (newShift) {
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
  $('t-pred').textContent = p.delta === null || !p.refTime ? '–' : time(p.refTime + p.delta);
  $('t-last').textContent = time(p.last);
  $('t-best').textContent = time(p.refTime ?? p.best);
  $('lap').textContent = p.lap + 1;
  $('pos').textContent = p.position || '–';
  $('fuel').textContent = p.fuelLaps === null ? `${Math.round(p.fuel * 100)}%` : `${p.fuelLaps.toFixed(1)} laps`;
  const kinds = p.tempF.map(tempClass), lamp = (id, on) => $(id).classList.toggle('on', on);
  lamp('w-fuel', p.fuelLaps === null ? p.fuel < 0.1 : p.fuelLaps < 2);
  lamp('w-wear', p.tyreLaps == null ? Math.max(...p.wear) > 0.7 : p.tyreLaps < 2);
  lamp('w-hot', kinds.includes('hot'));
  lamp('w-cold', kinds.includes('cold'));
  lamp('w-slip', p.slip.some(v => Math.abs(v) > 1));
  $('tyre-laps').textContent = p.tyreLaps == null ? '–' : `${p.tyreLaps.toFixed(1)} laps`;
  sectorBoxes.forEach((box, i) => {
    const s = p.sectors?.[i], [, value, gap] = box.children;
    box.className = p.sector === i ? 'now' : '';
    value.textContent = s ? s.time.toFixed(2) : '–';
    gap.textContent = s?.gap == null ? '\u00a0' : signed(s.gap);
    gap.className = s?.gap == null ? '' : s.gap <= 0 ? 'up' : 'down';
  });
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
// Rev counter: a bar that grows towards the top end, with the shift point marked.
function drawTach(p, target) {
  const { g, w, h } = canvas($('tach'));
  if (!(p.maxRpm > 0)) return;
  const pad = 16, base = h - Math.max(18, h * 0.24), x = v => pad + v / p.maxRpm * (w - 2 * pad);
  const top = v => base - (base - 6) * Math.min(1, 0.3 + v / p.maxRpm * 1.1);
  const step = 100, gap = w > 700 ? 2 : 1;
  for (let v = 0; v < p.maxRpm; v += step) {
    const on = v < p.rpm;
    g.fillStyle = v >= target ? (on ? color.bad : '#4a1d1a') : on ? color.ink : '#1c2223';
    g.fillRect(x(v), top(v), Math.max(1, x(v + step) - x(v) - gap), base - top(v));
  }
  g.font = `700 ${Math.max(13, h * 0.17)}px ${css('--num')}`; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  for (let k = 0; k * 1000 <= p.maxRpm; k++) { g.fillStyle = k * 1000 >= target ? color.bad : color.dim; g.fillText(k, x(k * 1000), h - 4); }
  g.font = `700 ${Math.max(20, h * 0.36)}px ${css('--num')}`; g.textAlign = 'left'; g.fillStyle = color.ink;
  const text = `${Math.round(p.rpm)}`;
  g.fillText(text, pad, Math.max(20, h * 0.36));
  const after = g.measureText('00000').width;
  g.font = `${Math.max(12, h * 0.13)}px "Avenir Next", sans-serif`; g.fillStyle = color.dim; g.fillText('rpm', pad + after + 6, Math.max(20, h * 0.36));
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
  g.fillStyle = color.bad;
  for (const c of brakePlan?.corners ?? []) if (c.kind) { g.beginPath(); g.arc(...to(at(brakePlan.ref.samples, c.mark, X), at(brakePlan.ref.samples, c.mark, Z)), 3, 0, 7); g.fill(); }
  g.fillStyle = color.warn;
  g.beginPath(); g.arc(...to(p.x, p.z), 6, 0, 7); g.fill();
}

// ---- live braking coach, for the track and car being driven
const CUE_M = 250;
let brakeKey = '', brakePlan = null, next = null; // next: the corner ahead, how much of the countdown has sounded, and where the driver braked
async function loadBraking(key) {
  const mine = laps.filter(l => comboKey(l) === key).slice(-40), first = !brakeKey.startsWith(`${key}|`);
  brakeKey = `${key}|${mine.length}`;
  if (first) brakePlan = next = null;
  const wanted = brakeKey;
  try {
    const found = coachPlan(await Promise.all(mine.map(l => fullLap(l.id))));
    if (brakeKey !== wanted) return; // another car or lap arrived meanwhile
    brakePlan = found;
    const top = found?.corners.filter(c => c.focus).sort((a, b) => b.lost - a.lost)[0];
    if (top && !first) say(`Corner ${top.n}. ${tip(top)}`);
  } catch (e) { console.error(e); }
}
// Runs on every packet, not on every redraw, so the beeps are never late.
function watchBraking(p) {
  const key = comboKey(p);
  if (brakeKey !== `${key}|${Math.min(40, laps.filter(l => comboKey(l) === key).length)}`) loadBraking(key);
  const d = p.lapDist, c = d == null ? null : brakePlan?.corners.find(c => c.kind && d < c.apex);
  if (!c) { next = null; return; }
  if (next?.c !== c || d < next.d - 5) next = { c, sounded: 0, off: null, was: next?.was ?? 0, result: d < (next?.d ?? 0) - 5 ? null : next?.result }; // also after a rewind
  next.d = d;
  const left = c.mark - d, on = p.brake > 0.1;
  if (on && !next.was && next.off === null && left < 150) {
    next.off = Math.round(d - c.mark);
    next.result = { n: c.n, off: next.off, until: performance.now() + 4000 };
  }
  next.was = on;
  const seconds = left / Math.max(10, p.kmh / 3.6), due = seconds <= 0 ? 3 : seconds <= 0.5 ? 2 : seconds <= 1 ? 1 : 0;
  if (beepOn && next.off === null && due > next.sounded && left > -30) due === 3 ? beep(880, 0.35) : beep(520);
  next.sounded = Math.max(next.sounded, due);
}
// Fills the line under the gear while there is something to say about braking.
function showBraking() {
  const left = next ? next.c.mark - next.d : Infinity, waiting = next && next.off === null && left < CUE_M, now = waiting && left <= 0 && left > -60;
  document.body.classList.toggle('brake', !!now);
  $('near').style.setProperty('--left', waiting && left > 0 ? left / CUE_M : 0);
  const r = next?.result, fresh = r && performance.now() < r.until;
  if (waiting && left > -60) { $('coach').className = 'cue'; $('coach').textContent = now ? 'Brake' : `Corner ${next.c.n}: brake in ${Math.ceil(left / 10) * 10} m`; return true; }
  if (fresh) {
    $('coach').className = `cue ${Math.abs(r.off) <= 5 ? 'good' : 'late'}`;
    $('coach').textContent = `Corner ${r.n}: ${Math.abs(r.off) <= 5 ? 'braked on the mark' : `braked ${Math.abs(r.off)} m ${r.off < 0 ? 'early' : 'late'}`}`;
    return true;
  }
  if ($('coach').classList.contains('cue')) { $('coach').className = ''; $('coach').textContent = ''; }
  return false;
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
        el('span', { textContent: [i === 0 ? 'Fastest' : `+${(l.time - group[0].time).toFixed(3)}`, l.rewound && 'rewind used', l.pit && 'pit stop', new Date(l.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })].filter(Boolean).join(', ') }),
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

  const turns = corners(a.samples);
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
    if (kind === 'speed') {
      g.fillStyle = color.dim; g.font = '12px sans-serif'; g.textAlign = 'center';
      for (const c of turns) g.fillText(c.n, x(c.apex), h - 4);
      g.textAlign = 'left';
    }
    if (hover !== null) { g.lineWidth = 1; line(g, [[x(hover), 0], [x(hover), h]], color.dim); }
  }

  listCorners(a, b, turns);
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
// Only when the picked laps or the units change, not on every pointer move.
let cornersFor = '';
function listCorners(a, b, turns) {
  const key = `${a.id}|${b.id}|${mph}`;
  if (key === cornersFor) return;
  cornersFor = key;
  fillTable($('cmp-corners'), ['Corner', 'A', 'B', 'B gap', 'What B did'], turns.map(c => {
    const pa = pass(a, c), pb = pass(b, c);
    if (!pa || !pb) return [c.n, '–', '–', '–', 'Not recorded'];
    const gap = pb.time - pa.time;
    return [c.n, pa.time.toFixed(2), pb.time.toFixed(2), gapCell(gap), why(pb, pa)];
  }));
}
const why = (mine, other) => reasons(mine, other, speed, unit()).slice(0, 2).join(', ') || (Math.abs(mine.time - other.time) < 0.1 ? 'Very little' : 'No single cause stands out');
const gapCell = v => ({ text: signed(v), cls: Math.abs(v) < 0.005 ? '' : v < 0 ? 'up' : 'down' });
function fillTable(table, head, rows) {
  const cell = (v, i, all) => el('td', { className: i === all.length - 1 ? 'why' : `n ${v.cls ?? ''}`, textContent: v.text ?? v });
  table.replaceChildren(el('tr', {}, ...head.map(t => el('th', { textContent: t, scope: 'col' }))), ...rows.map(r => el('tr', {}, ...r.map(cell))));
}

// ---- insights
let combo = null, loadedFor = '', set = [], turnMap = [], trendHover = null, powerHover = null, curve = [], bestShift = null;
const comboKey = l => `${l.track}|${l.car}`;
$('in-pick').onchange = $('co-pick').onchange = e => { combo = e.target.value; refresh(); };
// Loads the laps for the chosen track and car. False when there is nothing to draw.
async function loadSet(empty, body, pick, note) {
  $(empty).hidden = laps.length > 0;
  $(body).hidden = !laps.length;
  if (!laps.length) return false;
  const newest = [...laps].sort((a, b) => b.date - a.date), groups = Map.groupBy(newest, comboKey);
  if (!groups.has(combo)) combo = comboKey(newest[0]);
  $(pick).replaceChildren(...[...groups].map(([key, g]) => el('option', { value: key, selected: key === combo, textContent: `${g[0].trackName}, ${g[0].carName} (${g.length})` })));
  // shortcut: the newest 40 laps are enough for advice and keep this quick on phones, move the sums to the computer if that changes
  const wanted = groups.get(combo).slice(0, 40).reverse(), key = wanted.map(l => l.id).join();
  if (key !== loadedFor) {
    let full;
    try { full = await Promise.all(wanted.map(l => fullLap(l.id))); } catch (e) { console.error(e); setText(note, 'Could not load these laps. Try refreshing the page.'); return false; }
    if (combo !== comboKey(full[0])) return false; // another car was picked meanwhile
    if (key !== loadedFor) {
      loadedFor = key; set = full; trendHover = powerHover = null;
      curve = powerCurve(set); bestShift = shiftPoint(set, curve);
      fillPlan();
    }
  }
  return true;
}
async function drawInsights() {
  if (!await loadSet('in-empty', 'in-body', 'in-pick', 'focus-note')) return;
  showFigures(); showFocus(); drawTrend(); drawPower(); showHandling(); showPlan();
}
const clean = () => set.filter(isClean);
const bestOf = list => list.reduce((a, b) => (b.time < a.time ? b : a));
function showFigures() {
  const good = clean(), best = good.length ? bestOf(good) : null, typical = median(good.map(l => l.time));
  setText('i-best', best ? time(best.time) : '–');
  // The fastest first, middle and last third you have driven, put together.
  const parts = good.map(thirds);
  setText('i-ideal', good.length > 1 ? time([0, 1, 2].reduce((sum, i) => sum + Math.min(...parts.map(p => p[i])), 0)) : '–');
  setText('i-typical', best ? time(typical) : '–');
  setText('i-gap', good.length > 1 ? `${(typical - best.time).toFixed(2)} s` : '–');
  setText('i-count', `${good.length} of ${set.length}`);
}
function showFocus() {
  const good = clean(), ref = bestOf(good.length ? good : set);
  const list = corners(ref.samples);
  const others = good.filter(l => l !== ref);
  turnMap = list.map(c => {
    const mine = pass(ref, c), rest = others.map(l => pass(l, c)).filter(Boolean);
    if (!rest.length || !mine) return { ...c, lost: 0 };
    const middle = k => median(rest.map(r => r[k]).filter(v => v !== null));
    return { ...c, lost: middle('time') - mine.time, why: why({ time: middle('time'), slowest: middle('slowest'), brakeAt: middle('brakeAt'), powerAt: middle('powerAt') }, mine) };
  });
  const worst = turnMap.filter(c => c.lost > 0.03).sort((a, b) => b.lost - a.lost).slice(0, 5);
  turnMap.forEach(c => { c.hot = worst.slice(0, 3).includes(c); });
  setText('focus-note', !others.length ? 'Needs at least two clean laps here. Laps with a rewind or pit stop are left out.'
    : `Where your ${others.length === 1 ? 'other lap loses' : 'usual lap loses'} time to your best lap. Corners are numbered by where you slow down, so they can differ from the official numbers.`);
  fillTable($('focus-table'), worst.length ? ['Corner', 'Time lost', 'What was different'] : [], worst.map(c => [c.n, `${c.lost.toFixed(2)} s`, c.why]));

  const { g, w, h } = canvas($('focus-map')), to = fit(ref.samples, w, h, 30), s = ref.samples;
  g.lineWidth = 4; g.lineCap = 'round';
  line(g, s.map(r => to(r[X], r[Z])), color.line);
  for (const c of turnMap) if (c.hot) line(g, s.filter(r => Math.abs(r[D] - c.apex) < 120).map(r => to(r[X], r[Z])), color.warn);
  g.font = '600 13px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const c of turnMap) {
    const r = s[rowIndex(s, c.apex)], [x, y] = to(r[X], r[Z]);
    g.beginPath(); g.arc(x, y, 10, 0, 7); g.fillStyle = c.hot ? color.warn : css('--panel'); g.fill();
    g.lineWidth = 1.5; g.strokeStyle = c.hot ? color.warn : color.dim; g.stroke();
    g.fillStyle = c.hot ? css('--bg') : color.ink; g.fillText(c.n, x, y + 1);
  }
}
function axis(g, w, values, y, label) {
  g.font = '12px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.lineWidth = 1;
  for (const v of values) { line(g, [[0, y(v)], [w, y(v)]], color.line); g.fillStyle = color.dim; g.fillText(label(v), 0, y(v) - 4); }
}
function drawTrend() {
  const times = set.map(l => l.time), lo = Math.min(...times), hi = Math.max(...times), room = (hi - lo || 1) * 0.12;
  const { g, w, h } = canvas($('trend'));
  const x = i => set.length === 1 ? w / 2 : 78 + i / (set.length - 1) * (w - 92), y = v => 20 + (v - lo + room) / (hi - lo + 2 * room || 1) * (h - 34);
  axis(g, w, hi > lo ? [lo, hi] : [lo], y, time);
  g.lineWidth = 2; line(g, set.map((l, i) => [x(i), y(l.time)]), color.a);
  set.forEach((l, i) => {
    g.beginPath(); g.arc(x(i), y(l.time), i === trendHover ? 7 : 5, 0, 7);
    g.fillStyle = isClean(l) ? color.a : css('--panel'); g.fill();
    g.lineWidth = 2; g.strokeStyle = isClean(l) ? css('--panel') : color.a; g.stroke();
  });
  const l = set[trendHover];
  setText('trend-note', l ? `${time(l.time)}, ${new Date(l.date).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${l.rewound ? ', rewind used' : ''}${l.pit ? ', pit stop' : ''}` : 'Oldest to newest, higher is faster. Hollow dots had a rewind or pit stop.');
}
$('trend').onpointermove = $('trend').onpointerdown = e => { trendHover = Math.max(0, Math.min(set.length - 1, Math.round((e.offsetX - 78) / (e.target.clientWidth - 92) * (set.length - 1)))); drawTrend(); };
$('trend').onpointerleave = () => { trendHover = null; drawTrend(); };

const hp = kw => Math.round(kw * 1.34102);
function drawPower() {
  const ready = curve.length >= 6;
  $('power').hidden = !ready;
  const max = median(set.map(l => l.maxRpm).filter(Boolean)), pct = bestShift && max ? Math.max(70, Math.min(99, Math.round(bestShift / max * 100))) : null;
  $('use-shift').hidden = !ready || !pct || !live;
  if (!ready) { setText('power-note', 'Laps you drive from now on record engine power. One more lap here fills this in.'); return; }
  const peak = curve.reduce((a, b) => (b[1] > a[1] ? b : a));
  setText('use-shift', `Shift at ${pct}% in this car`);
  const point = curve[powerHover];
  setText('power-note', point ? `${hp(point[1])} hp at ${point[0]} rpm` : `Peak ${hp(peak[1])} hp at about ${peak[0]} rpm.${bestShift ? ` Shift up at about ${Math.round(bestShift / 50) * 50} rpm to stay in the strongest part.` : ''}`);
  const { g, w, h } = canvas($('power')), lo = curve[0][0], hi = curve.at(-1)[0];
  const x = v => 6 + (v - lo) / (hi - lo) * (w - 12), y = v => h - 22 - v / (peak[1] * 1.12) * (h - 34);
  axis(g, w, [0, peak[1]], y, v => `${hp(v)} hp`);
  g.fillStyle = color.dim; g.fillText(`${lo} rpm`, 0, h - 4); g.textAlign = 'right'; g.fillText(`${hi} rpm`, w, h - 4);
  g.lineWidth = 2;
  line(g, curve.map(([r, kw]) => [x(r), y(kw)]), color.a);
  if (bestShift) line(g, [[x(bestShift), y(0)], [x(bestShift), 8]], color.warn);
  if (point) { g.beginPath(); g.arc(x(point[0]), y(point[1]), 5, 0, 7); g.fillStyle = color.a; g.fill(); }
}
$('power').onpointermove = $('power').onpointerdown = e => { powerHover = Math.max(0, Math.min(curve.length - 1, Math.round((e.offsetX - 6) / (e.target.clientWidth - 12) * (curve.length - 1)))); drawPower(); };
$('power').onpointerleave = () => { powerHover = null; drawPower(); };
$('use-shift').onclick = () => {
  const car = set[0].car;
  store(shiftKey(car), parseInt($('use-shift').textContent.match(/\d+/)[0], 10));
  if (shiftCar === car) { loadShift(car); showSettings(); }
  setText('use-shift', 'Saved for this car');
};

// shortcut: one threshold for every car, tune it once there are laps from cars known to push or slide
const BALANCE_LIMIT = 0.15;
const tips = {
  entry: ['Turning in', 'Brake a little earlier and release the pedal more gradually, or soften the front anti-roll bar.', 'Release the brake more smoothly, or raise deceleration lock on the differential.'],
  middle: ['Middle of the corner', 'Slow down a touch more before the corner, or add front downforce or soften the front springs.', 'Be patient before getting back on the throttle, or soften the rear anti-roll bar.'],
  exit: ['Coming out', 'Wait until the car is pointing out of the corner before full throttle, or lower acceleration lock.', 'Squeeze the throttle on more slowly, or soften the rear springs or lower acceleration lock.'],
};
function showHandling() {
  const found = balance(set), parts = Object.entries(tips).filter(([k]) => found[k] !== null);
  setText('handling-note', parts.length ? 'Whether the front or the back of the car slides more, from the tyres. Try one change at a time.' : 'Laps you drive from now on record how the tyres slide. One more lap here fills this in.');
  $('handling').replaceChildren(...parts.map(([k, [name, push, slide]]) => {
    const v = found[k], kind = v > BALANCE_LIMIT ? 'front slides first (understeer)' : v < -BALANCE_LIMIT ? 'back slides first (oversteer)' : 'balanced';
    return el('div', {}, el('dt', { textContent: `${name}: ${kind}` }), el('dd', { textContent: v > BALANCE_LIMIT ? push : v < -BALANCE_LIMIT ? slide : 'Nothing to change here.' }));
  }));
}

const plan = $('plan').elements;
function fillPlan() {
  const good = clean(), use = k => median(set.map(l => l[k]).filter(Boolean)), typical = median((good.length ? good : set).map(l => l.time));
  plan.lapTime.value = typical.toFixed(1);
  plan.fuel.value = ((use('fuelUsed') ?? 0) * 100).toFixed(1);
  plan.wear.value = ((use('wearUsed') ?? 0) * 100).toFixed(1);
  // A stop shows up as extra time on the lap in and the lap out.
  const stops = set.filter(l => l.pit);
  plan.pit.value = stops.length > 1 && stops.length % 2 === 0 && good.length ? Math.max(0, Math.round(stops.reduce((sum, l) => sum + l.time - typical, 0) / (stops.length / 2))) : 30;
}
$('plan').onsubmit = e => e.preventDefault();
$('plan').oninput = showPlan;
function showPlan() {
  const v = k => Number(plan[k].value), p = racePlan({ laps: Math.floor(v('laps')), lapTime: v('lapTime'), fuel: v('fuel') / 100, wear: v('wear') / 100, limit: v('limit') / 100, pit: v('pit') });
  if (!p) { setText('plan-out', 'These numbers do not allow a full lap. Check fuel, wear and race laps.'); return; }
  const stops = p.stints.length - 1, h = Math.floor(p.total / 3600), m = Math.floor(p.total % 3600 / 60), s = Math.floor(p.total % 60);
  const unknown = v('fuel') === 0 && v('wear') === 0;
  setText('plan-out', [
    stops ? `${stops} pit stop${stops > 1 ? 's' : ''}. Race time about ${h ? `${h} h ` : ''}${m} min ${s} s.` : `No pit stop needed. Race time about ${h ? `${h} h ` : ''}${m} min ${s} s.`,
    ...stops ? p.stints.map((n, i) => `Stint ${i + 1}: ${n} laps${v('fuel') ? `, ${Math.ceil(p.fuel[i] * 100)}% fuel` : ''}`) : v('fuel') ? [`Start with at least ${Math.ceil(p.fuel[0] * 100)}% fuel.`] : [],
    ...unknown ? [set.some(l => l.samples[0].length > 9) ? 'Your laps show no fuel use or tyre wear, which usually means they are switched off in the race settings.' : 'These laps were saved before fuel and tyre use were recorded. Type them in, or drive a new lap here.'] : [],
  ].join('\n'));
}

// ---- coach page: the track in 3D with a post at every braking point
let coaching = null, coachSet = null, road = [], home = null, cam = null, chosen = null, flight = 0;
const tip = c => {
  const by = Math.round(Math.abs(c.mark - c.usual));
  return { learn: 'Copy this point every lap.',
    match: `Brake ${by} m ${c.mark > c.usual ? 'later' : 'earlier'} than usual. Your quickest time here did.`,
    later: 'Try braking 5 m later. You are steady here and later is untested.',
    steady: `Brake at the mark every lap. Yours vary by ${Math.round(c.spread)} m.`,
    hold: 'Keep braking here.' }[c.kind] ?? 'No braking needed.';
};
async function drawCoaching() {
  if (!await loadSet('co-empty', 'co-body', 'co-pick', 'co-note')) return;
  if (coachSet !== set) {
    coachSet = set; coaching = coachPlan(set); chosen = null; stopSim();
    const s = coaching.ref.samples, tall = [coaching.ref, ...set].find(l => l.samples[0][Y] !== undefined);
    // Laps from before height was recorded borrow it from a newer lap of the same track.
    const y = tall ? s.map(r => at(tall.samples, r[D], Y) ?? tall.samples.at(-1)[Y]) : s.map(() => 0), low = Math.min(...y);
    const span = k => [Math.min(...s.map(r => r[k])), Math.max(...s.map(r => r[k]))], [x0, x1] = span(X), [z0, z1] = span(Z);
    const size = Math.max(x1 - x0, z1 - z0), rise = Math.max(...y) - low;
    const lift = rise > 1 ? Math.max(1, Math.min(10, Math.round(size * 0.07 / rise))) : 1; // hills are tiny beside the length of a track
    road = s.map((r, i) => ({ d: r[D], x: r[X], z: r[Z], y: (y[i] - low) * lift, c: r[BRK] > 0.1 ? color.bad : r[THR] > 0.9 ? color.good : color.warn }));
    home = { x: (x0 + x1) / 2, z: (z0 + z1) / 2, y: 0, r: size * 0.62, yaw: x1 - x0 > z1 - z0 ? 0.35 : 1.2, pitch: 0.62 };
    cam = { ...home };
    setText('co-height', !tall ? 'Flat for now: your next lap here records the hills.' : lift > 1 ? `Hills drawn ${lift}× taller` : '');
  }
  const { corners: list, count } = coaching, work = list.filter(c => c.focus).sort((a, b) => b.lost - a.lost);
  setText('co-note', count < 3 ? `${count ? `${count} clean lap${count > 1 ? 's' : ''} here` : 'No clean laps here yet, so these marks come from a lap with a rewind or pit stop'}. Drive three without a rewind and the coach starts moving your braking points.`
    : work.length ? 'Work on the highlighted corners first. The marks move at most 10 m at a time, after each clean lap.' : 'Every mark is at your best point. Now work on getting to full throttle sooner.');
  $('co-list').replaceChildren(...[...work, ...list.filter(c => !c.focus)].map(c => {
    const s = coaching.ref.samples;
    const b = el('button', { className: c.focus ? 'focus' : '', onclick: () => choose(c) }, el('b', { textContent: c.n }), el('strong', { textContent: tip(c) }),
      el('span', { textContent: c.kind ? `Brake ${Math.round(c.apex - c.mark)} m before the slowest point, at about ${Math.round(speed(at(s, c.mark, KMH)))} ${unit()}. Slow to ${Math.round(speed(c.slowest))}.` : `Slowest point ${Math.round(speed(c.slowest))} ${unit()}.` }));
    b.setAttribute('aria-pressed', c === chosen);
    return el('li', {}, b);
  }));
  drawRoad();
}
const roadAt = d => road[Math.max(0, Math.min(road.length - 1, rowIndex(road, d, 'd')))];
function choose(c) {
  chosen = c; follow(false);
  const i = [...$('co-list').children].findIndex(li => li.querySelector('b').textContent === `${c.n}`);
  [...$('co-list').children].forEach((li, k) => li.firstChild.setAttribute('aria-pressed', k === i));
  const from = roadAt(c.kind ? c.mark : c.from), to = roadAt(c.apex);
  // Looks along the road towards the corner, from behind the braking point.
  fly({ x: (from.x + to.x) / 2, z: (from.z + to.z) / 2, y: (from.y + to.y) / 2, r: Math.max(110, Math.hypot(to.x - from.x, to.z - from.z) * 0.95), yaw: Math.atan2(to.x - from.x, to.z - from.z), pitch: 0.5 });
  if (innerWidth <= 760) $('co-map').scrollIntoView({ block: 'nearest' });
}
function fly(goal) {
  const start = { ...cam }, began = performance.now(), mine = ++flight, length = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 700;
  const turn = Math.atan2(Math.sin(goal.yaw - start.yaw), Math.cos(goal.yaw - start.yaw)); // the short way round
  (function move() {
    if (mine !== flight) return;
    const t = length ? Math.min(1, (performance.now() - began) / length) : 1, e = t * t * (3 - 2 * t);
    for (const k of ['x', 'y', 'z', 'pitch']) cam[k] = start[k] + (goal[k] - start[k]) * e;
    cam.r = start.r * (goal.r / start.r) ** e; cam.yaw = start.yaw + turn * e;
    drawRoad();
    if (t < 1) requestAnimationFrame(move);
  })();
}
$('co-out').onclick = () => { follow(false); fly(home); };
$('co-top').onclick = () => { follow(false); fly({ ...cam, pitch: Math.PI / 2 }); };

// Your saved laps drive the track together, all starting at the same moment.
let sim = null;
function startSim() {
  const good = clean(), list = good.length ? good : set, best = bestOf(list), others = list.filter(l => l !== best).slice(-3);
  const cars = others.map(l => ({ lap: l, name: time(l.time), paint: '#8f9a94' }));
  if (good.length > 1) { const lap = bestParts(good, coaching.corners.map(c => c.from)); cars.push({ lap, name: `Target ${time(lap.time)}`, paint: color.a }); }
  cars.push({ lap: best, name: `Best ${time(best.time)}`, paint: '#f4f6f2' });
  sim = { cars, best, t: 0, end: Math.max(...cars.map(c => c.lap.time)), playing: true, rate: 1, tick: performance.now(), follow: false, yaw: 0 };
  chosen = null;
  for (const li of $('co-list').children) li.firstChild.setAttribute('aria-pressed', false);
  $('co-sim').hidden = false; $('co-seek').max = sim.end;
  setText('co-drive', 'Stop'); setText('co-rate', '1×'); setText('co-play', 'Pause');
  setText('co-about', good.length > 1 ? 'Target joins the quickest parts of your clean laps.' : good.length ? 'Drive another clean lap here to get a target car.' : 'This lap has a rewind or pit stop.');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) fly(home); else follow(true);
}
function stopSim() {
  if (!sim) return;
  sim = null; $('co-sim').hidden = true; setText('co-drive', 'Drive my laps');
}
function follow(on) {
  if (!sim) return;
  if (on) { flight++; chosen = null; cam.r = 75; cam.pitch = 0.32; sim.yaw = 0; }
  sim.follow = on; $('co-follow').setAttribute('aria-pressed', on);
}
function playSim(on) { sim.playing = on; sim.tick = performance.now(); setText('co-play', on ? 'Pause' : 'Play'); }
$('co-drive').onclick = () => { if (sim) { stopSim(); fly(home); } else startSim(); };
$('co-play').onclick = () => { if (sim.t >= sim.end) sim.t = 0; playSim(!sim.playing); };
$('co-rate').onclick = () => { sim.rate = sim.rate === 8 ? 1 : sim.rate * 2; setText('co-rate', `${sim.rate}×`); };
$('co-follow').onclick = () => { if (sim.follow) { follow(false); fly(home); } else follow(true); };
$('co-seek').oninput = e => { sim.t = Number(e.target.value); };
const moment = (lap, t) => { const s = lap.samples, v = Math.max(s[0][T], Math.min(t, s.at(-1)[T])); return k => at(s, v, k, T); };
const height = d => roadAt(d) && (at(road, d, 'y', 'd') ?? roadAt(d).y);
(function drive() {
  requestAnimationFrame(drive);
  if (!sim || tab !== 'coaching') { if (sim) sim.tick = performance.now(); return; }
  const now = performance.now();
  if (sim.playing) { sim.t = Math.min(sim.end, sim.t + (now - sim.tick) / 1000 * sim.rate); if (sim.t >= sim.end) playSim(false); }
  sim.tick = now;
  const you = moment(sim.best, sim.t), d = you(D), s = sim.best.samples;
  if (sim.follow) {
    const a = roadAt(d - 25), b = roadAt(d + 35);
    Object.assign(cam, { x: you(X), z: you(Z), y: height(d), yaw: Math.atan2(b.x - a.x, b.z - a.z) + sim.yaw });
  }
  $('co-seek').value = sim.t;
  setText('co-clock', time(sim.t));
  let i = rowIndex(s, d); while (i > 0 && s[i][GEAR] > 10) i--;
  setText('co-now', `${Math.round(speed(you(KMH)))} ${unit()}, gear ${s[i][GEAR] || 'R'}${you(BRK) > 0.1 ? ', braking' : you(THR) > 0.9 ? ', flat out' : ''}`);
  const target = sim.cars.find(c => c.paint === color.a);
  if (target) {
    const there = Math.min(moment(target.lap, sim.t)(D), s.at(-1)[D]), gap = sim.t >= target.lap.time ? sim.best.time - target.lap.time : (at(s, there, T) ?? sim.t) - sim.t;
    setText('co-gap', Math.abs(gap) < 0.05 ? 'Level with the target' : `Target ${Math.abs(gap).toFixed(1)} s ${gap > 0 ? 'ahead' : 'behind'}`);
  } else setText('co-gap', '');
  drawRoad();
})();

function drawRoad() {
  const { g, w, h } = canvas($('co-map'));
  if (!w || !h || !road.length) return;
  const f = Math.min(w, h) * 0.9, sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw), sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch), back = cam.r * 1.7, near = cam.r * 0.05;
  const see = (x, y, z) => { // [screen x, screen y, depth], or null behind the camera
    const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z, ahead = dx * sy + dz * cy, depth = back + ahead * cp - dy * sp;
    return depth < near ? null : [w / 2 + (dx * cy - dz * sy) * f / depth, h / 2 - (ahead * sp + dy * cp) * f / depth, depth];
  };
  const shape = (points, fill) => { g.fillStyle = fill; g.beginPath(); for (const p of points) g.lineTo(p[0], p[1]); g.closePath(); g.fill(); g.strokeStyle = fill; g.lineWidth = 0.7; g.stroke(); }; // the outline closes the seams between pieces

  // Ground grid, so that height and distance can be judged
  const cell = 10 ** Math.floor(Math.log10(home.r)) / 2, edge = home.r * 1.1, x0 = Math.floor((home.x - edge) / cell), x1 = Math.ceil((home.x + edge) / cell), z0 = Math.floor((home.z - edge) / cell), z1 = Math.ceil((home.z + edge) / cell);
  g.lineWidth = 1; g.strokeStyle = '#262d2a'; g.beginPath();
  const join = (a, b) => { if (a && b) { g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); } };
  for (let i = x0; i <= x1; i++) for (let k = z0; k <= z1; k++) {
    const p = see(i * cell, 0, k * cell);
    if (i < x1) join(p, see((i + 1) * cell, 0, k * cell));
    if (k < z1) join(p, see(i * cell, 0, (k + 1) * cell));
  }
  g.stroke();

  // A raised road with solid sides, 24 m wide up close and wider from far away so that it still reads as a road.
  // shortcut: Forza sends only the car's position, so the width is drawn and not measured; the coloured line is where you drove
  const half = Math.max(12, back / f * 13), base = half, n = road.length, closed = Math.hypot(road[0].x - road[n - 1].x, road[0].z - road[n - 1].z) < 150;
  const wrap = i => road[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
  const reach = Math.max(1, Math.round(half / ((road[n - 1].d - road[0].d) / n || 1))); // a direction averaged over the road's width keeps tight corners from folding
  const eyeX = cam.x - sy * cp * back, eyeZ = cam.z - cy * cp * back;
  const slice = (r, i) => {
    const a = wrap(i - reach), b = wrap(i + reach), l = Math.hypot(b.x - a.x, b.z - a.z) || 1, ox = (b.z - a.z) / l, oz = -(b.x - a.x) / l;
    const side = (k, y = r.y + base) => see(r.x + ox * half * k, y, r.z + oz * half * k), facing = (eyeX - r.x) * ox + (eyeZ - r.z) * oz > 0 ? 1 : -1;
    return { mid: side(0), l: side(-1), r: side(1), il: side(-0.9), ir: side(0.9), a: side(-0.2), b: side(0.2), foot: [side(-1, 0), side(1, 0)], facing, light: Math.round(20 + 16 * Math.abs(ox)) };
  };
  const edges = road.map(slice), pieces = [];
  const whole = e => e.mid && e.l && e.r && e.il && e.ir && e.a && e.b && e.foot[0] && e.foot[1];
  for (let i = 0; i < n - (closed ? 0 : 1); i++) {
    const p = edges[i], q = edges[(i + 1) % n];
    if (whole(p) && whole(q)) pieces.push([p.mid[2] + q.mid[2], p, q, road[i].c]);
  }
  pieces.sort((a, b) => b[0] - a[0]);
  for (const [, p, q, c] of pieces) {
    const right = p.facing > 0; // only the side towards the viewer can be seen
    shape(right ? [p.r, q.r, q.foot[1], p.foot[1]] : [p.l, q.l, q.foot[0], p.foot[0]], `hsl(155 12% ${p.light}%)`);
    shape([p.l, q.l, q.r, p.r], '#3d4441');
    shape([p.l, q.l, q.il, p.il], '#d5dcd7');
    shape([p.r, q.r, q.ir, p.ir], '#d5dcd7');
    shape([p.a, q.a, q.b, p.b], c);
  }
  const across = (d, stroke, width) => { const e = edges[road.indexOf(roadAt(d))]; if (e.l && e.r) { g.lineWidth = width; line(g, [e.l, e.r], stroke); } };
  across(road[0].d, '#f4f6f2', 4);
  for (const c of coaching.corners) if (c.kind) across(c.mark, c === chosen ? color.bad : c.focus ? color.warn : '#aab4ad', c.focus || c === chosen ? 5 : 3);

  // Posts and labels sit on top, so that a hill never hides a braking point.
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const close = cam.r < home.r * 0.45, tall = cam.r * 0.13;
  const pill = (x, y, half, round, fill, label) => { g.beginPath(); g.roundRect(x - half, y - 11, half * 2, 22, round); g.fillStyle = fill; g.fill(); g.fillStyle = '#101312'; g.fillText(label, x, y + 1); };
  const post = (d, stroke, up, label, wide) => {
    const r = roadAt(d), foot = see(r.x, r.y + base, r.z), head = see(r.x, r.y + base + up, r.z);
    if (!foot || !head) return;
    g.lineWidth = 3; line(g, [foot, head], stroke);
    // From above a post has no length, so its label is pushed clear of the road.
    const y = Math.min(head[1], foot[1] - 22);
    g.font = '600 13px "Avenir Next", sans-serif';
    const half = wide ? g.measureText(label).width / 2 + 8 : 11;
    pill(head[0], y, half, wide ? 4 : 11, stroke, label);
  };
  for (const c of [...coaching.corners].sort((a, b) => a.focus - b.focus)) {
    if (c === chosen && close) continue;
    post(c.kind ? c.mark : c.apex, c.focus ? color.warn : '#aab4ad', tall * 0.6, `${c.n}`);
  }
  if (chosen && close) {
    const c = chosen;
    post(c.apex, '#aab4ad', tall * 0.5, `Slowest, ${Math.round(speed(c.slowest))} ${unit()}`, true);
    if (c.kind) {
      if (Math.abs(c.usual - c.mark) >= 4) post(c.usual, '#aab4ad', tall * 0.5, 'Your usual', true);
      post(c.mark, color.bad, tall * 1.15, `Corner ${c.n}: brake here`, true);
    }
  }
  if (!sim) return;
  // Cars are where you really drove, but drawn larger than life like the road. Far ones first.
  const wide = half * 0.15, long = wide * 2.3;
  const cars = sim.cars.map(c => {
    const now = moment(c.lap, sim.t), d = now(D), s = c.lap.samples, clip = v => Math.max(s[0][D], Math.min(s.at(-1)[D], v));
    const ax = at(s, clip(d - 8), X), az = at(s, clip(d - 8), Z), bx = at(s, clip(d + 8), X), bz = at(s, clip(d + 8), Z), l = Math.hypot(bx - ax, bz - az) || 1;
    return { ...c, x: now(X), z: now(Z), y: height(d) + base, fx: (bx - ax) / l, fz: (bz - az) / l, brake: now(BRK) > 0.1, spot: see(now(X), height(d) + base, now(Z)) };
  }).filter(c => c.spot).sort((a, b) => b.spot[2] - a.spot[2]);
  for (const c of cars) {
    const point = (side, along, up) => see(c.x + c.fz * side * wide + c.fx * along * long, c.y + up * wide, c.z - c.fx * side * wide + c.fz * along * long);
    const face = (points, fill, shade) => { if (!points.every(Boolean)) return; shape(points, fill); if (shade) shape(points, `rgb(0 0 0 / ${shade})`); };
    const ex = eyeX - c.x, ez = eyeZ - c.z, ahead = ex * c.fx + ez * c.fz > 0 ? 1 : -1, beside = ex * c.fz - ez * c.fx > 0 ? 1 : -1;
    const box = (w, from, to, low, high, fill, tail) => {
      const end = ahead > 0 ? to : from;
      face([point(beside * w, from, low), point(beside * w, to, low), point(beside * w, to, high), point(beside * w, from, high)], fill, 0.35);
      face([point(-w, end, low), point(w, end, low), point(w, end, high), point(-w, end, high)], fill, 0.5);
      if (tail && ahead < 0) for (const k of [-1, 1]) face([point(k * w, end, high * 0.5), point(k * w * 0.45, end, high * 0.5), point(k * w * 0.45, end, high * 0.9), point(k * w, end, high * 0.9)], c.brake ? '#ff2a1f' : '#5e1512');
      face([point(-w, from, high), point(w, from, high), point(w, to, high), point(-w, to, high)], fill);
    };
    face([point(-1.15, -1.06, 0), point(1.15, -1.06, 0), point(1.15, 1.06, 0), point(-1.15, 1.06, 0)], 'rgb(0 0 0 / 0.45)');
    box(1, -1, 1, 0.2, 0.75, c.paint, true);
    box(0.78, -0.55, 0.3, 0.75, 1.3, '#1b2422');
    box(0.7, -0.45, 0.12, 1.3, 1.36, c.paint);
  }
  g.font = '600 13px "Avenir Next", sans-serif';
  const taken = [];
  for (const c of cars.reverse()) { // nearest first; the rest move up so that names never cover each other
    const top = see(c.x, c.y + wide * 2.2, c.z), w2 = g.measureText(c.name).width / 2 + 8;
    if (!top) continue;
    let y = top[1] - 14;
    while (taken.some(o => Math.abs(o.x - top[0]) < o.w + w2 && Math.abs(o.y - y) < 24)) y -= 6;
    taken.push({ x: top[0], y, w: w2 });
    pill(top[0], y, w2, 4, c.paint, c.name);
  }
}
// Drag to turn, two fingers or the wheel to zoom.
const fingers = new Map();
const zoom = by => { flight++; cam.r = Math.max(60, Math.min(home.r * 1.6, cam.r * by)); drawRoad(); };
const turn = (yaw, pitch) => { flight++; if (sim?.follow) sim.yaw += yaw; else cam.yaw += yaw; cam.pitch = Math.max(0.12, Math.min(Math.PI / 2, cam.pitch + pitch)); drawRoad(); };
const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; };
$('co-map').onpointerdown = e => { $('co-map').setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.offsetX, e.offsetY]); };
$('co-map').onpointermove = e => {
  const was = fingers.get(e.pointerId);
  if (!was) return;
  const before = fingers.size === 2 && spread();
  fingers.set(e.pointerId, [e.offsetX, e.offsetY]);
  if (before) zoom(before / spread()); else if (fingers.size === 1) turn((e.offsetX - was[0]) * -0.006, (e.offsetY - was[1]) * 0.005);
};
$('co-map').onpointerup = $('co-map').onpointercancel = e => fingers.delete(e.pointerId);
$('co-map').addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });
$('co-map').onkeydown = e => {
  const act = { ArrowLeft: () => turn(0.12, 0), ArrowRight: () => turn(-0.12, 0), ArrowUp: () => turn(0, 0.08), ArrowDown: () => turn(0, -0.08), '+': () => zoom(0.85), '=': () => zoom(0.85), '-': () => zoom(1.18) }[e.key];
  if (act) { e.preventDefault(); act(); }
};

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
$('r-csv').onclick = () => {
  const rows = [['distance_m', 'time_s', 'speed_kmh', 'throttle', 'brake', 'gear', 'x', 'z', 'rpm', 'steering', 'power_kw', 'balance', 'height_m'].slice(0, replay.samples[0].length), ...replay.samples];
  const url = URL.createObjectURL(new Blob([rows.map(r => r.join()).join('\n')], { type: 'text/csv' }));
  el('a', { href: url, download: `${replay.trackName} ${time(replay.time)}.csv`.replace(/[/:]/g, '-') }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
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
  setText('r-carname', [replay.carName, replay.rewound && 'rewind used', replay.pit && 'pit stop'].filter(Boolean).join(', '));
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
  if (tab === 'insights') drawInsights();
  if (tab === 'coaching') drawCoaching();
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
