// In-race heads-up display (HTML overlay): speed, gear and revs, position,
// laps and timer, minimap, drift meter, mini-turbo and checkpoint popups.
import { getTrack } from '/shared/track.js';
import { formatTime, ordinal, ITEMS } from '/shared/config.js';
import { REDLINE } from '/shared/physics.js';
import { settings, keyName } from './settings.js';

let track = getTrack();
const $ = (id) => document.getElementById(id);

export const ITEM_ICONS = {
  acorn: `<svg viewBox="0 0 64 64"><ellipse cx="32" cy="38" rx="15" ry="19" fill="#c98a4b"/><ellipse cx="27" cy="34" rx="4" ry="9" fill="#e0a868" opacity=".7"/>
    <path d="M14 26 Q32 6 50 26 Q50 31 32 31 Q14 31 14 26Z" fill="#7a4d26"/><path d="M18 24 L46 24 M20 20 L44 20" stroke="#5e3a1b" stroke-width="2"/>
    <rect x="30" y="6" width="4" height="9" rx="2" fill="#5e3a1b"/><path d="M40 50 l6 6 M44 44 l8 4" stroke="#ffcf4a" stroke-width="3" stroke-linecap="round"/></svg>`,
  missile: `<svg viewBox="0 0 64 64"><g transform="rotate(-35 32 32)"><ellipse cx="32" cy="34" rx="13" ry="22" fill="#8a5530"/>
    ${[14, 22, 30, 38, 46].map((y, i) => `<path d="M${19 + i % 2} ${y} Q32 ${y + 8} ${45 - i % 2} ${y}" stroke="#5a3418" stroke-width="3" fill="none"/>`).join('')}
    <rect x="30" y="54" width="4" height="7" fill="#5a3418"/></g><path d="M8 50 L18 44 M6 40 L16 38" stroke="#ff9a2e" stroke-width="3" stroke-linecap="round"/></svg>`,
  sap: `<svg viewBox="0 0 64 64"><path d="M32 6 C24 22 14 30 14 42 A18 18 0 0 0 50 42 C50 30 40 22 32 6Z" fill="#e9962c"/>
    <path d="M24 40 A8 8 0 0 0 30 50" stroke="#ffd790" stroke-width="4" fill="none" stroke-linecap="round"/><ellipse cx="32" cy="58" rx="20" ry="4" fill="#c9721a" opacity=".6"/></svg>`,
  triple: `<svg viewBox="0 0 64 64">${[[18, 40], [46, 40], [32, 24]].map(([x, y]) => `<g transform="translate(${x - 32} ${y - 34}) scale(.62) translate(19 13)"><ellipse cx="32" cy="38" rx="15" ry="19" fill="#c98a4b"/>
    <path d="M14 26 Q32 6 50 26 Q50 31 32 31 Q14 31 14 26Z" fill="#7a4d26"/><rect x="30" y="6" width="4" height="9" rx="2" fill="#5e3a1b"/></g>`).join('')}</svg>`,
  storm: `<svg viewBox="0 0 64 64"><path d="M14 30 a10 10 0 0 1 8-14 a13 13 0 0 1 24 2 a9 9 0 0 1 4 17 H18 a8 8 0 0 1-4-5z" fill="#9fb3c4"/>
    ${[[20, 42], [30, 46], [40, 42], [25, 54], [36, 55], [46, 50]].map(([x, y]) => `<path d="M${x} ${y} l-3 7" stroke="#3f7a3a" stroke-width="3" stroke-linecap="round"/>`).join('')}</svg>`,
  woodpecker: `<svg viewBox="0 0 64 64"><ellipse cx="30" cy="36" rx="16" ry="11" fill="#2b2b33"/><circle cx="44" cy="26" r="9" fill="#2b2b33"/>
    <path d="M38 19 q6-9 12-2 q-6 0-9 4z" fill="#d63a2e"/><path d="M52 26 l10 2 l-10 3z" fill="#e8b23a"/><circle cx="46" cy="24" r="2" fill="#fff"/>
    <path d="M18 34 q-6 -14 10 -10 q-2 8 -10 10z" fill="#f1f1f1"/><path d="M14 38 l-10 4 l10 0z" fill="#2b2b33"/></svg>`,
  shield: `<svg viewBox="0 0 64 64"><path d="M32 4 L54 12 L52 36 Q48 52 32 60 Q16 52 12 36 L10 12Z" fill="#8a5a33"/>
    <path d="M32 10 L48 16 L46 35 Q43 47 32 53 Q21 47 18 35 L16 16Z" fill="#b07a48"/>
    <path d="M24 18 L22 44 M32 14 L32 52 M40 18 L42 44" stroke="#7a4c2a" stroke-width="3"/><circle cx="32" cy="32" r="5" fill="#6cbf4a"/></svg>`,
};

