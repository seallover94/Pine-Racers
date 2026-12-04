// Menus, garage, settings, online lobby and race lifecycle.
import * as THREE from 'three';
import { TRACK_DEFS, TRACK_IDS, getTrack } from '../shared/tracks.js';
import { CARS, CAR_IDS, PAINTS, UPGRADES, carStats, statBars } from '../shared/cars.js';
import { settings, saveSettings, resetSettings, SETTINGS_PAGES, onSettingsChange } from './settings.js';
import { STATIC, localBests, saveLocalBest, account, displayName, signedIn, refreshProfile, login, register, logout, setGuestName, choose, buyCar, buyUpgrade, reward, getTimes, postTime, upgradesFor, CAR_COST } from './store.js';
import { buildWorld } from './world.js';
import { buildCar } from './carmesh.js';
import { Race } from './race.js';
import { Net } from './net.js';
import { fmtTime } from './hud.js';
import { initAudio, sfx, startMusic, stopMusic } from './audio.js';
import { readMenuNav, onGamepadChange, clearPressed } from './input.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

// ------------------------------------------------------------------ renderer
const canvas = $('#view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2) * settings.graphics.resolution);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
function resize() { renderer.setSize(window.innerWidth, window.innerHeight, false); }
window.addEventListener('resize', resize);
resize();

let race = null;
let lastRaceOpts = null;
let screen = 'title';
const history = [];
let menuScene = null;
let garage = null;
let net = null;
let currentRoom = null;
const state = { mode: 'grandprix', track: 'pines', freeTrack: 'pines' };

// ------------------------------------------------------------------ helpers
function toast(text, ms = 2600) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), ms);
}
function loading(on, tip) {
  $('#loading').classList.toggle('show', on);
  if (tip) $('#loadingTip').textContent = tip;
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

function show(name, push = true) {
  if (push && screen && screen !== name) history.push(screen);
  screen = name;
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
  if (name === 'garage') openGarage(); else closeGarage();
  if (name === 'race') renderRaceSetup();
  if (name === 'free') renderFree();
  if (name === 'settings') renderSettings();
  if (name === 'account') renderAccount();
  if (name === 'online') openOnline();
  if (name === 'title') { history.length = 0; updateAcct(); }
  focusFirst();
}
function back() {
  if (settingsFromPause && screen === 'settings') { settingsFromPause = false; $$('.screen').forEach((s) => s.classList.remove('active')); $('#pause').classList.add('show'); focusFirst(); return; }
  if (screen === 'online' && currentRoom) { net?.send({ t: 'leave' }); currentRoom = null; renderRoom(); net?.send({ t: 'list' }); return; }
  const prev = history.pop() || 'title';
  sfx.back();
  show(prev, false);
}

document.addEventListener('click', (e) => {
  initAudio();
  const nav = e.target.closest('[data-nav]');
  if (nav && STATIC && nav.dataset.nav === 'online') { sfx.back(); toast('Online play is not in this test version yet. Try Race or Free Drive!'); return; }
  if (nav) { sfx.click(); show(nav.dataset.nav); }
  if (e.target.closest('[data-back]')) back();
  if (e.target.closest('[data-action="exit"]')) { sfx.click(); show('exit'); try { window.close(); } catch {} }
});
document.addEventListener('keydown', (e) => {
  initAudio();
  if (e.key === 'Escape' && !race && screen !== 'title') { e.preventDefault(); back(); }
});

function updateAcct() {
  $$('[data-coins]').forEach((el) => (el.textContent = '🪙 ' + account.profile.coins));
  const b = $('[data-acct-btn]');
  b.textContent = STATIC ? '👤 ' + displayName() : signedIn() ? '👤 ' + account.name : 'Sign in · ' + displayName();
  const ob = $('[data-online-btn]');
  if (STATIC && ob) { ob.innerHTML = 'Play Online <small style="opacity:.6;font-weight:500">· coming soon</small>'; ob.setAttribute('aria-disabled', 'true'); ob.style.opacity = '0.6'; }
}

// ------------------------------------------------------------------ menu background
async function buildMenuScene() {
  const track = getTrack('pines');
  const w = buildWorld(track, { style: settings.graphics.style, quality: 'low' });
  const cam = new THREE.PerspectiveCamera(55, 1, 0.5, 2000);
  // A few parked cars by the start line.
  const s = track.pointAt(-14, 0);
  CAR_IDS.forEach((id, i) => {
    const c = buildCar(id, PAINTS[[0, 5, 2, 3][i]].color, settings.graphics.style);
    const p = track.pointAt(-10 - i * 7, i % 2 ? -3.2 : 3.2);
    c.group.position.set(p.x, p.y, p.z);
    c.group.rotation.y = p.heading;
    w.scene.add(c.group);
  });
  menuScene = { w, cam, track, t: 0, center: s };
}
function renderMenu(dt) {
  if (!menuScene) return;
  const m = menuScene;
  m.t += dt;
  const p = m.track.pointAt(-20, 0);
  const a = m.t * 0.06;
  m.cam.position.set(p.x + Math.sin(a) * 34, p.y + 11 + Math.sin(m.t * 0.2) * 2, p.z + Math.cos(a) * 34);
  m.cam.lookAt(p.x, p.y + 2, p.z);
  m.cam.aspect = window.innerWidth / window.innerHeight;
  m.cam.updateProjectionMatrix();
  m.w.update(dt, m.t, m.cam);
  renderer.render(m.w.scene, m.cam);
}

// ------------------------------------------------------------------ track cards
function drawTrackThumb(cv, id) {
  const t = getTrack(id);
  const g = cv.getContext('2d');
  const W = cv.width = 400, H = cv.height = 220;
  const snow = t.theme === 'snow';
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, snow ? '#9fb8cc' : '#2e6b3b');
  grd.addColorStop(1, snow ? '#e6eef5' : '#1c4426');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < t.count; i++) { minX = Math.min(minX, t.x[i]); maxX = Math.max(maxX, t.x[i]); minZ = Math.min(minZ, t.z[i]); maxZ = Math.max(maxZ, t.z[i]); }
  const sc = Math.min((W - 40) / (maxX - minX), (H - 30) / (maxZ - minZ));
  const ox = W / 2 - ((minX + maxX) / 2) * sc, oz = H / 2 - ((minZ + maxZ) / 2) * sc;
  g.lineJoin = 'round';
  g.beginPath();
  for (let i = 0; i <= t.count; i += 3) { const k = i % t.count; const x = ox + t.x[k] * sc, y = oz + t.z[k] * sc; i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.closePath();
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 10; g.stroke();
  g.strokeStyle = '#f5f5f5'; g.lineWidth = 5; g.stroke();
  for (let i = 0; i < t.count; i++) if (t.tag[i]) {
    g.fillStyle = t.tag[i] === 'bridge' ? '#ffb64a' : '#555';
    g.fillRect(ox + t.x[i] * sc - 3, oz + t.z[i] * sc - 3, 6, 6);
  }
}
function trackCards(container, selected, onPick) {
  container.innerHTML = '';
  for (const id of TRACK_IDS) {
    const d = TRACK_DEFS[id];
    const b = document.createElement('button');
    b.className = 'track-card' + (id === selected ? ' on' : '');
    b.innerHTML = `<canvas></canvas><div class="t"><b>${d.name}</b><small>${d.blurb}</small></div>`;
    drawTrackThumb(b.querySelector('canvas'), id);
    b.onclick = () => { sfx.click(); onPick(id); };
    container.appendChild(b);
  }
}
function carLine() {
  const p = account.profile;
  return `Driving the <b>${CARS[p.car].name}</b> in ${PAINTS.find((x) => x.id === p.paint)?.name || 'paint'} · <a href="#" data-goto-garage>change in Garage</a>`;
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-goto-garage]')) { e.preventDefault(); show('garage'); } });

