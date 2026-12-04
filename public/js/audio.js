// Game audio. Music and most sound effects are recorded files (free CC0
// assets in /assets, see /assets/CREDITS.txt); anything that fails to load
// falls back to sounds synthesised with the Web Audio API.
import { settings } from './settings.js';
import { gearbox } from '/shared/physics.js';

const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12); // MIDI note -> Hz

// Sound effects: each game sound picks one of its files at random, with a
// little pitch variation so repeats don't sound identical.
// [files, volume, pitch spread]
const SFX = {
  click: [['click_002'], 0.5, 0.04],
  hover: [['tick_002'], 0.35, 0.05],
  error: [['error_004'], 0.5, 0],
  join: [['confirmation_001'], 0.5, 0],
  chat: [['pluck_001'], 0.45, 0.03],
  item: [['confirmation_002'], 0.5, 0],
  tick: [['tick_001'], 0.25, 0.1],
  pickup: [['maximize_003'], 0.55, 0.03],
  shieldPop: [['impactGlass_medium_001', 'glass_002'], 0.6, 0.06],
  crash: [['impactMetal_heavy_000', 'impactMetal_heavy_002', 'impactMetal_heavy_004', 'impactPlate_heavy_001'], 0.9, 0.08],
  wall: [['impactMetal_medium_000', 'impactMetal_medium_002', 'impactTin_medium_000'], 0.7, 0.1],
  bump: [['impactSoft_heavy_000', 'impactSoft_heavy_002', 'impactPunch_medium_000'], 0.75, 0.1],
  land: [['impactSoft_heavy_000', 'impactSoft_heavy_002'], 0.8, 0.08],
  hit: [['impactPunch_heavy_001'], 0.9, 0.05],
  smash: [['impactWood_heavy_000', 'impactWood_heavy_002', 'impactPlank_medium_000', 'impactPlank_medium_003'], 0.9, 0.1],
  crunch: [['impactMining_000', 'impactMining_002'], 0.8, 0.1],
  rustle: [['footstep_grass_000', 'footstep_grass_002', 'footstep_snow_001'], 0.9, 0.15],
};
const SFX_FILES = [...new Set(Object.values(SFX).flatMap((s) => s[0]))];

// Music: one looping track per place
const MUSIC = {
  menu: 'menu', pines: 'pines', 'pines-final': 'pines-final', sawmill: 'sawmill', 'sawmill-final': 'sawmill-final',
};