const TURBO_NAMES = ['Boost', 'Mini-Turbo', 'Super Turbo', 'Ultra Turbo'];
const DRIFT_LABELS = ['Drifting', 'Blue spark', 'Orange spark', 'Purple spark'];
// tachometer arc: 270 degrees, centre (130,130)
const T0 = -135, T1 = 135, TR = 104, TC = 130;
function arcPoint(deg, r = TR) {
  const a = (deg * Math.PI) / 180;
  return [TC + Math.sin(a) * r, TC - Math.cos(a) * r];
}
function arcPath(d0, d1, r = TR) {
  const [x0, y0] = arcPoint(d0, r), [x1, y1] = arcPoint(d1, r);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export class Hud {
  constructor() {
    this.root = $('hud');
    this.mm = $('minimap');
    this.ctx = this.mm.getContext('2d');
    this.prepMap();
    this.buildTacho();
    this.lastPlace = null;
    this.flashTimer = null;
    this.applySettings();
    settings.on(() => this.applySettings());
  }

  applySettings() {
    const b = document.body.classList;
    b.toggle('no-map', !settings.get('showMinimap'));
    b.toggle('no-stand', !settings.get('showStandings'));
    b.toggle('no-keys', !settings.get('showKeyHints'));
    b.toggle('no-dm', !settings.get('showDriftMeter'));
    $('hud-fps').classList.toggle('hidden', !settings.get('showFps'));
    $('hud-unit').textContent = settings.get('units') === 'mph' ? 'mph' : 'km/h';
    this.keysHint();
  }

  buildTacho() {
    const ns = 'http://www.w3.org/2000/svg';
    const g = $('tacho-ticks');
    const steps = REDLINE / 1000;
    for (let v = 0; v <= steps; v += 0.5) {
      const deg = T0 + (v / steps) * (T1 - T0);
      const big = v % 1 === 0;
      const [x1, y1] = arcPoint(deg, TR + 12);
      const [x2, y2] = arcPoint(deg, TR + (big ? 20 : 16));
      const l = document.createElementNS(ns, 'line');
      l.setAttribute('x1', x1); l.setAttribute('y1', y1); l.setAttribute('x2', x2); l.setAttribute('y2', y2);
      l.setAttribute('class', 'tk' + (big ? ' big' : ''));
      g.appendChild(l);
      if (big) {
        const [tx, ty] = arcPoint(deg, TR - 22);
        const t = document.createElementNS(ns, 'text');
        t.setAttribute('x', tx); t.setAttribute('y', ty + 5);
        t.setAttribute('text-anchor', 'middle');
        t.setAttribute('class', 'tn');
        t.textContent = v;
        g.appendChild(t);
      }
    }
    $('tacho-bg').setAttribute('d', arcPath(T0, T1));
    const redDeg = T0 + (7000 / REDLINE) * (T1 - T0);
    $('tacho-red').setAttribute('d', arcPath(redDeg, T1));
    const fill = $('tacho-fill');
    fill.setAttribute('d', arcPath(T0, T1));
    fill.setAttribute('pathLength', '100');
    fill.setAttribute('stroke-dasharray', '100 100');
    fill.setAttribute('stroke-dashoffset', '100');
  }

  keysHint() {
    const b = settings.get('bindings');
    const k = (a) => `<kbd>${keyName(b[a][0])}</kbd>`;
    $('hud-keys').innerHTML = this.usingTouch
      ? 'Slide your left thumb to steer · hold <kbd>DRIFT</kbd> to drift · tap <kbd>ITEM</kbd> · hold <kbd>BRAKE</kbd> to slow down'
      : this.usingPad
      ? '<kbd>RT</kbd> gas · <kbd>LT</kbd> brake · <kbd>RB</kbd> drift · <kbd>X</kbd> item · <kbd>Y</kbd> camera · <kbd>Start</kbd> pause'
      : `${k('throttle')}${k('left')}${k('brake')}${k('right')} drive · ${k('drift')} drift · ${k('item')} item · ${k('camera')} camera · ${k('reset')} reset · ${k('pause')} pause`;
    $('hud-item-key').textContent = this.usingTouch ? 'TAP' : this.usingPad ? 'X' : keyName(b.item[0]);
  }

  boostFlash() { this.turbo(0); }

  driftLevelPop() {
    const el = $('drift-label');
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }

  // "MINI-TURBO" etc. in the colour of the sparks
  turbo(level, label) {
    const el = $('hud-turbo');
    el.className = 'turbo-note l' + level;
    el.textContent = label || TURBO_NAMES[level];
    void el.offsetWidth;
    el.classList.add('show');
  }

  // Checkpoint split: time this lap and how it compares with your best lap
  split(label, time, delta) {
    const el = $('hud-split');
    const d = delta == null ? '' : `<span class="d ${delta <= 0 ? 'good' : 'bad'}">${delta <= 0 ? '−' : '+'}${(Math.abs(delta) / 1000).toFixed(2)}</span>`;
    el.innerHTML = `<span class="lab">${label}</span><span>${formatTime(time)}</span>${d}`;
    el.classList.add('show');
    clearTimeout(this.splitT);
    this.splitT = setTimeout(() => el.classList.remove('show'), 2600);
  }

  prepMap() {
    const pts = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const M = track.main;
    for (let k = 0; k < M.N; k += 6) {
      pts.push([M.px[k], M.pz[k]]);
      minX = Math.min(minX, M.px[k]); maxX = Math.max(maxX, M.px[k]);
      minZ = Math.min(minZ, M.pz[k]); maxZ = Math.max(maxZ, M.pz[k]);
    }
    const S = track.short;
    const spts = [];
    for (let k = 0; k < S.N; k += 6) spts.push([S.px[k], S.pz[k]]);
    spts.push([S.px[S.N - 1], S.pz[S.N - 1]]);
    const W = this.mm.width, H = this.mm.height, pad = 18;
    const sc = Math.min((W - pad * 2) / (maxX - minX), (H - pad * 2) / (maxZ - minZ));
    const ox = (W - (maxX - minX) * sc) / 2, oz = (H - (maxZ - minZ) * sc) / 2;
    this.map = { pts, spts, sc, tx: (x) => ox + (x - minX) * sc, tz: (z) => oz + (z - minZ) * sc };
    const s = track.startIdx;
    this.map.start = [M.px[s], M.pz[s], M.rx[s], M.rz[s]];
  }

  // The base map (water and road) is drawn once; cars go on top
  drawBase() {
    const cv = document.createElement('canvas');
    cv.width = this.mm.width; cv.height = this.mm.height;
    const c = cv.getContext('2d'), m = this.map;
    c.lineJoin = c.lineCap = 'round';
    for (const L of [track.info.lake, track.info.pond]) {
      if (!L) continue;
      c.beginPath();
      c.ellipse(m.tx(L.x), m.tz(L.z), (L.rx * m.sc) * 0.95, (L.rz * m.sc) * 0.95, 0, 0, Math.PI * 2);
      c.fillStyle = L.frozen ? 'rgba(180,210,235,0.18)' : 'rgba(90,150,200,0.2)'; c.fill();
    }
    c.beginPath();
    track.info.river.forEach(([x, z], i) => (i ? c.lineTo(m.tx(x), m.tz(z)) : c.moveTo(m.tx(x), m.tz(z))));
    c.strokeStyle = 'rgba(90,150,200,0.3)'; c.lineWidth = 3; c.stroke();
    const path = (list) => { c.beginPath(); list.forEach(([x, z], i) => (i ? c.lineTo(m.tx(x), m.tz(z)) : c.moveTo(m.tx(x), m.tz(z)))); };
    path(m.spts);
    c.setLineDash([3, 4]); c.strokeStyle = 'rgba(255,255,255,0.35)'; c.lineWidth = 2.5; c.stroke(); c.setLineDash([]);
    path(m.pts); c.closePath();
    c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 9; c.stroke();
    c.strokeStyle = 'rgba(235,240,245,0.85)'; c.lineWidth = 4.5; c.stroke();
    const [sx, sz, rx, rz] = m.start;
    c.beginPath(); c.moveTo(m.tx(sx - rx * 14), m.tz(sz - rz * 14)); c.lineTo(m.tx(sx + rx * 14), m.tz(sz + rz * 14));
    c.strokeStyle = '#ff7a30'; c.lineWidth = 3.5; c.stroke();
    this.base = cv;
  }

  drawMap(dots, ents) {
    if (!settings.get('showMinimap')) return;
    const c = this.ctx, m = this.map;
    if (!this.base) this.drawBase();
    c.clearRect(0, 0, this.mm.width, this.mm.height);
    c.drawImage(this.base, 0, 0);
    for (const e of ents) {
      c.beginPath(); c.arc(m.tx(e.x), m.tz(e.z), 3, 0, Math.PI * 2);
      c.fillStyle = e.type === 1 ? '#c07a3c' : e.type === 3 ? '#e04a3a' : '#e9a23a'; c.fill();
    }
    const sorted = [...dots].sort((a, b) => (a.you ? 1 : 0) - (b.you ? 1 : 0));
    for (const d of sorted) {
      const x = m.tx(d.x), y = m.tz(d.z);
      if (d.you) {
        c.save(); c.translate(x, y); c.rotate(-d.yaw + Math.PI);
        c.beginPath(); c.moveTo(0, -10); c.lineTo(7, 7); c.lineTo(0, 3); c.lineTo(-7, 7); c.closePath();
        c.fillStyle = '#ffffff'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = '#ff7a30'; c.stroke();
        c.restore();
      } else {
        c.beginPath(); c.arc(x, y, 4.5, 0, Math.PI * 2);
        c.fillStyle = d.color; c.fill(); c.lineWidth = 1.5; c.strokeStyle = 'rgba(0,0,0,0.7)'; c.stroke();
      }
    }
  }

  setupRace({ laps, items, timeTrial, freeDrive, track: t }) {
    if (t && t !== track) { track = t; this.prepMap(); this.base = null; }
    this.root.classList.remove('hidden');
    this.freeDrive = !!freeDrive;
    $('hud-item').classList.toggle('hidden', !items);
    $('hud-pos').classList.toggle('hidden', !!timeTrial);
    $('hud-standings').classList.toggle('hidden', !!timeTrial);
    $('hud-finish').classList.add('hidden');
    $('pause').classList.add('hidden');
    $('hud-lap').innerHTML = freeDrive ? 'Lap <b>1</b>' : `Lap <b>1</b>/${laps}`;
    $('hud-center').textContent = '';
    $('hud-feed').innerHTML = '';
    $('hud-split').classList.remove('show');
    $('hud-tutorial').classList.add('hidden');
    $('hud-keys').classList.remove('fade');
    clearTimeout(this.keysTimer);
    this.keysTimer = setTimeout(() => $('hud-keys').classList.add('fade'), 12000);
    this.lastPlace = null;
    this.itemShown = undefined;
    this.lastGear = null;
    this.keysHint();
  }

  hide() { this.root.classList.add('hidden'); $('pause').classList.add('hidden'); }

  countdown(text, msBefore) {
    const el = $('hud-center');
    if (text == null) {
      el.className = 'center-msg get-ready';
      el.textContent = msBefore > 1200 ? '' : 'Get ready';
      return;
    }
    el.className = 'center-msg' + (text === 'GO' ? ' go' : '');
    el.textContent = text;
    void el.offsetWidth;
    el.classList.add('anim');
    if (text === 'GO') setTimeout(() => { if (el.textContent === 'GO') el.textContent = ''; }, 900);
  }

  banner(text, sub) {
    const el = $('hud-center');
    el.className = 'center-msg banner';
    el.innerHTML = '';
    el.append(document.createTextNode(text));
    if (sub) { const s = document.createElement('small'); s.textContent = sub; el.append(s); }
    void el.offsetWidth;
    el.classList.add('anim');
    clearTimeout(this.bannerT);
    this.bannerT = setTimeout(() => { if (el.firstChild && el.firstChild.textContent === text) el.textContent = ''; }, 2200);
  }

  flash(text) {
    const el = $('hud-flash');
    el.textContent = text;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  feed(text) {
    const el = document.createElement('div');
    el.className = 'feed-item';
    el.textContent = text;
    $('hud-feed').prepend(el);
    setTimeout(() => el.remove(), 5000);
  }

  finish(place, time, best, total) {
    const el = $('hud-finish');
    el.classList.remove('hidden');
    $('fin-place').innerHTML = place ? `${place}<small style="font-size:40px">${ordinal(place).replace(/\d+/, '')}</small>` : 'Done';
    $('fin-place').className = 'fin-place' + (place === 1 ? ' gold' : place === 2 ? ' silver' : place === 3 ? ' bronze' : '');
    $('fin-time').textContent = formatTime(time);
    $('fin-best').textContent = formatTime(best);
    $('fin-wait').textContent = place && total > 1 ? 'Waiting for the others…' : '';
  }

  pause(on, { online } = {}) {
    $('pause').classList.toggle('hidden', !on);
    $('pause-note').textContent = online ? 'This is an online race: it keeps going while you are paused.' : '';
    $('pause-restart').disabled = !!online;
    $('pause-car').disabled = !!online;
    if (on) setTimeout(() => $('pause-resume').focus(), 0);
  }

  update(s) {
    if (s.usingPad !== this.usingPad || s.usingTouch !== this.usingTouch) { this.usingPad = s.usingPad; this.usingTouch = s.usingTouch; this.keysHint(); }
    if (s.place != null && s.place !== this.lastPlace) {
      const el = $('hud-pos');
      el.innerHTML = `${s.place}<sup>${ordinal(s.place).replace(/\d+/, '')}</sup><small>/ ${s.total}</small>`;
      el.className = 'pos';
      if (this.lastPlace != null) { void el.offsetWidth; el.classList.add('bump'); }
      this.lastPlace = s.place;
    }
    $('hud-lap').innerHTML = s.freeDrive ? `Lap <b>${s.lap}</b>` : `Lap <b>${s.lap}</b>/${s.laps}`;
    $('hud-time').textContent = s.freeDrive ? formatTime(s.lapTime) : formatTime(s.time);
    $('hud-laptime').textContent = s.freeDrive
      ? (settings.get('units') === 'mph' ? `${(s.odometer / 1609.34).toFixed(1)} mi driven` : `${(s.odometer / 1000).toFixed(1)} km driven`)
      : 'Lap ' + formatTime(s.lapTime);
    $('hud-best').textContent = s.bestLap ? 'Best ' + formatTime(s.bestLap) : '';
    // speed, gear and revs
    const mph = settings.get('units') === 'mph';
    const v = Math.round(s.speed * (mph ? 2.23694 : 3.6));
    $('hud-speed').textContent = v;
    const gear = String(s.gear);
    if (gear !== this.lastGear) {
      const g = $('hud-gear');
      g.textContent = gear;
      g.classList.remove('shift'); void g.offsetWidth;
      if (this.lastGear != null) g.classList.add('shift');
      clearTimeout(this.gearT);
      this.gearT = setTimeout(() => g.classList.remove('shift'), 250);
      this.lastGear = gear;
    }
    const rpm = Math.max(0, Math.min(1, s.rpm));
    const fill = $('tacho-fill');
    fill.setAttribute('stroke-dashoffset', (100 - rpm * 100).toFixed(2));
    fill.setAttribute('stroke', rpm > 0.875 ? '#ff5a3a' : s.boost ? '#ffd27a' : '#ffffff');
    $('hud-rpm').textContent = `${Math.round((rpm * REDLINE) / 100) * 100} rpm`;
    // speed lines while boosting / very fast
    const lines = settings.get('speedFx') ? (s.boost ? 0.55 + s.turboLevel * 0.12 : 0) : 0;
    $('speedlines').style.opacity = lines.toFixed(2);
    // drift meter: shows while drifting, which spark colour you've reached
    const dm = $('hud-drift');
    if (s.drift >= 0) {
      dm.classList.add('on');
      const f = Math.min(1, s.driftCharge / 3.6);
      dm.style.setProperty('--f', f.toFixed(3));
      dm.dataset.level = String(s.drift);
      const label = DRIFT_LABELS[s.drift];
      if ($('drift-label').textContent !== label) $('drift-label').textContent = label;
    } else dm.classList.remove('on');
    // item
    const box = $('hud-item-icon');
    let show = null;
    if (s.roulette > 0) {
      const keys = Object.keys(ITEMS);
      show = keys[Math.floor(s.roulette * 14) % keys.length];
    } else show = s.item;
    const shownKey = show + ':' + (s.itemUses || 1);
    if (shownKey !== this.itemShown) {
      this.itemShown = shownKey;
      box.innerHTML = show ? ITEM_ICONS[show] : '';
      $('hud-item-name').textContent = s.roulette > 0 ? '' : (show ? ITEMS[show].name + (show === 'triple' && s.itemUses > 1 ? ` ×${s.itemUses}` : '') : '');
      $('hud-item').classList.toggle('ready', !!show && s.roulette <= 0);
    }
    $('hud-wrong').classList.toggle('show', s.wrongWay);
    // standings
    if (s.standings) {
      const html = s.standings.map((r, i) =>
        `<li class="${r.you ? 'you' : ''}"><span class="n">${i + 1}</span><i style="background:${r.color}"></i><span class="nm">${escapeHtml(r.name)}</span></li>`).join('');
      if (html !== this.lastStand) { $('hud-standings').innerHTML = html; this.lastStand = html; }
    }
    this.drawMap(s.dots, s.ents);
  }

  // tutorial card: { step, of, text } or null to hide
  tutorial(s) {
    const el = $('hud-tutorial');
    el.classList.toggle('hidden', !s);
    if (!s) return;
    const st = `Step ${s.step} of ${s.of}`;
    if ($('tut-step').textContent !== st) {
      $('tut-step').textContent = st;
      el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
    }
    if ($('tut-text').textContent !== s.text) $('tut-text').textContent = s.text;
  }

  fps(v) { $('hud-fps').textContent = `${Math.round(v)} fps`; }
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