// ------------------------------------------------------------------ race setup
const raceEl = $('#screen-race');
function renderRaceSetup() {
  raceEl.querySelector('.panel').dataset.mode = state.mode;
  $$('[data-mode]', raceEl).forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  trackCards($('[data-tracks]', raceEl), state.track, (id) => { state.track = id; renderRaceSetup(); });
  $('[data-carline]', raceEl).innerHTML = carLine();
  $('[data-level]', raceEl).value = settings.gameplay.aiLevel;
  $('[data-laps]', raceEl).value = settings.gameplay.laps;
  $('[data-laps-out]', raceEl).textContent = settings.gameplay.laps;
  loadBoard();
}
async function loadBoard() {
  const list = $('[data-board]', raceEl);
  $('[data-board-track]', raceEl).textContent = TRACK_DEFS[state.track].name;
  list.innerHTML = '<li class="muted">Loading…</li>';
  if (STATIC) {
    const b = localBests()[state.track];
    list.innerHTML = (b ? `<li class="me"><span>Your best <small class="muted">${CARS[b.car]?.name || ''}</small></span><span>${fmtTime(b.time)}</span></li>` : '<li class="muted">No lap set yet. Try Time Trial!</li>') +
      '<li class="muted small">Shared leaderboards come with the online version. Your best lap is saved in this browser.</li>';
    return;
  }
  try {
    const times = await getTimes(state.track);
    list.innerHTML = times.length ? times.map((t) => `<li class="${t.name === account.name ? 'me' : ''}"><span>${esc(t.name)} <small class="muted">${CARS[t.car]?.name || ''}</small></span><span>${fmtTime(t.time)}</span></li>`).join('') : '<li class="muted">No times yet. Set the first one in Time Trial!</li>';
  } catch { list.innerHTML = '<li class="muted">Leaderboard unavailable.</li>'; }
}
$$('[data-mode]', raceEl).forEach((b) => b.addEventListener('click', () => { sfx.click(); state.mode = b.dataset.mode; renderRaceSetup(); }));
$('[data-ai]', raceEl).addEventListener('input', (e) => ($('[data-ai-out]', raceEl).textContent = e.target.value));
$('[data-laps]', raceEl).addEventListener('input', (e) => { $('[data-laps-out]', raceEl).textContent = e.target.value; settings.gameplay.laps = +e.target.value; saveSettings(); });
$('[data-level]', raceEl).addEventListener('change', (e) => { settings.gameplay.aiLevel = e.target.value; saveSettings(); });
$('[data-start-race]', raceEl).addEventListener('click', () => {
  sfx.click();
  const tt = state.mode === 'timetrial';
  startRace({ mode: state.mode, trackId: state.track, laps: tt ? 3 : +$('[data-laps]', raceEl).value, aiCount: tt ? 0 : +$('[data-ai]', raceEl).value, aiLevel: $('[data-level]', raceEl).value });
});

