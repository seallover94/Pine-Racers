// Keyboard, controller and touch input for driving, using the bindings from Settings.
// Controller (standard layout, e.g. Xbox / PlayStation):
//   RT accelerate · LT brake · left stick / d-pad steer · RB or LB drift
//   A accelerate · B brake · X item · Y camera · R3 look behind
//   View/Select reset · Menu/Start pause
import { settings } from './settings.js';
import { readTouch, takeTouch, releaseTouch, buzz, lastTouch, touchEnabled } from './touch.js';

const PAD = {
  a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, ls: 10, rs: 11,
  up: 12, down: 13, left: 14, right: 15,
};
// which pad buttons fire each action (for "pressed this frame")
const PAD_ACTIONS = {
  item: [PAD.x], camera: [PAD.y], reset: [PAD.back], pause: [PAD.start], lookBack: [PAD.rs],
};

export function firstPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

export class Controls {
  constructor() {
    this.down = new Set();
    this.pressedKeys = new Set();
    this.pressedActions = new Set();
    this.padPrev = [];
    this.pad = null;
    this.usingPad = false;
    this.usingTouch = touchEnabled() && !firstPad();
    this.touchSeen = lastTouch();
    releaseTouch();
    this.onKey = (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      const code = e.code;
      if (e.type === 'keydown') {
        if (!this.down.has(code)) this.pressedKeys.add(code);
        this.down.add(code);
        this.usingPad = false;
        this.usingTouch = false;
        if (this.isBound(code) || code === 'Space' || code.startsWith('Arrow')) e.preventDefault();
      } else this.down.delete(code);
    };
    this.onBlur = () => this.down.clear();
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
    window.addEventListener('blur', this.onBlur);
  }

  isBound(code) {
    const b = settings.get('bindings');
    for (const a in b) if (b[a].includes(code)) return true;
    return false;
  }

  keys(action) { return settings.get('bindings')[action] || []; }
  held(action) { return this.keys(action).some((c) => c && this.down.has(c)); }

  // Call once per frame before reading
  poll() {
    if (lastTouch() > this.touchSeen) { this.touchSeen = lastTouch(); this.usingTouch = true; this.usingPad = false; }
    const p = firstPad();
    this.pad = p;
    if (!p) return;
    const now = p.buttons.map((b) => b.pressed);
    for (const [action, list] of Object.entries(PAD_ACTIONS)) {
      if (list.some((i) => now[i] && !this.padPrev[i])) this.pressedActions.add(action);
    }
    if (now.some((v, i) => v && !this.padPrev[i]) || Math.abs(p.axes[0] || 0) > 0.4) { this.usingPad = true; this.usingTouch = false; }
    this.padPrev = now;
  }

  // Was this action pressed since the last endFrame()?
  took(action) {
    const viaKey = this.keys(action).some((c) => c && this.pressedKeys.has(c));
    const viaPad = this.pressedActions.has(action);
    const viaTouch = takeTouch(action);
    if (viaKey) for (const c of this.keys(action)) this.pressedKeys.delete(c);
    this.pressedActions.delete(action);
    return viaKey || viaPad || viaTouch;
  }

  endFrame() { this.pressedKeys.clear(); this.pressedActions.clear(); }

  // The driving input for the physics
  drive() {
    const left = this.held('left'), right = this.held('right');
    const drift = this.held('drift');
    // Keys are on/off, so the steering winds in over a moment (a quick tap
    // is a small nudge, holding gives full lock) and lets go quickly.
    const keyT = (right ? 1 : 0) - (left ? 1 : 0);
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0, (now - (this.keyAt || now)) / 1000));
    this.keyAt = now;
    let ks = this.keySteer || 0;
    if (keyT === 0) ks = Math.sign(ks) * Math.max(0, Math.abs(ks) - dt / 0.09);
    else {
      if (ks * keyT < 0) ks = 0; // switching sides starts from the middle
      const full = (0.3 / (settings.get('keySteerSens') || 1)) * (drift ? 0.5 : 1); // seconds to full lock
      ks = keyT * Math.min(1, Math.abs(ks) + dt / full);
    }
    this.keySteer = ks;
    const input = {
      up: this.held('throttle'), down: this.held('brake'), left, right,
      drift,
      steer: ks,
      throttle: null, brake: null,
    };
    const p = this.pad;
    if (p) {
      const btn = (i) => (p.buttons[i] ? p.buttons[i].value || (p.buttons[i].pressed ? 1 : 0) : 0);
      const dz = settings.get('padDeadzone');
      const sens = settings.get('padSteerSens');
      const ax = p.axes[0] || 0;
      let stick = Math.abs(ax) < dz ? 0 : Math.sign(ax) * Math.pow((Math.abs(ax) - dz) / (1 - dz), 1.35) * sens;
      if (btn(PAD.left) > 0.5) stick = -1;
      if (btn(PAD.right) > 0.5) stick = 1;
      const thr = Math.max(btn(PAD.rt), btn(PAD.a));
      const brk = Math.max(btn(PAD.lt), btn(PAD.b));
      if (Math.abs(stick) > 0.001 || thr > 0.02 || brk > 0.02 || btn(PAD.rb) > 0.5 || btn(PAD.lb) > 0.5) {
        // mix with the keyboard: whichever is pressed harder wins
        if (Math.abs(stick) > Math.abs(input.steer)) input.steer = Math.max(-1, Math.min(1, stick));
        input.throttle = Math.max(thr, input.up ? 1 : 0);
        input.brake = Math.max(brk, input.down ? 1 : 0);
        input.up = input.throttle > 0.05;
        input.down = input.brake > 0.05;
        input.drift = input.drift || btn(PAD.rb) > 0.5 || btn(PAD.lb) > 0.5;
      }
    }
    const t = readTouch();
    if (t) {
      if (Math.abs(t.steer) > Math.abs(input.steer)) input.steer = t.steer;
      if (t.gas) { input.up = true; input.throttle = 1; }
      if (t.brake) { input.down = true; input.brake = 1; if (!held(this, 'throttle')) { input.up = false; input.throttle = 0; } }
      input.drift = input.drift || t.drift;
    }
    return input;
  }

  lookBack() {
    return this.held('lookBack') || !!(this.pad && this.pad.buttons[PAD.rs]?.pressed);
  }

  // A short rumble (strength 0..1)
  rumble(strength, ms) {
    if (!settings.get('padVibration')) return;
    const p = this.pad;
    const act = p && p.vibrationActuator;
    if (this.usingTouch || !act || !act.playEffect) {
      // phones: a short buzz for the bigger bumps only
      if (this.usingTouch && strength >= 0.35) buzz(Math.min(60, ms / 3));
      return;
    }
    act.playEffect('dual-rumble', { duration: ms, strongMagnitude: Math.min(1, strength), weakMagnitude: Math.min(1, strength * 0.7) }).catch(() => {});
  }

  dispose() {
    releaseTouch();
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
    window.removeEventListener('blur', this.onBlur);
  }
}

