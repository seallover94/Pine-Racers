// App flow: sign in, main menu, race setup, online lobby and rooms, garage,
// settings, races (online, against the computer, time trial, free drive),
// pause menu and results.
import { Game } from './game/game.js';
import { loadCarModels, TEMPLATES } from './game/carmodels.js';
import { Hud, escapeHtml } from './hud.js';
import { api, Net } from './net.js';
import { LocalNet } from './localnet.js';
import { sound } from './audio.js';
import { settings, ACTIONS, keyName, DEFAULTS } from './settings.js';
import { MenuPad, firstPad, padName } from './input.js';
import { initTouch, goFullscreen, enableTilt, IS_TOUCH, touchEnabled } from './touch.js';
import {
  CARS, CAR_IDS, CAR_SHOP_ORDER, STARTER_CAR, PAINT_COLORS, MAX_PLAYERS, COUNTDOWN_MS, UPGRADES, UPGRADE_IDS, UPGRADE_MAX, WHEEL_STYLES, cleanStyle,
  upgradeMods, formatTime, ordinal, BOT_NAMES, randomStyle,
} from '/shared/config.js';
import { CUPS, CUP_IDS, CUP_LAPS, cupPoints, rankStandings, nextGrid } from '/shared/cups.js';
import { WEATHER, pickWeather } from '/shared/weather.js';
import { TIERS, tierOf, PLACEMENT_GAMES, START_RATING, CHAMPION } from '/shared/ranked.js';
import { TRACK_LIST, TRACK_DEFS, getTrack } from '/shared/track.js';
import { dailyChallenges, todayKey } from '/shared/challenges.js';

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
// Let the loading screen paint before heavy work (a hidden tab never paints, so don't wait forever)
const nextPaint = () => new Promise((r) => {
  let done = false;
  const go = () => { if (!done) { done = true; r(); } };
  requestAnimationFrame(() => requestAnimationFrame(go));
  setTimeout(go, 150);
});

const savedCfg = (() => { try { return JSON.parse(localStorage.getItem('pr_race_cfg') || 'null'); } catch { return null; } })();
const S = {
  profile: null,
  myId: null,
  room: null,
  rooms: [],
  screen: null,
  racing: false,
  car: STARTER_CAR,
  color: PAINT_COLORS[0],
  lastRace: null,          // { kind: 'online' | 'offline' | 'tt' | 'free', cfg }
  setup: 'race',           // race | cup | tt | free
  setupCup: localStorage.getItem('pr_setup_cup') || 'acorn',
  cup: null,               // the cup series in progress (see startCup)
  setupTrack: localStorage.getItem('pr_setup_track') || 'pines',
  raceCfg: { mode: 'items', laps: 3, bots: 7, diff: 'medium', weather: 'clear', ...(savedCfg || {}) },
  garageFrom: 'menu',
  settingsFromPause: false,
  local: null,
};
const trackName = (id) => TRACK_DEFS[id]?.info.name || id;

const game = new Game($('scene'));
const hud = new Hud();
const net = new Net();
window.pineRush = { game, net, settings }; // handy for debugging in the browser console

// ------------------------------------------------------------------
// helpers
// ------------------------------------------------------------------
const MENU_SCREENS = ['menu', 'lobby', 'room', 'setup', 'settings', 'auth'];
function show(id) {
  S.screen = id;
  if (id === 'lobby') { renderRankedCard(); loadRankedBoard(); }
  for (const el of $$('.screen')) el.classList.toggle('show', el.id === id);
  document.body.classList.toggle('garage', id === 'garage');
  if (!S.racing) {
    if (id === 'garage') game.showGarage(G.car, G.color, G.style);
    else if (MENU_SCREENS.includes(id) && game.mode !== 'menu' && game.world) game.showcase(S.car, S.color, S.style);
    // the results screen keeps the finish music going
    if (MENU_SCREENS.includes(id) || id === 'garage') sound.music('menu');
  }
  // controller users get the first button focused
  if (firstPad()) setTimeout(() => $(id)?.querySelector('button:not([disabled]), .nav-item')?.focus(), 30);
}

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

// A yes / cancel box. Resolves true or false.
function confirmBox(title, text, yes = 'Yes') {
  return new Promise((resolve) => {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yes;
    $('confirm').classList.remove('hidden');
    setTimeout(() => $('confirm-yes').focus(), 0);
    const done = (v) => {
      $('confirm').classList.add('hidden');
      $('confirm-yes').onclick = $('confirm-no').onclick = null;
      resolve(v);
    };
    $('confirm-yes').onclick = () => done(true);
    $('confirm-no').onclick = () => done(false);
  });
}

function setProfile(p) {
  S.profile = p;
  S.car = CARS[p.car] ? p.car : STARTER_CAR; S.color = p.color; S.style = cleanStyle(p.style);
  $('me-name').textContent = p.username;
  $('me-avatar').style.background = p.color;
  $('me-sub').textContent = `${p.stats.races} races · ${p.stats.wins} wins · ${p.stats.podiums} podiums${p.champion ? ` · Champion #${p.rankedRank}` : (p.rankedGames || 0) >= PLACEMENT_GAMES ? ` · ${tierOf(p.rating).name} ${p.rating}` : ''}`;
  if (S.screen === 'lobby') renderRankedCard();
  $('me-coins').textContent = (p.coins ?? 0).toLocaleString();
  renderDaily();
  $('learn-text').textContent = p.tutorialDone ? 'Want a refresher? Replay the guided drive any time.' : 'New here? A two-minute guided drive: steering, drifting and mini-turbos. Finish it for 200 coins.';
  $('tutorial-go').textContent = p.tutorialDone ? 'Replay tutorial' : 'Start tutorial';
  $('g-coins').textContent = (p.coins ?? 0).toLocaleString();
  if (game.mode === 'menu') game.showcase(S.car, S.color, S.style);
  renderCarChip();
}

function myUpgrade(car = S.car) {
  return upgradeMods(S.profile?.upgrades?.[car] || {});
}

// Make sure the 3D world for a track is built (shows the loading screen while it builds)
async function ensureTrack(id) {
  if (!game.needsRebuild(id)) return false;
  for (const el of $$('.screen')) el.classList.toggle('show', el.id === 'loading');
  $('load-text').textContent = `Building ${trackName(id)}`;
  await nextPaint();
  game.loadTrack(id);
  return true;
}

// unlock audio on the first interaction (browsers require it)
const unlock = () => { sound.unlock(); };
window.addEventListener('pointerdown', unlock);
window.addEventListener('keydown', unlock);
document.addEventListener('click', (e) => {
  if (e.target.closest('.btn, .seg button, .tab, .car, .swatches button, .nav-item, .track-card, .set-tabs button, .toggle')) sound.play('click');
});
document.addEventListener('click', (e) => {
  if (!document.body.classList.contains('is-touch')) return;
  if (!e.target.closest('.btn.primary, .nav-item, .track-card, #pause-resume')) return;
  goFullscreen();
  if (settings.get('touchSteer') === 'tilt') enableTilt();
});
document.addEventListener('focusin', (e) => {
  if (e.target.matches?.('.nav-item') && firstPad()) sound.play('hover');
});

// ------------------------------------------------------------------
// start up
// ------------------------------------------------------------------
async function boot() {
  initTouch();
  if (touchEnabled()) $('pad-hint').textContent = 'Touch, keyboard or controller';
  show('loading');
  const msgs = ['Planting trees', 'Laying the road', 'Raising mountains', 'Warming up the engines'];
  let i = 0;
  $('load-text').textContent = msgs[0];
  const msgT = setInterval(() => { $('load-text').textContent = msgs[++i % msgs.length]; }, 700);
  // the car models download while the first frames paint
  const cars = loadCarModels().catch(() => {});
  await nextPaint();
  await Promise.race([document.fonts.ready.catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
  await cars;
  try {
    game.init(S.setupTrack in TRACK_DEFS ? S.setupTrack : 'pines');
  } catch (e) {
    clearInterval(msgT);
    console.error(e);
    $('load-text').textContent = 'Your browser could not start the 3D graphics. Try Chrome, Edge or Firefox.';
    return;
  }
  clearInterval(msgT);
  game.showcase(S.car, S.color, S.style);
  game.onFrame = onFrame;
  if (api.token) {
    try {
      const { profile } = await api.call('GET', 'me');
      onSignedIn(profile);
      return;
    } catch { api.setToken(null); }
  }
  show('auth');
}

function onSignedIn(profile) {
  setProfile(profile);
  net.connect();
  show('menu');
}

// Every frame: controller menu navigation and the fps counter
const menuPad = new MenuPad(() => {
  if (!$('confirm').classList.contains('hidden')) return $('confirm');
  if (S.racing) {
    if (S.settingsFromPause) return $('settings');
    if (game.session?.photo) return $('photo');
    if (game.session?.paused) return $('pause');
    return null;
  }
  return $(S.screen);
});
let fpsAcc = 0;
let padSeen = false;
function onFrame(dt) {
  menuPad.update();
  fpsAcc += dt;
  if (fpsAcc > 0.5) {
    fpsAcc = 0;
    if (S.racing && settings.get('showFps')) hud.fps(game.fps.value);
    const p = firstPad(), pad = !!p;
    if (pad !== padSeen) {
      if (padSeen !== false || pad) toast(pad ? `🎮 ${padName(p)} connected` : 'Controller disconnected');
      padSeen = pad;
      $('pad-hint').textContent = pad ? `${padName(p)} connected` : touchEnabled() ? 'Touch, keyboard or controller' : 'Keyboard or controller';
      if (S.screen === 'settings' && S.setTab === 'controls') renderSettings();
    }
  }
}

// ------------------------------------------------------------------
// auth
// ------------------------------------------------------------------
let authMode = 'login';
for (const t of $$('#auth .tab')) {
  t.addEventListener('click', () => {
    authMode = t.dataset.tab;
    $$('#auth .tab').forEach((x) => x.classList.toggle('on', x === t));
    $('auth-go').textContent = authMode === 'login' ? 'Sign in' : 'Create account';
    $('auth-pass2-wrap').classList.toggle('hidden', authMode === 'login');
    $('auth-hint').classList.toggle('hidden', authMode === 'login');
    $('auth-pass').autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
    $('auth-err').textContent = '';
  });
}
$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('auth-user').value.trim();
  const password = $('auth-pass').value;
  $('auth-err').textContent = '';
  if (authMode === 'register' && password !== $('auth-pass2').value) { $('auth-err').textContent = "Passwords don't match"; return; }
  $('auth-go').disabled = true;
  try {
    const res = await api.call('POST', authMode, { username, password });
    api.setToken(res.token);
    $('auth-pass').value = ''; $('auth-pass2').value = '';
    onSignedIn(res.profile);
  } catch (err) {
    $('auth-err').textContent = err.message;
    sound.play('error');
  } finally {
    $('auth-go').disabled = false;
  }
});

