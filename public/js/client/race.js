// One race session: simulation, cameras, items, effects, HUD and online sync.
import * as THREE from 'three';
import { getTrack } from '../shared/tracks.js';
import { makeCar, stepCar, gearbox } from '../shared/physics.js';
import { carStats, CAR_IDS, PAINTS } from '../shared/cars.js';
import { makeBrain, aiInput } from '../shared/ai.js';
import { wrapAngle, clamp, lerp, rng } from '../shared/math.js';
import { buildWorld } from './world.js';
import { buildCar } from './carmesh.js';
import { Hud, fmtTime } from './hud.js';
import { readDrive, rumble, clearPressed } from './input.js';
import { sfx, startEngine, stopEngine, updateEngine, startMusic, stopMusic } from './audio.js';
import { settings } from './settings.js';

const AI_NAMES = ['Fern', 'Juniper', 'Birch', 'Cedar', 'Aspen', 'Rowan', 'Hazel', 'Alder'];
const SPARK_COLORS = [new THREE.Color(1, 0.92, 0.6), new THREE.Color(0.35, 0.65, 1), new THREE.Color(1, 0.55, 0.12), new THREE.Color(0.8, 0.35, 1)];
const STEP = 1 / 120;
const CAMS = ['chase', 'hood', 'cockpit'];

export class Race {
  constructor(renderer, hudRoot, opts) {
    this.renderer = renderer;
    this.opts = opts;
    this.mode = opts.mode; // timetrial | grandprix | free | online
    this.online = this.mode === 'online';
    this.net = opts.net || null;
    this.isHost = !this.online || opts.isHost;
    this.track = getTrack(opts.trackId);
    this.laps = this.mode === 'free' ? Infinity : opts.laps || 3;
    this.itemsOn = this.mode !== 'timetrial';
    const g = settings.graphics;
    this.world = buildWorld(this.track, { style: g.style, quality: g.quality, shadows: g.shadows });
    this.broken = new Set();
    this.scene = this.world.scene;
    renderer.shadowMap.enabled = !!g.shadows;
    this.camera = new THREE.PerspectiveCamera(g.fov, 1, 0.1, 2000);
    this.camIndex = Math.max(0, CAMS.indexOf(settings.camera.view));
    this.camState = { pos: new THREE.Vector3(), look: new THREE.Vector3(), heading: 0, shake: 0, init: false };
    this.hud = new Hud(hudRoot, this.track, this.mode, () => this.opts.onPause?.());
    this.racers = [];
    this.projectiles = [];
    this.hazards = [];
    this.fxId = 0;
    this.time = 0;
    this.clock = 0;
    this.phase = 'intro'; // intro | countdown | racing | done
    this.countdown = 3.999;
    this.paused = false;
    this.acc = 0;
    this.fps = { frames: 0, t: 0, value: 0 };
    this.results = [];
    this.netTimer = 0;
    this.boxes = this.track.itemBoxes.map((b) => ({ ...b }));
    this.world.boxMeshes.forEach((bm, i) => (bm.data = this.boxes[i]));
    if (!this.itemsOn) this.boxes.forEach((b) => (b.active = false));
    this._initParticles();
    this._spawnRacers();
    this.unsubs = [];
    if (this.online) this._bindNet();
    this.started = false;
  }

  // ------------------------------------------------------------------ setup
  _spawnRacers() {
    const o = this.opts;
    const R = rng(Date.now() & 0xffff);
    const addRacer = (r) => {
      const slot = r.slot;
      const s = this.track.gridSlot(slot);
      const stats = carStats(r.carId, r.upgrades || {}, this.mode !== 'timetrial');
      if (r.speedMul) { stats.maxSpeed *= r.speedMul; }
      const car = makeCar(stats, s);
      car.y = s.y;
      const paint = (PAINTS.find((p) => p.id === r.paint) || PAINTS[0]).color;
      const mesh = buildCar(r.carId, paint, settings.graphics.style);
      this.scene.add(mesh.group);
      const racer = {
        ...r, car, mesh, color: '#' + new THREE.Color(paint).getHexString(),
        lap: 1, nextCp: 1, finished: false, finishTime: 0, lapStart: 0, bestLap: Infinity, lastLap: 0,
        item: null, rolling: 0, itemDelay: 0, progress: 0, place: slot + 1, buffer: [],
      };
      this.racers.push(racer);
      return racer;
    };
    if (this.online) {
      const grid = o.grid; // [{id, slot}]
      const room = o.room;
      for (const g of grid) {
        const p = room.players.find((x) => x.id === g.id);
        if (!p) continue;
        const me = g.id === this.net.id;
        const r = addRacer({ id: 'p' + g.id, name: p.name, kind: me ? 'player' : 'remote', carId: p.car, paint: p.paint, slot: g.slot, upgrades: me ? o.player.upgrades : {} });
        if (me) this.player = r;
      }
      for (let i = 0; i < room.ai; i++) {
        const slot = grid.length + i;
        const carId = CAR_IDS[i % CAR_IDS.length];
        addRacer({ id: 'ai' + i, aiIndex: i, name: AI_NAMES[i], kind: this.isHost ? 'ai' : 'remote', carId, paint: PAINTS[(i * 3 + 2) % PAINTS.length].id, slot, brain: makeBrain(room.aiLevel, 0, i + 1) });
      }
    } else {
      const aiCount = this.mode === 'grandprix' ? o.aiCount : 0;
      const playerSlot = this.mode === 'grandprix' ? aiCount : 0;
      this.player = addRacer({ id: 'me', name: o.player.name, kind: 'player', carId: o.player.car, paint: o.player.paint, upgrades: o.player.upgrades, slot: playerSlot });
      for (let i = 0; i < aiCount; i++) {
        const carId = CAR_IDS[Math.floor(R() * CAR_IDS.length)];
        let paint = PAINTS[Math.floor(R() * PAINTS.length)].id;
        if (paint === o.player.paint) paint = PAINTS[(PAINTS.findIndex((p) => p.id === paint) + 3) % PAINTS.length].id;
        addRacer({ id: 'ai' + i, aiIndex: i, name: AI_NAMES[i], kind: 'ai', carId, paint, slot: i, brain: makeBrain(o.aiLevel, 0, i + 1) });
      }
    }
    // Spread AI across lanes.
    this.racers.filter((r) => r.brain).forEach((r, i) => { r.brain.lane = r.brain.laneTarget = ((i % 3) - 1) * 2.5; });
    if (this.player) this.player.mesh.group.userData.player = true;
  }