// Moving around the menus with a controller: d-pad / stick to move between
// buttons, A to press, B to go back.
export class MenuPad {
  constructor(getRoot) {
    this.getRoot = getRoot;
    this.prev = [];
    this.repeatAt = 0;
  }

  update() {
    const p = firstPad();
    if (!p) return;
    const now = p.buttons.map((b) => b.pressed);
    const edge = (i) => now[i] && !this.prev[i];
    const y = p.axes[1] || 0, x = p.axes[0] || 0;
    const t = performance.now();
    let dir = 0;
    if (edge(PAD.down) || edge(PAD.right)) dir = 1;
    if (edge(PAD.up) || edge(PAD.left)) dir = -1;
    if (!dir && (Math.abs(y) > 0.6 || Math.abs(x) > 0.6) && t > this.repeatAt) {
      dir = (Math.abs(y) > Math.abs(x) ? y : x) > 0 ? 1 : -1;
      this.repeatAt = t + 220;
    }
    if (Math.abs(y) < 0.3 && Math.abs(x) < 0.3) this.repeatAt = 0;
    const root = this.getRoot();
    if (root && dir) {
      const list = [...root.querySelectorAll('button:not([disabled]), input, select, [data-pad]')]
        .filter((el) => el.offsetParent !== null && !el.closest('.hidden'));
      if (list.length) {
        const i = list.indexOf(document.activeElement);
        const n = list[(i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length)];
        n.focus();
        n.scrollIntoView({ block: 'nearest' });
      }
    }
    if (root && edge(PAD.a)) {
      const el = document.activeElement;
      if (el && root.contains(el)) {
        if (el.type === 'checkbox') el.click();
        else if (el.tagName === 'BUTTON' || el.dataset.pad != null) el.click();
      }
    }
    if (root && edge(PAD.b)) root.querySelector('[data-back]')?.click();
    if (root && (edge(PAD.lb) || edge(PAD.rb))) switchTab(root, edge(PAD.rb) ? 1 : -1);
    this.prev = now;
  }
}

function held(ctl, action) { return ctl.held(action); }

// LB / RB in menus: move to the previous / next tab (Settings pages, race types, ...)
function switchTab(root, dir) {
  const groups = [...root.querySelectorAll('.set-tabs, .tabs')].filter((g) => g.offsetParent !== null);
  for (const g of groups) {
    const tabs = [...g.querySelectorAll('button')].filter((b) => !b.disabled && b.offsetParent !== null);
    const i = tabs.findIndex((b) => b.classList.contains('on'));
    if (i < 0 || tabs.length < 2) continue;
    const next = tabs[(i + dir + tabs.length) % tabs.length];
    next.click();
    next.focus();
    return;
  }
}

/** A friendly name for a controller, from the id the browser reports. */
export function padName(p) {
  const id = String(p?.id || '').toLowerCase();
  if (/dualsense|dualshock|playstation|054c/.test(id)) return 'PlayStation controller';
  if (/xbox|xinput|045e/.test(id)) return 'Xbox controller';
  if (/pro controller|nintendo|joy-con|057e/.test(id)) return 'Switch controller';
  if (/8bitdo|2dc8/.test(id)) return '8BitDo controller';
  return 'Controller';
}