$('signout').addEventListener('click', async () => {
  if (!(await confirmBox('Sign out?', 'You can sign back in any time.', 'Sign out'))) return;
  try { await api.call('POST', 'logout'); } catch { /* ignore */ }
  api.setToken(null);
  net.disconnect();
  S.profile = null;
  show('auth');
});

// ------------------------------------------------------------------
// main menu navigation
// ------------------------------------------------------------------
for (const b of $$('[data-go]')) {
  b.addEventListener('click', () => {
    const to = b.dataset.go;
    if (to === 'lobby') { net.send({ t: 'rooms' }); $('lobby-err').textContent = ''; }
    if (to === 'setup') { S.setup = b.dataset.setup === 'free' ? 'free' : (S.setup === 'free' ? 'race' : S.setup); renderSetup(); }
    if (to === 'settings') { openSettings(false); return; }
    if (to === 'garage') { openGarage('menu'); return; }
    show(to);
  });
}

// Esc / controller B goes back in menus
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || S.rebinding) return;
  if (!$('confirm').classList.contains('hidden')) { $('confirm-no').click(); return; }
  if (S.racing && !S.settingsFromPause) return; // the race handles its own pause key
  const root = S.settingsFromPause ? $('settings') : $(S.screen);
  root?.querySelector('[data-back]')?.click();
});

// Exit: stop the game and the sound
$('exit-btn').addEventListener('click', async () => {
  if (!(await confirmBox('Exit Pine Rush?', 'This stops the game. Your progress is saved.', 'Exit'))) return;
  show('exit');
  sound.music(null);
  sound.setMuted(true);
  net.disconnect();
  game.stop();
});
$('exit-back').addEventListener('click', () => {
  game.start();
  sound.setMuted(false);
  net.connect();
  show('menu');
});

// ------------------------------------------------------------------
// race setup: Grand Prix against AI, Time Trial, Free Drive
// ------------------------------------------------------------------
function trackOutline(cv, id) {
  const t = getTrack(id);
  const M = t.main;
  const ctx = cv.getContext('2d');
  const W = (cv.width = 360), H = (cv.height = 140);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let k = 0; k < M.N; k += 8) { minX = Math.min(minX, M.px[k]); maxX = Math.max(maxX, M.px[k]); minZ = Math.min(minZ, M.pz[k]); maxZ = Math.max(maxZ, M.pz[k]); }
  const sc = Math.min((W - 20) / (maxX - minX), (H - 20) / (maxZ - minZ));
  const ox = (W - (maxX - minX) * sc) / 2, oz = (H - (maxZ - minZ) * sc) / 2;
  ctx.clearRect(0, 0, W, H);
  ctx.beginPath();
  for (let k = 0; k <= M.N; k += 8) {
    const i = k % M.N;
    const x = ox + (M.px[i] - minX) * sc, y = oz + (M.pz[i] - minZ) * sc;
    if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 3; ctx.stroke();
  const s = t.startIdx;
  ctx.beginPath(); ctx.arc(ox + (M.px[s] - minX) * sc, oz + (M.pz[s] - minZ) * sc, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#ff7a30'; ctx.fill();
  return (M.N * M.spacing) / 1000;
}

function renderSetup() {
  const mode = S.setup;
  $('setup-title').textContent = mode === 'free' ? 'Free Drive' : 'Race';
  $('setup-tabs').classList.toggle('hidden', mode === 'free');
  for (const b of $$('#setup-tabs .tab')) b.classList.toggle('on', b.dataset.v === mode);
  $('setup-race-opts').classList.toggle('hidden', mode !== 'race');
  $('setup-cup').classList.toggle('hidden', mode !== 'cup');
  $('setup-weather-opts').classList.toggle('hidden', mode !== 'race' && mode !== 'free');
  for (const b of $$('button', $('su-weather'))) b.classList.toggle('on', b.dataset.v === (S.raceCfg.weather || 'clear'));
  $('su-weather-note').textContent = WEATHER[S.raceCfg.weather]?.desc || 'A surprise: any weather can turn up.';
  $('setup-tracks').classList.toggle('hidden', mode === 'cup');
  $('setup-track-label').classList.toggle('hidden', mode === 'cup');
  if (mode === 'cup') renderCupCards();
  $('setup-tt').classList.toggle('hidden', mode !== 'tt');
  $('setup-free').classList.toggle('hidden', mode !== 'free');
  $('setup-go').textContent = mode === 'race' ? 'Start race' : mode === 'tt' ? 'Start the clock' : mode === 'cup' ? (S.cup?.id === S.setupCup ? 'Continue cup' : 'Start cup') : 'Drive';
  // tracks
  const wrap = $('setup-tracks');
  wrap.innerHTML = TRACK_LIST.map((t) => `
    <button class="track-card ${t.id === S.setupTrack ? 'on' : ''}" data-v="${t.id}">
      <canvas></canvas>
      <b>${escapeHtml(t.name)}</b>
      <small>${escapeHtml(TRACK_DEFS[t.id].info.desc || '')}</small>
      <span class="tc-meta"><span class="len"></span></span>
    </button>`).join('');
  for (const card of $$('.track-card', wrap)) {
    const km = trackOutline(card.querySelector('canvas'), card.dataset.v);
    card.querySelector('.len').textContent = `${km.toFixed(1)} km lap`;
    card.addEventListener('click', () => {
      S.setupTrack = card.dataset.v;
      localStorage.setItem('pr_setup_track', S.setupTrack);
      for (const c of $$('.track-card', wrap)) c.classList.toggle('on', c === card);
      if (S.setup === 'tt') renderTT();
    });
  }
  // race options
  const c = S.raceCfg;
  for (const [id, v] of [['su-mode', c.mode], ['su-laps', String(c.laps)], ['su-diff', c.diff]]) {
    for (const b of $$('button', $(id))) b.classList.toggle('on', b.dataset.v === v);
  }
  $('su-bots').value = c.bots;
  $('su-bots-v').textContent = c.bots;
  paintRange($('su-bots'));
  $('su-diff').closest('.opt').classList.toggle('hidden', c.bots === 0);
  if (mode === 'tt') renderTT();
  renderCarChip();
}

function renderCarChip() {
  const car = CARS[S.car];
  if (!car) return;
  $('setup-car').innerHTML = `<i style="background:${S.color}"></i><span>Driving the <b>${escapeHtml(car.name)}</b></span><button class="btn ghost tiny" id="setup-change-car">Change</button>`;
  $('setup-change-car').addEventListener('click', () => openGarage('setup'));
}

for (const b of $$('#setup-tabs .tab')) b.addEventListener('click', () => { S.setup = b.dataset.v; renderSetup(); });
for (const [id, key, conv] of [['su-mode', 'mode', String], ['su-laps', 'laps', Number], ['su-diff', 'diff', String], ['su-weather', 'weather', String]]) {
  for (const b of $$('button', $(id))) {
    b.addEventListener('click', () => { S.raceCfg[key] = conv(b.dataset.v); saveCfg(); renderSetup(); });
  }
}
$('su-bots').addEventListener('input', (e) => {
  S.raceCfg.bots = Number(e.target.value);
  $('su-bots-v').textContent = S.raceCfg.bots;
  paintRange(e.target);
  $('su-diff').closest('.opt').classList.toggle('hidden', S.raceCfg.bots === 0);
  saveCfg();
});
function saveCfg() { try { localStorage.setItem('pr_race_cfg', JSON.stringify(S.raceCfg)); } catch { /* ignore */ } }
function paintRange(el) {
  const p = ((Number(el.value) - Number(el.min)) / (Number(el.max) - Number(el.min))) * 100;
  el.style.setProperty('--p', p + '%');
}

async function renderTT() {
  const id = S.setupTrack;
  const rec = (S.profile?.tt || {})[id] || {};
  $('tt-best').innerHTML = `
    <div class="stat"><b>${rec.bestLap ? formatTime(rec.bestLap) : '—'}</b><span>Your best lap</span></div>
    <div class="stat"><b>${rec.bestTotal ? formatTime(rec.bestTotal) : '—'}</b><span>Your best 3 laps</span></div>`;
  $('lb-body').innerHTML = '<tr><td colspan="4" class="muted">Loading…</td></tr>';
  try {
    const { list } = await api.call('GET', 'leaderboard?track=' + encodeURIComponent(id));
    if (id !== S.setupTrack) return;
    if (!list.length) { $('lb-body').innerHTML = '<tr><td colspan="4" class="muted">No times yet. Set the first one.</td></tr>'; return; }
    $('lb-body').innerHTML = list.map((r, i) => `
      <tr class="${r.username === S.profile?.username ? 'me' : ''} p${i + 1}">
        <td class="place">${i + 1}</td>
        <td><span class="sw" style="background:${r.color}"></span>${escapeHtml(r.username)}</td>
        <td>${formatTime(r.bestLap)}</td><td>${formatTime(r.bestTotal)}</td>
      </tr>`).join('');
  } catch (e) {
    $('lb-body').innerHTML = `<tr><td colspan="4" class="err">${escapeHtml(e.message)}</td></tr>`;
  }
}

$('setup-go').addEventListener('click', () => {
  if (S.setup === 'cup') {
    if (S.cup?.id === S.setupCup) runCupRace(); // pick up where you left off
    else startCup(S.setupCup);
    return;
  }
  if (S.setup === 'race') startOffline({ ...S.raceCfg, track: S.setupTrack });
  else if (S.setup === 'tt') startTimeTrial(S.setupTrack);
  else startFreeDrive(S.setupTrack);
});

// ------------------------------------------------------------------
// online lobby
// ------------------------------------------------------------------
net.on('rooms', (m) => { S.rooms = m.list; renderRooms(); });
net.on('authFail', () => { api.setToken(null); net.disconnect(); show('auth'); $('auth-err').textContent = 'Please sign in again.'; });
net.on('kicked', (m) => { net.disconnect(); toast(m.msg); show('auth'); });
net.on('authed', (m) => { if (m.profile) setProfile(m.profile); });
net.on('profile', (m) => {
  if (m.profile) setProfile(m.profile);
  if (m.coins) showReward(m.coins);
});
net.on('close', () => {
  if ((S.racing && S.lastRace?.kind === 'online') || S.room) toast('Lost connection to the server. Reconnecting…');
  if (S.room) { S.room = null; if (!S.racing) show('lobby'); }
});
net.on('error', (m) => {
  sound.play('error');
  if (S.screen === 'room') $('room-err').textContent = m.msg;
  else if (S.screen === 'lobby') $('lobby-err').textContent = m.msg;
  else toast(m.msg);
});

function renderRooms() {
  const ul = $('room-list');
  if (!S.rooms.length) { ul.innerHTML = '<li class="empty">No public rooms right now. Create one and invite friends with the code.</li>'; return; }
  ul.innerHTML = S.rooms.map((r) => {
    const closed = r.state === 'racing' || r.players >= r.max;
    return `<li>
      <span class="nm">${escapeHtml(r.name)}</span>
      ${r.ranked ? '<span class="pill ranked">Ranked</span>' : ''}
      ${r.state === 'racing' ? '<span class="pill live">Racing</span>' : ''}
      <span class="meta">${escapeHtml(r.track || '')} · ${r.mode === 'items' ? 'Items' : 'Pure'} · ${r.laps} lap${r.laps > 1 ? 's' : ''} · ${r.players}/${r.max}</span>
      <button class="btn small ${closed ? '' : 'primary'}" data-join="${r.id}" ${closed ? 'disabled' : ''}>Join</button>
    </li>`;
  }).join('');
  for (const b of $$('[data-join]', ul)) b.addEventListener('click', () => net.send({ t: 'join', id: b.dataset.join }));
}

$('create-room').addEventListener('click', () => {
  net.send({ t: 'create', name: $('new-room-name').value, private: $('new-room-private').checked });
});
$('join-code-btn').addEventListener('click', () => {
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length < 4) { $('lobby-err').textContent = 'Type the 5-letter room code.'; return; }
  net.send({ t: 'join', code });
});
$('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join-code-btn').click(); });
$('refresh-rooms').addEventListener('click', () => net.send({ t: 'rooms' }));