class Sound {
  constructor() {
    this.ctx = null;
    this.vol = {};
    this.readVolume();
    settings.on((k) => { if (k.startsWith('vol')) { this.readVolume(); this.applyVolume(); } });
    this.focused = true;
    window.addEventListener('blur', () => { this.focused = false; this.applyVolume(); });
    window.addEventListener('focus', () => { this.focused = true; this.applyVolume(); });
    this.musicMode = null;
    this.engineOn = false;
  }

  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.sfxBus = ctx.createGain();
    this.sfxBus.connect(this.master);
    this.engineBus = ctx.createGain();
    this.engineBus.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.master);
    // gentle compressor keeps things from clipping
    const comp = ctx.createDynamicsCompressor();
    this.master.disconnect();
    this.master.connect(comp);
    comp.connect(ctx.destination);
    this.applyVolume();
    // noise buffer
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.buf = {};
    this.loadSamples();
    if (this.pendingMusic) this.music(...this.pendingMusic);
  }

  // Fetch and decode the sound effect files (and the engine loop)
  async loadSamples() {
    const load = async (name, url) => {
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        this.buf[name] = await this.ctx.decodeAudioData(await res.arrayBuffer());
      } catch { /* keep the synthesised fallback */ }
    };
    await Promise.all([
      ...SFX_FILES.map((n) => load(n, '/assets/sfx/' + n + '.ogg')),
      load('engine', '/assets/sfx/engine.wav'),
    ]);
    if (this.eng && !this.eng.sample) this.addEngineSample(this.eng);
  }

  // Play a recorded effect if it's loaded. Returns false to use the fallback.
  sample(name) {
    const s = SFX[name];
    if (!s || !this.buf) return false;
    const files = s[0].filter((n) => this.buf[n]);
    if (!files.length) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buf[files[Math.floor(Math.random() * files.length)]];
    src.playbackRate.value = 1 + (Math.random() * 2 - 1) * s[2];
    const g = this.ctx.createGain();
    g.gain.value = s[1];
    src.connect(g); g.connect(this.sfxBus);
    src.start();
    return true;
  }

  readVolume() {
    this.vol.master = settings.get('volMaster');
    this.vol.music = settings.get('volMusic');
    this.vol.sfx = settings.get('volSfx');
    this.vol.engine = settings.get('volEngine');
  }

  setVolume(kind, v) {
    settings.set('vol' + kind[0].toUpperCase() + kind.slice(1), v);
  }

  applyVolume() {
    if (!this.ctx) return;
    const mute = this.muted || (!this.focused && settings.get('muteUnfocused'));
    this.master.gain.setTargetAtTime(mute ? 0 : this.vol.master, this.ctx.currentTime, 0.05);
    this.sfxBus.gain.value = this.vol.sfx;
    this.engineBus.gain.value = this.vol.engine;
    this.musicBus.gain.value = this.vol.music * 0.55;
  }

  setMuted(m) { this.muted = m; this.applyVolume(); }

  // The mini-turbo: a whoosh that gets bigger with each drift level
  turbo(level) {
    if (!this.ctx) return;
    const l = Math.max(1, Math.min(3, level));
    this.noiseBurst(0.45 + l * 0.2, { vol: 0.16 + l * 0.06, freq: 500 + l * 150, sweep: 3 + l, q: 0.8 });
    this.tone(180 + l * 40, 0.4 + l * 0.12, { type: 'sawtooth', vol: 0.06 + l * 0.02, slide: 2.5 + l * 0.5, filter: 2200 + l * 500 });
    // a bright chime on top, one note higher per level
    [0, 4, 7].slice(0, l).forEach((n, i) => this.tone(NOTE(79 + n + l * 2), 0.18, { type: 'triangle', vol: 0.06, at: i * 0.05 }));
  }

  // ---------- simple building blocks ----------
  tone(freq, dur, { type = 'square', vol = 0.15, slide = 0, attack = 0.005, at = 0, bus = null, filter = 0 } = {}) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + at;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = o;
    if (filter) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = filter;
      o.connect(f); node = f;
    }
    node.connect(g);
    g.connect(bus || this.sfxBus);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  noiseBurst(dur, { vol = 0.2, freq = 1000, q = 1, type = 'bandpass', at = 0, sweep = 0, bus = null } = {}) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + at;
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweep) f.frequency.exponentialRampToValueAtTime(freq * sweep, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(bus || this.sfxBus);
    s.start(t, Math.random() * 1.5);
    s.stop(t + dur + 0.05);
  }

  // ---------- weather: a looping hiss of rain or the howl of a snowstorm ----------
  ambience(kind) {
    if (!this.ctx || !this.noise) return;
    const ctx = this.ctx;
    if (this.amb) {
      const a = this.amb;
      a.g.gain.setTargetAtTime(0, ctx.currentTime, 0.3);
      setTimeout(() => { try { a.s.stop(); } catch { /* already stopped */ } }, 1500);
      this.amb = null;
    }
    const set = { rain: { type: 'lowpass', freq: 2600, q: 0.5, vol: 0.09 }, snow: { type: 'bandpass', freq: 420, q: 0.7, vol: 0.12 } }[kind];
    if (!set) return;
    const s = ctx.createBufferSource();
    s.buffer = this.noise; s.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = set.type; f.frequency.value = set.freq; f.Q.value = set.q;
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setTargetAtTime(set.vol, ctx.currentTime, 0.8);
    s.connect(f); f.connect(g); g.connect(this.sfxBus);
    if (kind === 'snow') {
      // the wind rises and falls
      const lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = 0.13; lg.gain.value = 220;
      lfo.connect(lg); lg.connect(f.frequency); lfo.start();
      s.onended = () => { try { lfo.stop(); } catch { /* ignore */ } };
    }
    s.start();
    this.amb = { s, g };
  }

  // ---------- game sounds ----------
  play(name) {
    if (!this.ctx) return;
    if (this.sample(name)) return;
    switch (name) {
      case 'click': this.tone(880, 0.06, { type: 'triangle', vol: 0.12 }); break;
      case 'hover': this.tone(1320, 0.03, { type: 'sine', vol: 0.04 }); break;
      case 'beep': this.tone(523, 0.35, { type: 'square', vol: 0.12, filter: 3000 }); break;
      case 'go': this.tone(1046, 0.7, { type: 'square', vol: 0.14, filter: 4000 }); this.tone(784, 0.7, { type: 'square', vol: 0.08, filter: 4000 }); break;
      case 'boost':
        this.noiseBurst(0.7, { vol: 0.25, freq: 600, sweep: 4, q: 0.8 });
        this.tone(220, 0.5, { type: 'sawtooth', vol: 0.08, slide: 3, filter: 2000 });
        break;
      case 'pad': this.noiseBurst(0.5, { vol: 0.2, freq: 900, sweep: 3, q: 1 }); this.tone(440, 0.3, { type: 'triangle', vol: 0.08, slide: 2 }); break;
      case 'pickup': [0, 4, 7, 12].forEach((n, i) => this.tone(NOTE(76 + n), 0.12, { type: 'triangle', vol: 0.1, at: i * 0.04 })); break;
      case 'tick': this.tone(1500 + Math.random() * 400, 0.03, { type: 'square', vol: 0.04 }); break;
      case 'item': this.tone(NOTE(84), 0.18, { type: 'triangle', vol: 0.12 }); this.tone(NOTE(91), 0.25, { type: 'triangle', vol: 0.1, at: 0.08 }); break;
      case 'missile': this.noiseBurst(0.6, { vol: 0.2, freq: 1500, sweep: 0.3, q: 2 }); this.tone(600, 0.5, { type: 'sawtooth', vol: 0.06, slide: 0.4, filter: 1500 }); break;
      case 'sap': this.tone(180, 0.35, { type: 'sine', vol: 0.2, slide: 0.5 }); this.noiseBurst(0.25, { vol: 0.1, freq: 400, q: 3 }); break;
      case 'shield': [0, 7, 12].forEach((n, i) => this.tone(NOTE(60 + n), 0.3, { type: 'sine', vol: 0.12, at: i * 0.06 })); break;
      case 'shieldPop': this.noiseBurst(0.3, { vol: 0.25, freq: 2500, q: 0.7 }); this.tone(NOTE(72), 0.2, { type: 'square', vol: 0.06, slide: 0.5 }); break;
      case 'hit':
        this.noiseBurst(0.4, { vol: 0.4, freq: 300, type: 'lowpass', q: 0.5 });
        this.tone(300, 0.6, { type: 'square', vol: 0.1, slide: 0.25, filter: 1200 });
        [0, 1, 2].forEach((i) => this.tone(NOTE(88 - i * 5), 0.1, { type: 'triangle', vol: 0.06, at: 0.15 + i * 0.09 }));
        break;
      case 'slowed': this.tone(240, 0.5, { type: 'sine', vol: 0.18, slide: 0.4 }); break;
      case 'land': this.noiseBurst(0.18, { vol: 0.25, freq: 200, type: 'lowpass' }); this.tone(90, 0.15, { type: 'sine', vol: 0.25 }); break;
      case 'wall': this.noiseBurst(0.15, { vol: 0.3, freq: 350, type: 'lowpass' }); this.tone(110, 0.12, { type: 'square', vol: 0.08, filter: 600 }); break;
      case 'bump': this.noiseBurst(0.12, { vol: 0.25, freq: 500, type: 'lowpass' }); break;
      case 'smash': // wooden fence breaking
        this.noiseBurst(0.35, { vol: 0.45, freq: 900, q: 0.8 });
        [0, 0.05, 0.11, 0.18].forEach((at) => this.noiseBurst(0.08, { vol: 0.3, freq: 1800 + Math.random() * 1200, q: 4, at }));
        this.tone(140, 0.2, { type: 'triangle', vol: 0.2, slide: 0.5 });
        break;
      case 'rustle': this.noiseBurst(0.45, { vol: 0.25, freq: 3500, type: 'highpass', q: 0.5 }); break;
      case 'crunch': this.noiseBurst(0.3, { vol: 0.35, freq: 400, q: 1 }); this.noiseBurst(0.2, { vol: 0.2, freq: 2500, q: 2, at: 0.03 }); break;
      case 'crash':
        this.noiseBurst(0.6, { vol: 0.55, freq: 250, type: 'lowpass', q: 0.5 });
        this.noiseBurst(0.4, { vol: 0.3, freq: 3000, q: 1, at: 0.02 });
        this.tone(70, 0.35, { type: 'sine', vol: 0.4, slide: 0.5 });
        break;
      case 'driftLevel': this.tone(NOTE(84), 0.08, { type: 'square', vol: 0.05 }); this.tone(NOTE(91), 0.08, { type: 'square', vol: 0.04, at: 0.06 }); break;
      case 'driftStart': this.noiseBurst(0.12, { vol: 0.12, freq: 1800, q: 2 }); this.tone(140, 0.1, { type: 'sine', vol: 0.12, slide: 1.6 }); break;
      case 'split': this.tone(NOTE(88), 0.09, { type: 'sine', vol: 0.07 }); break;
      case 'lap': [0, 4, 7].forEach((n, i) => this.tone(NOTE(72 + n), 0.15, { type: 'square', vol: 0.08, at: i * 0.1, filter: 3500 })); break;
      case 'finalLap': [0, 4, 7, 12, 7, 12].forEach((n, i) => this.tone(NOTE(72 + n), 0.14, { type: 'square', vol: 0.09, at: i * 0.09, filter: 3500 })); break;
      case 'finish':
        [0, 4, 7, 12, 16, 19, 24].forEach((n, i) => this.tone(NOTE(67 + n), 0.3, { type: 'square', vol: 0.08, at: i * 0.08, filter: 4000 }));
        this.noiseBurst(1.2, { vol: 0.08, freq: 6000, type: 'highpass', at: 0.5 });
        break;
      case 'chat': this.tone(NOTE(88), 0.06, { type: 'sine', vol: 0.06 }); this.tone(NOTE(93), 0.08, { type: 'sine', vol: 0.05, at: 0.05 }); break;
      case 'join': this.tone(NOTE(79), 0.1, { type: 'triangle', vol: 0.08 }); this.tone(NOTE(84), 0.12, { type: 'triangle', vol: 0.08, at: 0.08 }); break;
      case 'error': this.tone(200, 0.2, { type: 'square', vol: 0.08, filter: 1200 }); break;
    }
  }

  // ---------- engine + drift loop for your own kart ----------
  startEngine() {
    if (!this.ctx || this.engineOn) return;
    const ctx = this.ctx;
    this.engineOn = true;
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(this.engineBus);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 900;
    lp.connect(out);
    const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
    const o2 = ctx.createOscillator(); o2.type = 'square';
    const g2 = ctx.createGain(); g2.gain.value = 0.5;
    o1.connect(lp); o2.connect(g2); g2.connect(lp);
    o1.start(); o2.start();
    // drift screech
    const dn = ctx.createBufferSource(); dn.buffer = this.noise; dn.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1100; bp.Q.value = 6;
    const dg = ctx.createGain(); dg.gain.value = 0;
    dn.connect(bp); bp.connect(dg); dg.connect(this.sfxBus);
    dn.start();
    // wind / rolling noise
    const wn = ctx.createBufferSource(); wn.buffer = this.noise; wn.loop = true;
    const wl = ctx.createBiquadFilter(); wl.type = 'lowpass'; wl.frequency.value = 400;
    const wg = ctx.createGain(); wg.gain.value = 0;
    wn.connect(wl); wl.connect(wg); wg.connect(this.sfxBus);
    wn.start();
    this.eng = { out, lp, o1, o2, dn, bp, dg, wn, wg, wl };
    if (this.buf && this.buf.engine) this.addEngineSample(this.eng);
  }

  // The recorded engine loop, pitched up and down with the revs
  addEngineSample(e) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.buf.engine;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 2500;
    const g = this.ctx.createGain();
    g.gain.value = 0;
    src.connect(f); f.connect(g); g.connect(this.engineBus);
    src.start();
    e.sample = { src, f, g };
  }

  stopEngine() {
    if (!this.eng) return;
    const e = this.eng;
    const t = this.ctx.currentTime;
    e.out.gain.setTargetAtTime(0, t, 0.1);
    e.dg.gain.setTargetAtTime(0, t, 0.05);
    e.wg.gain.setTargetAtTime(0, t, 0.1);
    if (e.sample) e.sample.g.gain.setTargetAtTime(0, t, 0.1);
    setTimeout(() => { try { e.o1.stop(); e.o2.stop(); e.dn.stop(); e.wn.stop(); if (e.sample) e.sample.src.stop(); } catch { /* ignore */ } }, 400);
    this.eng = null;
    this.engineOn = false;
  }

  // speed01: 0..1+ ; throttle: bool ; driftLevel 0..3 ; skid 0..1 (tyre squeal)
  engine(speed01, throttle, boost, drifting, driftLevel, surface, skid = drifting ? 0.6 : 0) {
    if (!this.eng) return;
    const e = this.eng, t = this.ctx.currentTime;
    const s = Math.max(0, Math.min(1.4, speed01));
    // follow the same gearbox the rev counter shows
    const gb = gearbox(s, 1, throttle);
    const base = 38 + gb.rpm * 120 + (typeof gb.gear === 'number' ? gb.gear * 4 : 0) + (boost ? 18 : 0);
    e.o1.frequency.setTargetAtTime(base, t, 0.05);
    e.o2.frequency.setTargetAtTime(base * 1.505, t, 0.05);
    e.lp.frequency.setTargetAtTime(500 + s * 1600 + (throttle ? 400 : 0), t, 0.08);
    const synthLevel = 0.05 + (throttle ? 0.05 : 0.015) + s * 0.04;
    if (e.sample) {
      // the recording carries the sound; the synth just adds a little growl
      e.sample.src.playbackRate.setTargetAtTime(0.55 + gb.rpm * 1.25 + (boost ? 0.12 : 0), t, 0.05);
      e.sample.g.gain.setTargetAtTime(0.32 + (throttle ? 0.22 : 0.05) + s * 0.12, t, 0.08);
      e.sample.f.frequency.setTargetAtTime(throttle ? 5000 : 1800, t, 0.1);
      e.out.gain.setTargetAtTime(synthLevel * 0.35, t, 0.08);
    } else e.out.gain.setTargetAtTime(synthLevel, t, 0.08);
    const onTarmac = surface === 'road' || surface === 'bridge' || surface === 'boost';
    e.dg.gain.setTargetAtTime(onTarmac ? Math.max(0, skid - 0.15) * 0.09 + driftLevel * 0.012 : 0, t, 0.05);
    e.bp.frequency.setTargetAtTime(1000 + driftLevel * 300, t, 0.1);
    const rough = surface === 'verge' || surface === 'dirt';
    e.wg.gain.setTargetAtTime(s * (rough ? 0.22 : 0.07), t, 0.1);
    e.wl.frequency.setTargetAtTime(rough ? 700 : 350, t, 0.2);
  }

  // ---------- music ----------
  // mode: 'menu' | 'race' (opts.track, opts.final) | 'finish' (opts.result: best/good/bad) | null
  music(mode, opts = {}) {
    if (!this.ctx) { this.pendingMusic = [mode, opts]; return; }
    let key = null, intro = null;
    if (mode === 'menu') key = MUSIC.menu;
    else if (mode === 'race') key = MUSIC[(opts.track || 'pines') + (opts.final ? '-final' : '')] || MUSIC.pines;
    else if (mode === 'finish') { const r = opts.result || 'good'; key = 'finish-' + r + '-loop'; intro = 'finish-' + r; }
    if (this.musicKey === key) return;
    this.musicKey = key;
    this.stopSynthMusic();
    const old = this.track;
    this.track = null;
    if (old) this.fadeOutTrack(old);
    if (!key) return;
    const start = () => {
      if (this.musicKey !== key || (this.track && this.track.name === key)) return;
      if (this.track) this.fadeOutTrack(this.track);
      this.track = this.playTrack(key, true, () => { if (this.musicKey === key) this.synthMusic(mode === 'race' ? 'race' : 'menu'); });
    };
    if (intro) {
      // the jingle first, then its loop
      const j = this.playTrack(intro, false, start);
      if (j) { j.el.addEventListener('ended', start, { once: true }); this.track = j; } else start();
    } else start();
  }

  // A one-shot jingle over the music (the music dips while it plays)
  jingle(name) {
    if (!this.ctx) return;
    const j = this.playTrack(name, false);
    if (!j) return;
    const tr = this.track;
    if (tr) {
      tr.g.gain.setTargetAtTime(0.25, this.ctx.currentTime, 0.1);
      j.el.addEventListener('ended', () => { if (this.track === tr) tr.g.gain.setTargetAtTime(1, this.ctx.currentTime, 0.4); }, { once: true });
    }
    j.el.addEventListener('ended', () => setTimeout(() => { try { j.src.disconnect(); j.g.disconnect(); } catch { /* ignore */ } }, 100), { once: true });
  }

  playTrack(name, loop, onError) {
    try {
      const el = new Audio('/assets/music/' + name + '.mp3');
      el.loop = loop;
      el.preload = 'auto';
      const src = this.ctx.createMediaElementSource(el);
      const g = this.ctx.createGain();
      g.gain.value = 0;
      src.connect(g); g.connect(this.musicBus);
      g.gain.setTargetAtTime(1, this.ctx.currentTime, 0.35);
      el.addEventListener('error', () => onError && onError(), { once: true });
      const p = el.play();
      if (p && p.catch) p.catch(() => {});
      return { el, g, src, name };
    } catch {
      if (onError) onError();
      return null;
    }
  }

  fadeOutTrack(tr) {
    tr.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.3);
    setTimeout(() => { try { tr.el.pause(); tr.src.disconnect(); tr.g.disconnect(); } catch { /* ignore */ } }, 1500);
  }

  stopSynthMusic() {
    if (this.musicTimer) clearInterval(this.musicTimer);
    this.musicTimer = null;
    this.musicMode = null;
  }

  // The old synthesised music, used only if the music files can't be played
  synthMusic(mode) {
    if (this.musicMode === mode) return;
    this.musicMode = mode;
    if (this.musicTimer) clearInterval(this.musicTimer);
    this.musicTimer = null;
    if (!mode) return;
    const bpm = mode === 'race' ? 148 : 104;
    const step = 60 / bpm / 2; // eighth notes
    let nextTime = this.ctx.currentTime + 0.1;
    let n = 0;
    // I - V - vi - IV in D major, then a lift to bVII
    const prog = mode === 'race'
      ? [[62, 66, 69], [69, 73, 76], [71, 74, 78], [67, 71, 74], [62, 66, 69], [69, 73, 76], [67, 71, 74], [72, 76, 79]]
      : [[62, 66, 69], [67, 71, 74], [71, 74, 78], [69, 73, 76]];
    const lead = [
      0, 2, 4, 2, 7, 4, 2, -1,
      4, 4, 2, 0, 2, -1, 0, -1,
      5, 4, 2, 4, 7, 9, 7, -1,
      4, 2, 0, 2, 4, -1, -1, -1,
    ];
    const scale = [62, 64, 66, 67, 69, 71, 73, 74, 76, 78, 79, 81];
    const tick = () => {
      if (!this.ctx || this.musicMode !== mode) return;
      while (nextTime < this.ctx.currentTime + 0.25) {
        const bar = Math.floor(n / 8) % prog.length;
        const beat = n % 8;
        const chord = prog[bar];
        const at = nextTime - this.ctx.currentTime;
        const mb = this.musicBus;
        if (mode === 'race') {
          // bass
          this.tone(NOTE(chord[0] - 24 + (beat % 2 ? 12 : 0)), step * 0.9, { type: 'square', vol: 0.09, at, filter: 600, bus: mb });
          // drums
          if (beat % 4 === 0) this.tone(110, 0.18, { type: 'sine', vol: 0.35, slide: 0.35, at, bus: mb });
          if (beat % 4 === 2) this.noiseBurst(0.14, { vol: 0.12, freq: 1800, q: 0.6, at, bus: mb });
          this.noiseBurst(0.04, { vol: beat % 2 ? 0.05 : 0.03, freq: 8000, type: 'highpass', at, bus: mb });
          // arpeggio
          this.tone(NOTE(chord[beat % 3] + 12), step * 0.8, { type: 'triangle', vol: 0.035, at, bus: mb });
          // lead
          const li = lead[(n % lead.length)];
          if (li >= 0 && Math.floor(n / 32) % 2 === 1) this.tone(NOTE(scale[li] + 12), step * 1.6, { type: 'square', vol: 0.04, at, filter: 3000, bus: mb });
        } else {
          if (beat === 0) chord.forEach((c) => this.tone(NOTE(c), step * 7.5, { type: 'triangle', vol: 0.03, attack: 0.3, at, bus: mb }));
          if (beat % 2 === 0) this.tone(NOTE(chord[(beat / 2) % 3] + 12), step * 1.8, { type: 'sine', vol: 0.04, at, bus: mb });
          if (beat === 0) this.tone(NOTE(chord[0] - 12), step * 7, { type: 'sine', vol: 0.08, at, bus: mb });
        }
        nextTime += step;
        n++;
      }
    };
    this.musicTimer = setInterval(tick, 60);
    tick();
  }
}

export const sound = new Sound();
