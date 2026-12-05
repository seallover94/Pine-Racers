// On-screen touch controls for phones and tablets.
// Left side steers (slide a thumb, arrow buttons, or tilt the phone).
// Right side: Drift (hold), Brake, Item, and Gas when auto-gas is off.
// Top: camera and "back on the road". The HUD's own pause button pauses.
import { settings } from './settings.js';

/** A phone or tablet: the main pointer is a finger. */
export const IS_TOUCH = matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);

const held = { gas: new Set(), brake: new Set(), drift: new Set(), left: new Set(), right: new Set() };
const pressed = new Set(); // one-shot actions: item, camera, reset
let slideSteer = 0;
let slide = null;
const tilt = { value: 0, ok: false };
let root = null;
let sawTouch = IS_TOUCH;
let lastUse = 0;

window.addEventListener('touchstart', () => { lastUse = performance.now(); if (!sawTouch) { sawTouch = true; applyBodyClass(); } }, { passive: true, capture: true });

/** Touch controls are on when Settings says so, or on "Auto" for touch screens. */
export function touchEnabled() {
  const m = settings.get('touchControls');
  return m === 'on' || (m === 'auto' && sawTouch);
}
/** Was the screen touched more recently than the given time (ms)? Used for button hints. */
export function touchedSince(t) { return lastUse > t; }
export function lastTouch() { return lastUse; }

function applyBodyClass() {
  document.body.classList.toggle('touch-ui', touchEnabled());
  document.body.classList.toggle('is-touch', IS_TOUCH || sawTouch);
  if (touchEnabled() && !root) build();
  layout();
}

/** Driving input from the touch controls, or null when they are off. */
export function readTouch() {
  if (!root || !touchEnabled() || !document.body.classList.contains('racing')) return null;
  const now = performance.now();
  if (now > placedAt + 500) { placedAt = now; placeTop(); }
  const mode = settings.get('touchSteer');
  let steer;
  if (mode === 'tilt' && tilt.ok) steer = tilt.value;
  else if (mode === 'buttons') steer = (held.right.size ? 1 : 0) - (held.left.size ? 1 : 0);
  else steer = slideSteer;
  const brake = held.brake.size > 0;
  const gas = held.gas.size > 0 || (settings.get('touchAutoGas') && !brake);
  return { steer: Math.max(-1, Math.min(1, steer)), gas, brake, drift: held.drift.size > 0 };
}

// Camera and reset sit just under the HUD's pause button (top right).
let placedAt = 0;
function placeTop() {
  const pause = document.getElementById('hud-pause');
  const timing = document.querySelector('#hud .timing');
  const top = root?.querySelector('.t-top');
  if (!pause || !top) return;
  const r = pause.getBoundingClientRect();
  if (!r.width) return;
  const below = Math.max(r.bottom, timing ? timing.getBoundingClientRect().bottom : 0);
  top.style.top = below + 8 + 'px';
  top.style.right = window.innerWidth - r.right + 'px';
  for (const b of top.children) { b.style.width = b.style.height = Math.max(36, r.height) + 'px'; }
}

/** One-shot touch buttons: 'item' | 'camera' | 'reset'. */
export function takeTouch(action) {
  if (!pressed.has(action)) return false;
  pressed.delete(action);
  return true;
}

/** Let go of everything (new race, pause, etc.). */
export function releaseTouch() {
  for (const s of Object.values(held)) s.clear();
  pressed.clear();
  slide = null;
  slideSteer = 0;
  if (!root) return;
  root.querySelectorAll('.down').forEach((b) => b.classList.remove('down'));
  root.querySelector('.t-base')?.classList.remove('on');
}

export function buzz(ms) {
  if (settings.get('padVibration') && navigator.vibrate) { try { navigator.vibrate(ms); } catch { /* not allowed */ } }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function holdButton(cls, label, set) {
  const b = el('div', 't-btn ' + cls, label);
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { b.setPointerCapture(e.pointerId); } catch { /* fine */ }
    set.add(e.pointerId);
    b.classList.add('down');
    buzz(6);
  });
  const up = (e) => { set.delete(e.pointerId); if (!set.size) b.classList.remove('down'); };
  b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', up);
  b.addEventListener('lostpointercapture', up);
  return b;
}

function tapButton(cls, label, action) {
  const b = el('div', 't-btn ' + cls, label);
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); pressed.add(action); b.classList.add('down'); buzz(6); });
  const up = () => b.classList.remove('down');
  b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', up);
  b.addEventListener('pointerleave', up);
  return b;
}