// ------------------------------------------------------------------
// room
// ------------------------------------------------------------------
net.on('hello', (m) => { S.myId = m.id; });
net.on('room', (m) => {
  const first = !S.room || S.room.id !== m.room.id;
  S.room = m.room;
  if (first) {
    $('chat-log').innerHTML = '';
    $('room-err').textContent = '';
    sound.play('join');
  }
  renderRoom();
  if (first && !S.racing && S.screen !== 'results') show('room');
});
net.on('left', (m) => {
  S.room = null;
  if (m.msg) toast(m.msg);
  if (!S.racing && S.screen === 'room') show('lobby'); // (not when you chose to go elsewhere)
});
// players you muted: their chat is hidden (remembered on this computer)
let muted = new Set();
try { muted = new Set(JSON.parse(localStorage.getItem('pr_muted') || '[]')); } catch { /* none */ }
function isMuted(name) { return muted.has(String(name).toLowerCase()); }
function setMuted(name, on) {
  const k = String(name).toLowerCase();
  if (on) muted.add(k); else muted.delete(k);
  try { localStorage.setItem('pr_muted', JSON.stringify([...muted].slice(-200))); } catch { /* ignore */ }
  toast(on ? `${name} is muted. You won't see their chat.` : `${name} is unmuted.`);
}
net.on('reported', (m) => toast(`Thanks. Your report about ${m.name} was sent.`));

net.on('chat', (m) => {
  if (!m.sys && isMuted(m.from)) return;
  const log = $('chat-log');
  const div = document.createElement('div');
  if (m.sys) { div.className = 'm sys'; div.textContent = m.text; }
  else {
    div.className = 'm';
    const b = document.createElement('b');
    b.style.color = m.color || '#fff';
    b.textContent = m.from;
    div.append(b, document.createTextNode(m.text));
    if (m.from !== S.profile?.username) sound.play('chat');
  }
  log.append(div);
  while (log.children.length > 120) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
});

function isHost() { return S.room && S.room.hostId === S.myId; }

// Build the room's track in the background while everyone waits, so the
// race can start on time
function preloadRoomTrack() {
  const id = S.room?.settings.track;
  if (!id || !game.needsRebuild(id) || S.racing || S.loadingTrack) return;
  S.loadingTrack = true;
  setTimeout(async () => {
    const back = S.screen;
    try { await ensureTrack(id); } finally { S.loadingTrack = false; }
    if (!S.racing) show(back === 'loading' ? 'room' : back);
    preloadRoomTrack(); // the host may have changed it again meanwhile
  }, 400);
}

function renderRoom() {
  const r = S.room;
  if (!r) return;
  $('room-name').textContent = r.name;
  $('room-code').textContent = r.code;
  $('room-private-tag').classList.toggle('hidden', !r.private);
  const host = isHost() && !r.ranked;
  $('ranked-rules').classList.toggle('hidden', !r.ranked);
  $('room-settings').classList.toggle('hidden', !!r.ranked);
  const items = r.players.map((p) => `
    <li class="${p.id === S.myId ? 'me' : ''}">
      <span class="sw" style="background:${p.color}"></span>
      <span class="who"><b>${escapeHtml(p.name)}</b><small>${CARS[p.car]?.name || ''}</small></span>
      ${p.host && !r.ranked ? '<span class="st host">Host</span>' : `<span class="st ${p.ready ? 'ready' : ''}">${p.ready ? 'Ready' : 'Not ready'}</span>`}
      ${p.id !== S.myId ? `<button class="pl-act" data-mute="${escapeHtml(p.name)}" title="Hide their chat">${isMuted(p.name) ? 'Unmute' : 'Mute'}</button><button class="pl-act" data-report="${escapeHtml(p.name)}" title="Report bad behaviour">Report</button>` : ''}
      ${host && p.id !== S.myId ? `<button class="kick" title="Remove ${escapeHtml(p.name)}" data-kick="${p.id}">✕</button>` : ''}
    </li>`);
  for (let i = r.players.length; i < MAX_PLAYERS; i++) items.push(`<li class="empty">${r.settings.bots ? 'AI driver' : 'Empty seat'}</li>`);
  $('room-players').innerHTML = items.join('');
  for (const b of $$('[data-kick]')) b.addEventListener('click', () => net.send({ t: 'kick', id: Number(b.dataset.kick) }));
  for (const b of $$('[data-mute]')) b.addEventListener('click', () => { setMuted(b.dataset.mute, !isMuted(b.dataset.mute)); renderRoom(); });
  for (const b of $$('[data-report]')) {
    b.addEventListener('click', async () => {
      const name = b.dataset.report;
      if (!(await confirmBox(`Report ${name}?`, 'A moderator will look at the recent chat in this room. Only report real bad behaviour, like abuse, cheating or spam.', 'Send report'))) return;
      net.send({ t: 'report', name, reason: 'Reported from the room' });
    });
  }

  const set = r.settings;
  $('set-track').innerHTML = TRACK_LIST.map((t) => `<button data-v="${t.id}">${escapeHtml(t.name)}</button>`).join('');
  for (const b of $$('button', $('set-track'))) b.addEventListener('click', () => { if (isHost()) net.send({ t: 'settings', track: b.dataset.v }); });
  const segs = { 'set-track': set.track, 'set-mode': set.mode, 'set-laps': String(set.laps), 'set-bots': String(set.bots), 'set-diff': set.diff, 'set-weather': set.weather || 'clear' };
  for (const [id, v] of Object.entries(segs)) {
    const seg = $(id);
    seg.classList.toggle('locked', !host);
    for (const b of $$('button', seg)) b.classList.toggle('on', b.dataset.v === v);
  }
  $('set-diff-row').classList.toggle('hidden', !set.bots);
  $('settings-note').textContent = r.ranked ? '' : host ? 'You are the host' : 'The host picks these';
  preloadRoomTrack();

  const btn = $('ready-btn');
  if (host) {
    const waiting = r.players.filter((p) => !p.host && !p.ready).length;
    btn.textContent = waiting ? `Waiting for ${waiting} player${waiting > 1 ? 's' : ''}` : 'Start race';
    btn.className = 'btn big ' + (waiting ? '' : 'primary');
    btn.disabled = waiting > 0;
  } else {
    const me = r.players.find((p) => p.id === S.myId);
    btn.disabled = false;
    btn.textContent = me && me.ready ? (r.startsIn ? 'Starting… (cancel)' : 'Not ready') : 'Ready';
    if (r.ranked && r.players.length < 2 && !(me && me.ready)) btn.textContent = 'Ready (waiting for players)';
    btn.className = 'btn big ' + (me && me.ready ? '' : 'primary');
  }
}

