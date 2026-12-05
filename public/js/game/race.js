// One race, as seen from this browser: your car, everybody else, items,
// laps and checkpoints, cameras, drifting and mini-turbos, and effects.
// Works for online races (net = server connection), offline races against
// the computer (net = LocalNet), Time Trial and Free Drive (no net).
import * as THREE from 'three';
import { getTrack, initLap, updateLap, SECTORS } from '/shared/track.js';
import { createKart, stepKart, collideKarts, placeKart, driftLevel, gearbox } from '/shared/physics.js';
import { CARS, COUNTDOWN_MS } from '/shared/config.js';
import { driveInput } from '/shared/driver.js';
import { KartModel, CAM_SPOTS, makePinecone, makeSapPuddle, makeWoodpecker } from './models.js';
import { WATER_Y } from './world.js';
import { sound } from '../audio.js';
import { settings, keyName } from '../settings.js';
import { Controls } from '../input.js';
import { WEATHER } from '/shared/weather.js';
import { getTextures } from './textures.js';

// the track of the race in progress (set when a race starts)
let track = getTrack();
let M = track.main;
const STEP = 1 / 120;
const INTERP_DELAY = 110;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const CAMERAS = ['chase', 'hood', 'cockpit'];
const CAMERA_NAMES = { chase: 'Chase camera', hood: 'Hood camera', cockpit: 'Cockpit camera' };
// checkpoints at these sectors of the lap (the finish line is the last one)
const CHECKPOINTS = [SECTORS / 4, SECTORS / 2, (SECTORS * 3) / 4];

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Autopilot used after you cross the finish line
const autoState = { lane: 0, skill: 0.8 };
function autoInput(k) {
  return driveInput(k, track, autoState);
}

// How the ground tilts under a car (for the body to sit on slopes)
const tiltQ = [{ hm: -1, hs: -1 }, { hm: -1, hs: -1 }, { hm: -1, hs: -1 }, { hm: -1, hs: -1 }];
function groundTilt(k, opts) {
  const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
  const rx = -fz, rz = fx;
  const hF = track.query(k.x + fx * 1.4, k.z + fz * 1.4, tiltQ[0], opts).h;
  const hB = track.query(k.x - fx * 1.4, k.z - fz * 1.4, tiltQ[1], opts).h;
  const hR = track.query(k.x + rx * 0.9, k.z + rz * 0.9, tiltQ[2], opts).h;
  const hL = track.query(k.x - rx * 0.9, k.z - rz * 0.9, tiltQ[3], opts).h;
  return {
    pitch: Math.max(-0.5, Math.min(0.5, -Math.atan2(hF - hB, 2.8))),
    roll: Math.max(-0.4, Math.min(0.4, Math.atan2(hR - hL, 1.8))),
  };
}

export class RaceSession {
  // info: { startAt, laps, mode, racers:[{rid,name,car,color,bot,slot}], you }
  // opts: { net, timeTrial, freeDrive, hud, upgrade, onFinished(result), onPause(paused) }
  constructor(game, info, opts) {
    track = game.track;
    M = track.main;
    this.game = game;
    this.world = game.world;
    this.scene = game.world.scene;
    this.info = info;
    this.opts = opts;
    this.net = opts.net || null;
    this.local = !!(this.net && this.net.local);
    this.hud = opts.hud;
    this.freeDrive = !!opts.freeDrive;
    this.timeTrial = !!opts.timeTrial || this.freeDrive;
    this.items = info.mode === 'items' && !this.timeTrial;
    this.controls = new Controls();
    this.startAt = info.startAt;
    this.racers = new Map();
    this.entities = new Map();
    this.order = [];
    this.paused = false;
    this.pauseOffset = 0;
    this.finished = false;
    this.results = null;
    this.time = 0;

    this.world.resetBoxes();
    this.world.setBoxesVisible(this.items);
    this.world.setStartLights(0);
    this.world.resetBreakables();
    game.skids.clear();
    // physics knows about the real terrain, water and obstacles in this browser
    this.phys = {
      heightFn: this.world.heightAt, waterY: WATER_Y, obstacles: this.world.obstaclesNear, surfaceFn: this.world.surfaceAt,
      upgrade: opts.upgrade || undefined,
      handling: opts.handling || settings.get('handling'),
    };
    this.fixedHandling = !!opts.handling;
    this.waterT = 0;

    for (const r of info.racers) {
      const isYou = r.rid === info.you;
      const model = new KartModel(r.car, r.color, isYou ? { style: r.style } : { name: r.name, nameColor: r.bot ? '#1d2a3a' : '#7a2a10', style: r.style });
      this.scene.add(model.root);
      const entry = { ...r, isYou, model, buf: [], vis: null, lastSpin: false, prevDrift: 0, prevDl: 0 };
      if (isYou) {
        const k = createKart(r.car, track.gridSlot(r.slot));
        placeKart(k, track.gridSlot(r.slot), track, this.phys);
        initLap(k, track);
        this.k = k;
        this.me = entry;
      } else {
        const p = track.gridSlot(r.slot);
        entry.vis = { x: p.x, y: p.y, z: p.z, yaw: p.yaw, speed: 0, steer: 0, drift: 0, dl: 0, boost: 0, spin: 0, air: 0, shield: 0, vy: 0, lap: 0 };
        entry.prog = 0;
      }
      this.racers.set(r.rid, entry);
    }

    // the weather: grip for your car, the sky, headlights at night, the sound
    this.weather = WEATHER[info.weather] ? info.weather : 'clear';
    this.applyWeather();

    // local race state
    this.item = null;
    this.roulette = 0;
    this.pendingPick = 0;
    this.lapStart = 0;
    this.lapTimes = [];
    this.bestLap = null;
    this.splits = [];          // this lap's checkpoint times
    this.bestSplits = null;    // checkpoint times of your best lap
    this.sendAcc = 0;
    this.wrongWay = 0;
    this.rocket = { firstPress: null };
    this.started = false;
    this.lastCount = null;
    this.prevLevel = 0;
    this.shake = 0;
    this.fovKick = 0;
    this.turboLevel = 0;       // colour of the boost in progress (0 = item / pad)
    this.lookBack = false;
    this.shieldOn = false;
    this.odometer = 0;
    this.camMode = settings.get('camera');
    if (!CAMERAS.includes(this.camMode)) this.camMode = 'chase';
    this.me.model.setView(this.camMode);
    this.cam = { pos: new THREE.Vector3(), look: new THREE.Vector3(), yaw: this.k.yaw, fov: settings.get('fov'), init: false };
    this.hud.setupRace({
      laps: info.laps, items: this.items, timeTrial: this.timeTrial, freeDrive: this.freeDrive,
      racers: info.racers, you: info.you, track, online: !!this.net && !this.local,
    });
    // Time Trial: race a see-through ghost of your best lap on this track
    // what you did this race (for the daily challenges)
    this.stats = { turbos: [0, 0, 0, 0], driftTime: 0, fences: 0, itemHits: 0 };
    if (this.timeTrial && !this.freeDrive) this.setupGhost();
    if (opts.tutorial) this.startTutorial();
    this.offSettings = settings.on((key, v) => {
      if (key === 'camera' && CAMERAS.includes(v)) this.setCamera(v, false);
      if (key === 'handling' && !this.fixedHandling) this.phys.handling = v;
    });

    if (this.freeDrive) {
      // no countdown in free drive: you can go right away
      this.started = true;
      this.startAt = this.now() - 1;
    }

    sound.startEngine();
    if (this.freeDrive) sound.music('race', { track: track.id });
    else { sound.music(null); sound.jingle('grid'); } // the race music starts on GO

    if (this.net) {
      this.off = [
        this.net.on('snap', (m) => this.onSnap(m)),
        this.net.on('item', (m) => this.onItem(m.item)),
        this.net.on('hit', (m) => this.onHit(m.kind, m.by)),
        this.net.on('fx', (m) => this.onFx(m)),
        this.net.on('finished', (m) => this.onSomeoneFinished(m)),
        this.net.on('brk', (m) => this.onRemoteBreak(m)),
      ];
    }
  }