function renderFree() {
  const el = $('#screen-free');
  trackCards($('[data-free-tracks]', el), state.freeTrack, (id) => { state.freeTrack = id; renderFree(); });
  $('[data-carline]', el).innerHTML = carLine();
}
$('[data-start-free]').addEventListener('click', () => { sfx.click(); startRace({ mode: 'free', trackId: state.freeTrack, laps: Infinity, aiCount: 0 }); });

// ------------------------------------------------------------------ race lifecycle
function playerInfo() {
  const p = account.profile;
  return { name: displayName(), car: p.car, paint: p.paint, upgrades: upgradesFor(p.car) };
}

async function startRace(opts) {
  initAudio();
  stopMusic();
  loading(true, 'Building ' + TRACK_DEFS[opts.trackId].name + '…');
  await nextFrame();
  await nextFrame();
  if (race) { race.destroy(); race = null; }
  closeGarage();
  $$('.screen').forEach((s) => s.classList.remove('active'));
  $('#pause').classList.remove('show');
  $('#vehicle').classList.remove('show');
  lastRaceOpts = opts;
  try {
    race = new Race(renderer, $('#hud'), {
      ...opts,
      player: playerInfo(),
      onPause: () => togglePause(),
      onFinish: (r) => onRaceFinish(r),
    });
  } catch (err) {
    console.error(err);
    loading(false);
    toast('Could not build the race: ' + err.message);
    show('title');
    return;
  }
  $('#hud').classList.add('show');
  loading(false);
  screen = null;
  race.start();
}

function endRace() {
  if (race) { race.destroy(); race = null; }
  $('#hud').classList.remove('show');
  $('#pause').classList.remove('show');
  $('#vehicle').classList.remove('show');
  startMusic(true);
}

let settingsFromPause = false;
function togglePause(force) {
  if (!race) return;
  const pause = $('#pause');
  const open = force !== undefined ? force : !pause.classList.contains('show');
  if (race.phase === 'done' && open) return;
  if (performance.now() - (togglePause.at || 0) < 300) return; // one button press, read twice
  togglePause.at = performance.now();
  pause.classList.toggle('show', open);
  $('#vehicle').classList.remove('show');
  race.setPaused(open);
  $('[data-pause-note]').textContent = race.online ? 'Online races keep running while this menu is open.' : '';
  $('[data-pause="restart"]').disabled = race.online;
  $('[data-pause="vehicle"]').disabled = race.online;
  if (open) { sfx.click(); focusFirst(); }
  clearPressed();
}
$$('[data-pause]').forEach((b) => b.addEventListener('click', () => {
  sfx.click();
  const a = b.dataset.pause;
  if (a === 'resume') togglePause(false);
  if (a === 'restart') startRace(lastRaceOpts);
  if (a === 'settings') { settingsFromPause = true; $('#pause').classList.remove('show'); history.length = 0; screen = null; show('settings', false); }
  if (a === 'vehicle') openVehiclePicker();
  if (a === 'menu') {
    if (race?.online) net?.send({ t: 'leave' });
    endRace();
    show('title');
  }
}));

// Settings opened from the pause menu: back returns to the pause menu.
function vehicleDraft() { return vehicleDraft.v || (vehicleDraft.v = { car: account.profile.car, paint: account.profile.paint }); }
function openVehiclePicker() {
  vehicleDraft.v = { car: account.profile.car, paint: account.profile.paint };
  $('#pause').classList.remove('show');
  $('#vehicle').classList.add('show');
  renderVehiclePicker();
  focusFirst();
}
function renderVehiclePicker() {
  const d = vehicleDraft();
  const cars = $('[data-quick-cars]');
  cars.innerHTML = '';
  for (const id of CAR_IDS) {
    if (!account.profile.owned[id]) continue;
    const b = document.createElement('button');
    b.className = 'car-btn' + (d.car === id ? ' on' : '');
    b.textContent = CARS[id].name;
    b.onclick = () => { d.car = id; sfx.click(); renderVehiclePicker(); };
    cars.appendChild(b);
  }
  paintSwatches($('[data-quick-paints]'), d.paint, (p) => { d.paint = p; renderVehiclePicker(); });
}
$('[data-vehicle-ok]').addEventListener('click', async () => { const d = vehicleDraft(); await choose(d.car, d.paint); startRace(lastRaceOpts); });
$('[data-vehicle-cancel]').addEventListener('click', () => { $('#vehicle').classList.remove('show'); $('#pause').classList.add('show'); focusFirst(); });