for (const id of ['set-mode', 'set-laps', 'set-bots', 'set-diff', 'set-weather']) {
  for (const b of $$('button', $(id))) {
    b.addEventListener('click', () => {
      if (!isHost()) return;
      const v = b.dataset.v;
      const msg = { t: 'settings' };
      if (id === 'set-mode') msg.mode = v;
      if (id === 'set-laps') msg.laps = Number(v);
      if (id === 'set-bots') msg.bots = v === 'true';
      if (id === 'set-diff') msg.diff = v;
      if (id === 'set-weather') msg.weather = v;
      net.send(msg);
    });
  }
}

$('ready-btn').addEventListener('click', () => {
  $('room-err').textContent = '';
  if (isHost() && !S.room.ranked) net.send({ t: 'start' });
  else {
    const me = S.room.players.find((p) => p.id === S.myId);
    net.send({ t: 'ready', v: !(me && me.ready) });
  }
});
$('leave-room').addEventListener('click', () => { net.send({ t: 'leave' }); S.room = null; show('lobby'); });
$('copy-code').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(S.room.code); toast('Code copied. Send it to your friends.'); }
  catch { toast('Room code: ' + S.room.code); }
});
$('room-garage').addEventListener('click', () => openGarage('room'));
$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chat-input').value.trim();
  if (!text) return;
  net.send({ t: 'chat', text });
  $('chat-input').value = '';
});

// ------------------------------------------------------------------
// garage: pick a car, paint it, read its specs, buy upgrades
// ------------------------------------------------------------------
const G = { car: S.car, color: S.color, style: cleanStyle(null) };
const refreshGarageCar = () => game.showGarage(G.car, G.color, G.style);
// cars you've bought (everyone starts with one)
const ownsCar = (id) => (S.profile?.owned || [STARTER_CAR, S.car]).includes(id);

function openGarage(from) {
  S.garageFrom = from;
  G.car = S.car; G.color = S.color; G.style = { ...cleanStyle(S.style) };
  $('g-err').textContent = '';
  renderGarage();
  show('garage');
}

function carSpecs(id) {
  const c = CARS[id];
  const up = myUpgrade(id);
  const top = c.maxSpeed * Math.sqrt(up.power) * 3.6;
  const t100 = 27.8 / (c.accel * up.power * 0.62);
  const grip = c.mu * up.grip;
  const stop = (27.8 * 27.8) / (2 * c.brake * up.brake);
  const baseTop = c.maxSpeed * 3.6, baseT = 27.8 / (c.accel * 0.62), baseGrip = c.mu, baseStop = (27.8 * 27.8) / (2 * c.brake);
  return [
    // label, value text, base fraction, upgraded fraction
    ['Top speed', `${Math.round(top)} km/h`, (baseTop - 130) / 70, (top - 130) / 70],
    ['0–100 km/h', `${t100.toFixed(1)} s`, (7.5 - baseT) / 4.5, (7.5 - t100) / 4.5],
    ['Grip', `${grip.toFixed(2)} g`, (baseGrip - 1.3) / 0.6, (grip - 1.3) / 0.6],
    ['Braking', `${stop.toFixed(0)} m`, (45 - baseStop) / 25, (45 - stop) / 25],
    ['Weight', `${c.mass} kg`, c.mass / 2000, c.mass / 2000],
  ];
}

function renderGarage() {
  const ups = S.profile?.upgrades || {};
  $('garage-back').textContent = S.garageFrom === 'race' ? '← Back to race' : '← Back';
  $('car-list').innerHTML = CAR_SHOP_ORDER.map((id) => {
    const c = CARS[id];
    const own = ownsCar(id);
    const lv = UPGRADE_IDS.reduce((s, u) => s + ((ups[id] || {})[u] | 0), 0);
    return `<button class="car ${id === G.car ? 'on' : ''} ${own ? '' : 'locked'}" data-car="${id}">
      <b>${c.name}${id === S.car ? ' <span class="cur">·</span>' : ''}</b><small class="trait-name">${c.trait.name}</small>
      ${own ? `<span class="lv">Upgrades ${lv}/${UPGRADE_IDS.length * UPGRADE_MAX}</span>`
        : `<span class="price"><span class="coin-ico"></span>${c.price.toLocaleString()}</span>`}
    </button>`;
  }).join('');
  for (const el of $$('.car')) {
    el.addEventListener('click', () => {
      G.car = el.dataset.car;
      $$('.car').forEach((x) => x.classList.toggle('on', x === el));
      refreshGarageCar();
      renderCarDetails();
      renderStyle();
    });
  }
  $('swatches').innerHTML = PAINT_COLORS.map((c) => `<button style="background:${c}" data-c="${c}" class="${c === G.color ? 'on' : ''}" title="${c}"></button>`).join('');
  for (const b of $$('#swatches button')) {
    b.addEventListener('click', () => {
      G.color = b.dataset.c;
      $$('#swatches button').forEach((x) => x.classList.toggle('on', x === b));
      $('custom-color').value = G.color;
      game.garagePaint(G.color);
    });
  }
  $('custom-color').value = G.color;
  renderCarDetails();
  renderStyle();
}

// accent colour, wheels and race number
function renderStyle() {
  const st = G.style;
  $('accent-swatches').innerHTML = '<button class="none" data-a="" title="No accent"></button>' + PAINT_COLORS.map((c) => `<button style="background:${c}" data-a="${c}" title="${c}"></button>`).join('');
  for (const b of $$('#accent-swatches button')) {
    b.classList.toggle('on', (b.dataset.a || null) === st.accent);
    b.addEventListener('click', () => { st.accent = b.dataset.a || null; refreshGarageCar(); renderStyle(); });
  }
  const tpl = TEMPLATES[G.car];
  const canWheels = !tpl || tpl.canRestyleWheels;
  $('g-wheels').innerHTML = Object.entries(WHEEL_STYLES).map(([k, n]) => `<button data-w="${k}" class="${k === st.wheels ? 'on' : ''}" ${!canWheels && k !== 'stock' ? 'disabled' : ''}>${n}</button>`).join('');
  $('g-wheels').classList.toggle('locked', !canWheels);
  $('g-wheels-note').textContent = canWheels ? '' : 'This car only has its stock wheels';
  for (const b of $$('#g-wheels button')) b.addEventListener('click', () => { st.wheels = b.dataset.w; refreshGarageCar(); renderStyle(); });
  $('g-number').value = st.number;
}
const setNumber = (n) => { G.style.number = Math.max(0, Math.min(99, n | 0)); $('g-number').value = G.style.number; refreshGarageCar(); };
$('num-down').addEventListener('click', () => setNumber(G.style.number - 1));
$('num-up').addEventListener('click', () => setNumber(G.style.number + 1));
$('g-number').addEventListener('change', (e) => setNumber(Number(e.target.value)));

function renderCarDetails() {
  const c = CARS[G.car];
  const own = ownsCar(G.car);
  $('g-name').textContent = c.name;
  $('g-desc').textContent = c.desc;
  $('g-trait').innerHTML = `<b>${escapeHtml(c.trait.name)}</b><span>${escapeHtml(c.trait.desc)}</span>`;
  // the main button drives an owned car or buys a new one
  const coinsNow = S.profile?.coins ?? 0;
  const save = $('garage-save');
  save.dataset.buy = own ? '' : '1';
  save.disabled = !own && coinsNow < c.price;
  save.innerHTML = own ? 'Drive this car'
    : coinsNow >= c.price ? `Buy for <span class="coin-ico"></span>${c.price.toLocaleString()}`
    : `<span class="coin-ico"></span>${c.price.toLocaleString()} · you need ${(c.price - coinsNow).toLocaleString()} more`;
  $('g-upgrades').classList.toggle('hidden', !own);
  $('g-upg-note').classList.toggle('hidden', own);
  $('g-specs').innerHTML = carSpecs(G.car).map(([label, val, base, upg]) => {
    const b = Math.max(0.04, Math.min(1, base)), u = Math.max(b, Math.min(1, upg));
    return `<div class="spec"><span>${label}</span><div class="bar"><i style="width:${(b * 100).toFixed(0)}%"></i>${u > b + 0.001 ? `<em style="left:${(b * 100).toFixed(0)}%;width:${((u - b) * 100).toFixed(0)}%"></em>` : ''}</div><b>${val}</b></div>`;
  }).join('');
  const lv = S.profile?.upgrades?.[G.car] || {};
  const coins = S.profile?.coins ?? 0;
  $('g-upgrades').innerHTML = UPGRADE_IDS.map((id) => {
    const u = UPGRADES[id];
    const l = lv[id] | 0;
    const cost = u.costs[l];
    const maxed = l >= UPGRADE_MAX;
    return `<div class="upg">
      <b>${u.name}</b>
      <small>${u.desc}</small>
      <div class="pips">${[0, 1, 2].map((i) => `<i class="${i < l ? 'on' : ''}"></i>`).join('')}</div>
      <button class="btn small ${!maxed && coins >= cost ? 'primary' : ''}" data-up="${id}" ${maxed || coins < cost ? 'disabled' : ''}>
        ${maxed ? 'Max' : `<span class="coin-ico"></span>${cost.toLocaleString()}`}
      </button>
    </div>`;
  }).join('');
  for (const b of $$('[data-up]')) {
    b.addEventListener('click', async () => {
      b.disabled = true;
      $('g-err').textContent = '';
      try {
        const res = await api.call('POST', 'upgrade', { car: G.car, part: b.dataset.up });
        setProfile(res.profile);
        sound.play('pickup');
        toast(`${UPGRADES[b.dataset.up].name} upgraded`);
        renderGarage();
      } catch (e) {
        $('g-err').textContent = e.message;
        sound.play('error');
        b.disabled = false;
      }
    });
  }
}