  // Someone else smashed a fence / bush / rock
  onRemoteBreak(m) {
    const o = this.world.obstacles.all[m.id | 0];
    if (!o || o.broken) return;
    const info = this.world.breakObstacle(o);
    if (info) this.game.debris.burst(info.kind, o.x, this.world.heightAt(o.x, o.z), o.z, m.vx || 0, m.vz || 0);
  }

  // You smashed something
  onBreak(o) {
    const k = this.k;
    const info = this.world.breakObstacle(o);
    if (!info) return;
    if (info.kind === 'fence') this.stats.fences++;
    this.game.debris.burst(info.kind, o.x, k.y, o.z, k.vx, k.vz);
    sound.play(info.kind === 'fence' ? 'smash' : info.kind === 'bush' ? 'rustle' : 'crunch');
    this.addShake(info.kind === 'fence' ? 0.35 : 0.2);
    this.controls.rumble(0.4, 120);
    if (this.net) this.net.send({ t: 'brk', id: o.gid, vx: Math.round(k.vx), vz: Math.round(k.vz) });
  }

  addShake(s) { if (settings.get('camShake')) this.shake = Math.max(this.shake, s); }

  now() {
    return (this.net ? this.net.serverNow() : Date.now()) - this.pauseOffset;
  }

  raceTime() { return this.now() - this.startAt; }

  // ------------------------------------------------------------------
  // network
  // ------------------------------------------------------------------
  onSnap(m) {
    for (const row of m.k) {
      const r = this.racers.get(row[0]);
      if (!r) continue;
      if (r.isYou) {
        this.shieldOn = !!(row[8] & 4);
        continue;
      }
      r.buf.push({ t: m.st, x: row[1], y: row[2], z: row[3], yaw: row[4], speed: row[5], drift: row[6], dl: row[7], f: row[8], steer: row[9], lap: row[10], sk: row[11] || 0 });
      if (r.buf.length > 40) r.buf.shift();
    }
    // racers that left
    const present = new Set(m.k.map((row) => row[0]));
    for (const r of this.racers.values()) {
      if (!r.isYou && !present.has(r.rid) && !r.gone && r.buf.length) {
        r.gone = true;
        r.model.root.visible = false;
      }
    }
    this.order = m.o;
    // entities
    const seen = new Set();
    for (const [id, type, x, y, z] of m.e) {
      seen.add(id);
      let e = this.entities.get(id);
      if (!e) {
        const obj = type === 1 ? makePinecone() : type === 3 ? makeWoodpecker() : makeSapPuddle();
        obj.position.set(x, y, z);
        this.scene.add(obj);
        e = { id, type, obj, target: new THREE.Vector3(x, y, z), prev: new THREE.Vector3(x, y, z) };
        this.entities.set(id, e);
        if (type === 1 || type === 3) sound.play('missile');
      }
      e.prev.copy(e.target);
      e.target.set(x, y, z);
    }
    for (const [id, e] of this.entities) {
      if (!seen.has(id)) {
        this.game.effects.puff(e.obj.position, 10, e.type === 1 ? 0.6 : 0.95, e.type === 1 ? 0.45 : 0.65, e.type === 1 ? 0.3 : 0.2);
        this.scene.remove(e.obj);
        this.entities.delete(id);
      }
    }
    if (this.items) {
      const off = new Set(m.bx);
      track.boxes.forEach((b) => this.world.setBoxActive(b.id, !off.has(b.id)));
    }
  }

  onItem(item) {
    this.item = item;
    this.itemUses = item === 'triple' ? 3 : 1;
    this.roulette = 1.1;
  }

  onHit(kind, by) {
    const k = this.k;
    if (kind === 'missile') {
      k.spin = 1.25; k.drift = 0; k.driftCharge = 0; k.driftAngle = 0; k.boost = 0;
      k.r += Math.random() < 0.5 ? 6 : -6; // a real spin
      sound.play('hit');
      this.addShake(0.6);
      this.controls.rumble(0.9, 350);
      this.hud.flash(by ? `Hit by ${by}'s pinecone` : 'Hit!');
    } else if (kind === 'woodpecker') {
      k.spin = 1.25; k.drift = 0; k.driftCharge = 0; k.driftAngle = 0; k.boost = 0;
      k.r += Math.random() < 0.5 ? 6 : -6;
      sound.play('hit');
      this.addShake(0.6);
      this.controls.rumble(0.9, 350);
      this.hud.flash(by ? `${by}'s woodpecker got you` : 'Pecked!');
    } else if (kind === 'storm') {
      k.slow = 1.3;
      sound.play('rustle');
      this.hud.flash(by ? `Caught in ${by}'s pine storm` : 'Pine storm!');
      for (let i = 0; i < 14; i++) this.game.effects.dust(k, 0.35, 0.55, 0.25, 1);
    } else if (kind === 'sap') {
      k.slow = 1.9;
      sound.play('slowed');
      this.hud.flash('Stuck in sap');
      for (let i = 0; i < 12; i++) this.game.effects.dust(k, 0.9, 0.55, 0.15, 0.8);
    }
  }

  onFx(m) {
    const r = this.racers.get(m.rid);
    if (!r) return;
    const p = r.isYou ? this.k : r.vis;
    if (!p) return;
    if (m.kind === 'hit') {
      if (m.by === this.info.you && m.rid !== this.info.you) this.stats.itemHits++;
      this.game.effects.burst(p, 1.6, 1.4, 0.4, 26, 8);
    } else if (m.kind === 'shieldPop') {
      this.game.effects.burst(p, 1.2, 0.7, 0.3, 30, 10);
      sound.play('shieldPop');
      if (r.isYou) this.hud.flash('Shield blocked it');
    } else if (m.kind === 'use' && !r.isYou) {
      if (m.item === 'shield') this.game.effects.puff(p, 8, 0.8, 0.6, 0.4);
    }
  }

  onSomeoneFinished(m) {
    if (m.rid === this.info.you) return;
    const r = this.racers.get(m.rid);
    if (r && !r.bot) this.hud.feed(`${m.name} finished ${['', '1st', '2nd', '3rd'][m.place] || m.place + 'th'}`);
  }

