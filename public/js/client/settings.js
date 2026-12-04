// Player settings, saved in the browser.

const DEFAULTS = {
  graphics: { style: 'lowpoly', quality: 'medium', shadows: false, fov: 70, showFps: false, resolution: 1 },
  audio: { master: 0.8, music: 0.5, sfx: 0.8, engine: 0.6, mute: false },
  controls: { steerSensitivity: 1, deadzone: 0.15, vibration: true, autoAccelerate: false },
  camera: { view: 'chase', distance: 1, height: 1, speedFov: true, shake: true },
  gameplay: { units: 'kmh', aiLevel: 'medium', minimap: true, sparkBrightness: 1, hudScale: 1, laps: 3 },
};

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem('pinerush.settings') || '{}');
    const out = {};
    for (const k of Object.keys(DEFAULTS)) out[k] = { ...DEFAULTS[k], ...(raw[k] || {}) };
    return out;
  } catch {
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
}

export const settings = load();

const listeners = new Set();
export function onSettingsChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function saveSettings() {
  try { localStorage.setItem('pinerush.settings', JSON.stringify(settings)); } catch {}
  for (const fn of listeners) fn(settings);
}

export function resetSettings(page) {
  Object.assign(settings[page], DEFAULTS[page]);
  saveSettings();
}

// What the settings screen shows. type: slider | toggle | select
export const SETTINGS_PAGES = [
  { id: 'graphics', name: 'Graphics', items: [
    { key: 'style', label: 'Graphics style', type: 'select', options: [['lowpoly', 'Low-poly'], ['detailed', 'Detailed']], note: 'Applies on the next race.' },
    { key: 'quality', label: 'Quality', type: 'select', options: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], note: 'Draw distance and grass. Next race.' },
    { key: 'shadows', label: 'Real-time shadows', type: 'toggle', note: 'Next race.' },
    { key: 'resolution', label: 'Render scale', type: 'slider', min: 0.5, max: 1, step: 0.05, fmt: (v) => Math.round(v * 100) + '%' },
    { key: 'fov', label: 'Field of view', type: 'slider', min: 55, max: 95, step: 1, fmt: (v) => v + '°' },
    { key: 'showFps', label: 'Show FPS', type: 'toggle' },
  ] },
  { id: 'audio', name: 'Audio', items: [
    { key: 'master', label: 'Master volume', type: 'slider', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'music', label: 'Music', type: 'slider', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'sfx', label: 'Effects', type: 'slider', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'engine', label: 'Engine', type: 'slider', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'mute', label: 'Mute everything', type: 'toggle' },
  ] },
  { id: 'controls', name: 'Controls', items: [
    { key: 'steerSensitivity', label: 'Steering sensitivity', type: 'slider', min: 0.5, max: 1.5, step: 0.05, fmt: (v) => v.toFixed(2) + '×' },
    { key: 'deadzone', label: 'Stick deadzone', type: 'slider', min: 0, max: 0.4, step: 0.01, fmt: pct },
    { key: 'vibration', label: 'Controller vibration', type: 'toggle' },
    { key: 'autoAccelerate', label: 'Auto-accelerate', type: 'toggle' },
    { type: 'info', html: '<b>Keyboard:</b> W/↑ gas · S/↓ brake & reverse · A D/← → steer · <b>Space</b> drift (hold) · <b>E</b> use item · <b>C</b> camera · <b>Q</b> look back · <b>Esc</b> pause<br><b>Controller:</b> RT gas · LT brake · left stick steer · <b>RB</b> or <b>A</b> drift · <b>LB</b> or <b>X</b> item · <b>Y</b> camera · <b>B</b> look back · <b>Start</b> pause' },
  ] },
  { id: 'camera', name: 'Camera', items: [
    { key: 'view', label: 'Default camera', type: 'select', options: [['chase', 'Chase'], ['hood', 'Hood'], ['cockpit', 'Cockpit']] },
    { key: 'distance', label: 'Chase distance', type: 'slider', min: 0.7, max: 1.5, step: 0.05, fmt: (v) => v.toFixed(2) + '×' },
    { key: 'height', label: 'Chase height', type: 'slider', min: 0.6, max: 1.6, step: 0.05, fmt: (v) => v.toFixed(2) + '×' },
    { key: 'speedFov', label: 'Speed effect (FOV)', type: 'toggle' },
    { key: 'shake', label: 'Camera shake', type: 'toggle' },
  ] },
  { id: 'gameplay', name: 'Gameplay', items: [
    { key: 'units', label: 'Speed units', type: 'select', options: [['kmh', 'km/h'], ['mph', 'mph']] },
    { key: 'aiLevel', label: 'AI difficulty', type: 'select', options: [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard']] },
    { key: 'laps', label: 'Laps (Grand Prix)', type: 'slider', min: 1, max: 5, step: 1, fmt: (v) => String(v) },
    { key: 'minimap', label: 'Show minimap', type: 'toggle' },
    { key: 'sparkBrightness', label: 'Drift spark brightness', type: 'slider', min: 0.3, max: 1.5, step: 0.05, fmt: pct },
    { key: 'hudScale', label: 'HUD size', type: 'slider', min: 0.75, max: 1.3, step: 0.05, fmt: pct },
  ] },
];

function pct(v) { return Math.round(v * 100) + '%'; }