$('custom-color').addEventListener('input', (e) => {
  G.color = e.target.value;
  $$('#swatches button').forEach((x) => x.classList.toggle('on', x.dataset.c === G.color));
  game.garagePaint(G.color);
});

function leaveGarage(saved) {
  const from = S.garageFrom;
  if (from === 'race') { restartRace(); return; }
  if (from === 'room' && S.room) show('room');
  else if (from === 'setup') { renderSetup(); show('setup'); }
  else show('menu');
  if (!saved) game.showcase(S.car, S.color, S.style);
}
$('garage-save').addEventListener('click', async () => {
  const btn = $('garage-save');
  if (btn.dataset.buy) {
    // buy the car first, then drive it
    btn.disabled = true;
    $('g-err').textContent = '';
    try {
      const res = await api.call('POST', 'buy-car', { car: G.car });
      setProfile(res.profile);
      sound.play('pickup');
      toast(`${CARS[G.car].name} is yours!`);
      renderGarage();
    } catch (e) {
      $('g-err').textContent = e.message;
      sound.play('error');
      btn.disabled = false;
    }
    return;
  }
  const changed = S.car !== G.car || S.color !== G.color;
  S.car = G.car; S.color = G.color; S.style = { ...G.style };
  if (S.profile) { S.profile.car = S.car; S.profile.color = S.color; S.profile.style = S.style; }
  net.send({ t: 'ride', car: S.car, color: S.color, style: S.style });
  $('me-avatar').style.background = S.color;
  if (changed) toast(`${CARS[S.car].name} selected`);
  renderCarChip();
  leaveGarage(true);
});
$('garage-back').addEventListener('click', () => leaveGarage(false));

// ------------------------------------------------------------------
// settings
// ------------------------------------------------------------------
const pct = (v) => `${Math.round(v * 100)}%`;
const SETTINGS_UI = {
  graphics: [
    { group: 'Picture' },
    { key: 'quality', label: 'Quality', hint: 'Low runs best on older computers', type: 'select', options: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] },
    { key: 'style', label: 'Visual style', hint: 'Rebuilds the world when changed', type: 'select', options: [['lowpoly', 'Low-poly (default)'], ['detailed', 'Detailed']] },
    { key: 'renderScale', label: 'Resolution scale', hint: 'Lower is faster but softer', type: 'range', min: 0.5, max: 1, step: 0.05, fmt: pct },
    { group: 'Effects' },
    { key: 'shadows', label: 'Shadows', type: 'toggle' },
    { key: 'bloom', label: 'Glow', hint: 'Soft glow on lights and sparks (not on Low)', type: 'toggle' },
    { key: 'showFps', label: 'Show frame rate', type: 'toggle' },
  ],
  audio: [
    { group: 'Volume' },
    { key: 'volMaster', label: 'Master', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'volMusic', label: 'Music', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'volSfx', label: 'Effects', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'volEngine', label: 'Engine', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
    { group: 'Other' },
    { key: 'muteUnfocused', label: 'Mute when the window is in the background', type: 'toggle' },
  ],
  controls: [
    { group: 'Keyboard', hint: 'Click a key to change it. Backspace clears it, Esc cancels.' },
    { type: 'bindings' },
    { key: 'keySteerSens', label: 'Keyboard steering speed', hint: 'Lower: a tap of A or D is a gentler nudge. Higher: sharper.', type: 'range', min: 0.5, max: 1.5, step: 0.05, fmt: pct },
    { group: 'Controller' },
    { type: 'padstatus' },
    { key: 'padSteerSens', label: 'Steering sensitivity', type: 'range', min: 0.5, max: 1.5, step: 0.05, fmt: pct },
    { key: 'padDeadzone', label: 'Stick dead zone', type: 'range', min: 0.05, max: 0.3, step: 0.01, fmt: pct },
    { key: 'padVibration', label: 'Vibration', hint: 'Controller rumble, and short buzzes on phones', type: 'toggle' },
    { type: 'padmap' },
    { group: 'Touch screen', hint: 'Buttons on the screen for phones and tablets. Hold the phone sideways.' },
    { key: 'touchControls', label: 'Touch controls', hint: 'Auto: shown on touch screens', type: 'select', options: [['auto', 'Auto'], ['on', 'Always on'], ['off', 'Off']] },
    { key: 'touchSteer', label: 'Steering', hint: 'Slide: put your left thumb down anywhere and slide it sideways', type: 'select', options: [['slide', 'Slide thumb'], ['buttons', 'Arrow buttons'], ['tilt', 'Tilt the phone']] },
    { key: 'touchAutoGas', label: 'Auto-accelerate', hint: 'On: the car drives itself forward; hold Brake to slow down. Off: adds a Gas button.', type: 'toggle' },
    { key: 'touchSize', label: 'Button size', type: 'range', min: 0.75, max: 1.4, step: 0.05, fmt: pct },
    { key: 'touchOpacity', label: 'Button opacity', type: 'range', min: 0.3, max: 1, step: 0.05, fmt: pct },
    { key: 'touchFullscreen', label: 'Fullscreen on phones', hint: 'Goes fullscreen when you start, where the browser allows it', type: 'toggle' },
    { type: 'touchmap' },
  ],
  camera: [
    { group: 'View' },
    { key: 'camera', label: 'Default camera', hint: 'Change it while driving with the camera key', type: 'select', options: [['chase', 'Chase'], ['hood', 'Hood'], ['cockpit', 'Cockpit']] },
    { key: 'fov', label: 'Field of view', type: 'range', min: 55, max: 90, step: 1, fmt: (v) => `${v}°` },
    { key: 'camDistance', label: 'Chase distance', type: 'range', min: 0.8, max: 1.4, step: 0.05, fmt: pct },
    { key: 'camSmooth', label: 'Camera smoothing', hint: 'Higher feels floatier', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
    { group: 'Motion' },
    { key: 'camShake', label: 'Camera shake', type: 'toggle' },
    { key: 'speedFx', label: 'Speed effects', hint: 'Speed lines and a wider view when boosting', type: 'toggle' },
  ],
  gameplay: [
    { group: 'Driving' },
    { key: 'handling', label: 'Handling', hint: 'Arcade: sharp steering, lots of grip, walls guide you along. Realistic: weightier and slidier. Time Trial always uses Arcade.', type: 'select', options: [['arcade', 'Arcade (default)'], ['classic', 'Realistic']] },
    { group: 'Units' },
    { key: 'units', label: 'Speed', type: 'select', options: [['kmh', 'km/h'], ['mph', 'mph']] },
    { group: 'HUD' },
    { key: 'showMinimap', label: 'Minimap', type: 'toggle' },
    { key: 'showStandings', label: 'Race order list', type: 'toggle' },
    { key: 'showDriftMeter', label: 'Drift charge meter', type: 'toggle' },
    { key: 'showSplits', label: 'Checkpoint split times', type: 'toggle' },
    { key: 'showKeyHints', label: 'Control hints at the start', type: 'toggle' },
    { key: 'uiScale', label: 'Menu and HUD size', hint: 'Small screens already get a smaller size automatically', type: 'range', min: 0.8, max: 1.2, step: 0.05, fmt: pct },
  ],
};
S.setTab = 'graphics';

function openSettings(fromPause) {
  S.settingsFromPause = fromPause;
  if (fromPause) {
    document.body.classList.add('settings-over-pause');
    for (const el of $$('.screen')) el.classList.toggle('show', el.id === 'settings');
  } else show('settings');
  renderSettings();
}

function closeSettings() {
  if (S.settingsFromPause) {
    S.settingsFromPause = false;
    document.body.classList.remove('settings-over-pause');
    $('settings').classList.remove('show');
    void 0;
    setTimeout(() => $('pause-resume').focus(), 0);
  } else show('menu');
}

function renderSettings() {
  for (const b of $$('#set-tabs button')) b.classList.toggle('on', b.dataset.tab === S.setTab);
  const pane = $('set-pane');
  const rows = [];
  for (const it of SETTINGS_UI[S.setTab]) {
    if (it.group) { rows.push(`<div class="set-group">${it.group}</div>${it.hint ? `<p class="hint">${it.hint}</p>` : ''}`); continue; }
    if (it.type === 'bindings') {
      const b = settings.get('bindings');
      for (const [a, info] of Object.entries(ACTIONS)) {
        rows.push(`<div class="set-row"><div class="lbl"><span>${info.name}</span></div><div class="bind">
          ${[0, 1].map((slot) => `<button data-bind="${a}" data-slot="${slot}">${keyName(b[a][slot])}</button>`).join('')}</div></div>`);
      }
      continue;
    }
    if (it.type === 'padstatus') {
      const p = firstPad();
      rows.push(`<div class="set-row"><div class="lbl"><span>Controller</span></div><span class="pad-state ${p ? 'on' : ''}">${p ? escapeHtml(p.id.replace(/\(.*?\)/g, '').trim().slice(0, 40) || 'Connected') : 'None found: plug one in and press a button'}</span></div>`);
      continue;
    }
    if (it.type === 'touchmap') {
      rows.push(`<div class="pad-map">
        <b>Left thumb</b><span>Steer (slide sideways)</span><b>DRIFT</b><span>Hold to drift, let go for a mini-turbo</span>
        <b>BRAKE</b><span>Slow down, or reverse when stopped</span><b>ITEM</b><span>Use item</span>
        <b>🎥</b><span>Change camera</span><b>↺</b><span>Back on the road</span><b>❚❚</b><span>Pause</span></div>`);
      continue;
    }
    if (it.type === 'padmap') {
      rows.push(`<div class="pad-map">
        <b>RT / A</b><span>Accelerate</span><b>LT / B</b><span>Brake / reverse</span><b>Left stick / D-pad</b><span>Steer</span>
        <b>RB / LB</b><span>Drift (hold, then let go for a mini-turbo)</span><b>X</b><span>Use item</span><b>Y</b><span>Change camera</span>
        <b>R3</b><span>Look behind</span><b>View</b><span>Back on the road</span><b>Menu</b><span>Pause</span></div>`);
      continue;
    }
    const v = settings.get(it.key);
    let ctl = '';
    if (it.type === 'toggle') ctl = `<button class="toggle ${v ? 'on' : ''}" data-key="${it.key}" role="switch" aria-checked="${v}" aria-label="${it.label}"></button>`;
    else if (it.type === 'select') ctl = `<select data-key="${it.key}">${it.options.map(([ov, ol]) => `<option value="${ov}" ${ov === v ? 'selected' : ''}>${ol}</option>`).join('')}</select>`;
    else if (it.type === 'range') ctl = `<div class="range-wrap"><input type="range" data-key="${it.key}" min="${it.min}" max="${it.max}" step="${it.step}" value="${v}"><output>${it.fmt(v)}</output></div>`;
    const note = it.key === 'style' && S.racing ? '<small>Takes effect after this race</small>' : (it.hint ? `<small>${it.hint}</small>` : '');
    rows.push(`<div class="set-row"><div class="lbl"><span>${it.label}</span>${note}</div>${ctl}</div>`);
  }
  pane.innerHTML = rows.join('');
  const find = (key) => SETTINGS_UI[S.setTab].find((x) => x.key === key);
  for (const t of $$('.toggle', pane)) {
    t.addEventListener('click', () => {
      const nv = !settings.get(t.dataset.key);
      settings.set(t.dataset.key, nv);
      t.classList.toggle('on', nv);
      t.setAttribute('aria-checked', String(nv));
    });
  }
  for (const s of $$('select', pane)) s.addEventListener('change', () => onSettingPicked(s.dataset.key, s.value));
  for (const r of $$('input[type=range]', pane)) {
    paintRange(r);
    r.addEventListener('input', () => {
      const it = find(r.dataset.key);
      const nv = Number(r.value);
      settings.set(r.dataset.key, nv);
      r.nextElementSibling.textContent = it.fmt(nv);
      paintRange(r);
    });
  }
  for (const b of $$('[data-bind]', pane)) b.addEventListener('click', () => startRebind(b));
}

async function onSettingPicked(key, value) {
  settings.set(key, value);
  if (key === 'style' && !S.racing && game.needsRebuild(game.trackId)) {
    await ensureTrack(game.trackId);
    game.showcase(S.car, S.color, S.style);
    show('settings');
    renderSettings();
  }
}

function startRebind(btn) {
  if (S.rebinding) return;
  S.rebinding = true;
  btn.classList.add('wait');
  btn.textContent = 'Press a key';
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.removeEventListener('keydown', onKey, true);
    setTimeout(() => { S.rebinding = false; }, 0);
    if (e.code === 'Escape') { renderSettings(); return; }
    const code = e.code === 'Backspace' || e.code === 'Delete' ? '' : e.code;
    settings.bind(btn.dataset.bind, Number(btn.dataset.slot), code);
    renderSettings();
  };
  window.addEventListener('keydown', onKey, true);
}