  // ------------------------------------------------------------------
  // main update
  // ------------------------------------------------------------------
  update(dt) {
    this.time += dt;
    const ctl = this.controls;
    ctl.poll();
    if (this.photo) {
      // photo mode: the world holds still while you move the camera
      if (ctl.took('pause')) this.exitPhoto();
      ctl.endFrame();
      if (!this.net) this.pauseOffset += dt * 1000;
      else if (!this.local) { this.stepLocal(dt, this.raceTime() < 0); this.updateRemote(dt); }
      this.updateVisuals(0);
      this.updatePhotoCamera(dt);
      return;
    }
    // (not while a menu is open on top of the pause screen)
    if (ctl.took('pause') && !(this.opts.menuOpen && this.opts.menuOpen())) this.togglePause();
    if (this.paused) {
      ctl.endFrame();
      if (!this.net) this.pauseOffset += dt * 1000;
      else if (!this.local) this.stepLocal(dt, this.raceTime() < 0); // online: the race goes on, your car coasts
      if (!this.local) this.updateRemote(dt);
      this.updateVisuals(0);
      this.updateCamera(dt * 0.0001);
      return;
    }
    if (ctl.took('camera')) this.cycleCamera();

    const rt = this.raceTime();
    // countdown
    if (!this.freeDrive && rt < 0) {
      const secs = Math.ceil(-rt / 1000);
      if (rt > -COUNTDOWN_MS) {
        if (secs !== this.lastCount) {
          this.lastCount = secs;
          sound.play('beep');
          this.world.setStartLights(4 - secs);
          this.hud.countdown(String(secs));
        }
      } else this.hud.countdown(null, -rt - COUNTDOWN_MS);
      // rocket start: first press of the throttle in the sweet spot
      const thr = ctl.drive().up;
      if (thr && this.rocket.firstPress == null) this.rocket.firstPress = rt;
      if (!thr && rt < -1300) this.rocket.firstPress = null;
    } else if (!this.started) {
      this.started = true;
      this.world.setStartLights('go');
      this.hud.countdown('GO');
      sound.play('go');
      sound.music('race', { track: track.id });
      const fp = this.rocket.firstPress;
      if (fp != null && fp > -1300 && fp < -500 && ctl.drive().up) {
        this.k.boost = 1.1; this.k.boostPow = 1;
        this.turboLevel = 0;
        sound.play('boost');
        this.hud.turbo(0, 'Rocket start');
      }
      this.lapStart = 0;
      setTimeout(() => this.world.setStartLights(0), 3000);
    }

    this.stepLocal(dt, !this.freeDrive && rt < 0);
    if (this.tutorial) this.updateTutorial(dt);
    this.updateRemote(dt);
    this.updateItems(dt);
    this.updateVisuals(dt);
    this.updateCamera(dt);
    this.updateHud(rt);
    ctl.endFrame();
  }

  stepLocal(dt, frozen) {
    const k = this.k;
    const ctl = this.controls;
    let input = this.paused ? { up: false, down: false, left: false, right: false, drift: false } : ctl.drive();
    if (this.finished) input = autoInput(k);
    this.lastInput = input;
    this.lookBack = !this.paused && ctl.lookBack();

    if (!frozen && !this.paused && ctl.took('reset') && !this.finished) this.respawn();

    if (frozen) {
      // engine revs on the grid
      sound.engine(input.up ? 0.3 : 0, input.up, false, false, 0, 'road');
      return;
    }
    const prevCp = k.cp;
    this.acc = (this.acc || 0) + Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      stepKart(k, input, STEP, track, this.phys);
      // bump into other cars
      for (const r of this.racers.values()) {
        if (r.isYou || r.gone || !r.vis) continue;
        const v = r.vis;
        const other = { x: v.x, y: v.y, z: v.z, vx: Math.sin(v.yaw) * v.speed, vz: Math.cos(v.yaw) * v.speed, car: r.car };
        if (collideKarts(k, other, true) && this.time - (this.lastBump || 0) > 0.3) {
          this.lastBump = this.time;
          sound.play('bump');
          this.controls.rumble(0.35, 100);
          this.game.effects.burst({ x: (k.x + v.x) / 2, y: k.y, z: (k.z + v.z) / 2 }, 1.4, 1.2, 0.8, 6, 5);
        }
      }
      if (!this.finished && updateLap(k, track)) this.onLap();
    }
    if (k.cp !== prevCp && !this.finished) this.onSector(prevCp, k.cp);
    if (this.ghostRec) this.recordGhost();
    this.odometer += Math.abs(k.speed) * dt;
    if (k.drift) this.stats.driftTime += dt;
    // events from physics
    for (const ev of k.ev) {
      if (ev === 'boost') { sound.play('boost'); this.addShake(0.15); this.turboLevel = 0; this.hud.turbo(0); }
      else if (ev === 'pad') { sound.play('pad'); this.turboLevel = 0; this.me.model.setFlame(0); this.hud.turbo(0, 'Boost pad'); this.fovKick = Math.max(this.fovKick, 5); }
      else if (ev === 'land') { sound.play('land'); this.game.effects.puff(k, 8, 0.85, 0.8, 0.7); this.addShake(0.2); this.controls.rumble(0.3, 90); }
      else if (ev === 'spinout') this.hud.flash('Spun out');
      else if (ev === 'driftStart') this.onDriftStart();
      else if (ev === 'driftEnd') { /* released too early: no boost */ }
      else if (ev.type === 'miniturbo') this.onMiniTurbo(ev.level);
      else if (ev.type === 'break') this.onBreak(ev.obj);
      else if (ev.type === 'crash') {
        sound.play(ev.power > 12 ? 'crash' : 'wall');
        this.addShake(Math.min(0.7, ev.power * 0.03));
        this.controls.rumble(Math.min(1, ev.power * 0.05), 160);
        if (ev.power > 8) this.game.effects.burst(k, 1.5, 1.2, 0.8, Math.min(30, ev.power * 1.5), 6);
      }
    }
    k.ev.length = 0;
    if (k.y < -15) this.respawn();
    // fell in the water: you get fished out
    if (k.surface === 'water') {
      this.waterT += dt;
      if (Math.random() < 0.5) this.game.effects.puff(k, 1, 0.85, 0.92, 1.0);
      if (this.waterT > 1.4) { this.hud.flash('Splash! Back to the road'); this.respawn(); }
    } else this.waterT = 0;

    const st = CARS[k.car];
    const lvl = k.drift ? driftLevel(k.driftCharge) : 0;
    if (lvl > this.prevLevel) { sound.play('driftLevel'); this.hud.driftLevelPop(lvl); this.controls.rumble(0.15 + lvl * 0.1, 60); }
    this.prevLevel = lvl;
    sound.engine(Math.abs(k.speed) / st.maxSpeed, input.up, k.boost > 0, k.skid > 0.25 && k.onGround, lvl, k.surface, k.skid);

    // wrong way
    const fwdDot = k.vx * M.tx[k.mainIdx] + k.vz * M.tz[k.mainIdx];
    if (fwdDot < -6 && !this.finished) this.wrongWay += dt; else this.wrongWay = Math.max(0, this.wrongWay - dt * 2);

