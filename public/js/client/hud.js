// Race HUD: speed, gear, tacho, position, laps, timer, item, minimap.
import { settings } from './settings.js';

export function fmtTime(t) {
  if (!Number.isFinite(t)) return '--:--.---';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(3)}`;
}
const ORD = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 >> 3) ^ 1 && n % 10] || 'th');

const ITEM_ICONS = { nitro: '🔥', cone: '🌰', oil: '🛢️', shield: '🛡️' };
const ITEM_NAMES = { nitro: 'Nitro', cone: 'Pine cone', oil: 'Oil slick', shield: 'Shield' };

export class Hud {
  constructor(root, track, mode, onPause) {
    this.root = root;
    this.track = track;
    this.mode = mode;
    root.innerHTML = `
      <div class="hud-tl">
        <div class="hud-pos" data-pos><span class="big">1</span><span class="suf">st</span><span class="of"></span></div>
        <div class="hud-lap" data-lap>LAP 1/3</div>
      </div>
      <div class="hud-tr">
        <div class="hud-timer" data-timer>0:00.000</div>
        <div class="hud-split" data-split></div>
        <button class="hud-pause" data-pausebtn aria-label="Pause">❚❚</button>
      </div>
      <div class="hud-item" data-item><div class="slot"></div><div class="lbl">ITEM · E</div></div>
      <div class="hud-dash">
        <canvas class="tacho" width="220" height="220" data-tacho></canvas>
        <div class="hud-speed"><span data-speed>0</span><small data-units>km/h</small></div>
        <div class="hud-gear" data-gear>N</div>
        <div class="hud-drift" data-drift></div>
      </div>
      <canvas class="hud-map" width="200" height="200" data-map></canvas>
      <div class="hud-center" data-center></div>
      <div class="hud-msg" data-msg></div>
      <div class="hud-fps" data-fps></div>
      <div class="hud-board" data-board></div>`;
    this.$ = (k) => root.querySelector(`[data-${k}]`);
    this.$('pausebtn').addEventListener('click', onPause);
    this.tacho = this.$('tacho').getContext('2d');
    this.map = this.$('map').getContext('2d');
    this._buildMap();
    this.msgTimer = 0;
    this.last = {};
    this.applySettings();
    if (mode === 'free') { this.$('pos').style.display = 'none'; this.$('lap').textContent = 'FREE DRIVE'; }
    if (mode === 'timetrial') this.$('pos').style.display = 'none';
  }

  applySettings() {
    this.root.style.setProperty('--hud-scale', settings.gameplay.hudScale);
    this.$('map').style.display = settings.gameplay.minimap ? '' : 'none';
    this.$('fps').style.display = settings.graphics.showFps ? '' : 'none';
    this.$('units').textContent = settings.gameplay.units === 'mph' ? 'mph' : 'km/h';
  }

  _buildMap() {
    const t = this.track;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < t.count; i++) { minX = Math.min(minX, t.x[i]); maxX = Math.max(maxX, t.x[i]); minZ = Math.min(minZ, t.z[i]); maxZ = Math.max(maxZ, t.z[i]); }
    const span = Math.max(maxX - minX, maxZ - minZ);
    const sc = 170 / span;
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    // Seen from above: +x to the right, +z down the screen.
    this.toMap = (x, z) => [100 + (x - cx) * sc, 100 + (z - cz) * sc];
    const off = document.createElement('canvas');
    off.width = off.height = 200;
    const g = off.getContext('2d');
    g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i <= t.count; i += 2) {
      const [x, y] = this.toMap(t.x[i % t.count], t.z[i % t.count]);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.closePath();
    g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 9; g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 5; g.stroke();
    const [sx, sy] = this.toMap(t.x[0], t.z[0]);
    g.fillStyle = '#111'; g.fillRect(sx - 4, sy - 4, 8, 8);
    g.fillStyle = '#fff'; g.fillRect(sx - 4, sy - 4, 4, 4); g.fillRect(sx, sy, 4, 4);
    this.mapBase = off;
  }

  /** Big centre text (countdown, FINISH). */
  center(text, cls = '') {
    const el = this.$('center');
    el.textContent = text;
    el.className = 'hud-center ' + cls;
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
  }
  message(text, secs = 2) {
    const el = this.$('msg');
    el.textContent = text;
    el.classList.add('show');
    this.msgTimer = secs;
  }
  board(html) { const el = this.$('board'); el.innerHTML = html || ''; el.style.display = html ? '' : 'none'; }

  update(dt, s) {
    if (this.msgTimer > 0) { this.msgTimer -= dt; if (this.msgTimer <= 0) this.$('msg').classList.remove('show'); }
    const mph = settings.gameplay.units === 'mph';
    const spd = Math.round(Math.abs(s.speed) * (mph ? 2.237 : 3.6));
    this.set('speed', spd);
    this.set('gear', s.gear);
    if (this.mode !== 'free') {
      const lapTxt = `LAP ${Math.min(s.lap, s.laps)}/${s.laps}`;
      this.set('lap', lapTxt);
    }
    if (this.mode === 'grandprix' || this.mode === 'online') {
      const posEl = this.$('pos');
      const key = s.position + '/' + s.racers;
      if (this.last.pos !== key) {
        this.last.pos = key;
        posEl.querySelector('.big').textContent = s.position;
        posEl.querySelector('.suf').textContent = ORD(s.position).replace(String(s.position), '');
        posEl.querySelector('.of').textContent = '/' + s.racers;
      }
    }
    this.set('timer', fmtTime(s.time));
    this.set('split', s.split || '');
    // Item slot
    const itemKey = s.item + (s.rolling ? 'r' : '');
    if (this.last.item !== itemKey) {
      this.last.item = itemKey;
      const slot = this.$('item').querySelector('.slot');
      slot.textContent = s.rolling ? '❔' : s.item ? ITEM_ICONS[s.item] : '';
      slot.title = s.item ? ITEM_NAMES[s.item] : '';
      this.$('item').classList.toggle('full', !!s.item);
    }
    // Drift stage indicator
    const dk = s.driftStage + ':' + s.drifting;
    if (this.last.drift !== dk) {
      this.last.drift = dk;
      const el = this.$('drift');
      el.className = 'hud-drift' + (s.drifting ? ' on s' + s.driftStage : '');
      el.textContent = s.drifting ? ['DRIFT', 'MINI-TURBO', 'SUPER', 'ULTRA'][s.driftStage] : '';
    }
    this._tacho(s.rpm, s.boosting);
    this._map(s.dots);
    if (settings.graphics.showFps) this.set('fps', s.fps + ' fps');
  }

  set(k, v) { if (this.last[k] !== v) { this.last[k] = v; this.$(k).textContent = v; } }

  _tacho(rpm, boost) {
    const g = this.tacho;
    g.clearRect(0, 0, 220, 220);
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    g.lineWidth = 14;
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,0,0,0.45)';
    g.beginPath(); g.arc(110, 110, 92, a0, a1); g.stroke();
    // Redline zone
    g.strokeStyle = 'rgba(230,60,50,0.6)';
    g.beginPath(); g.arc(110, 110, 92, a0 + (a1 - a0) * 0.85, a1); g.stroke();
    const a = a0 + (a1 - a0) * Math.min(1, rpm);
    const grd = g.createLinearGradient(0, 220, 220, 0);
    grd.addColorStop(0, boost ? '#ff8a1f' : '#58e0ff');
    grd.addColorStop(1, boost ? '#ffe14a' : '#a6ff7a');
    g.strokeStyle = grd;
    g.beginPath(); g.arc(110, 110, 92, a0, a); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.font = '600 13px system-ui, sans-serif';
    g.textAlign = 'center';
    for (let i = 0; i <= 8; i++) {
      const aa = a0 + ((a1 - a0) * i) / 8;
      g.fillText(String(i), 110 + Math.cos(aa) * 70, 114 + Math.sin(aa) * 70);
    }
    g.font = '600 10px system-ui, sans-serif';
    g.fillText('x1000 rpm', 110, 182);
  }

  _map(dots) {
    const g = this.map;
    g.clearRect(0, 0, 200, 200);
    g.drawImage(this.mapBase, 0, 0);
    for (const d of dots) {
      const [x, y] = this.toMap(d.x, d.z);
      g.beginPath();
      g.arc(x, y, d.me ? 6 : 4.5, 0, Math.PI * 2);
      g.fillStyle = d.color;
      g.fill();
      g.lineWidth = d.me ? 2.5 : 1.5;
      g.strokeStyle = d.me ? '#fff' : 'rgba(0,0,0,0.6)';
      g.stroke();
    }
  }
}