for (const b of $$('#set-tabs button')) b.addEventListener('click', () => { S.setTab = b.dataset.tab; renderSettings(); });
$('settings-back').addEventListener('click', closeSettings);
$('settings-reset').addEventListener('click', () => {
  const keys = SETTINGS_UI[S.setTab].filter((x) => x.key).map((x) => x.key);
  if (S.setTab === 'controls') keys.push('bindings');
  const before = settings.get('style');
  settings.reset(keys);
  if (settings.get('style') !== before) onSettingPicked('style', settings.get('style'));
  renderSettings();
  toast('Settings on this page reset');
});

// ------------------------------------------------------------------
// racing
// ------------------------------------------------------------------
function enterRace(info, opts) {
  S.racing = true;
  S.lastWeather = info.weather || 'clear';
  for (const el of $$('.screen')) el.classList.remove('show');
  S.screen = 'race';
  document.body.classList.add('racing');
  document.activeElement?.blur?.();
  $('res-reward').classList.add('hidden');
  $('res-rating').classList.add('hidden');
  game.startRace(info, {
    hud, upgrade: myUpgrade(info.racers.find((r) => r.rid === info.you)?.car),
    menuOpen: () => S.settingsFromPause || !$('confirm').classList.contains('hidden'),
    onStats: (st) => checkDaily(st),
    onPhoto: (on) => {
      document.body.classList.toggle('photo', on);
      $('photo').classList.toggle('hidden', !on);
      if (on) { $('photo-fov').value = Math.round(game.camera.fov); paintRange($('photo-fov')); }
      else setTimeout(() => $('pause-resume').focus(), 0);
    },
    ...opts,
  });
}

function leaveRace() {
  S.racing = false;
  S.settingsFromPause = false;
  document.body.classList.remove('racing', 'settings-over-pause', 'photo');
  $('photo').classList.add('hidden');
  hud.hide();
  game.clearSession();
  if (S.local) { S.local.dispose(); S.local = null; }
}

// --- online ---
net.on('raceStart', async (m) => {
  if (!S.room) return;
  S.lastRace = { kind: 'online' };
  S.racing = true;
  await ensureTrack(m.race.track || 'pines');
  enterRace(m.race, m.race.ranked ? { net, upgrade: undefined, handling: 'arcade' } : { net });
});

net.on('results', (m) => {
  if (!m.results.length || S.lastRace?.kind !== 'online') return;
  finishWithResults(m.results);
});

function finishWithResults(list) {
  leaveRace();
  game.showPodium(list);
  showResults(list);
}

function showResults(list) {
  const kind = S.lastRace?.kind;
  const me = S.profile?.username;
  $('res-title').textContent = kind === 'tt' ? 'Time Trial' : 'Results';
  $('res-sub').textContent = `${trackName(S.lastRace?.cfg?.track || game.trackId)}${kind === 'online' ? ' · online' : kind === 'offline' ? ' · against AI' : ''}${S.lastWeather && S.lastWeather !== 'clear' ? ' · ' + WEATHER[S.lastWeather].name.toLowerCase() : ''}`;
  $('res-body').innerHTML = list.map((r) => `
    <tr class="${r.name === me && !r.bot ? 'me' : ''} p${r.place}">
      <td class="place">${r.place}</td>
      <td><span class="sw" style="background:${r.color}"></span>${escapeHtml(r.name)}${r.bot ? '<span class="bot-tag">AI</span>' : ''}</td>
      <td>${r.time != null ? formatTime(r.time) + (r.est ? '*' : '') : 'DNF'}</td>
      <td>${r.best ? formatTime(r.best) : '—'}</td>
    </tr>`).join('');
  const mine = list.find((r) => r.name === me && !r.bot);
  $('res-note').textContent = kind === 'tt' ? '' : (mine ? `You finished ${ordinal(mine.place)}. ` : '') + (list.some((r) => r.est) ? '* estimated: they were still racing.' : '');
  const cupCfg = kind === 'offline' && S.lastRace?.cfg?.cup;
  if (cupCfg) $('res-sub').textContent = `${CUPS[cupCfg].name} · race ${S.lastRace.cfg.cupRace + 1} of ${CUPS[cupCfg].tracks.length} · ${trackName(S.lastRace.cfg.track)}`;
  $('res-continue').textContent = kind === 'online' ? 'Back to room' : cupCfg ? 'Cup standings' : 'Continue';
  $('res-retry').classList.toggle('hidden', kind === 'online' || !!cupCfg); // a cup race counts once
  show('results');
}

function showReward(coins) {
  const el = $('res-reward');
  el.innerHTML = `<span class="coin-ico"></span> +${coins.toLocaleString()} coins earned`;
  el.classList.remove('hidden');
}

$('res-continue').addEventListener('click', () => {
  const kind = S.lastRace?.kind;
  if (kind === 'offline' && S.lastRace.cfg?.cup && S.cup) showCupStandings();
  else if (kind === 'online') show(S.room ? 'room' : 'lobby');
  else { renderSetup(); show('setup'); }
});
$('res-retry').addEventListener('click', () => restartRace());

// A race the browser runs gets a ticket from the server when it starts; the
// reward is only paid against that ticket (so rewards can't be faked).
async function raceTicket(b) {
  try { return (await api.call('POST', 'race-start', b)).ticket; } catch { return null; }
}