async function onRaceFinish(r) {
  const el = $('#screen-results');
  const body = $('[data-res-body]', el);
  let html = '';
  if (r.mode === 'timetrial') {
    $('[data-res-title]', el).textContent = 'Time Trial complete';
    html += `<p class="res-big">${fmtTime(r.bestLap)}</p><p class="muted">Best lap · total ${fmtTime(r.time)}</p>`;
    if (STATIC) {
      const res = saveLocalBest(r.track, r.bestLap, r.car);
      html += res.improved ? `<p>New personal best on ${TRACK_DEFS[r.track].name}!</p>` : `<p class="muted">Your best is still ${fmtTime(res.best.time)}.</p>`;
    } else if (signedIn()) {
      try {
        const res = await postTime(r.track, r.bestLap, r.car);
        html += `<p>${res.improved ? `New personal best! You're <b>#${res.rank}</b> on ${TRACK_DEFS[r.track].name}.` : `Your best on the board is still faster (you're #${res.rank}).`}</p>`;
      } catch (e) { html += `<p class="muted">${esc(e.message)}</p>`; }
    } else html += '<p class="muted">Sign in to post your lap to the leaderboard.</p>';
  } else if (r.mode === 'free') {
    return;
  } else {
    const ord = ['th', 'st', 'nd', 'rd'][r.place] || 'th';
    $('[data-res-title]', el).textContent = r.place === 1 ? 'You win!' : 'Race complete';
    html += `<p class="res-big">${r.place}${r.place <= 3 ? ord : 'th'} <small class="muted" style="font-size:1rem">of ${r.racers}</small></p>`;
    html += `<p class="muted">Time ${fmtTime(r.time)} · best lap ${fmtTime(r.bestLap)}</p>`;
    html += '<ol class="res-list">' + r.order.map((o) => `<li class="${o.me ? 'me' : ''}"><span><span style="color:${o.color}">●</span> ${esc(o.name)}</span><span>${o.time ? fmtTime(o.time) : 'racing…'}</span></li>`).join('') + '</ol>';
    const coins = await reward(r.place, r.racers);
    if (coins) html += `<p>+${coins} coins 🪙 <span class="muted">(${account.profile.coins} total)</span></p>`;
  }
  body.innerHTML = html;
  $('[data-res-again]', el).style.display = r.mode === 'online' ? 'none' : '';
  $('#hud').classList.add('show');
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-results'));
  screen = 'results';
  focusFirst();
}
$('[data-res-again]').addEventListener('click', () => { sfx.click(); startRace(lastRaceOpts); });
$('[data-res-menu]').addEventListener('click', () => {
  sfx.click();
  const wasOnline = race?.online;
  endRace();
  if (wasOnline) { show('online'); } else show('title');
});

// ------------------------------------------------------------------ garage
function paintSwatches(container, current, onPick) {
  container.innerHTML = '';
  for (const p of PAINTS) {
    const b = document.createElement('button');
    b.className = 'paint' + (p.id === current ? ' on' : '');
    b.style.background = '#' + p.color.toString(16).padStart(6, '0');
    b.title = p.name;
    b.setAttribute('aria-label', p.name);
    b.onclick = () => { sfx.click(); onPick(p.id); };
    container.appendChild(b);
  }
}

function openGarage() {
  if (!garage) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1a2a22);
    scene.fog = new THREE.Fog(0x1a2a22, 20, 60);
    scene.add(new THREE.HemisphereLight(0xdfefff, 0x3a4a3a, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(6, 10, 8);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xffb070, 0.8);
    rim.position.set(-8, 4, -6);
    scene.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 48), new THREE.MeshLambertMaterial({ color: 0x24362c }));
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.4, 0.3, 40), new THREE.MeshLambertMaterial({ color: 0x3a4b40 }));
    plate.position.y = 0.15;
    scene.add(plate);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(4.3, 0.06, 6, 60), new THREE.MeshBasicMaterial({ color: 0xff8a1f }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.31;
    scene.add(ring);
    // Some low-poly pines around the showroom
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2, r = 16 + (i % 3) * 5;
      const tree = new THREE.Mesh(new THREE.ConeGeometry(1.6, 5, 7), new THREE.MeshLambertMaterial({ color: 0x2f6b36, flatShading: true }));
      tree.position.set(Math.cos(a) * r, 2.5, Math.sin(a) * r);
      scene.add(tree);
    }
    const cam = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
    garage = { scene, cam, plate, car: null, carId: null, yaw: 0.6, spin: 0.25, drag: null, view: account.profile.car, open: false };
    canvas.addEventListener('pointerdown', (e) => { if (garage.open) { garage.drag = e.clientX; garage.spin = 0; } });
    window.addEventListener('pointermove', (e) => { if (garage.open && garage.drag !== null) { garage.yaw += (e.clientX - garage.drag) * 0.01; garage.drag = e.clientX; } });
    window.addEventListener('pointerup', () => { if (garage) garage.drag = null; });
  }
  garage.open = true;
  garage.view = account.profile.car;
  renderGarage();
}
function closeGarage() { if (garage) garage.open = false; }

