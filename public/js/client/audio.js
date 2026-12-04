// All sound is generated live with the Web Audio API: no audio files needed.
import { settings, onSettingsChange } from './settings.js';

let ctx = null;
let master, musicBus, sfxBus, engineBus;
let noiseBuf = null;

export function initAudio() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  master = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  master.connect(comp).connect(ctx.destination);
  musicBus = ctx.createGain(); musicBus.connect(master);
  sfxBus = ctx.createGain(); sfxBus.connect(master);
  engineBus = ctx.createGain(); engineBus.connect(master);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  applyVolumes();
  onSettingsChange(applyVolumes);
}

function applyVolumes() {
  if (!ctx) return;
  const a = settings.audio;
  const m = a.mute ? 0 : a.master;
  master.gain.setTargetAtTime(m, ctx.currentTime, 0.05);
  musicBus.gain.setTargetAtTime(a.music * 0.35, ctx.currentTime, 0.05);
  sfxBus.gain.setTargetAtTime(a.sfx * 0.7, ctx.currentTime, 0.05);
  engineBus.gain.setTargetAtTime(a.engine * 0.5, ctx.currentTime, 0.05);
}

function noiseSource() {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  s.loop = true;
  return s;
}

function tone(freq, dur, type = 'sine', vol = 0.3, when = 0, bus = sfxBus, slideTo = null) {
  if (!ctx) return;
  const t = ctx.currentTime + when;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(bus);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function noiseBurst(dur, freq, q = 1, vol = 0.3, when = 0, type = 'bandpass', sweepTo = null, bus = sfxBus) {
  if (!ctx) return;
  const t = ctx.currentTime + when;
  const s = noiseSource();
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f).connect(g).connect(bus);
  s.start(t, Math.random());
  s.stop(t + dur + 0.05);
}

export const sfx = {
  beep(final = false) { tone(final ? 880 : 440, final ? 0.6 : 0.25, 'square', 0.25); },
  click() { tone(660, 0.06, 'triangle', 0.15); },
  back() { tone(330, 0.08, 'triangle', 0.15); },
  hop() { tone(220, 0.12, 'triangle', 0.18, 0, sfxBus, 330); },
  stage(stage) { tone([0, 700, 900, 1150][stage], 0.18, 'triangle', 0.18); },
  turbo(stage) { noiseBurst(0.5 + stage * 0.15, 400, 0.8, 0.45, 0, 'bandpass', 2400); tone(180, 0.4, 'sawtooth', 0.12, 0, sfxBus, 420); },
  pad() { noiseBurst(0.6, 500, 0.8, 0.45, 0, 'bandpass', 3000); },
  item() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.12, 'square', 0.12, i * 0.05)); },
  roll() { for (let i = 0; i < 8; i++) tone(400 + Math.random() * 600, 0.05, 'square', 0.06, i * 0.06); },
  use() { tone(500, 0.2, 'sawtooth', 0.15, 0, sfxBus, 900); },
  hit() { noiseBurst(0.35, 200, 0.7, 0.6, 0, 'lowpass'); tone(110, 0.3, 'sine', 0.4, 0, sfxBus, 50); },
  spin() { tone(600, 0.6, 'triangle', 0.15, 0, sfxBus, 150); },
  crash(s = 1) { noiseBurst(0.3, 180, 0.6, 0.5 * s, 0, 'lowpass'); tone(80, 0.25, 'sine', 0.35 * s, 0, sfxBus, 40); },
  scrape(s = 1) { noiseBurst(0.25, 1800, 2, 0.25 * s); },
  smash() { noiseBurst(0.35, 900, 0.8, 0.45); tone(160, 0.15, 'square', 0.12); },
  splash() { noiseBurst(0.4, 1200, 0.5, 0.25, 0, 'highpass'); },
  lap() { [660, 880].forEach((f, i) => tone(f, 0.18, 'square', 0.15, i * 0.12)); },
  finish() { [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.22, 'square', 0.16, i * 0.12)); },
  land(s) { tone(90, 0.15, 'sine', 0.3 * s, 0, sfxBus, 50); },
};

