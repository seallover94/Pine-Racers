// Player settings, saved in this browser. Everything in the Settings screen
// lives here; other modules read `settings.get(key)` and can listen for
// changes with `settings.on(fn)`.

const KEY = 'pr_settings_v2';

// Keyboard actions and their default keys (two keys each)
export const ACTIONS = {
  throttle: { name: 'Accelerate', keys: ['KeyW', 'ArrowUp'] },
  brake: { name: 'Brake / reverse', keys: ['KeyS', 'ArrowDown'] },
  left: { name: 'Steer left', keys: ['KeyA', 'ArrowLeft'] },
  right: { name: 'Steer right', keys: ['KeyD', 'ArrowRight'] },
  drift: { name: 'Drift', keys: ['ShiftLeft', 'ShiftRight'] },
  item: { name: 'Use item', keys: ['Space', ''] },
  lookBack: { name: 'Look behind', keys: ['KeyQ', ''] },
  camera: { name: 'Change camera', keys: ['KeyC', ''] },
  reset: { name: 'Back on the road', keys: ['KeyR', ''] },
  pause: { name: 'Pause', keys: ['Escape', 'KeyP'] },
};

export const DEFAULTS = {
  // graphics
  quality: 'high',          // low | medium | high
  style: 'lowpoly',         // lowpoly | detailed
  shadows: true,
  bloom: true,
  renderScale: 1,           // 0.5 .. 1
  showFps: false,
  // audio
  volMaster: 0.8,
  volMusic: 0.5,
  volSfx: 0.8,
  volEngine: 0.8,
  muteUnfocused: true,
  // controls
  bindings: Object.fromEntries(Object.entries(ACTIONS).map(([k, a]) => [k, [...a.keys]])),
  padSteerSens: 1,          // 0.5 .. 1.5
  keySteerSens: 1,          // keyboard: how fast the steering winds in (0.5 .. 1.5)
  padDeadzone: 0.12,        // 0.05 .. 0.3
  padVibration: true,
  // touch (phones and tablets)
  touchControls: 'auto',    // auto | on | off
  touchSteer: 'slide',      // slide | buttons | tilt
  touchAutoGas: true,
  touchSize: 1,             // 0.75 .. 1.4
  touchOpacity: 0.75,       // 0.3 .. 1
  touchFullscreen: true,
  uiScale: 1,               // 0.8 .. 1.2, on top of the automatic size for small screens
  // camera
  camera: 'chase',          // chase | hood | cockpit
  fov: 68,                  // 55 .. 90
  camDistance: 1,           // 0.8 .. 1.4 (chase only)
  camSmooth: 0.5,           // 0 (stiff) .. 1 (floaty)
  camShake: true,
  speedFx: true,            // speed lines, FOV kick on turbo
  // gameplay
  handling: 'arcade',       // arcade (quick, forgiving) | classic (realistic)
  units: 'kmh',             // kmh | mph
  showMinimap: true,
  showStandings: true,
  showKeyHints: true,
  showDriftMeter: true,
  showSplits: true,
};

function clone(v) { return JSON.parse(JSON.stringify(v)); }

class Settings {
  constructor() {
    this.values = clone(DEFAULTS);
    this.listeners = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved && typeof saved === 'object') {
        for (const k of Object.keys(DEFAULTS)) if (k in saved && typeof saved[k] === typeof DEFAULTS[k]) this.values[k] = saved[k];
        // keep any new actions added since the save
        this.values.bindings = { ...clone(DEFAULTS.bindings), ...(saved.bindings || {}) };
      } else {
        // a phone or tablet's first visit: lighter graphics so the race stays smooth
        if (matchMedia('(pointer: coarse)').matches) Object.assign(this.values, { quality: 'low', shadows: false, bloom: false, renderScale: 0.85 });
        // carry over the older separate keys
        const q = localStorage.getItem('pr_quality');
        if (q) this.values.quality = q;
        const vol = JSON.parse(localStorage.getItem('pr_volume') || 'null');
        if (vol) { this.values.volMaster = vol.master ?? 0.8; this.values.volMusic = vol.music ?? 0.5; this.values.volSfx = vol.sfx ?? 0.8; }
      }
    } catch { /* ignore broken saves */ }
  }

  get(k) { return this.values[k]; }

  set(k, v) {
    if (JSON.stringify(this.values[k]) === JSON.stringify(v)) return;
    this.values[k] = v;
    this.save();
    for (const fn of this.listeners) fn(k, v);
  }

  reset(keys) {
    for (const k of keys) this.set(k, clone(DEFAULTS[k]));
  }

  bind(action, slot, code) {
    const b = clone(this.values.bindings);
    // a key can only do one thing: take it off any other action
    if (code) for (const a of Object.keys(b)) b[a] = b[a].map((c) => (c === code ? '' : c));
    b[action][slot] = code;
    this.set('bindings', b);
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.values)); } catch { /* private mode etc. */ }
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}

export const settings = new Settings();

// Readable names for key codes
export function keyName(code) {
  if (!code) return '—';
  const names = {
    Space: 'Space', ShiftLeft: 'L Shift', ShiftRight: 'R Shift', ControlLeft: 'L Ctrl', ControlRight: 'R Ctrl',
    AltLeft: 'L Alt', AltRight: 'R Alt', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', CapsLock: 'Caps',
  };
  if (names[code]) return names[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}