function setGarageCar(id, paintId) {
  const color = PAINTS.find((p) => p.id === paintId)?.color ?? PAINTS[0].color;
  if (garage.carId !== id || garage.paint !== paintId) {
    if (garage.car) garage.scene.remove(garage.car.group);
    garage.car = buildCar(id, color, settings.graphics.style);
    garage.car.group.position.y = 0.3;
    garage.scene.add(garage.car.group);
    garage.carId = id;
    garage.paint = paintId;
  }
}

function renderGarage() {
  const el = $('#screen-garage');
  const p = account.profile;
  const id = garage.view;
  const owned = !!p.owned[id];
  setGarageCar(id, owned && p.car === id ? p.paint : owned ? p.paint : 'white');
  updateAcct();
  const cars = $('[data-cars]', el);
  cars.innerHTML = '';
  for (const cid of CAR_IDS) {
    const b = document.createElement('button');
    b.className = 'car-btn' + (cid === id ? ' on' : '');
    b.innerHTML = `<span>${CARS[cid].name}${p.car === cid ? ' ✓' : ''}</span><small>${p.owned[cid] ? 'Owned' : '🪙 ' + CAR_COST[cid]}</small>`;
    b.onclick = () => { sfx.click(); garage.view = cid; renderGarage(); };
    cars.appendChild(b);
  }
  $('[data-car-name]', el).textContent = CARS[id].name;
  $('[data-car-blurb]', el).textContent = CARS[id].blurb;
  const up = upgradesFor(id);
  const stats = carStats(id, up, true);
  const bars = statBars(stats);
  const mph = settings.gameplay.units === 'mph';
  const rows = [
    ['Top speed', bars.speed, Math.round(stats.maxSpeed * (mph ? 2.237 : 3.6)) + (mph ? ' mph' : ' km/h')],
    ['Acceleration', bars.accel, (stats.maxSpeed * 0.75 / stats.accel).toFixed(1) + 's'],
    ['Handling', bars.handling, stats.handling.toFixed(2)],
    ['Weight', bars.weight, Math.round(stats.weight * 1000) + ' kg'],
  ];
  $('[data-stats]', el).innerHTML = rows.map(([n, v, t]) => `<div class="stat"><span>${n}</span><div class="bar"><i style="width:${Math.round(Math.max(0.05, Math.min(1, v)) * 100)}%"></i></div><span class="val">${t}</span></div>`).join('');
  paintSwatches($('[data-paints]', el), p.paint, async (pid) => { if (!owned) return toast('Buy this car first.'); await choose(id, pid); renderGarage(); });
  const ups = $('[data-upgrades]', el);
  ups.innerHTML = '';
  for (const [key, u] of Object.entries(UPGRADES)) {
    const lvl = up[key] || 0;
    const row = document.createElement('div');
    row.className = 'upg';
    const cost = u.cost[lvl];
    row.innerHTML = `<span>${u.name} <span class="pips">${[0, 1, 2].map((i) => `<i class="${i < lvl ? 'on' : ''}"></i>`).join('')}</span></span><small>${u.desc}</small>`;
    const b = document.createElement('button');
    b.textContent = lvl >= 3 ? 'Maxed' : `Buy 🪙 ${cost}`;
    b.disabled = !owned || lvl >= 3;
    b.onclick = async () => {
      try { await buyUpgrade(id, key); sfx.item(); msg(`${u.name} upgraded to level ${lvl + 1}.`); } catch (e) { msg(e.message); }
      renderGarage();
    };
    row.appendChild(b);
    ups.appendChild(row);
  }
  const act = $('[data-garage-action]', el);
  act.innerHTML = '';
  const b = document.createElement('button');
  b.className = 'primary';
  if (!owned) {
    b.textContent = `Buy for 🪙 ${CAR_COST[id]}`;
    b.onclick = async () => { try { await buyCar(id); await choose(id); sfx.item(); msg(`${CARS[id].name} is yours!`); } catch (e) { msg(e.message); } renderGarage(); };
  } else if (p.car !== id) {
    b.textContent = 'Drive this car';
    b.onclick = async () => { await choose(id); sfx.click(); renderGarage(); };
  } else { b.textContent = 'Selected'; b.disabled = true; }
  act.appendChild(b);
  function msg(t) { $('[data-garage-msg]', el).textContent = t; }
}
function renderGarage3D(dt) {
  const g = garage;
  if (!g.drag) g.yaw += g.spin * dt;
  g.plate.rotation.y = g.yaw;
  if (g.car) g.car.group.rotation.y = g.yaw;
  const wide = window.innerWidth > 700;
  g.cam.aspect = window.innerWidth / window.innerHeight;
  g.cam.position.set(wide ? 2.5 : 0, wide ? 4.2 : 6, wide ? 12 : 15);
  g.cam.lookAt(wide ? 2.2 : 0, wide ? 0.9 : -1.5, 0);
  g.cam.updateProjectionMatrix();
  renderer.render(g.scene, g.cam);
}