function build() {
  root = el('div', 'touch');
  root.id = 'touch';

  // Slide steering: a thumb down anywhere on the left, then slide sideways.
  const zone = el('div', 't-steer');
  const base = el('div', 't-base');
  const knob = el('div', 't-knob');
  base.appendChild(knob);
  zone.append(base, el('div', 't-steer-label', '◀  steer  ▶'));
  const radius = () => 58 * settings.get('touchSize');
  zone.addEventListener('pointerdown', (e) => {
    if (slide) return;
    e.preventDefault();
    try { zone.setPointerCapture(e.pointerId); } catch { /* fine */ }
    const r = zone.getBoundingClientRect();
    slide = { id: e.pointerId, x0: e.clientX, left: e.clientX - r.left };
    base.style.left = slide.left + 'px';
    base.style.top = e.clientY - r.top + 'px';
    base.classList.add('on');
    knob.style.transform = 'translateX(0px)';
    slideSteer = 0;
  });
  zone.addEventListener('pointermove', (e) => {
    if (!slide || e.pointerId !== slide.id) return;
    const R = radius();
    let dx = e.clientX - slide.x0;
    // The ring follows a thumb that slides past its edge, so turning the other way is quick.
    if (Math.abs(dx) > R) {
      const over = dx - Math.sign(dx) * R;
      slide.x0 += over;
      slide.left += over;
      base.style.left = slide.left + 'px';
      dx = Math.sign(dx) * R;
    }
    const v = Math.abs(dx / R);
    slideSteer = v < 0.08 ? 0 : Math.sign(dx) * (v - 0.08) / 0.92;
    knob.style.transform = `translateX(${dx}px)`;
  });
  const end = (e) => {
    if (!slide || e.pointerId !== slide.id) return;
    slide = null;
    slideSteer = 0;
    base.classList.remove('on');
    knob.style.transform = 'translateX(0px)';
  };
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);
  zone.addEventListener('lostpointercapture', end);
  root.appendChild(zone);

  const arrows = el('div', 't-arrows');
  arrows.append(holdButton('t-left', '◀', held.left), holdButton('t-right', '▶', held.right));
  root.appendChild(arrows);
  root.appendChild(el('div', 't-tilt-label', 'Tilt to steer'));

  const pad = el('div', 't-pad');
  pad.append(
    tapButton('t-item', 'ITEM', 'item'),
    holdButton('t-drift', 'DRIFT', held.drift),
    holdButton('t-brake', 'BRAKE', held.brake),
    holdButton('t-gas', 'GAS', held.gas),
  );
  root.appendChild(pad);

  const top = el('div', 't-top');
  top.append(tapButton('t-cam', '🎥', 'camera'), tapButton('t-reset', '↺', 'reset'));
  root.appendChild(top);

  const rotate = el('div', 't-rotate');
  rotate.append(el('div', 't-rotate-icon', '📱 ↻'), el('p', '', 'Turn your phone sideways to race.'));
  root.appendChild(rotate);

  root.addEventListener('contextmenu', (e) => e.preventDefault());
  document.body.appendChild(root);
}

function layout() {
  if (!root) return;
  const mode = settings.get('touchSteer');
  root.dataset.steer = mode === 'tilt' && !tilt.ok ? 'slide' : mode;
  root.classList.toggle('autogas', !!settings.get('touchAutoGas'));
  root.style.setProperty('--t-size', settings.get('touchSize'));
  root.style.setProperty('--t-alpha', settings.get('touchOpacity'));
}

// ------------------------------------------------------------------ tilt steering
function onOrient(e) {
  if (e.beta == null || e.gamma == null) return;
  if (!tilt.ok) { tilt.ok = true; layout(); }
  const angle = screen.orientation ? screen.orientation.angle : (window.orientation || 0);
  let a;
  if (angle === 90) a = e.beta;
  else if (angle === 270 || angle === -90) a = -e.beta;
  else if (angle === 180) a = -e.gamma;
  else a = e.gamma;
  const v = a / (26 / (settings.get('padSteerSens') || 1));
  tilt.value = Math.abs(v) < 0.06 ? 0 : Math.max(-1, Math.min(1, v));
}
let tiltOn = false;
/** Start reading the phone's tilt. iPhones ask first, which only works straight from a tap. */
export function enableTilt() {
  if (tiltOn || typeof DeviceOrientationEvent === 'undefined') return;
  const listen = () => { tiltOn = true; window.addEventListener('deviceorientation', onOrient); };
  if (typeof DeviceOrientationEvent.requestPermission === 'function') {
    DeviceOrientationEvent.requestPermission().then((r) => { if (r === 'granted') listen(); }).catch(() => {});
  } else listen();
}

// ------------------------------------------------------------------ fullscreen
/** On phones: fullscreen and landscape where the browser allows it. Call from a tap. */
export function goFullscreen() {
  if (!(IS_TOUCH || sawTouch) || !settings.get('touchFullscreen')) return;
  const d = document.documentElement;
  if (document.fullscreenElement || !d.requestFullscreen) return;
  d.requestFullscreen({ navigationUI: 'hide' })
    .then(() => screen.orientation?.lock?.('landscape')?.catch(() => {}))
    .catch(() => {});
}

// ------------------------------------------------------------------ interface size
// The menus are laid out for a computer screen. On small screens (a phone held
// sideways) everything is drawn smaller so it fits; the 3D view is not affected.
function uiZoom() {
  const w = window.innerWidth, h = window.innerHeight;
  const pref = settings.get('uiScale');
  let z = 1;
  if (h < 640 || w < 1000) z = Math.min(h / 500, w / 1070);
  z = Math.max(0.55, Math.min(1, z)) * (pref || 1);
  document.documentElement.style.setProperty('--ui-zoom', z.toFixed(3));
  document.body.classList.toggle('small-screen', h < 500 || w < 760);
}

export function initTouch() {
  applyBodyClass();
  uiZoom();
  window.addEventListener('resize', uiZoom);
  window.addEventListener('orientationchange', () => setTimeout(uiZoom, 200));
  settings.on((k) => {
    if (k === 'touchControls') applyBodyClass();
    if (k.startsWith('touch')) layout();
    if (k === 'uiScale') uiZoom();
    if (k === 'touchSteer' && settings.get('touchSteer') === 'tilt') enableTilt();
  });
}