// ---------------------------------------------------------------- engine & drift loops
let engine = null;
export function startEngine() {
  if (!ctx || engine) return;
  const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
  const o2 = ctx.createOscillator(); o2.type = 'square';
  const sub = ctx.createOscillator(); sub.type = 'sine';
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 3;
  const g = ctx.createGain(); g.gain.value = 0;
  const g2 = ctx.createGain(); g2.gain.value = 0.35;
  o1.connect(f); o2.connect(g2).connect(f); sub.connect(g);
  f.connect(g).connect(engineBus);
  // Wind / road noise rises with speed.
  const wind = noiseSource();
  const wf = ctx.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 600; wf.Q.value = 0.5;
  const wg = ctx.createGain(); wg.gain.value = 0;
  wind.connect(wf).connect(wg).connect(engineBus);
  // Drift screech
  const scr = noiseSource();
  const sf = ctx.createBiquadFilter(); sf.type = 'bandpass'; sf.frequency.value = 1500; sf.Q.value = 6;
  const sg = ctx.createGain(); sg.gain.value = 0;
  scr.connect(sf).connect(sg).connect(sfxBus);
  // Boost roar
  const bo = noiseSource();
  const bf = ctx.createBiquadFilter(); bf.type = 'lowpass'; bf.frequency.value = 900;
  const bg = ctx.createGain(); bg.gain.value = 0;
  bo.connect(bf).connect(bg).connect(sfxBus);
  // Off-road rumble
  const ro = noiseSource();
  const rf = ctx.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 220;
  const rg = ctx.createGain(); rg.gain.value = 0;
  ro.connect(rf).connect(rg).connect(sfxBus);
  for (const s of [o1, o2, sub, wind, scr, bo, ro]) s.start();
  engine = { o1, o2, sub, f, g, wg, sg, sf, bg, rg, all: [o1, o2, sub, wind, scr, bo, ro] };
}

export function updateEngine({ rpm, speed, throttle, drifting, driftStage, boosting, offroad, paused }) {
  if (!engine) return;
  const t = ctx.currentTime;
  const base = 38 + rpm * 120;
  engine.o1.frequency.setTargetAtTime(base, t, 0.04);
  engine.o2.frequency.setTargetAtTime(base * 1.502, t, 0.04);
  engine.sub.frequency.setTargetAtTime(base / 2, t, 0.04);
  engine.f.frequency.setTargetAtTime(350 + rpm * 1600 + throttle * 500, t, 0.05);
  engine.g.gain.setTargetAtTime(paused ? 0 : 0.18 + throttle * 0.14 + rpm * 0.08, t, 0.05);
  engine.wg.gain.setTargetAtTime(paused ? 0 : Math.min(0.25, speed / 200), t, 0.1);
  engine.sg.gain.setTargetAtTime(paused || !drifting ? 0 : 0.12, t, 0.04);
  engine.sf.frequency.setTargetAtTime(1300 + driftStage * 250, t, 0.1);
  engine.bg.gain.setTargetAtTime(paused || !boosting ? 0 : 0.3, t, 0.05);
  engine.rg.gain.setTargetAtTime(paused || !offroad ? 0 : Math.min(0.5, speed / 40), t, 0.05);
}

export function stopEngine() {
  if (!engine) return;
  for (const s of engine.all) { try { s.stop(); } catch {} }
  engine = null;
}

// ---------------------------------------------------------------- music
// A small upbeat loop: drums, bass, chords and a lead, scheduled ahead of time.
let music = null;
const BPM = 128;
const PROG = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]; // Am F C G
const LEAD = [76, 0, 74, 72, 0, 72, 74, 76, 79, 0, 76, 74, 72, 0, 69, 0];
const mtof = (n) => 440 * Math.pow(2, (n - 69) / 12);

export function startMusic(menu = false) {
  if (!ctx) return;
  stopMusic();
  const spb = 60 / BPM / 4; // 16th notes
  let step = 0;
  let next = ctx.currentTime + 0.1;
  const timer = setInterval(() => {
    while (next < ctx.currentTime + 0.2) {
      playStep(step, next, menu);
      next += spb;
      step = (step + 1) % 64;
    }
  }, 40);
  music = { timer };
}
export function stopMusic() { if (music) { clearInterval(music.timer); music = null; } }

function playStep(step, t, menu) {
  const bar = Math.floor(step / 16) % 4;
  const s = step % 16;
  const chord = PROG[bar];
  const when = t - ctx.currentTime;
  // Kick on the beat, snare on 2 and 4, hats on off-beats.
  if (s % 4 === 0) tone(110, 0.22, 'sine', 0.5, when, musicBus, 40);
  if (!menu && (s === 4 || s === 12)) noiseBurst(0.15, 1800, 0.7, 0.35, when, 'bandpass', null, musicBus);
  if (s % 2 === 1) noiseBurst(0.04, 8000, 1, 0.12, when, 'highpass', null, musicBus);
  // Bass: root, octave bounce
  if (s % 2 === 0) tone(mtof(chord[0] - 24 + (s % 4 === 2 ? 12 : 0)), 0.18, 'sawtooth', 0.16, when, musicBus);
  // Chord stabs
  if (s === 0 || s === 6 || s === 10) for (const n of chord) tone(mtof(n), 0.3, 'triangle', 0.05, when, musicBus);
  // Lead every other loop
  if (!menu && Math.floor(step / 32) % 2 === 1) {
    const n = LEAD[s];
    if (n) tone(mtof(n + (bar === 3 ? -2 : 0)), 0.16, 'square', 0.05, when, musicBus);
  }
}