// ------------------------------------------------------------------ settings
let settingsPage = 'graphics';
function renderSettings() {
  const tabs = $('[data-settings-tabs]');
  tabs.innerHTML = '';
  for (const p of SETTINGS_PAGES) {
    const b = document.createElement('button');
    b.textContent = p.name;
    b.className = p.id === settingsPage ? 'on' : '';
    b.onclick = () => { sfx.click(); settingsPage = p.id; renderSettings(); };
    tabs.appendChild(b);
  }
  const page = SETTINGS_PAGES.find((p) => p.id === settingsPage);
  const box = $('[data-settings-page]');
  box.innerHTML = '';
  const vals = settings[page.id];
  for (const it of page.items) {
    if (it.type === 'info') { const d = document.createElement('div'); d.className = 'info'; d.innerHTML = it.html; box.appendChild(d); continue; }
    const row = document.createElement('div');
    row.className = 'set';
    row.innerHTML = `<span>${it.label}</span><div class="ctl"></div>${it.note ? `<div class="note">${it.note}</div>` : ''}`;
    const ctl = row.querySelector('.ctl');
    if (it.type === 'slider') {
      const r = document.createElement('input');
      r.type = 'range'; r.min = it.min; r.max = it.max; r.step = it.step; r.value = vals[it.key];
      r.setAttribute('aria-label', it.label);
      const out = document.createElement('output');
      out.textContent = it.fmt(+r.value);
      r.oninput = () => { vals[it.key] = +r.value; out.textContent = it.fmt(+r.value); saveSettings(); };
      ctl.append(r, out);
    } else if (it.type === 'toggle') {
      const b = document.createElement('button');
      b.className = 'toggle' + (vals[it.key] ? ' on' : '');
      b.setAttribute('role', 'switch');
      b.setAttribute('aria-checked', String(!!vals[it.key]));
      b.setAttribute('aria-label', it.label);
      b.onclick = () => { vals[it.key] = !vals[it.key]; b.classList.toggle('on', vals[it.key]); b.setAttribute('aria-checked', String(vals[it.key])); sfx.click(); saveSettings(); };
      ctl.append(b);
    } else if (it.type === 'select') {
      const s = document.createElement('select');
      s.setAttribute('aria-label', it.label);
      s.innerHTML = it.options.map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
      s.value = vals[it.key];
      s.onchange = () => { vals[it.key] = s.value; saveSettings(); };
      ctl.append(s);
    }
    box.appendChild(row);
  }
}
$('[data-reset-page]').addEventListener('click', () => { resetSettings(settingsPage); renderSettings(); toast('Reset to defaults.'); });
onSettingsChange(() => { if (race) { race.hud.applySettings(); race.camera.fov = settings.graphics.fov; } });

// ------------------------------------------------------------------ account
let acctTab = 'login';
function renderAccount() {
  const inEl = $('[data-acct-in]'), outEl = $('[data-acct-out]');
  inEl.hidden = !signedIn();
  outEl.hidden = signedIn();
  if (STATIC) {
    $('[data-acct-form]').hidden = true;
    $$('[data-acct-tab]').forEach((b) => (b.parentElement.hidden = true));
    let note = $('[data-static-note]');
    if (!note) { note = document.createElement('p'); note.className = 'muted'; note.dataset.staticNote = ''; outEl.prepend(note); }
    note.textContent = 'Accounts come with the online version. In this test version your coins, cars and upgrades are saved in this browser.';
  }
  $('[data-acct-name]').textContent = account.name || '';
  $$('[data-acct-tab]').forEach((b) => b.classList.toggle('on', b.dataset.acctTab === acctTab));
  $('[data-acct-submit]').textContent = acctTab === 'login' ? 'Sign in' : 'Create account';
  $('[data-acct-form] [name=password]').autocomplete = acctTab === 'login' ? 'current-password' : 'new-password';
  $('[data-guest-name]').value = account.guestName;
}
$$('[data-acct-tab]').forEach((b) => b.addEventListener('click', () => { acctTab = b.dataset.acctTab; $('[data-acct-msg]').textContent = ''; renderAccount(); }));
$('[data-acct-form]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const m = $('[data-acct-msg]');
  m.textContent = '…';
  try {
    if (acctTab === 'login') await login(f.name.value, f.password.value);
    else await register(f.name.value, f.password.value);
    f.password.value = '';
    m.textContent = '';
    toast('Welcome, ' + account.name + '!');
    updateAcct();
    renderAccount();
  } catch (err) { m.textContent = err.message; }
});
$('[data-guest-name]').addEventListener('change', (e) => { setGuestName(e.target.value.trim()); updateAcct(); });
$('[data-sign-out]').addEventListener('click', async () => { await logout(); updateAcct(); renderAccount(); toast('Signed out.'); });