// --- offline race against the computer ---
async function startOffline(cfg) {
  if (!S.profile) return;
  leaveRace();
  S.lastRace = { kind: 'offline', cfg };
  const ticketP = raceTicket({ kind: 'offline', track: cfg.track, laps: cfg.laps, field: (cfg.bots | 0) + 1, cup: cfg.cup, cupRace: cfg.cupRace });
  await ensureTrack(cfg.track);
  const local = new LocalNet(
    { mode: cfg.mode, laps: cfg.laps, bots: cfg.bots > 0, botCount: cfg.bots, diff: cfg.diff, track: cfg.track, roster: cfg.roster, weather: cfg.weather || 'clear' },
    { name: S.profile.username, car: S.car, color: S.color, style: S.style },
    { loadMs: 3500 },
  );
  S.local = local;
  const race = local.takeStart();
  local.on('results', async (m) => {
    if (S.local !== local) return;
    const list = m.results;
    if (cfg.cup) cupRecord(cfg, list);
    finishWithResults(list);
    const mine = list.find((r) => !r.bot);
    if (!mine) return;
    try {
      const ticket = await ticketP;
      if (!ticket) return;
      const res = await api.call('POST', 'reward', { ticket, place: mine.place });
      setProfile(res.profile);
      if (res.coins) showReward(res.coins);
    } catch (e) { if (e.status === 400) toast(e.message); }
  });
  enterRace(race, { net: local });
}

// --- cup series: three races against the same seven drivers ---
function renderCupCards() {
  const won = S.profile?.cups || {};
  $('cup-cards').innerHTML = CUP_IDS.map((id) => {
    const c = CUPS[id];
    const best = won[id];
    const live = S.cup?.id === id;
    const badge = live ? `<span class="cup-badge live">In progress · race ${S.cup.race + 1} of ${c.tracks.length}</span>`
      : best && best <= 3 ? `<span class="cup-badge medal-${best}">${['Gold', 'Silver', 'Bronze'][best - 1]} trophy</span>` : '';
    return `<button class="track-card cup-card ${id === S.setupCup ? 'on' : ''}" data-v="${id}">
      <b>${escapeHtml(c.name)}</b>
      <small>${escapeHtml(c.desc)}</small>
      <span class="cup-route">${c.tracks.map((t, i) => escapeHtml(trackName(t)) + (c.weather[i] !== 'clear' ? ` <em>(${WEATHER[c.weather[i]].name.toLowerCase()})</em>` : '')).join(' → ')}</span>
      <span class="cup-prize"><span class="coin-ico"></span>${c.prize[0].toLocaleString()} for 1st</span>
      ${badge}
    </button>`;
  }).join('');
  for (const card of $$('.cup-card')) {
    card.addEventListener('click', () => {
      S.setupCup = card.dataset.v;
      try { localStorage.setItem('pr_setup_cup', S.setupCup); } catch { /* ignore */ }
      renderSetup();
    });
  }
}

function startCup(id) {
  if (!S.profile || !CUPS[id]) return;
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const names = [...BOT_NAMES].sort(() => Math.random() - 0.5).slice(0, 7);
  const drivers = names.map((name) => ({ key: name, name, car: pick(CAR_IDS), color: pick(PAINT_COLORS), style: randomStyle(), bot: true, points: 0, gained: 0, lastPlace: 0 }));
  drivers.push({ key: 'me', name: S.profile.username, bot: false, points: 0, gained: 0, lastPlace: 0 });
  // race: the race to run next; done: the last race that has been scored
  S.cup = { id, race: 0, done: -1, drivers, paid: false };
  runCupRace();
}

function runCupRace() {
  const cup = CUPS[S.cup.id];
  // first race: you start at the back. After that the leader starts at the back.
  const grid = S.cup.race === 0 ? S.cup.drivers : nextGrid(rankStandings(S.cup.drivers));
  startOffline({
    mode: cup.mode, laps: CUP_LAPS, bots: 7, diff: cup.diff, track: cup.tracks[S.cup.race], weather: cup.weather[S.cup.race],
    cup: S.cup.id, cupRace: S.cup.race,
    roster: grid.map((d) => (d.bot ? { name: d.name, car: d.car, color: d.color, style: d.style } : { human: true })),
  });
}

// add the points from a finished cup race (once)
function cupRecord(cfg, list) {
  const cup = S.cup;
  if (!cup || cup.id !== cfg.cup || cup.race !== cfg.cupRace || cup.done >= cfg.cupRace) return;
  for (const d of cup.drivers) d.gained = 0;
  for (const r of list) {
    const d = cup.drivers.find((x) => (r.bot ? x.bot && x.name === r.name : !x.bot));
    if (!d) continue;
    d.gained = cupPoints(r.place);
    d.points += d.gained;
    d.lastPlace = r.place;
  }
  cup.done = cfg.cupRace;
}

function cupDriverView(d) {
  return d.bot ? d : { ...d, name: S.profile?.username || d.name, car: S.car, color: S.color, style: S.style };
}

function showCupStandings() {
  const cup = CUPS[S.cup.id];
  const ranked = rankStandings(S.cup.drivers).map(cupDriverView);
  const last = S.cup.done >= cup.tracks.length - 1;
  $('cup-title').textContent = cup.name;
  $('cup-sub').textContent = last ? 'Final standings' : `Standings after race ${S.cup.done + 1} of ${cup.tracks.length}`;
  $('cup-body').innerHTML = ranked.map((d, i) => `
    <tr class="${d.bot ? '' : 'me'} p${i + 1}">
      <td class="place">${i + 1}</td>
      <td><span class="sw" style="background:${d.color}"></span>${escapeHtml(d.name)}${d.bot ? '<span class="bot-tag">AI</span>' : ''}</td>
      <td><span class="gain">+${d.gained}</span></td>
      <td><b>${d.points}</b></td>
    </tr>`).join('');
  const myPlace = ranked.findIndex((d) => !d.bot) + 1;
  const trophy = $('cup-trophy');
  $('cup-reward').classList.add('hidden');
  if (last) {
    trophy.className = 'cup-trophy' + (myPlace <= 3 ? '' : ' none');
    trophy.innerHTML = myPlace <= 3
      ? `<i class="cup-icon medal-${myPlace}"></i><div><b>${['Gold', 'Silver', 'Bronze'][myPlace - 1]} trophy</b><span>You finished the ${escapeHtml(cup.name)} in ${ordinal(myPlace)} place.</span></div>`
      : `<i class="cup-icon"></i><div><b>${ordinal(myPlace)} overall</b><span>Finish in the top three to win a trophy. Have another go!</span></div>`;
    // the top three on the podium
    game.showPodium(ranked.map((d, i) => ({ ...d, place: i + 1 })));
    if (myPlace <= 3) sound.play('pickup');
    if (!S.cup.paid) {
      S.cup.paid = true;
      api.call('POST', 'cup-finish', { cup: S.cup.id, place: myPlace }).then((res) => {
        setProfile(res.profile);
        if (res.coins) {
          const el = $('cup-reward');
          el.innerHTML = `<span class="coin-ico"></span> +${res.coins.toLocaleString()} coins cup prize`;
          el.classList.remove('hidden');
        }
      }).catch(() => { /* offline is fine */ });
    }
  } else trophy.className = 'cup-trophy hidden';
  $('cup-next').textContent = last ? 'Done' : `Next race: ${trackName(cup.tracks[S.cup.done + 1])}`;
  $('cup-quit').classList.toggle('hidden', last);
  show('cup');
}

$('cup-next').addEventListener('click', () => {
  const cup = CUPS[S.cup?.id];
  if (!cup || S.cup.done >= cup.tracks.length - 1) {
    S.cup = null;
    renderSetup();
    show('setup');
    return;
  }
  S.cup.race = S.cup.done + 1;
  runCupRace();
});
$('cup-quit').addEventListener('click', async () => {
  if (!(await confirmBox('Quit the cup?', 'Your points so far will be lost.', 'Quit cup'))) return;
  S.cup = null;
  renderSetup();
  show('setup');
});

// ------------------------------------------------------------------
// ranked: your tier, the ranked leaderboard and matchmaking
// ------------------------------------------------------------------
function tierBadge(rating, games, big = false, champion = false) {
  if ((games || 0) < PLACEMENT_GAMES) return `<span class="rk-pill placement">${big ? `Placement ${games || 0}/${PLACEMENT_GAMES}` : 'Unranked'}</span>`;
  if (champion) return `<span class="rk-pill champ">${CHAMPION.name}</span>`;
  const t = tierOf(rating);
  return `<span class="rk-pill" style="--tc:${t.color}">${t.name}</span>`;
}

function renderRankedCard() {
  const p = S.profile;
  if (!p) return;
  const games = p.rankedGames || 0;
  const placed = games >= PLACEMENT_GAMES;
  const rating = p.rating ?? START_RATING;
  const t = p.champion ? CHAMPION : tierOf(rating);
  const next = TIERS[TIERS.indexOf(t) + 1];
  const card = document.querySelector('.ranked-card');
  card.classList.toggle('champ', !!p.champion);
  $('rk-badge').style.setProperty('--tc', placed ? t.color : 'rgba(255,255,255,0.25)');
  $('rk-tier').innerHTML = !placed ? 'Unranked'
    : p.champion ? `Champion <small>#${p.rankedRank} · ${rating}</small>` : `${t.name} <small>${rating}</small>`;
  let sub;
  if (!placed) sub = `Race ${PLACEMENT_GAMES - games} more ranked race${PLACEMENT_GAMES - games > 1 ? 's' : ''} to get your tier.`;
  else if (p.champion) sub = `One of the top ${CHAMPION.slots} players. Stay in the top ${CHAMPION.slots} to keep it.`;
  else if (rating >= CHAMPION.min) sub = `Diamond #${p.rankedRank}. Reach the top ${CHAMPION.slots} to become a Champion.`;
  else sub = `${games} ranked races · ${p.rankedWins || 0} wins${next ? ` · ${next.min - rating} points to ${next.name}` : ''}`;
  $('rk-sub').textContent = sub;
}