  _initParticles() {
    const make = (count, blending, sizeBase) => {
      const g = new THREE.BufferGeometry();
      const pos = new Float32Array(count * 3), col = new Float32Array(count * 3), size = new Float32Array(count);
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('size', new THREE.BufferAttribute(size, 1));
      const m = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending, vertexColors: true,
        uniforms: { scale: { value: 300 } },
        vertexShader: `attribute float size; varying vec3 vC; uniform float scale;
          void main(){ vC = color; vec4 mv = modelViewMatrix*vec4(position,1.0); gl_PointSize = size*scale/max(0.1,-mv.z); gl_Position = projectionMatrix*mv; }`,
        fragmentShader: blending === THREE.AdditiveBlending
          ? `varying vec3 vC; void main(){ vec2 d = gl_PointCoord-0.5; float a = smoothstep(0.5,0.0,length(d)); gl_FragColor = vec4(vC*a, a); }`
          : `varying vec3 vC; void main(){ vec2 d = gl_PointCoord-0.5; float a = smoothstep(0.5,0.1,length(d))*0.5; gl_FragColor = vec4(vC, a); }`,
      });
      const pts = new THREE.Points(g, m);
      pts.frustumCulled = false;
      this.scene.add(pts);
      const parts = [];
      for (let i = 0; i < count; i++) parts.push({ life: 0, max: 1, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, r: 1, g: 1, b: 1, s: 0.3, grav: 0 });
      return { g, parts, next: 0, count };
    };
    this.sparks = make(900, THREE.AdditiveBlending);
    this.smoke = make(300, THREE.NormalBlending);
  }

  emit(sys, x, y, z, vx, vy, vz, color, life, size, grav = 0) {
    const p = sys.parts[sys.next];
    sys.next = (sys.next + 1) % sys.count;
    Object.assign(p, { x, y, z, vx, vy, vz, life, max: life, r: color.r, g: color.g, b: color.b, s: size, grav });
  }

  _updateParticles(dt) {
    for (const sys of [this.sparks, this.smoke]) {
      const pos = sys.g.attributes.position.array, col = sys.g.attributes.color.array, size = sys.g.attributes.size.array;
      for (let i = 0; i < sys.count; i++) {
        const p = sys.parts[i];
        if (p.life <= 0) { size[i] = 0; continue; }
        p.life -= dt;
        p.vy -= p.grav * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        const k = Math.max(0, p.life / p.max);
        pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
        col[i * 3] = p.r; col[i * 3 + 1] = p.g; col[i * 3 + 2] = p.b;
        size[i] = sys === this.smoke ? p.s * (1.8 - k) : p.s * k;
      }
      sys.g.attributes.position.needsUpdate = sys.g.attributes.color.needsUpdate = sys.g.attributes.size.needsUpdate = true;
    }
  }

  // ------------------------------------------------------------------ net
  _bindNet() {
    const n = this.net;
    this.unsubs.push(n.on('s', (m) => this._remoteState('p' + m.id, m.d)));
    this.unsubs.push(n.on('ai', (m) => { for (const d of m.d) this._remoteState('ai' + d.i, d); }));
    this.unsubs.push(n.on('fx', (m) => this._remoteFx(m.d)));
    this.unsubs.push(n.on('left', (m) => {
      const r = this.racers.find((x) => x.id === 'p' + m.id);
      if (r) { this.scene.remove(r.mesh.group); this.racers.splice(this.racers.indexOf(r), 1); this.hud.message(r.name + ' left'); }
    }));
    this.unsubs.push(n.on('results', (m) => { this.serverResults = m.results; if (this.phase === 'done') this._showBoard(); }));
  }

  _remoteState(id, d) {
    const r = this.racers.find((x) => x.id === id);
    if (!r || r.kind !== 'remote') return;
    r.buffer.push(d);
    if (r.buffer.length > 30) r.buffer.shift();
    r.lap = d.lap; r.nextCp = d.np; r.finished = !!d.fin; r.car.dist = d.dist; r.car.lateral = d.lat;
    r.car.speed = d.sp; r.car.drift.active = !!d.dd; r.car.drift.dir = d.dd || 0; r.car.drift.stage = d.ds || 0;
    r.car.boost = d.b ? 0.2 : 0; r.car.spin = d.spin ? 0.2 : 0;
  }

  _sendState(dt) {
    if (!this.online || this.phase === 'intro') return;
    this.netTimer -= dt;
    if (this.netTimer > 0) return;
    this.netTimer = 1 / 15;
    const ts = this.net.serverNow();
    const pack = (r) => {
      const c = r.car;
      return { ts, x: +c.x.toFixed(2), y: +c.y.toFixed(2), z: +c.z.toFixed(2), h: +c.heading.toFixed(3), mh: +c.moveHeading.toFixed(3), sp: +c.speed.toFixed(1), dd: c.drift.active ? c.drift.dir : 0, ds: c.drift.stage, b: c.boost > 0 ? 1 : 0, spin: c.spin > 0 ? 1 : 0, lap: r.lap, np: r.nextCp, dist: +c.dist.toFixed(1), lat: +c.lateral.toFixed(2), fin: r.finished ? 1 : 0, st: +c.steer.toFixed(2) };
    };
    if (this.player) this.net.send({ t: 's', d: pack(this.player) });
    if (this.isHost) {
      const ai = this.racers.filter((r) => r.kind === 'ai').map((r) => ({ i: r.aiIndex, ...pack(r) }));
      if (ai.length) this.net.send({ t: 'ai', d: ai });
    }
  }

  _fx(d) { if (this.online) this.net.send({ t: 'fx', d }); }

  _remoteFx(d) {
    if (d.k === 'box') { const b = this.boxes[d.id]; if (b) { b.active = false; b.respawn = 3; } }
    else if (d.k === 'break') { if (!this.broken.has(d.id)) { this.broken.add(d.id); this.world.breakObstacle(d.id, d.h || 0, d.v || 15); } }
    else if (d.k === 'oil') this.hazards.push({ ...d.o, remote: true });
    else if (d.k === 'cone') this.projectiles.push({ ...d.o, remote: true, mesh: this._coneMesh() });
    else if (d.k === 'gone') this._removeFx(d.fid);
  }

  _removeFx(fid) {
    for (const list of [this.projectiles, this.hazards]) {
      const i = list.findIndex((p) => p.fid === fid);
      if (i >= 0) { const p = list[i]; if (p.mesh) this.scene.remove(p.mesh); list.splice(i, 1); }
    }
  }

  // ------------------------------------------------------------------ main loop
  start() {
    this.started = true;
    startEngine();
    startMusic(false);
    clearPressed();
    this.introT = this.online ? 0 : 1.2;
    if (this.online) {
      // Countdown synced to the server's start time.
      this.phase = 'countdown';
      this.countdown = Math.max(0.5, (this.opts.startAt - this.net.serverNow()) / 1000);
    }
    this.lastBeep = 4;
    this.last = performance.now();
    const loop = () => {
      if (!this.started) return;
      this.raf = requestAnimationFrame(loop);
      const now = performance.now();
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  setPaused(p) {
    this.paused = p;
    if (p) updateEngine({ rpm: 0, speed: 0, throttle: 0, drifting: false, driftStage: 0, boosting: false, offroad: false, paused: true });
  }

  frame(dt) {
    this.clock += dt;
    this.fps.frames++; this.fps.t += dt;
    if (this.fps.t > 0.5) { this.fps.value = Math.round(this.fps.frames / this.fps.t); this.fps.frames = 0; this.fps.t = 0; }
    const input = readDrive();
    if (input.pause) this.opts.onPause?.();
    const simPaused = this.paused && !this.online;
    if (!simPaused) {
      if (input.camera) { this.camIndex = (this.camIndex + 1) % CAMS.length; this.camState.init = false; this.hud.message(['Chase cam', 'Hood cam', 'Cockpit cam'][this.camIndex], 1); }
      this._phases(dt, input);
      this.acc += dt;
      let steps = 0;
      while (this.acc >= STEP && steps < 12) { this._simulate(STEP, input); this.acc -= STEP; steps++; }
      if (steps === 12) this.acc = 0;
      this._afterSim(dt, input);
    }
    this._render(dt, input, simPaused);
  }

  _phases(dt, input) {
    if (this.phase === 'intro') {
      this.introT -= dt;
      if (this.introT <= 0) this.phase = 'countdown';
    }
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      const n = Math.ceil(this.countdown);
      if (n < this.lastBeep && n >= 1 && n <= 3) { this.lastBeep = n; sfx.beep(false); this.hud.center(String(n), 'count'); }
      // Rocket start: press the gas as "1" shows... but not before "2".
      if (input.throttle > 0.5) { if (this.rocket === undefined) this.rocket = this.countdown; }
      else this.rocket = undefined;
      if (this.countdown <= 0) {
        this.phase = 'racing';
        sfx.beep(true);
        this.hud.center('GO!', 'go');
        rumble(0.4, 200);
        if (this.player && this.rocket !== undefined && this.rocket < 1.15 && this.rocket > 0.25) {
          this.player.car.boost = 1.1; this.player.car.boostLevel = 2; this.player.car.speed = 14;
          this.hud.message('Rocket start!', 1.5);
          sfx.turbo(2);
        }
      }
    }
  }

  _simulate(dt, input) {
    const racing = this.phase === 'racing' || this.phase === 'done';
    if (racing) this.time += dt;
    const others = this.racers.map((r) => r.car);
    for (const r of this.racers) {
      if (r.kind === 'remote') continue;
      let inp;
      if (!racing) inp = { throttle: 0, brake: 0, steer: 0, drift: false }; // wait on the line
      else if (r.kind === 'player' && !r.finished) inp = input;
      else {
        if (!r.brain) r.brain = makeBrain('hard', 0, 7);
        inp = aiInput(r.car, r.brain, this.track, dt, others, this._rubber(r));
      }
      if (r.kind === 'player' && this.phase !== 'racing' && this.phase !== 'done') inp = { throttle: 0, brake: 0, steer: 0, drift: false };
      stepCar(r.car, inp, dt, this.track, { broken: this.broken });
      this._lapLogic(r);
    }
    this._carContacts();
  }

  _rubber(r) {
    if (!this.player || this.mode !== 'grandprix' || r.finished) return 0;
    const gap = this.player.progress - r.progress;
    return clamp(gap / 600, -0.06, 0.07);
  }

  _carContacts() {
    // Simple bumping between cars so they never overlap.
    const rs = this.racers;
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i].car, b = rs[j].car;
      const dx = b.x - a.x, dz = b.z - a.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 4.4 * 4.4 || d2 < 1e-6) continue;
      if (Math.abs(a.y - b.y) > 2) continue;
      const d = Math.sqrt(d2), push = (4.4 - d) / 2;
      const nx = dx / d, nz = dz / d;
      const aLocal = rs[i].kind !== 'remote', bLocal = rs[j].kind !== 'remote';
      const wa = b.stats.weight / (a.stats.weight + b.stats.weight), wb = 1 - wa;
      if (aLocal) { a.x -= nx * push * 2 * (bLocal ? wa : 1) * 0.5; a.z -= nz * push * 2 * (bLocal ? wa : 1) * 0.5; }
      if (bLocal) { b.x += nx * push * 2 * (aLocal ? wb : 1) * 0.5; b.z += nz * push * 2 * (aLocal ? wb : 1) * 0.5; }
      if ((rs[i].kind === 'player' || rs[j].kind === 'player') && !this.bumpCd) {
        sfx.crash(0.4); rumble(0.3, 80); this.bumpCd = 0.3;
      }
    }
  }

  _lapLogic(r) {
    const c = r.car, L = this.track.length;
    const cp = this.track.checkpointOf(c.dist);
    if (r.prevDist !== undefined) {
      if (cp === r.nextCp && r.nextCp !== 0) r.nextCp = (r.nextCp + 1) % 4 || 4;
      const crossed = r.prevDist > L - 60 && c.dist < 60;
      if (crossed && r.nextCp === 4) {
        r.nextCp = 1;
        const lapTime = this.time - r.lapStart;
        r.lastLap = lapTime;
        r.bestLap = Math.min(r.bestLap, lapTime);
        r.lapStart = this.time;
        r.lap++;
        if (r.lap > this.laps && !r.finished) this._finish(r);
        else if (r.kind === 'player') this._lapDone(r, lapTime);
      }
    }
    r.prevDist = c.dist;
    const d = r.nextCp === 1 && c.dist > L / 2 ? c.dist - L : c.dist;
    r.progress = (r.lap - 1) * L + d + (r.finished ? 1e7 - r.finishTime * 100 : 0);
  }

  _lapDone(r, lapTime) {
    sfx.lap();
    const best = r.bestLap === lapTime;
    if (r.lap === this.laps) this.hud.message('FINAL LAP!', 2.5);
    else if (this.mode !== 'free') this.hud.message(`Lap ${fmtTime(lapTime)}${best ? '  · best' : ''}`, 2.5);
    if (this.mode === 'free') this.hud.message(`Lap ${fmtTime(lapTime)}${best ? '  · best' : ''}`, 2.5);
  }

  _finish(r) {
    r.finished = true;
    r.finishTime = this.time;
    if (this.online && (r.kind === 'player' || r.kind === 'ai')) {
      this.net.send(r.kind === 'player' ? { t: 'finish', time: r.finishTime } : { t: 'finish', ai: r.aiIndex, name: r.name, time: r.finishTime });
    }
    if (r.kind === 'player') {
      sfx.finish();
      rumble(0.6, 300);
      this.phase = 'done';
      this.hud.center('FINISH!', 'go');
      this.camIndex = 0;
      this.camState.init = false;
      setTimeout(() => this._complete(), 2600);
    }
  }

  _complete() {
    if (!this.started) return;
    const order = [...this.racers].sort((a, b) => b.progress - a.progress);
    const place = order.indexOf(this.player) + 1;
    this.opts.onFinish?.({
      mode: this.mode, place, racers: this.racers.length,
      time: this.player.finishTime, bestLap: this.player.bestLap, track: this.track.id, car: this.player.carId,
      order: order.map((r) => ({ name: r.name, me: r === this.player, time: r.finished ? r.finishTime : null, color: r.color })),
    });
    this._showBoard();
  }

  _showBoard() {
    if (!this.online) return this.hud.board('');
    const res = this.serverResults || [];
    this.hud.board('<b>Results</b>' + res.map((x, i) => `<div><span>${i + 1}. ${escapeHtml(x.name)}</span><span>${fmtTime(x.time)}</span></div>`).join(''));
  }

  _afterSim(dt, input) {
    this.bumpCd = Math.max(0, (this.bumpCd || 0) - dt);
    // Events from cars: sounds, particles, rumble.
    for (const r of this.racers) {
      const c = r.car;
      const mine = r.kind === 'player';
      for (const e of c.events) {
        if (e.type === 'break') {
          this.world.breakObstacle(e.id, c.moveHeading, c.speed);
          this._fx({ k: 'break', id: e.id, h: +c.moveHeading.toFixed(2), v: Math.round(c.speed) });
          if (mine) { sfx.smash(); rumble(0.35, 100); this._shake(0.25); }
        }
        if (!mine) continue;
        if (e.type === 'hop') sfx.hop();
        if (e.type === 'driftStage') { sfx.stage(e.stage); rumble(0.15 * e.stage, 60); }
        if (e.type === 'miniTurbo') { sfx.turbo(e.stage); rumble(0.3 + e.stage * 0.15, 150 + e.stage * 60); this._shake(0.1); }
        if (e.type === 'pad') { sfx.pad(); rumble(0.4, 150); }
        if (e.type === 'wall') { sfx.scrape(e.strength); rumble(e.strength * 0.6, 90); this._shake(e.strength * 0.4); }
        if (e.type === 'crash') { sfx.crash(e.strength); rumble(0.5 + e.strength * 0.5, 160); this._shake(e.strength * 0.8); }
        if (e.type === 'land') { sfx.land(e.strength); rumble(e.strength * 0.4, 80); }
      }
      c.events.length = 0;
    }
    if (this.phase === 'racing' || this.phase === 'done') this._items(dt, input);
    this._sendState(dt);
    // Positions
    const order = [...this.racers].sort((a, b) => b.progress - a.progress);
    order.forEach((r, i) => (r.place = i + 1));
  }

  // ------------------------------------------------------------------ items
  _items(dt, input) {
    // Respawn boxes
    for (const b of this.boxes) if (!b.active && this.itemsOn) { b.respawn -= dt; if (b.respawn <= 0) b.active = true; }
    for (const r of this.racers) {
      if (r.kind === 'remote') continue;
      const c = r.car;
      if (this.itemsOn) for (const b of this.boxes) {
        if (!b.active) continue;
        if ((c.x - b.x) ** 2 + (c.z - b.z) ** 2 < 2.6 * 2.6 && Math.abs(c.y + 1 - b.y) < 3) {
          b.active = false; b.respawn = 3;
          this._fx({ k: 'box', id: b.id });
          if (!r.item && r.rolling <= 0) { r.rolling = 1.1; if (r.kind === 'player') sfx.roll(); }
          for (let k = 0; k < 14; k++) this.emit(this.sparks, b.x, b.y, b.z, (Math.random() - 0.5) * 8, Math.random() * 6, (Math.random() - 0.5) * 8, SPARK_COLORS[1 + (k % 3)], 0.6, 0.5, 9);
        }
      }
      if (r.rolling > 0) {
        r.rolling -= dt;
        if (r.rolling <= 0) {
          r.item = this._pickItem(r);
          r.itemDelay = r.brain ? lerp(...r.brain.level.itemDelay, Math.random()) : 0;
          if (r.kind === 'player') sfx.item();
        }
      }
      let use = false;
      if (r.item) {
        if (r.kind === 'player' && !r.finished) use = input.item;
        else if (r.brain) {
          r.itemDelay -= dt;
          if (r.itemDelay <= 0) {
            if (r.item === 'cone') {
              use = this.racers.some((o) => o !== r && aheadWithin(r.car, o.car, this.track, 45));
              if (r.itemDelay < -6) use = true;
            } else use = true;
          }
        }
      }
      if (use) this._useItem(r);
    }
    // Projectiles follow the road.
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.dist += p.v * dt;
      p.lat *= Math.max(0, 1 - dt * 0.8);
      const pt = this.track.pointAt(p.dist, p.lat);
      p.x = pt.x; p.z = pt.z; p.y = pt.y + 0.6;
      p.mesh.position.set(p.x, p.y, p.z);
      p.mesh.rotation.x += dt * 12;
      p.immune = Math.max(0, (p.immune || 0) - dt);
      let gone = p.life <= 0;
      if (!gone) for (const r of this.racers) {
        if (r.kind === 'remote' || (r.id === p.owner && p.immune > 0)) continue;
        if ((r.car.x - p.x) ** 2 + (r.car.z - p.z) ** 2 < 2.4 * 2.4) { this._hit(r, 'cone'); gone = true; this._fx({ k: 'gone', fid: p.fid }); break; }
      }
      if (gone) { this.scene.remove(p.mesh); this.projectiles.splice(i, 1); }
    }
    for (let i = this.hazards.length - 1; i >= 0; i--) {
      const h = this.hazards[i];
      h.life -= dt;
      h.immune = Math.max(0, (h.immune || 0) - dt);
      let gone = h.life <= 0;
      if (!gone) for (const r of this.racers) {
        if (r.kind === 'remote' || (r.id === h.owner && h.immune > 0)) continue;
        if ((r.car.x - h.x) ** 2 + (r.car.z - h.z) ** 2 < 2.2 * 2.2) { this._hit(r, 'oil'); gone = true; this._fx({ k: 'gone', fid: h.fid }); break; }
      }
      if (!h.mesh) h.mesh = this._oilMesh(h);
      if (gone) { this.scene.remove(h.mesh); this.hazards.splice(i, 1); }
    }
  }

  _pickItem(r) {
    const n = this.racers.length;
    const f = n > 1 ? (r.place - 1) / (n - 1) : 0.5;
    const w = { nitro: lerp(0.1, 0.5, f), cone: 0.32, oil: lerp(0.38, 0.05, f), shield: lerp(0.2, 0.13, f) };
    let t = Math.random() * Object.values(w).reduce((a, b) => a + b, 0);
    for (const [k, v] of Object.entries(w)) { t -= v; if (t <= 0) return k; }
    return 'nitro';
  }

  _useItem(r) {
    const c = r.car;
    const item = r.item;
    r.item = null;
    const mine = r.kind === 'player';
    if (mine) sfx.use();
    const fid = `${this.online ? this.net.id : 'l'}-${++this.fxId}`;
    if (item === 'nitro') {
      c.boost = Math.max(c.boost, 1.5); c.boostLevel = 3; c.speed += 4;
      if (mine) { sfx.turbo(3); rumble(0.5, 250); }
    } else if (item === 'shield') {
      c.shield = 7;
      if (mine) this.hud.message('Shield up', 1.2);
    } else if (item === 'oil') {
      const o = { fid, owner: r.id, x: c.x - Math.sin(c.heading) * 3.5, z: c.z - Math.cos(c.heading) * 3.5, y: c.y, life: 40, immune: 0.6 };
      this.hazards.push(o);
      this._fx({ k: 'oil', o: { ...o, mesh: undefined } });
    } else if (item === 'cone') {
      const o = { fid, owner: r.id, dist: c.dist + 4, lat: c.lateral, v: Math.max(30, c.speed + 22), life: 4, immune: 0.4, x: c.x, z: c.z, y: c.y };
      this.projectiles.push({ ...o, mesh: this._coneMesh() });
      this._fx({ k: 'cone', o });
    }
  }

  _hit(r, kind) {
    const c = r.car;
    if (c.shield > 0) { c.shield = 0; if (r.kind === 'player') { this.hud.message('Shield blocked it!', 1.4); sfx.hit(); } return; }
    c.spin = kind === 'oil' ? 0.9 : 1.1;
    c.speed *= 0.45;
    if (r.kind === 'player') { sfx.hit(); sfx.spin(); rumble(0.9, 400); this._shake(0.7); }
  }

  _coneMesh() {
    const g = new THREE.Group();
    const m = new THREE.MeshLambertMaterial({ color: 0x7a4a24, flatShading: true });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.1, 7), m);
    cone.rotation.x = Math.PI / 2;
    g.add(cone);
    for (let i = 0; i < 3; i++) {
      const s = new THREE.Mesh(new THREE.TorusGeometry(0.34 - i * 0.08, 0.08, 4, 8), new THREE.MeshLambertMaterial({ color: 0x5a3418, flatShading: true }));
      s.position.z = -0.2 + i * 0.25;
      g.add(s);
    }
    this.scene.add(g);
    return g;
  }

  _oilMesh(h) {
    const ground = this.track.ground(h.x, h.z);
    const m = new THREE.Mesh(new THREE.CircleGeometry(1.8, 12), new THREE.MeshBasicMaterial({ color: 0x15121a, transparent: true, opacity: 0.85 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(h.x, ground.y + 0.1, h.z);
    this.scene.add(m);
    return m;
  }

  _shake(a) { if (settings.camera.shake) this.camState.shake = Math.max(this.camState.shake, a); }

  // ------------------------------------------------------------------ render
  _render(dt, input, simPaused) {
    const t = this.clock;
    const delay = 0.12;
    for (const r of this.racers) {
      if (r.kind === 'remote') this._interp(r, delay);
      this._placeMesh(r, dt, simPaused);
    }
    if (!simPaused) this._effects(dt);
    this._updateParticles(simPaused ? 0 : dt);
    this._camera(dt, input);
    this.world.update(simPaused ? 0 : dt, t, this.camera, this.player?.car);
    // Shields
    for (const r of this.racers) {
      if (r.car.shield > 0 && !r.shieldMesh) {
        r.shieldMesh = new THREE.Mesh(new THREE.SphereGeometry(2.8, 12, 8), new THREE.MeshBasicMaterial({ color: 0x7fd8ff, transparent: true, opacity: 0.25, depthWrite: false }));
        r.mesh.group.add(r.shieldMesh);
        r.shieldMesh.position.y = 1;
      }
      if (r.shieldMesh) r.shieldMesh.visible = r.car.shield > 0;
    }
    // HUD
    if (this.player) {
      const c = this.player.car;
      const gb = gearbox(c.speed, c.stats.maxSpeed);
      const remaining = this.mode === 'free' ? '' : '';
      this.hud.update(dt, {
        speed: c.speed, gear: gb.gear, rpm: gb.rpm, lap: this.player.lap, laps: this.laps === Infinity ? 1 : this.laps,
        position: this.player.place, racers: this.racers.length,
        time: this.phase === 'racing' || this.phase === 'done' ? (this.player.finished ? this.player.finishTime : this.time) : 0,
        split: this.player.bestLap < Infinity ? 'Best ' + fmtTime(this.player.bestLap) : remaining,
        item: this.player.item, rolling: this.player.rolling > 0,
        drifting: c.drift.active, driftStage: c.drift.stage, boosting: c.boost > 0,
        dots: this.racers.map((r) => ({ x: r.car.x, z: r.car.z, color: r.color, me: r === this.player })),
        fps: this.fps.value,
      });
      updateEngine({ rpm: gb.rpm, speed: Math.abs(c.speed), throttle: simPaused ? 0 : input.throttle, drifting: c.drift.active, driftStage: c.drift.stage, boosting: c.boost > 0, offroad: c.surface !== 'road' && Math.abs(c.speed) > 3, paused: simPaused });
    }
    const pr = Math.min(window.devicePixelRatio || 1, 2) * settings.graphics.resolution;
    if (this.renderer.getPixelRatio() !== pr) this.renderer.setPixelRatio(pr);
    this.renderer.render(this.scene, this.camera);
  }

  _interp(r, delay) {
    const b = r.buffer;
    if (!b.length) return;
    const t = this.net.serverNow() - delay * 1000;
    let a = b[0], c = b[b.length - 1];
    for (let i = 0; i < b.length - 1; i++) if (b[i].ts <= t && b[i + 1].ts >= t) { a = b[i]; c = b[i + 1]; break; }
    const k = c.ts === a.ts ? 1 : clamp((t - a.ts) / (c.ts - a.ts), 0, 1.2);
    const car = r.car;
    car.x = lerp(a.x, c.x, k); car.y = lerp(a.y, c.y, k); car.z = lerp(a.z, c.z, k);
    car.heading = a.h + wrapAngle(c.h - a.h) * k;
    car.moveHeading = a.mh + wrapAngle(c.mh - a.mh) * k;
    car.steer = c.st || 0;
  }

  _placeMesh(r, dt, paused) {
    const c = r.car, m = r.mesh;
    m.group.position.set(c.x, c.y, c.z);
    m.group.rotation.y = c.heading;
    // Body roll in drifts and steering, pitch on slopes.
    const roll = (c.drift.active ? c.drift.dir * 0.09 : c.steer * 0.04) * clamp(Math.abs(c.speed) / 20, 0, 1);
    m.body.rotation.z = lerp(m.body.rotation.z, roll, Math.min(1, dt * 8));
    const fwdX = Math.sin(c.heading), fwdZ = Math.cos(c.heading);
    if (!paused) {
      const yf = this.track.ground(c.x + fwdX * 1.6, c.z + fwdZ * 1.6, c.hint).y;
      const yb = this.track.ground(c.x - fwdX * 1.6, c.z - fwdZ * 1.6, c.hint).y;
      const pitch = c.grounded ? -Math.atan2(yf - yb, 3.2) : m.group.rotation.x;
      m.group.rotation.order = 'YXZ';
      m.group.rotation.x = lerp(m.group.rotation.x, clamp(pitch, -0.4, 0.4), Math.min(1, dt * 10));
      for (const w of m.wheels) {
        w.spin.rotation.x += (c.speed / m.wheelR) * dt;
        if (w.front) w.pivot.rotation.y = -c.steer * 0.45;
      }
      m.steeringWheel.rotation.z = c.steer * 1.4;
    }
    m.blob.visible = settings.graphics.style !== 'detailed' || !settings.graphics.shadows;
    m.blob.position.y = c.grounded ? 0.04 : Math.max(0.04, -(c.y - this.track.ground(c.x, c.z, c.hint).y) + 0.04);
  }

  _effects(dt) {
    const bright = settings.gameplay.sparkBrightness;
    const tmp = new THREE.Vector3();
    for (const r of this.racers) {
      const c = r.car, m = r.mesh;
      const near = !this.player || (c.x - this.player.car.x) ** 2 + (c.z - this.player.car.z) ** 2 < 150 * 150;
      if (!near) continue;
      const fwdX = Math.sin(c.heading), fwdZ = Math.cos(c.heading);
      if (c.drift.active && c.grounded) {
        const col = SPARK_COLORS[c.drift.stage].clone().multiplyScalar(bright);
        const rate = (c.drift.stage ? 3 : 1) * Math.max(0.4, bright);
        for (const rp of m.rear) {
          for (let k = 0; k < rate; k++) {
            if (Math.random() > 0.8) continue;
            tmp.copy(rp).applyMatrix4(m.group.matrixWorld);
            const side = -c.drift.dir;
            this.emit(this.sparks, tmp.x, tmp.y + 0.1, tmp.z,
              -fwdX * 4 + (Math.random() - 0.5) * 3 + fwdZ * side * 1.5, 1.5 + Math.random() * 2.5, -fwdZ * 4 + (Math.random() - 0.5) * 3 - fwdX * side * 1.5,
              col, 0.25 + Math.random() * 0.2, c.drift.stage ? 0.38 : 0.22, 14);
          }
          if (Math.random() < 0.35) {
            tmp.copy(rp).applyMatrix4(m.group.matrixWorld);
            this.emit(this.smoke, tmp.x, tmp.y + 0.3, tmp.z, (Math.random() - 0.5) * 1.5, 1 + Math.random(), (Math.random() - 0.5) * 1.5, this.track.theme === 'snow' ? new THREE.Color(0.95, 0.97, 1) : new THREE.Color(0.85, 0.85, 0.85), 0.9, 1.4, -0.5);
          }
        }
      }
      if (c.boost > 0) {
        tmp.copy(m.exhaust).applyMatrix4(m.group.matrixWorld);
        const col = (c.boostLevel >= 3 ? SPARK_COLORS[3] : c.boostLevel === 2 ? SPARK_COLORS[2] : SPARK_COLORS[1]).clone().multiplyScalar(bright * 1.2);
        for (let k = 0; k < 3; k++) this.emit(this.sparks, tmp.x, tmp.y, tmp.z, -fwdX * 10 + (Math.random() - 0.5) * 2, Math.random() * 1.2, -fwdZ * 10 + (Math.random() - 0.5) * 2, col, 0.18, 0.55, 0);
        tmp.x -= m.exhaust.x * 2 * Math.cos(c.heading);
      }
      if (c.surface === 'water' && Math.abs(c.speed) > 5) {
        for (let k = 0; k < 2; k++) this.emit(this.smoke, c.x + (Math.random() - 0.5) * 2, c.y + 0.3, c.z + (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 4, 3 + Math.random() * 2, (Math.random() - 0.5) * 4, new THREE.Color(0.8, 0.9, 1), 0.7, 1.1, 9);
      } else if (c.surface !== 'road' && Math.abs(c.speed) > 12 && Math.random() < 0.5) {
        const col = this.track.theme === 'snow' ? new THREE.Color(1, 1, 1) : new THREE.Color(0.55, 0.45, 0.3);
        this.emit(this.smoke, c.x - fwdX * 2, c.y + 0.3, c.z - fwdZ * 2, (Math.random() - 0.5) * 2, 1.5, (Math.random() - 0.5) * 2, col, 0.7, 1.2, 3);
      }
      if (c.spin > 0 && Math.random() < 0.5) this.emit(this.sparks, c.x, c.y + 2.2, c.z, (Math.random() - 0.5) * 3, 2, (Math.random() - 0.5) * 3, new THREE.Color(1, 0.9, 0.3), 0.5, 0.4, 0);
    }
    this.sparks.g.computeBoundingSphere?.();
  }

  _camera(dt, input) {
    const r = this.player || this.racers[0];
    if (!r) return;
    const c = r.car, m = r.mesh, cs = this.camState, cam = this.camera;
    const view = this.phase === 'intro' ? 'intro' : CAMS[this.camIndex];
    m.cockpit.visible = view === 'cockpit';
    m.body.visible = view !== 'cockpit';
    for (const w of m.wheels) w.pivot.visible = view !== 'cockpit';
    const size = this.renderer.getSize(new THREE.Vector2());
    cam.aspect = size.x / Math.max(1, size.y);
    let fov = settings.graphics.fov;
    if (settings.camera.speedFov) fov += clamp(Math.abs(c.speed) / c.stats.maxSpeed, 0, 1.3) * 8 + (c.boost > 0 ? 6 : 0);
    cam.fov = lerp(cam.fov, fov, Math.min(1, dt * 4));
    cam.updateProjectionMatrix();
    const back = input.look;
    if (view === 'chase' || view === 'intro') {
      const target = c.speed < -1 ? c.heading : wrapAngle(c.moveHeading * 0.6 + c.heading * 0.4 + (Math.abs(wrapAngle(c.moveHeading - c.heading)) > 1.5 ? 0 : 0));
      const mix = wrapAngle(c.heading + wrapAngle(c.moveHeading - c.heading) * 0.5);
      if (!cs.init) cs.heading = mix;
      cs.heading = wrapAngle(cs.heading + wrapAngle((c.spin > 0 ? cs.heading : mix) - cs.heading) * Math.min(1, dt * 5));
      void target;
      let h = cs.heading + (back ? Math.PI : 0);
      let dist = 7.2 * settings.camera.distance + Math.abs(c.speed) * 0.04, height = 2.7 * settings.camera.height;
      if (view === 'intro') { const k = Math.max(0, this.introT); h += k * 1.6; dist += k * 6; height += k * 3; }
      const want = new THREE.Vector3(c.x - Math.sin(h) * dist, c.y + height, c.z - Math.cos(h) * dist);
      // Keep the camera above the ground.
      const gy = this.track.ground(want.x, want.z, c.hint).y;
      want.y = Math.max(want.y, gy + 1.2);
      const look = new THREE.Vector3(c.x + Math.sin(h) * 4, c.y + 1.3, c.z + Math.cos(h) * 4);
      if (!cs.init || back !== cs.back) { cs.pos.copy(want); cs.look.copy(look); cs.init = true; cs.back = back; }
      cs.pos.lerp(want, Math.min(1, dt * 9));
      cs.look.lerp(look, Math.min(1, dt * 14));
      cam.position.copy(cs.pos);
      cam.up.set(0, 1, 0);
      cam.lookAt(cs.look);
    } else {
      m.group.updateMatrixWorld();
      const eye = (view === 'hood' ? m.hoodEye : m.cockpitEye).clone().applyMatrix4(m.group.matrixWorld);
      const ahead = new THREE.Vector3(0, view === 'hood' ? 1.2 : 0.95, back ? -30 : 30).add(view === 'hood' ? new THREE.Vector3() : new THREE.Vector3(m.cockpitEye.x, 0, 0)).applyMatrix4(m.group.matrixWorld);
      cam.position.copy(eye);
      cam.up.set(0, 1, 0);
      cam.lookAt(ahead);
      cs.init = false;
    }
    if (cs.shake > 0) {
      cs.shake = Math.max(0, cs.shake - dt * 2.5);
      const s = cs.shake * 0.25;
      cam.position.x += (Math.random() - 0.5) * s;
      cam.position.y += (Math.random() - 0.5) * s;
    }
  }

  resize(w, h) { this.renderer.setSize(w, h, false); }

  destroy() {
    this.started = false;
    cancelAnimationFrame(this.raf);
    stopEngine();
    stopMusic();
    for (const u of this.unsubs) u();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.map?.dispose(); m.dispose(); });
    });
    this.hud.root.innerHTML = '';
  }
}

function aheadWithin(a, b, track, range) {
  let d = b.dist - a.dist;
  if (d < -track.length / 2) d += track.length;
  return d > 3 && d < range;
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