// ------------------------------------------------------------------ online
const onEl = $('#screen-online');
async function openOnline() {
  $('[data-online-status]', onEl).textContent = 'Connecting…';
  if (!net) {
    net = new Net();
    net.on('rooms', (m) => renderRooms(m.rooms));
    net.on('hello', (m) => renderRooms(m.rooms));
    net.on('chat', (m) => addChat(currentRoom ? $('[data-room-log]', onEl) : $('[data-chat-log]', onEl), m.from, m.text));
    net.on('error', (m) => toast(m.error));
    net.on('joined', (m) => { currentRoom = m.room; $('[data-room-log]', onEl).innerHTML = ''; renderRoom(); });
    net.on('room', (m) => { currentRoom = m.room; renderRoom(); });
    net.on('left', () => {});
    net.on('start', (m) => {
      startRace({ mode: 'online', trackId: m.room.track, laps: m.room.laps, net, isHost: m.room.hostId === net.id, grid: m.grid, room: m.room, startAt: m.startAt });
    });
    net.on('close', () => {
      $('[data-online-status]', onEl).textContent = 'Disconnected';
      currentRoom = null;
      if (race?.online) { toast('Lost connection to the server.'); endRace(); show('title'); }
      net = null;
    });
  }
  try {
    await net.connect();
    $('[data-online-status]', onEl).textContent = 'Connected as ' + displayName();
    net.send({ t: 'car', car: account.profile.car, paint: account.profile.paint });
    if (!currentRoom) net.send({ t: 'list' });
    renderRoom();
  } catch (e) {
    $('[data-online-status]', onEl).textContent = e.message;
  }
}
function renderRooms(rooms) {
  const ul = $('[data-rooms]', onEl);
  if (!rooms.length) { ul.innerHTML = '<li class="muted">No rooms yet. Create one!</li>'; return; }
  ul.innerHTML = '';
  for (const r of rooms) {
    const li = document.createElement('li');
    li.innerHTML = `<span><b>${esc(r.name)}</b><br><small>${TRACK_DEFS[r.track].name} · ${r.laps} laps · ${r.players}/${r.max} players${r.ai ? ' · ' + r.ai + ' AI' : ''} · ${r.state === 'lobby' ? 'waiting' : 'racing'}</small></span>`;
    const b = document.createElement('button');
    b.textContent = 'Join';
    b.disabled = r.state !== 'lobby';
    b.onclick = () => net.send({ t: 'join', id: r.id });
    li.appendChild(b);
    ul.appendChild(li);
  }
}
function renderRoom() {
  const inRoom = !!currentRoom;
  $('[data-lobby]', onEl).hidden = inRoom;
  $('[data-room]', onEl).hidden = !inRoom;
  if (!inRoom) return;
  const r = currentRoom;
  const host = r.hostId === net.id;
  $('[data-room-title]', onEl).textContent = r.name;
  $('[data-room-code]', onEl).textContent = r.id;
  $('[data-players]', onEl).innerHTML = r.players.map((p) => {
    const col = '#' + (PAINTS.find((x) => x.id === p.paint)?.color ?? 0xffffff).toString(16).padStart(6, '0');
    return `<li><span><span class="dot" style="background:${col}"></span>${esc(p.name)}${p.id === r.hostId ? ' <small>(host)</small>' : ''}${p.id === net.id ? ' <small>(you)</small>' : ''}<br><small>${CARS[p.car]?.name || ''}</small></span><span class="${p.ready ? 'ready' : 'muted'}">${p.ready ? 'Ready' : 'Not ready'}</span></li>`;
  }).join('');
  $('[data-host-opts]', onEl).hidden = !host;
  if (host) {
    $('[data-h-track]', onEl).value = r.track;
    const hl = $('[data-h-laps]', onEl); hl.value = r.laps; hl.nextElementSibling.textContent = r.laps;
    const ha = $('[data-h-ai]', onEl); ha.max = 8 - r.players.length; ha.value = r.ai; ha.nextElementSibling.textContent = r.ai;
    $('[data-h-level]', onEl).value = r.aiLevel;
  }
  $('[data-room-info]', onEl).textContent = `${TRACK_DEFS[r.track].name} · ${r.laps} laps · ${r.ai} AI (${r.aiLevel})` + (host ? '' : ' · waiting for the host to start');
  const me = r.players.find((p) => p.id === net.id);
  $('[data-ready]', onEl).textContent = me?.ready ? 'Not ready' : 'Ready';
  $('[data-room-start]', onEl).hidden = !host;
  const allReady = r.players.every((p) => p.ready || p.id === r.hostId);
  $('[data-room-start]', onEl).disabled = !allReady || r.state !== 'lobby';
  $('[data-room-start]', onEl).title = allReady ? '' : 'Waiting for everyone to be ready';
}
function addChat(log, from, text) {
  const d = document.createElement('div');
  d.innerHTML = `<b>${esc(from)}</b> ${esc(text)}`;
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
  while (log.children.length > 100) log.firstChild.remove();
}
$('[data-quick]', onEl).addEventListener('click', () => net?.send({ t: 'quick' }));
$('[data-join]', onEl).addEventListener('click', () => net?.send({ t: 'join', id: $('[data-join-code]', onEl).value.trim() }));
$$('.create input[type=range]', onEl).forEach((r) => r.addEventListener('input', () => (r.nextElementSibling.textContent = r.value)));
$('[data-create]', onEl).addEventListener('click', () => net?.send({ t: 'create', name: $('[data-room-name]', onEl).value, track: $('[data-room-track]', onEl).value, laps: +$('[data-room-laps]', onEl).value, ai: +$('[data-room-ai]', onEl).value, aiLevel: $('[data-room-level]', onEl).value }));
$('[data-chat-form]', onEl).addEventListener('submit', (e) => { e.preventDefault(); const i = $('[data-chat-in]', onEl); if (i.value.trim()) net?.send({ t: 'chat', text: i.value }); i.value = ''; });
$('[data-room-chat]', onEl).addEventListener('submit', (e) => { e.preventDefault(); const i = e.target.querySelector('input'); if (i.value.trim()) net?.send({ t: 'chat', text: i.value }); i.value = ''; });
$('[data-ready]', onEl).addEventListener('click', () => { const me = currentRoom?.players.find((p) => p.id === net.id); net?.send({ t: 'ready', ready: !me?.ready }); });
$('[data-room-start]', onEl).addEventListener('click', () => net?.send({ t: 'start' }));
$('[data-room-leave]', onEl).addEventListener('click', () => { net?.send({ t: 'leave' }); currentRoom = null; renderRoom(); net?.send({ t: 'list' }); });
const hostSet = () => net?.send({ t: 'settings', track: $('[data-h-track]', onEl).value, laps: +$('[data-h-laps]', onEl).value, ai: +$('[data-h-ai]', onEl).value, aiLevel: $('[data-h-level]', onEl).value });
['[data-h-track]', '[data-h-level]'].forEach((s) => $(s, onEl).addEventListener('change', hostSet));
['[data-h-laps]', '[data-h-ai]'].forEach((s) => $(s, onEl).addEventListener('change', hostSet));
['[data-h-laps]', '[data-h-ai]'].forEach((s) => $(s, onEl).addEventListener('input', (e) => (e.target.nextElementSibling.textContent = e.target.value)));