    // send state
    if (this.net) {
      this.sendAcc += dt;
      if (this.sendAcc >= 0.05) {
        this.sendAcc = 0;
        this.net.send({
          t: 's', x: +k.x.toFixed(2), y: +k.y.toFixed(2), z: +k.z.toFixed(2), yaw: +k.yaw.toFixed(3),
          vx: +k.vx.toFixed(2), vz: +k.vz.toFixed(2), spd: +k.speed.toFixed(1), dr: k.drift, dl: lvl,
          b: k.boost > 0 ? 1 : 0, sp: k.spin > 0 ? 1 : 0, air: k.onGround ? 0 : 1, st: +k.steer.toFixed(2),
          lap: k.lap, cp: k.cp, pr: +k.prog.toFixed(4), mi: k.mainIdx, sk: +k.skid.toFixed(2),
        });
      }
    }
  }

  onDriftStart() {
    this.me.model.hop();
    sound.play('driftStart');
  }

  // Let go of a charged drift: the bigger the charge, the bigger the turbo
  onMiniTurbo(level) {
    this.stats.turbos[level] = (this.stats.turbos[level] || 0) + 1;
    if (this.tutorial) this.tutorial.turbo = Math.max(this.tutorial.turbo || 0, level);
    const k = this.k;
    this.turboLevel = level;
    this.me.model.setFlame(level);
    sound.turbo(level);
    this.hud.turbo(level);
    if (settings.get('speedFx')) this.fovKick = Math.max(this.fovKick, [0, 6, 9, 13][level]);
    this.addShake([0, 0.12, 0.2, 0.3][level]);
    this.controls.rumble([0, 0.35, 0.55, 0.8][level], 140 + level * 60);
    const model = this.me.model;
    model.worldPoint(model.exhaust, _v);
    _v2.set(-Math.sin(k.yaw), 0, -Math.cos(k.yaw));
    this.game.effects.turboBurst(_v, _v2, level);
  }

  // Passing a sector: checkpoints every quarter lap show your split
  onSector(prev, cp) {
    const passed = cp - 1; // the sector we just reached
    const idx = CHECKPOINTS.indexOf(passed);
    if (idx < 0) return;
    const lapT = this.raceTime() - this.lapStart;
    this.splits[idx] = lapT;
    if (!settings.get('showSplits')) return;
    const ref = this.bestSplits ? this.bestSplits[idx] : null;
    this.hud.split(`Checkpoint ${idx + 1}`, lapT, ref != null ? lapT - ref : null);
    sound.play('split');
  }

  respawn() {
    const k = this.k;
    this.game.effects.puff(k, 16);
    placeKart(k, track.respawnPoint(k.mainIdx), track, this.phys);
    k.spin = 0;
    this.game.skids.last.clear();
    this.game.effects.puff(k, 16);
    this.cam.init = false;
  }

  onLap() {
    const k = this.k;
    const rt = this.raceTime();
    const lapTime = rt - this.lapStart;
    this.lapStart = rt;
    this.lapTimes.push(lapTime);
    const prevBest = this.bestLap;
    const isBest = this.bestLap == null || lapTime < this.bestLap;
    if (isBest) { this.bestLap = lapTime; this.bestSplits = [...this.splits]; }
    if (this.ghostRec) this.ghostLapDone(lapTime);
    this.splits = [];
    if (settings.get('showSplits') && prevBest != null) this.hud.split(isBest ? 'Best lap' : 'Lap', lapTime, lapTime - prevBest);
    if (this.freeDrive) {
      sound.play('lap');
      this.hud.banner(`Lap ${k.lap}`, isBest && prevBest != null ? 'New best lap' : null);
      return;
    }
    if (k.lap >= this.info.laps) {
      this.finish(rt);
    } else if (k.lap === this.info.laps - 1) {
      sound.play('finalLap');
      sound.music('race', { track: track.id, final: true });
      sound.jingle('final-lap');
      this.hud.banner('Final lap');
    } else {
      sound.play('lap');
      this.hud.banner(`Lap ${k.lap + 1}`);
    }
  }

  finish(rt) {
    this.finished = true;
    const place = this.myPlace();
    const field = this.timeTrial ? 1 : this.info.racers.length;
    sound.music('finish', { result: place === 1 && field > 1 ? 'best' : place <= Math.max(3, Math.ceil(field / 2)) ? 'good' : 'bad' });
    this.hud.finish(this.timeTrial ? null : place, rt, this.bestLap, this.timeTrial ? null : this.info.racers.length);
    if (this.net) this.net.send({ t: 'finish', total: Math.round(rt), best: Math.round(this.bestLap) });
    if (this.opts.onFinished) this.opts.onFinished({ total: rt, bestLap: this.bestLap, laps: this.lapTimes, place });
    if (this.opts.onStats) {
      this.opts.onStats({
        kind: this.timeTrial ? 'tt' : this.local ? 'offline' : 'online', track: track.id, car: this.k.car,
        place, field: this.timeTrial ? 1 : this.info.racers.length, bestLap: this.bestLap ? Math.round(this.bestLap) : null,
        ...this.stats, driftTime: Math.round(this.stats.driftTime),
      });
    }
  }

  myPlace() {
    if (this.timeTrial) return 1;
    const idx = this.order.indexOf(this.info.you);
    if (idx >= 0) return idx + 1;
    return 1;
  }

  // ------------------------------------------------------------------
  // other cars
  // ------------------------------------------------------------------
  updateRemote() {
    if (!this.net) return;
    const renderT = this.net.serverNow() - INTERP_DELAY;
    for (const r of this.racers.values()) {
      if (r.isYou || !r.buf.length || r.gone) continue;
      const b = r.buf;
      let a = null, c = null;
      for (let i = b.length - 1; i >= 0; i--) {
        if (b[i].t <= renderT) { a = b[i]; c = b[i + 1] || null; break; }
      }
      const v = r.vis;
      if (!a) { a = b[0]; c = null; }
      let x, y, z, yaw, vy = 0;
      if (c) {
        const f = (renderT - a.t) / Math.max(1, c.t - a.t);
        x = a.x + (c.x - a.x) * f; y = a.y + (c.y - a.y) * f; z = a.z + (c.z - a.z) * f;
        yaw = a.yaw + wrapAngle(c.yaw - a.yaw) * f;
        vy = ((c.y - a.y) / Math.max(1, c.t - a.t)) * 1000;
      } else {
        // extrapolate a little
        const ex = Math.min(0.2, (renderT - a.t) / 1000);
        x = a.x + Math.sin(a.yaw) * a.speed * ex; z = a.z + Math.cos(a.yaw) * a.speed * ex; y = a.y; yaw = a.yaw;
      }
      v.x = x; v.y = y; v.z = z; v.yaw = yaw; v.vy = vy;
      v.speed = a.speed; v.steer = a.steer; v.drift = a.drift; v.dl = a.dl;
      v.boost = a.f & 1; v.spin = a.f & 2; v.shield = a.f & 4; v.air = a.f & 16; v.lap = a.lap;
      v.finished = a.f & 8; v.skid = a.sk;
    }
  }

  updateItems(dt) {
    const k = this.k;
    if (this.roulette > 0) {
      this.roulette -= dt;
      if (Math.floor(this.roulette * 14) !== Math.floor((this.roulette + dt) * 14)) sound.play('tick');
      if (this.roulette <= 0) sound.play('item');
    }
    this.pendingPick = Math.max(0, this.pendingPick - dt);
    if (!this.items || this.finished) return;
    if (this.controls.took('item') && this.item && this.roulette <= 0 && this.raceTime() > 0) {
      const it = this.item;
      if (it === 'triple' && (this.itemUses = (this.itemUses || 3) - 1) > 0) { /* still holding some */ } else this.item = null;
      this.net.send({ t: 'use' });
      if (it === 'storm') { sound.play('rustle'); this.hud.flash('Pine storm! Everyone ahead slows down'); }
      if (it === 'woodpecker') sound.play('missile');
      if (it === 'acorn' || it === 'triple') { k.boost = Math.max(k.boost, 1.3); k.boostPow = 1; this.turboLevel = 0; this.me.model.setFlame(0); sound.play('boost'); this.addShake(0.2); this.fovKick = Math.max(this.fovKick, 7); }
      else if (it === 'shield') { sound.play('shield'); this.shieldOn = true; }
      else if (it === 'sap') sound.play('sap');
    }
    // pick up boxes
    if (!this.item && this.roulette <= 0 && this.pendingPick <= 0) {
      for (const b of track.boxes) {
        const mesh = this.world.boxes.meshes[b.id];
        if (!mesh.userData.active) continue;
        if (Math.abs(b.x - k.x) < 2.6 && Math.abs(b.z - k.z) < 2.6 && Math.abs(b.y - 1.3 - k.y) < 3) {
          this.net.send({ t: 'pick', id: b.id });
          this.world.setBoxActive(b.id, false);
          this.game.effects.burst({ x: b.x, y: b.y - 1, z: b.z }, 0.6, 1.2, 1.6, 22, 7);
          sound.play('pickup');
          this.pendingPick = 0.6;
          break;
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // visuals
  // ------------------------------------------------------------------
  updateVisuals(dt) {
    const fx = this.game.effects;
    const t = this.time;
    const k = this.k;
    const me = this.me;
    const lvl = k.drift ? driftLevel(k.driftCharge) : 0;
    const tilt = k.onGround ? groundTilt(k, this.phys) : { pitch: 0, roll: 0 };
    const gb = gearbox(k.speed, CARS[k.car].maxSpeed);
    me.model.update({
      x: k.x, y: k.y, z: k.z, yaw: k.yaw, speed: k.speed, steer: k.steer, boost: k.boost > 0,
      spin: false, air: !k.onGround, shield: this.shieldOn, vy: k.vy, ax: k.ax, ay: k.ay,
      groundPitch: tilt.pitch, groundRoll: tilt.roll, drift: k.drift && k.onGround ? k.drift : 0, rpm: gb.rpm,
    }, dt, t);
    if (dt > 0) this.emitKartFx(me.model, { drift: k.drift && k.onGround, dl: lvl, boost: k.boost > 0, tl: this.turboLevel, speed: k.speed, surface: k.surface, onGround: k.onGround, skid: k.skid }, k, 'me');

    for (const r of this.racers.values()) {
      if (r.isYou || r.gone) continue;
      const v = r.vis;
      r.model.update({ ...v, ay: undefined, spin: false, drift: v.drift && !v.air ? v.drift : 0 }, dt, t); // their spin is already in their real heading
      if (r.model.tag) {
        const d = Math.hypot(v.x - this.cam.pos.x, v.z - this.cam.pos.z);
        r.model.tag.visible = d < 140 && d > 4;
        r.model.tag.material.opacity = Math.min(1, (140 - d) / 40);
      }
      if (dt <= 0) continue;
      if (v.spin && !r.lastSpin) fx.burst(v, 1.6, 1.4, 0.4, 20, 7);
      r.lastSpin = !!v.spin;
      // their drift hop and mini-turbo
      if (v.drift && !r.prevDrift) r.model.hop(0.8);
      if (!v.drift && r.prevDrift && r.prevDl > 0) {
        r.turbo = r.prevDl;
        r.model.setFlame(r.prevDl);
        r.model.worldPoint(r.model.exhaust, _v);
        _v2.set(-Math.sin(v.yaw), 0, -Math.cos(v.yaw));
        fx.turboBurst(_v, _v2, r.prevDl);
      }
      if (!v.boost) r.turbo = 0;
      r.prevDrift = v.drift; r.prevDl = v.dl;
      // only bother with particles for cars near the camera
      if (Math.abs(v.x - this.cam.pos.x) + Math.abs(v.z - this.cam.pos.z) < 120) {
        this.emitKartFx(r.model, { drift: v.drift && !v.air, dl: v.dl, boost: v.boost, tl: r.turbo || 0, speed: v.speed, surface: 'road', onGround: !v.air, skid: v.skid || 0 }, v, 'r' + r.rid);
      }
    }
    if (dt <= 0) return;
    // entities ease toward their latest position
    for (const e of this.entities.values()) {
      e.obj.position.lerp(e.target, Math.min(1, dt * 12));
      if (e.type === 3) {
        // the woodpecker flaps along
        _v.subVectors(e.target, e.prev);
        if (_v.lengthSq() > 0.001) e.obj.rotation.y = Math.atan2(_v.x, _v.z);
        const flap = Math.sin(this.time * 30) * 0.7;
        if (e.obj.userData.wings) { e.obj.userData.wings[0].rotation.z = flap; e.obj.userData.wings[1].rotation.z = -flap; }
      }
      if (e.type === 1) {
        _v.subVectors(e.target, e.prev);
        if (_v.lengthSq() > 0.001) e.obj.rotation.y = Math.atan2(_v.x, _v.z);
        e.obj.rotation.z += dt * 12;
        fx.sparks.spawn(e.obj.position.x, e.obj.position.y, e.obj.position.z, (Math.random() - 0.5), 1, (Math.random() - 0.5), 0.35, 0.8, 1.4, 0.7, 0.2, 1, 0, 2, 2);
      }
    }
    this.updateGhost();
    // chimney smoke
    this.chimneyAcc = (this.chimneyAcc || 0) + dt;
    if (this.chimneyAcc > 0.18) { this.chimneyAcc = 0; fx.chimney(this.world.cabin.chimneyTop); }
  }

  emitKartFx(model, s, pos, id) {
    const fx = this.game.effects;
    // tyre marks from both rear wheels
    const skid = s.onGround && (s.surface === 'road' || s.surface === 'bridge' || s.surface === 'boost' || s.surface === 'verge' || s.surface === 'ice' || s.surface === 'snow') ? s.skid : 0;
    const yaw = model.root.rotation.y;
    model.worldPoint(model.rearL, _v); this.game.skids.add(id + 'L', _v, yaw, skid);
    model.worldPoint(model.rearR, _v); this.game.skids.add(id + 'R', _v, yaw, skid);
    if (skid > 0.45 && !s.drift && Math.random() < 0.4) { model.worldPoint(model.rearL, _v); fx.driftSparks(_v, 0, 0); }
    if (s.drift) {
      const dir = s.drift;
      // sparks come off the outside rear wheel mostly, smoke off both
      model.worldPoint(dir > 0 ? model.rearL : model.rearR, _v);
      fx.driftSparks(_v, s.dl, -dir);
      fx.driftSmoke(_v, 1);
      model.worldPoint(dir > 0 ? model.rearR : model.rearL, _v3);
      if (Math.random() < 0.5) fx.driftSparks(_v3, s.dl, -dir);
      fx.driftSmoke(_v3, 0.6);
    }
    if (s.boost) {
      model.worldPoint(model.exhaust, _v);
      _v2.set(-Math.sin(model.root.rotation.y), 0, -Math.cos(model.root.rotation.y));
      fx.boostEmbers(_v, _v2);
      // glowing trails from both rear wheels in the colour of the turbo
      model.worldPoint(model.rearL, _v); fx.boostTrail(_v, s.tl);
      model.worldPoint(model.rearR, _v); fx.boostTrail(_v, s.tl);
    }
    if (s.onGround && Math.abs(s.speed) > 8 && (s.surface === 'verge' || s.surface === 'dirt' || s.surface === 'grass' || s.surface === 'snow' || s.surface === 'deepsnow' || s.surface === 'sand') && Math.random() < 0.6) {
      model.worldPoint(Math.random() < 0.5 ? model.rearL : model.rearR, _v);
      if (s.surface === 'sand' || (s.surface === 'dirt' && track.info.theme === 'desert')) fx.dust(_v, 0.86, 0.68, 0.46, 1.1);
      else if (s.surface === 'dirt') fx.dust(_v, 0.62, 0.48, 0.33);
      else if (s.surface === 'snow' || s.surface === 'deepsnow') fx.dust(_v, 0.95, 0.96, 1.0, 0.8);
      else fx.dust(_v, 0.55, 0.6, 0.35, 0.7);
    }
  }

  // ------------------------------------------------------------------
  // cameras
  // ------------------------------------------------------------------
  cycleCamera() {
    const i = CAMERAS.indexOf(this.camMode);
    this.setCamera(CAMERAS[(i + 1) % CAMERAS.length], true);
  }

  setCamera(mode, announce) {
    if (this.tutorial) this.tutorial.camChanged = true;
    this.camMode = mode;
    this.me.model.setView(mode);
    this.cam.init = false;
    if (announce) this.hud.flash(CAMERA_NAMES[mode]);
  }

  updateCamera(dt) {
    const cam = this.game.camera;
    const k = this.k;
    const c = this.cam;
    const rt = this.raceTime();
    const st = CARS[k.car];
    const model = this.me.model;
    const intro = !this.freeDrive && rt < -COUNTDOWN_MS + 400;
    const mode = intro ? 'chase' : this.camMode;
    const smooth = settings.get('camSmooth'); // 0 stiff .. 1 floaty

    if (mode === 'chase') {
      // the camera swings round towards where the car is actually going when it slides
      const travel = k.yaw + (k.driftAngle || 0) * 0.7;
      const targetYaw = travel + Math.max(-0.5, Math.min(0.5, (k.slip || 0) * 0.45));
      // arcade cars turn quicker, so the camera keeps up a bit faster too
      const follow = (6.5 - smooth * 4) * (this.phys.handling === 'classic' ? 1 : 1.35);
      c.yaw += wrapAngle(targetYaw - c.yaw) * Math.min(1, dt * follow);
      const dist = settings.get('camDistance');
      const back = (this.lookBack ? -7 : 6.7) * dist;
      const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
      const height = (2.75 + (this.lookBack ? 0.3 : 0)) * (0.75 + dist * 0.25);
      _v.set(k.x - fx * back, k.y + height, k.z - fz * back);
      _v2.set(k.x + fx * (this.lookBack ? -4 : 4), k.y + 1.3, k.z + fz * (this.lookBack ? -4 : 4));

      // intro fly-around before the countdown
      if (intro) {
        const left = (-rt - COUNTDOWN_MS + 400) / 1000; // seconds until settle
        const a = k.yaw + Math.PI * 0.85 - (4.5 - left) * 0.55;
        const rad = 9 + left * 2.2;
        const blend = Math.min(1, left / 1.2);
        _v.lerp(_v3.set(k.x + Math.sin(a) * rad, k.y + 2.6 + left * 0.9, k.z + Math.cos(a) * rad), blend);
        _v2.set(k.x, k.y + 1.0, k.z);
      }

      // keep the camera above ramps and hills
      this.camQ = this.camQ || { hm: -1, hs: -1 };
      const ground = track.query(_v.x, _v.z, this.camQ, this.phys).h;
      if (_v.y < ground + 1.6) _v.y = ground + 1.6;
      if (!c.init) { c.pos.copy(_v); c.look.copy(_v2); c.init = true; c.yaw = k.yaw; }
      const lerpPos = this.lookBack ? 1 : Math.min(1, dt * (14 - smooth * 8));
      c.pos.lerp(_v, lerpPos);
      c.pos.y += (_v.y - c.pos.y) * Math.min(1, dt * 6);
      c.look.lerp(_v2, Math.min(1, dt * 14));
      cam.position.copy(c.pos);
      if (cam.near !== 0.3) { cam.near = 0.3; cam.updateProjectionMatrix(); }
    } else {
      // hood and cockpit: fixed to the car, so you feel every lean and bump
      const spot = model.camSpots()[mode];
      model.root.updateMatrixWorld(true);
      _v.set(spot[0], spot[1], spot[2]);
      model.body.localToWorld(_v);
      const ahead = this.lookBack ? -30 : 30;
      _v2.set(spot[0], spot[1] - 0.25, spot[2] + ahead);
      model.body.localToWorld(_v2);
      if (this.lookBack) { _v.y += 0.2; }
      if (!c.init) { c.pos.copy(_v); c.look.copy(_v2); c.init = true; c.yaw = k.yaw; }
      c.pos.copy(_v);
      c.look.lerp(_v2, Math.min(1, dt * (30 - smooth * 18)));
      cam.position.copy(c.pos);
      if (cam.near !== 0.08) { cam.near = 0.08; cam.updateProjectionMatrix(); }
    }
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt);
      const s = this.shake * (mode === 'chase' ? 0.6 : 0.12);
      cam.position.x += (Math.random() - 0.5) * s; cam.position.y += (Math.random() - 0.5) * s; cam.position.z += (Math.random() - 0.5) * s;
    }
    cam.lookAt(c.look);
    const spd = Math.abs(k.speed) / st.maxSpeed;
    this.fovKick = Math.max(0, this.fovKick - dt * 9);
    const base = settings.get('fov');
    const speedFx = settings.get('speedFx');
    const targetFov = base - 2 + (speedFx ? Math.min(1.3, spd) * 8 + (k.boost > 0 ? 4 : 0) + this.fovKick : 0) - (mode !== 'chase' ? 4 : 0);
    c.fov += (targetFov - c.fov) * Math.min(1, dt * 5);
    if (Math.abs(cam.fov - c.fov) > 0.01) { cam.fov = c.fov; cam.updateProjectionMatrix(); }
    this.game.focus.set(k.x, k.y, k.z);
  }

  updateHud(rt) {
    const k = this.k;
    let place = this.myPlace();
    if (this.timeTrial) place = null;
    const lapNow = this.freeDrive ? k.lap + 1 : Math.min(this.info.laps, k.lap + 1);
    const lapT = rt - this.lapStart;
    // standings for the side list
    let standings = null;
    if (!this.timeTrial && this.order.length) {
      standings = this.order.map((rid) => {
        const r = this.racers.get(rid);
        return r ? { name: r.name, color: r.color, you: r.isYou, bot: r.bot, gone: r.gone } : null;
      }).filter(Boolean);
    }
    const dots = [];
    for (const r of this.racers.values()) {
      if (r.gone) continue;
      const p = r.isYou ? k : r.vis;
      dots.push({ x: p.x, z: p.z, color: r.color, you: r.isYou, yaw: p.yaw });
    }
    const ents = [...this.entities.values()].map((e) => ({ x: e.obj.position.x, z: e.obj.position.z, type: e.type }));
    const st = CARS[k.car];
    const gb = gearbox(k.speed, st.maxSpeed, this.controls.drive().up);
    this.hud.update({
      place, total: this.info.racers.length, lap: lapNow, laps: this.info.laps, freeDrive: this.freeDrive,
      time: Math.max(0, rt), lapTime: Math.max(0, lapT), bestLap: this.bestLap,
      speed: Math.abs(k.speed), gear: gb.gear, rpm: gb.rpm, boost: k.boost > 0, turboLevel: this.turboLevel,
      item: this.item, itemUses: this.itemUses, roulette: this.roulette, wrongWay: this.wrongWay > 1.2,
      drift: k.drift ? driftLevel(k.driftCharge) : -1, driftCharge: k.driftCharge,
      standings, dots, ents, finished: this.finished, started: rt >= 0,
      odometer: this.odometer, usingPad: this.controls.usingPad, usingTouch: this.controls.usingTouch,
    });
  }

  // ------------------------------------------------------------------
  // photo mode
  // ------------------------------------------------------------------
  enterPhoto() {
    if (this.photo) return;
    const k = this.k;
    const cam = this.game.camera;
    const dx = cam.position.x - k.x, dz = cam.position.z - k.z;
    this.photo = {
      yaw: Math.atan2(dx, dz), pitch: 0.28, dist: Math.max(5, Math.min(14, Math.hypot(dx, dz))), height: 0.8, fov: cam.fov,
      drag: null,
    };
    const p = this.photo, canvas = this.game.canvas;
    p.down = (e) => { p.drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); };
    p.move = (e) => {
      if (!p.drag) return;
      p.yaw -= (e.clientX - p.drag.x) * 0.008;
      p.pitch = Math.max(-0.15, Math.min(1.35, p.pitch + (e.clientY - p.drag.y) * 0.006));
      p.drag = { x: e.clientX, y: e.clientY };
    };
    p.up = () => { p.drag = null; };
    p.wheel = (e) => { p.dist = Math.max(2.5, Math.min(30, p.dist * (e.deltaY > 0 ? 1.1 : 0.9))); };
    canvas.addEventListener('pointerdown', p.down);
    canvas.addEventListener('pointermove', p.move);
    canvas.addEventListener('pointerup', p.up);
    canvas.addEventListener('wheel', p.wheel, { passive: true });
    if (this.opts.onPhoto) this.opts.onPhoto(true);
  }

  exitPhoto() {
    const p = this.photo;
    if (!p) return;
    const canvas = this.game.canvas;
    canvas.removeEventListener('pointerdown', p.down);
    canvas.removeEventListener('pointermove', p.move);
    canvas.removeEventListener('pointerup', p.up);
    canvas.removeEventListener('wheel', p.wheel);
    this.photo = null;
    this.cam.init = false;
    if (this.opts.onPhoto) this.opts.onPhoto(false);
  }

  updatePhotoCamera(dt) {
    const p = this.photo, k = this.k, cam = this.game.camera;
    // a controller can turn the camera too
    const pad = this.controls.pad;
    if (pad) {
      const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
      if (Math.abs(ax) > 0.15) p.yaw -= ax * dt * 1.8;
      if (Math.abs(ay) > 0.15) p.pitch = Math.max(-0.15, Math.min(1.35, p.pitch + ay * dt * 1.2));
    }
    const cx = k.x, cy = k.y + p.height, cz = k.z;
    let x = cx + Math.sin(p.yaw) * Math.cos(p.pitch) * p.dist;
    let z = cz + Math.cos(p.yaw) * Math.cos(p.pitch) * p.dist;
    let y = cy + Math.sin(p.pitch) * p.dist;
    // never below the ground
    this.camQ = this.camQ || { hm: -1, hs: -1 };
    const ground = track.query(x, z, this.camQ, this.phys).h;
    if (y < ground + 0.4) y = ground + 0.4;
    cam.position.set(x, y, z);
    cam.lookAt(cx, cy, cz);
    if (cam.near !== 0.1) cam.near = 0.1;
    cam.fov = p.fov; cam.updateProjectionMatrix();
    this.game.focus.set(k.x, k.y, k.z);
  }

  // Render one frame and hand back a PNG of it
  photoPNG() {
    const g = this.game;
    if (g.composer) { g.renderPass.scene = g.scene; g.composer.render(0); } else g.renderer.render(g.scene, g.camera);
    return g.canvas.toDataURL('image/png');
  }

  // ------------------------------------------------------------------
  // tutorial: one thing at a time, each step done when you've really done it
  // ------------------------------------------------------------------
  startTutorial() {
    const kb = (a) => keyName(settings.get('bindings')[a][0]);
    const pad = () => this.controls.usingPad;
    const tch = () => this.controls.usingTouch;
    const k = this.k;
    this.tutorial = { i: -1, t: 0, steer: 0, brake: 0, drift: 0, turbo: 0, camChanged: false };
    this.tutorialSteps = [
      { text: () => tch() ? (settings.get('touchAutoGas') ? 'The car accelerates by itself. Let it build up speed.' : 'Hold GAS to accelerate.') : pad() ? 'Squeeze RT to accelerate.' : `Hold ${kb('throttle')} to accelerate.`, done: () => k.speed > 14 },
      { text: () => tch() ? 'Steer: put your left thumb down and slide it left or right. Follow the road.' : pad() ? 'Steer with the left stick.' : `Steer with ${kb('left')} and ${kb('right')}. Follow the road.`, done: (T, dt) => (T.steer += Math.abs(k.steer) > 0.4 ? dt : 0) > 1.2 },
      { text: () => tch() ? 'Hold BRAKE to slow down.' : pad() ? 'Slow down with LT.' : `Brake with ${kb('brake')}.`, done: (T, dt) => (T.brake += this.lastInput && this.lastInput.down && k.speed > 4 ? dt : 0) > 0.5 },
      { text: () => `Drift: hold ${tch() ? 'DRIFT' : pad() ? 'RB' : kb('drift')} and steer, at speed. The car slides sideways.`, done: (T, dt) => (T.drift += k.drift ? dt : 0) > 1.0 },
      { text: () => 'Keep holding the drift. Blue sparks, then orange, then purple: the longer the drift, the bigger the boost.', done: () => k.drift && driftLevel(k.driftCharge) >= 2 },
      { text: () => `Now let go of ${tch() ? 'DRIFT' : pad() ? 'RB' : kb('drift')}: that fires a mini-turbo.`, done: (T) => T.turbo >= 1 },
      { text: () => `${tch() ? 'Tap 🎥' : `Press ${pad() ? 'Y' : kb('camera')}`} to change the camera. Try them all, then pick your favourite.`, done: (T) => T.camChanged },
      { text: () => `Stuck or off the track? ${tch() ? 'The ↺ button' : pad() ? 'The View button' : kb('reset')} puts you back on the road. In races, drive through the item boxes and use items with ${tch() ? 'ITEM' : pad() ? 'X' : kb('item')}.`, done: (T) => T.t > 6 },
    ];
    this.nextTutorialStep();
  }

  nextTutorialStep() {
    const T = this.tutorial;
    T.i++;
    T.t = 0;
    if (T.i >= this.tutorialSteps.length) {
      T.finished = true;
      this.hud.tutorial(null);
      this.hud.banner('Tutorial done', 'You are ready to race');
      sound.play('finalLap');
      if (this.opts.onTutorialDone) this.opts.onTutorialDone();
      this.tutorial = null;
      return;
    }
    if (T.i > 0) sound.play('lap');
    this.hud.tutorial({ step: T.i + 1, of: this.tutorialSteps.length, text: this.tutorialSteps[T.i].text() });
  }

  updateTutorial(dt) {
    const T = this.tutorial;
    T.t += dt;
    const step = this.tutorialSteps[T.i];
    // refresh the text now and then (keyboard <-> controller hints)
    if (Math.floor(T.t * 2) !== Math.floor((T.t - dt) * 2)) this.hud.tutorial({ step: T.i + 1, of: this.tutorialSteps.length, text: step.text() });
    if (T.t > 0.6 && step.done(T, dt)) this.nextTutorialStep();
  }

  setPaused(p) {
    if (p === this.paused) return;
    if (this.finished && p) return;
    this.paused = p;
    if (this.local) this.net.setPaused(p);
    if (p) sound.engine(0, false, false, false, 0, 'road');
    this.hud.pause(p, { online: !!this.net && !this.local });
    if (this.opts.onPause) this.opts.onPause(p);
  }

  togglePause() { this.setPaused(!this.paused); }

  // ------------------------------------------------------------------
  // ghost (Time Trial)
  // ------------------------------------------------------------------
  ghostKey() { return 'pr_ghost_' + track.id; }

  setupGhost() {
    this.ghostRec = [];
    this.ghostNext = 0;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(this.ghostKey()) || 'null'); } catch { /* none */ }
    if (saved && Array.isArray(saved.pts) && saved.pts.length > 50) this.loadGhost(saved);
  }

  loadGhost(saved) {
    if (this.ghostModel) { this.scene.remove(this.ghostModel.root); this.ghostModel.dispose(); }
    this.ghostData = saved;
    const m = new KartModel(saved.car, saved.color || '#9fd8ff');
    // see-through, glowing a little, no shadow
    m.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false; o.receiveShadow = false;
      o.material = o.material.clone();
      o.material.transparent = true;
      o.material.opacity = 0.38;
      o.material.depthWrite = false;
      if (o.material.emissive) { o.material.emissive.set('#3a6f9a'); o.material.emissiveIntensity = 0.5; }
    });
    m.root.visible = false;
    this.scene.add(m.root);
    this.ghostModel = m;
  }

  // a sample every 1/20 s of the lap: time, position, heading
  recordGhost() {
    const t = this.raceTime() - this.lapStart;
    const last = this.ghostRec.length ? this.ghostRec[this.ghostRec.length - 5] : -1;
    if (t < 0 || t - last < 50) return;
    const k = this.k;
    this.ghostRec.push(Math.round(t), +k.x.toFixed(2), +k.y.toFixed(2), +k.z.toFixed(2), +k.yaw.toFixed(3));
  }

  ghostLapDone(lapTime) {
    const best = this.ghostData ? this.ghostData.lap : Infinity;
    if (lapTime < best && this.ghostRec.length > 50) {
      const g = { lap: Math.round(lapTime), car: this.k.car, color: this.me.color, pts: this.ghostRec };
      try { localStorage.setItem(this.ghostKey(), JSON.stringify(g)); } catch { /* storage full */ }
      this.loadGhost(g);
      if (best < Infinity) this.hud.flash('New ghost: your best lap');
    }
    this.ghostRec = [];
    this.ghostNext = 0;
  }

  updateGhost() {
    const m = this.ghostModel, gd = this.ghostData;
    if (!m) return;
    const t = this.raceTime() - this.lapStart;
    const p = gd.pts, n = p.length / 5;
    if (!this.started || this.finished || t < 0 || t > p[(n - 1) * 5]) { m.root.visible = false; return; }
    let i = this.ghostNext || 0;
    if (i > 0 && p[i * 5] > t) i = 0; // a new lap started
    while (i < n - 2 && p[(i + 1) * 5] <= t) i++;
    this.ghostNext = i;
    const a = i * 5, b = (i + 1) * 5;
    const f = Math.max(0, Math.min(1, (t - p[a]) / Math.max(1, p[b] - p[a])));
    let dyaw = p[b + 4] - p[a + 4];
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    m.root.visible = true;
    const speed = Math.hypot(p[b + 1] - p[a + 1], p[b + 3] - p[a + 3]) / Math.max(0.001, (p[b] - p[a]) / 1000);
    m.update({
      x: p[a + 1] + (p[b + 1] - p[a + 1]) * f, y: p[a + 2] + (p[b + 2] - p[a + 2]) * f, z: p[a + 3] + (p[b + 3] - p[a + 3]) * f,
      yaw: p[a + 4] + dyaw * f, speed, steer: 0,
    }, 1 / 60, this.time);
  }

  applyWeather() {
    const W = WEATHER[this.weather];
    this.phys.gripMul = W.grip;
    this.world.setWeather(this.weather);
    sound.ambience(this.weather);
    if (this.weather !== 'clear') setTimeout(() => this.hud.feed(`${W.name}: ${W.desc}`), 600);
    if (this.weather === 'night') for (const e of this.racers.values()) this.addCarLights(e);
  }

  // headlight and tail-light glows on every car, and a real headlight beam on yours
  addCarLights(e) {
    const c = CARS[e.car];
    const glow = getTextures().glow;
    const front = c.a + 0.75, back = c.b + 0.65, side = c.a < 0.8 ? 0.35 : 0.58;
    const head = new THREE.SpriteMaterial({ map: glow, color: '#fff2d6', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.95 });
    const tail = new THREE.SpriteMaterial({ map: glow, color: '#ff2a1a', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.85 });
    for (const sx of [-side, side]) {
      const h = new THREE.Sprite(head); h.position.set(sx, 0.6, front); h.scale.setScalar(1.5); e.model.root.add(h);
      const t = new THREE.Sprite(tail); t.position.set(sx, 0.7, -back); t.scale.setScalar(0.55); e.model.root.add(t);
    }
    if (e.isYou) {
      const spot = new THREE.SpotLight('#fff1d6', 900, 120, 0.6, 0.55, 1.15);
      spot.position.set(0, 1.1, front - 0.4);
      spot.target.position.set(0, -0.5, front + 24);
      e.model.root.add(spot, spot.target);
    }
  }

  dispose() {
    this.world.setWeather('clear');
    sound.ambience(null);
    this.exitPhoto();
    if (this.ghostModel) { this.scene.remove(this.ghostModel.root); this.ghostModel.dispose(); }
    this.controls.dispose();
    if (this.offSettings) this.offSettings();
    if (this.off) this.off.forEach((f) => f());
    for (const r of this.racers.values()) { this.scene.remove(r.model.root); r.model.dispose(); }
    for (const e of this.entities.values()) this.scene.remove(e.obj);
    this.entities.clear();
    this.world.setStartLights(0);
    sound.stopEngine();
    const cam = this.game.camera;
    if (cam.near !== 0.3) { cam.near = 0.3; cam.updateProjectionMatrix(); }
  }
}
