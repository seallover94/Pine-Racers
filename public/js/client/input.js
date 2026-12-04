// Keyboard + gamepad input. Gamepad: RT gas, LT brake, left stick steer,
// RB or A drift, LB or X item, Y camera, Start pause.
import { settings } from './settings.js';

const keys = new Set();
const pressedOnce = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  if (!keys.has(e.code)) pressedOnce.add(e.code);
  keys.add(e.code);
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

let padPrev = {};
let padIndex = null;
window.addEventListener('gamepadconnected', (e) => { padIndex = e.gamepad.index; onPadChange?.(e.gamepad.id, true); });
window.addEventListener('gamepaddisconnected', (e) => { if (e.gamepad.index === padIndex) padIndex = null; onPadChange?.(e.gamepad.id, false); });
let onPadChange = null;
export function onGamepadChange(fn) { onPadChange = fn; }

export function getPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  if (padIndex !== null && pads[padIndex]) return pads[padIndex];
  for (const p of pads) if (p && p.connected) { padIndex = p.index; return p; }
  return null;
}

function dz(v, d) { return Math.abs(v) < d ? 0 : (v - Math.sign(v) * d) / (1 - d); }

/** Read the driving controls for this frame. */
export function readDrive() {
  const s = settings.controls;
  let steer = 0, throttle = 0, brake = 0, drift = false, item = false, camera = false, pause = false, look = false;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) steer -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD')) steer += 1;
  if (keys.has('ArrowUp') || keys.has('KeyW')) throttle = 1;
  if (keys.has('ArrowDown') || keys.has('KeyS')) brake = 1;
  if (keys.has('Space') || keys.has('ShiftRight')) drift = true;
  if (consume('KeyE') || consume('ControlLeft') || consume('KeyF')) item = true;
  if (consume('KeyC')) camera = true;
  if (consume('Escape') || consume('KeyP')) pause = true;
  if (keys.has('KeyQ')) look = true;
  steer *= s.steerSensitivity;

  const pad = getPad();
  if (pad) {
    const b = pad.buttons;
    const deadzone = s.deadzone;
    const sx = dz(pad.axes[0] || 0, deadzone);
    if (Math.abs(sx) > 0) steer = Math.sign(sx) * Math.pow(Math.abs(sx), 1.4) * s.steerSensitivity;
    const rt = b[7] ? b[7].value : 0, lt = b[6] ? b[6].value : 0;
    if (rt > 0.05) throttle = Math.max(throttle, rt);
    if (lt > 0.05) brake = Math.max(brake, lt);
    if (b[5]?.pressed || b[0]?.pressed) drift = true;
    if (padEdge(pad, 4) || padEdge(pad, 2)) item = true;
    if (padEdge(pad, 3)) camera = true;
    if (padEdge(pad, 9)) pause = true;
    if (b[1]?.pressed) look = true;
    savePadState(pad);
  }
  if (s.autoAccelerate && brake === 0) throttle = Math.max(throttle, 1);
  steer = Math.max(-1, Math.min(1, steer));
  return { steer, throttle, brake, drift, item, camera, pause, look };
}

function consume(code) {
  if (pressedOnce.has(code)) { pressedOnce.delete(code); return true; }
  return false;
}
export function clearPressed() { pressedOnce.clear(); }

function padEdge(pad, i) {
  const now = !!pad.buttons[i]?.pressed;
  const before = !!padPrev[i];
  return now && !before;
}
function savePadState(pad) {
  padPrev = {};
  pad.buttons.forEach((b, i) => (padPrev[i] = b.pressed));
  padPrev.ax = pad.axes[0];
  padPrev.ay = pad.axes[1];
}

/** Menu navigation from a controller: returns 'up'|'down'|'left'|'right'|'ok'|'back'|'start' or null. */
let navCooldown = 0;
let menuPrev = {};
export function readMenuNav(dt) {
  const pad = getPad();
  if (!pad) return null;
  navCooldown = Math.max(0, navCooldown - dt);
  const b = pad.buttons;
  const edge = (i) => b[i]?.pressed && !menuPrev[i];
  let out = null;
  if (edge(0)) out = 'ok';
  else if (edge(1)) out = 'back';
  else if (edge(9)) out = 'start';
  else if (navCooldown === 0) {
    const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
    if (b[12]?.pressed || ay < -0.6) out = 'up';
    else if (b[13]?.pressed || ay > 0.6) out = 'down';
    else if (b[14]?.pressed || ax < -0.6) out = 'left';
    else if (b[15]?.pressed || ax > 0.6) out = 'right';
    if (out) navCooldown = 0.18;
  }
  menuPrev = {};
  b.forEach((x, i) => (menuPrev[i] = x.pressed));
  return out;
}

export function rumble(strength = 0.5, ms = 120) {
  if (!settings.controls.vibration) return;
  const pad = getPad();
  const act = pad && pad.vibrationActuator;
  if (act && act.playEffect) {
    act.playEffect('dual-rumble', { duration: ms, strongMagnitude: Math.min(1, strength), weakMagnitude: Math.min(1, strength * 0.7) }).catch(() => {});
  }
}