// ------------------------------------------------------------------ controller menu navigation
function focusables() {
  let root = null;
  if ($('#vehicle').classList.contains('show')) root = $('#vehicle');
  else if ($('#pause').classList.contains('show')) root = $('#pause');
  else root = $('.screen.active');
  if (!root) return [];
  return $$('button:not([disabled]), input, select, a[href]', root).filter((el) => el.offsetParent !== null && !el.closest('[hidden]'));
}
let focusIdx = 0;
function focusFirst() {
  focusIdx = 0;
  $$('.focus').forEach((e) => e.classList.remove('focus'));
}
function moveFocus(dir) {
  const list = focusables();
  if (!list.length) return;
  const cur = list.indexOf(document.activeElement);
  focusIdx = cur >= 0 ? cur : focusIdx;
  focusIdx = (focusIdx + dir + list.length) % list.length;
  $$('.focus').forEach((e) => e.classList.remove('focus'));
  list[focusIdx].focus({ preventScroll: false });
  list[focusIdx].classList.add('focus');
  list[focusIdx].scrollIntoView({ block: 'nearest' });
}
function handleNav(n) {
  const el = document.activeElement;
  if (n === 'up') moveFocus(-1);
  else if (n === 'down') moveFocus(1);
  else if (n === 'left' || n === 'right') {
    const d = n === 'right' ? 1 : -1;
    if (el && el.type === 'range') { el.value = +el.value + d * +el.step; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
    else if (el && el.tagName === 'SELECT') { el.selectedIndex = Math.max(0, Math.min(el.options.length - 1, el.selectedIndex + d)); el.dispatchEvent(new Event('change', { bubbles: true })); }
    else moveFocus(d);
  } else if (n === 'ok') {
    initAudio();
    if (el && el !== document.body && focusables().includes(el)) el.click();
    else moveFocus(1);
  } else if (n === 'back') {
    if ($('#vehicle').classList.contains('show')) $('[data-vehicle-cancel]').click();
    else if ($('#pause').classList.contains('show')) togglePause(false);
    else if (screen && screen !== 'title' && screen !== 'results') back();
  } else if (n === 'start') {
    if (race && race.phase !== 'done') togglePause();
  }
}
onGamepadChange((id, on) => toast(on ? '🎮 Controller connected' : 'Controller disconnected'));

// ------------------------------------------------------------------ main loop (menus)
let last = performance.now();
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const menuOpen = !race || $('#pause').classList.contains('show') || $('#vehicle').classList.contains('show') || screen === 'results' || screen === 'settings';
  if (menuOpen) {
    const n = readMenuNav(dt);
    if (n) handleNav(n);
  }
  if (race) return; // the race draws itself
  if (garage && garage.open) renderGarage3D(dt);
  else renderMenu(dt);
}

// ------------------------------------------------------------------ boot
(async function boot() {
  loading(true, 'Planting trees…');
  await nextFrame();
  await refreshProfile();
  try { await buildMenuScene(); } catch (e) { console.error(e); }
  loading(false);
  show('title', false);
  updateAcct();
  loop();
  const startMenuMusic = () => { initAudio(); startMusic(true); window.removeEventListener('pointerdown', startMenuMusic); window.removeEventListener('keydown', startMenuMusic); };
  window.addEventListener('pointerdown', startMenuMusic);
  window.addEventListener('keydown', startMenuMusic);
  window.__pine = { get race() { return race; }, startRace, show, settings };
})();