async function loadRankedBoard() {
  const body = $('rk-board');
  try {
    const { list } = await api.call('GET', 'ranked-leaderboard');
    const me = S.profile?.username;
    body.innerHTML = list.length ? list.map((r) => `
      <tr class="${r.username === me ? 'me' : ''} p${r.rank} ${r.champion ? 'champ-row' : ''}">
        <td class="place">${r.rank}</td>
        <td><span class="sw" style="background:${r.color}"></span>${escapeHtml(r.username)}</td>
        <td>${tierBadge(r.rating, r.games, false, r.champion)}</td>
        <td>${r.rating}</td>
        <td>${r.games}</td>
      </tr>`).join('') : `<tr><td colspan="5" class="muted">Nobody has finished their ${PLACEMENT_GAMES} placement races yet. Be the first!</td></tr>`;
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="err">${escapeHtml(e.message)}</td></tr>`;
  }
}

$('ranked-go').addEventListener('click', () => {
  $('lobby-err').textContent = '';
  net.send({ t: 'ranked' });
});

// your rating change after a ranked race
net.on('rated', (m) => {
  if (m.profile) setProfile(m.profile);
  const el = $('res-rating');
  const up = m.delta >= 0;
  const games = m.profile?.rankedGames || 0;
  const tierNow = tierOf(m.after), tierBefore = tierOf(m.before);
  let promo = '';
  if (games >= PLACEMENT_GAMES) {
    if (m.champion && !m.championBefore) promo = ` · you're a Champion! (#${m.rank})`;
    else if (!m.champion && m.championBefore) promo = ' · out of the top 10, back to Diamond';
    else if (tierNow !== tierBefore) promo = m.after > m.before ? ` · promoted to ${tierNow.name}!` : ` · down to ${tierNow.name}`;
  }
  el.innerHTML = `<span class="rk-delta ${up ? 'up' : 'down'}">${up ? '+' : ''}${m.delta}</span> Rating ${m.before} → <b>${m.after}</b> ${tierBadge(m.after, games, false, m.champion)}${promo}`;
  el.classList.remove('hidden');
  if (promo && up) sound.play('pickup');
});

// --- time trial ---
async function startTimeTrial(trackId) {
  if (!S.profile) return;
  leaveRace();
  S.lastRace = { kind: 'tt', cfg: { track: trackId } };
  const ticketP = raceTicket({ kind: 'tt', track: trackId });
  await ensureTrack(trackId);
  const info = {
    startAt: Date.now() + 4500 + COUNTDOWN_MS,
    laps: 3, mode: 'pure', track: trackId,
    racers: [{ rid: 1, name: S.profile.username, car: S.car, color: S.color, style: S.style, bot: false, slot: 0 }],
    you: 1,
  };
  enterRace(info, {
    timeTrial: true,
    upgrade: undefined, // no garage upgrades: leaderboard times are skill only
    handling: 'arcade', // and the same handling for everyone
    onFinished: async (res) => {
      let improved = false;
      try {
        const ticket = await ticketP;
        if (ticket) {
          const out = await api.call('POST', 'timetrial', { ticket, bestLap: Math.round(res.bestLap), total: Math.round(res.total) });
          improved = out.improved;
          setProfile(out.profile);
        }
      } catch (e) { if (e.status === 400) toast(e.message); }
      setTimeout(() => {
        if (!S.racing || S.lastRace?.kind !== 'tt') return;
        const list = [{ place: 1, name: S.profile.username, color: S.color, car: S.car, style: S.style, bot: false, time: res.total, best: res.bestLap }];
        finishWithResults(list);
        $('res-note').textContent = `Laps: ${res.laps.map((l) => formatTime(l)).join('  ·  ')}` + (improved ? '  ·  New personal best' : '');
        showReward(60);
      }, 3500);
    },
  });
}

// --- free drive ---
async function startFreeDrive(trackId) {
  if (!S.profile) return;
  leaveRace();
  S.lastRace = { kind: 'free', cfg: { track: trackId } };
  await ensureTrack(trackId);
  const info = {
    startAt: Date.now(), laps: 999, mode: 'pure', track: trackId, weather: pickWeather(S.raceCfg.weather || 'clear'),
    racers: [{ rid: 1, name: S.profile.username, car: S.car, color: S.color, style: S.style, bot: false, slot: 0 }],
    you: 1,
  };
  enterRace(info, { freeDrive: true });
}

// --- daily challenges ---
function claimedToday() {
  const d = S.profile?.daily;
  return d && d.day === todayKey() ? d.claimed : [];
}
function renderDaily() {
  const done = claimedToday();
  $('daily-list').innerHTML = dailyChallenges().map((c) => `
    <li class="${done.includes(c.id) ? 'done' : ''}"><i></i><span>${escapeHtml(c.text)}</span><span class="rw"><span class="coin-ico"></span>${c.reward}</span></li>`).join('');
  const ms = new Date(todayKey(Date.now() + 864e5) + 'T00:00:00Z') - Date.now();
  $('daily-reset').textContent = `New ones in ${Math.floor(ms / 36e5)}h ${Math.floor((ms % 36e5) / 6e4)}m`;
}
setInterval(() => { if (S.profile && S.screen === 'menu') renderDaily(); }, 60000);
async function checkDaily(stats) {
  const done = claimedToday();
  for (const c of dailyChallenges()) {
    if (done.includes(c.id) || !c.test(stats)) continue;
    // the server must have recorded this race first, which can take a few seconds
    for (const wait of [0, 4000, 12000, 30000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try {
        const res = await api.call('POST', 'daily-claim', { id: c.id, stats });
        setProfile(res.profile);
        if (res.coins) { toast(`Challenge complete: ${c.text} (+${res.coins} coins)`); sound.play('item'); }
        break;
      } catch (e) { if (!/No race on record/.test(e.message)) break; }
    }
  }
}

// --- tutorial: a guided free drive on Whispering Pines ---
async function startTutorial() {
  if (!S.profile) return;
  leaveRace();
  S.lastRace = { kind: 'free', cfg: { track: 'pines' }, tutorial: true };
  await ensureTrack('pines');
  const info = {
    startAt: Date.now(), laps: 999, mode: 'pure', track: 'pines',
    racers: [{ rid: 1, name: S.profile.username, car: S.car, color: S.color, style: S.style, bot: false, slot: 0 }],
    you: 1,
  };
  enterRace(info, {
    freeDrive: true, tutorial: true,
    onTutorialDone: async () => {
      try {
        const res = await api.call('POST', 'tutorial-done');
        setProfile(res.profile);
        if (res.coins) toast(`Tutorial complete: +${res.coins} coins`);
      } catch { /* offline is fine */ }
    },
  });
}
$('tutorial-go').addEventListener('click', startTutorial);

function restartRace() {
  const r = S.lastRace;
  if (!r || r.kind === 'online') return;
  if (r.tutorial) startTutorial();
  else if (r.kind === 'offline') startOffline(r.cfg);
  else if (r.kind === 'tt') startTimeTrial(r.cfg.track);
  else startFreeDrive(r.cfg.track);
}

// --- pause menu ---
$('hud-pause').addEventListener('click', () => game.session?.setPaused(true));
$('pause-resume').addEventListener('click', () => game.session?.setPaused(false));
$('pause-resume').setAttribute('data-back', '');
$('pause-restart').addEventListener('click', () => restartRace());
$('pause-settings').addEventListener('click', () => openSettings(true));
$('pause-photo').addEventListener('click', () => game.session?.enterPhoto());
$('photo-done').addEventListener('click', () => game.session?.exitPhoto());
$('photo-fov').addEventListener('input', (e) => {
  if (game.session?.photo) game.session.photo.fov = Number(e.target.value);
  paintRange(e.target);
});
$('photo-save').addEventListener('click', () => {
  const s = game.session;
  if (!s) return;
  const a = document.createElement('a');
  a.href = s.photoPNG();
  a.download = 'pine-rush-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.png';
  document.body.append(a);
  a.click();
  a.remove();
  sound.play('pickup');
  toast('Picture saved to your downloads');
});
$('pause-car').addEventListener('click', async () => {
  if (!(await confirmBox('Change vehicle?', 'This leaves the race. It starts again from the grid with the car you pick.', 'Go to garage'))) return;
  leaveRace();
  openGarage('race');
});
$('pause-quit').addEventListener('click', async () => {
  const online = S.lastRace?.kind === 'online';
  const free = S.lastRace?.kind === 'free';
  if (!free && !(await confirmBox('Leave the race?', online ? 'You will leave the room too.' : 'This race will not count.', 'Leave'))) return;
  leaveRace();
  if (online) {
    net.send({ t: 'leave' });
    S.room = null;
  }
  show('menu');
});

// Switching to another tab or window pauses offline driving (online races can't wait)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && S.racing && S.lastRace?.kind !== 'online' && game.session && !game.session.finished) game.session.setPaused(true);
});

// A tab left open in the background lets go of the online connection after
// 3 minutes (unless you're in a room or an online race), so the server can
// go to sleep and cost nothing. It reconnects as soon as you come back.
let idleTimer = null;
document.addEventListener('visibilitychange', () => {
  clearTimeout(idleTimer);
  if (document.hidden) {
    idleTimer = setTimeout(() => {
      if (document.hidden && !S.room && !(S.racing && S.lastRace?.kind === 'online') && net.wantOpen) { S.netAsleep = true; net.disconnect(); }
    }, 180000);
  } else if (S.netAsleep) {
    S.netAsleep = false;
    if (S.profile) net.connect();
  }
});

window.addEventListener('beforeunload', (e) => {
  if (S.racing && S.lastRace?.kind === 'online') { e.preventDefault(); e.returnValue = ''; }
});

boot();
void DEFAULTS;
