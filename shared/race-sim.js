// The referee of a race: bots, item boxes, pinecones and sap, the running
// order and the results. Runs on the server for online races and in the
// browser for offline races against the computer, so it never touches the
// network itself; everything goes through `hooks`.
//
// hooks: {
//   now()                      clock in ms (can be paused offline)
//   sendTo(client, msg)        message for one human
//   broadcast(msg, except?)    message for every human
//   onEnd(results)             race over
//   onRecord(client, place, best, trackId)   a human's result, for their stats
// }
import { MAX_PLAYERS, SNAPSHOT_RATE, COUNTDOWN_MS, PAINT_COLORS, BOT_NAMES, CAR_IDS, rollItem, cleanStyle, randomStyle } from './config.js';
import { getTrack, initLap, updateLap, raceProgress, SECTORS } from './track.js';
import { createKart, stepKart, collideKarts, placeKart, driftLevel } from './physics.js';
import { pickWeather, weatherGrip } from './weather.js';
import { createBotBrain, botInput } from './bots.js';

const BOT_OPTS = { fenceWalls: true }; // bots treat fences as walls
const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const clampAbs = (v, m) => Math.max(-m, Math.min(m, v));
// Faster than any car can go, even fully upgraded on a boost pad downhill
// (85 m/s = 306 km/h). Anything quicker between two updates is a cheat.
const MAX_SPEED = 85;
const r2 = (v) => Math.round(v * 100) / 100;
let entityId = 1;

export class RaceSim {
  // settings: { mode, laps, bots, botCount?, diff, track, roster?, weather? ('random' or an id) }
  //   roster: the whole grid in order, [{ human: true } | { name, car, color, style }]
  // humans:   [{ client, name, car, color }]
  constructor(settings, humans, hooks, { loadMs = 5500, maxRacers = MAX_PLAYERS } = {}) {
    this.hooks = hooks;
    const s = settings;
    this.mode = s.mode;
    this.laps = s.laps;
    this.diff = s.diff;
    this.track = getTrack(s.track);
    // the weather changes the grip for everyone (and how fast the AI dares to corner)
    this.weather = pickWeather(s.weather);
    this.botOpts = { ...BOT_OPTS, gripMul: weatherGrip(this.weather) };
    this.startAt = this.now() + loadMs + COUNTDOWN_MS; // loading time + countdown
    this.racers = [];
    this.entities = [];
    this.boxes = this.track.boxes.map((b) => ({ ...b, active: true, respawnAt: 0 }));
    this.firstFinishAt = 0;
    this.endAt = 0;
    this.lastTick = this.now();
    this.snapAcc = 0;
    this.over = false;

    // Humans start at the back of the grid, bots in front
    const order = [...humans].sort(() => Math.random() - 0.5);
    const room = Math.max(0, maxRacers - order.length);
    const botCount = !s.bots ? 0 : Math.min(room, s.botCount != null ? Math.max(0, s.botCount | 0) : room);
    const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
    let rid = 1, slot = 0;
    if (Array.isArray(s.roster)) {
      for (const e of s.roster.slice(0, maxRacers)) {
        if (e.human) {
          const h = order.shift();
          if (h) this.addRacer({ rid: rid++, name: h.name, car: h.car, color: h.color, style: cleanStyle(h.style), bot: false, slot: slot++, client: h.client });
        } else {
          this.addRacer({ rid: rid++, name: String(e.name), car: CAR_IDS.includes(e.car) ? e.car : CAR_IDS[0], color: e.color, style: cleanStyle(e.style), bot: true, slot: slot++ });
        }
      }
    }
    for (let b = 0; b < (Array.isArray(s.roster) ? 0 : botCount); b++) {
      const car = CAR_IDS[Math.floor(Math.random() * CAR_IDS.length)];
      const color = PAINT_COLORS[Math.floor(Math.random() * PAINT_COLORS.length)];
      this.addRacer({ rid: rid++, name: names[b % names.length], car, color, style: randomStyle(), bot: true, slot: slot++ });
    }
    for (const h of order) {
      this.addRacer({ rid: rid++, name: h.name, car: h.car, color: h.color, style: cleanStyle(h.style), bot: false, slot: slot++, client: h.client });
    }

    const view = {
      startAt: this.startAt, laps: this.laps, mode: this.mode, diff: this.diff, track: this.track.id, weather: this.weather, ranked: !!s.ranked,
      racers: this.racers.map((x) => ({ rid: x.rid, name: x.name, car: x.car, color: x.color, style: x.style, bot: x.bot, slot: x.slot })),
    };
    for (const r of this.racers) if (r.client) this.hooks.sendTo(r.client, { t: 'raceStart', race: { ...view, you: r.rid } });
  }

  now() { return this.hooks.now(); }

  addRacer(o) {
    const k = createKart(o.car, this.track.gridSlot(o.slot));
    placeKart(k, this.track.gridSlot(o.slot), this.track, this.botOpts);
    initLap(k, this.track);
    const r = {
      ...o, k, item: null, shield: false, shieldUntil: 0,
      finished: false, time: null, best: null, gone: false,
      brain: o.bot ? Object.assign(createBotBrain(this.diff), { gripMul: weatherGrip(this.weather) }) : null,
      lapStartT: 0, hitImmune: 0, lastStateAt: 0,
    };
    this.racers.push(r);
    return r;
  }

  removeHuman(c) {
    const r = this.racers.find((x) => x.client === c);
    if (r) { r.gone = true; r.client = null; }
  }

  raceTime() { return this.now() - this.startAt; }

  ranking() {
    return this.racers.filter((r) => !r.gone).sort((a, b) => {
      if (a.dq !== b.dq) return a.dq ? 1 : -1; // disqualified racers come last
      if (a.finished && b.finished) return a.time - b.time;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return raceProgress(b.k) - raceProgress(a.k);
    });
  }

  handle(c, msg) {
    const r = this.racers.find((x) => x.client === c);
    if (!r || r.gone) return;
    switch (msg.t) {
      case 's': { // kart state from a player
        const k = r.k;
        const now = this.now();
        const nx = num(msg.x, k.x), ny = num(msg.y, k.y), nz = num(msg.z, k.z);
        // Anti-cheat: a car can only move so far between two updates. Moves
        // that are too far are ignored, unless it's a respawn back onto the
        // road a little behind where the car was.
        const dt = Math.max(0.05, (now - (r.lastStateAt || now - 50)) / 1000);
        const dist = Math.hypot(nx - k.x, nz - k.z);
        if (dist > MAX_SPEED * dt + 6 && !this.isRespawn(k, nx, nz, dist)) {
          r.strikes = (r.strikes || 0) + 1;
          if (r.strikes >= 30 && !r.dq) this.disqualify(r);
          return;
        }
        r.strikes = Math.max(0, (r.strikes || 0) - 0.05);
        r.lastStateAt = now;
        k.x = nx; k.y = Math.max(-200, Math.min(500, ny)); k.z = nz;
        k.yaw = num(msg.yaw, k.yaw); k.vx = clampAbs(num(msg.vx), MAX_SPEED); k.vz = clampAbs(num(msg.vz), MAX_SPEED);
        k.speed = clampAbs(num(msg.spd), MAX_SPEED);
        if (r.finished) return;
        k.drift = Math.sign(num(msg.dr)); k.dl = Math.max(0, Math.min(3, num(msg.dl) | 0));
        k.boost = msg.b ? 0.1 : 0; k.spin = msg.sp ? 0.1 : 0; k.onGround = !msg.air; k.steer = clampAbs(num(msg.st), 1);
        k.skid = Math.max(0, Math.min(1, num(msg.sk)));
        // the referee counts laps itself from where the car really is (the
        // lap number the player sends is ignored)
        const g = this.track.query(k.x, k.z, k);
        k.mainIdx = g.mainIdx;
        const t = this.raceTime();
        if (t >= 0 && !r.dq && updateLap(k, this.track)) {
          const lapTime = t - r.lapStartT;
          r.lapStartT = t;
          if (r.best == null || lapTime < r.best) r.best = lapTime;
          if (k.lap >= this.laps) this.finishRacer(r, t, r.best);
        }
        break;
      }
      case 'pick': {
        if (this.mode !== 'items' || r.item || r.finished) return;
        const b = this.boxes[msg.id | 0];
        if (!b || !b.active) return;
        if (Math.hypot(b.x - r.k.x, b.z - r.k.z) > 9) return;
        this.takeBox(r, b);
        break;
      }
      case 'use': this.useItem(r); break;
      case 'brk': { // a player smashed a fence/bush/rock: tell everyone else
        const id = msg.id | 0;
        if (id < 0 || id > 100000) return;
        this.hooks.broadcast({ t: 'brk', id, vx: num(msg.vx), vz: num(msg.vz) }, c);
        break;
      }
      case 'finish': {
        // Only believed when the referee saw the car drive every sector of
        // its last lap (the line-crossing update may still be on its way).
        if (r.finished || r.dq) return;
        const k = r.k;
        if (k.lap !== this.laps - 1 || k.cp < SECTORS) return;
        const real = this.raceTime();
        const total = num(msg.total, 0);
        // the player's own clock is a little more exact: use it if it agrees
        const time = Math.abs(total - real) < 3000 ? total : real;
        const lapTime = real - r.lapStartT;
        if (r.best == null || lapTime < r.best) r.best = lapTime;
        k.lap = this.laps;
        this.finishRacer(r, time, r.best);
        break;
      }
    }
  }

  // A respawn puts the car back on the road a little behind where it was
  isRespawn(k, nx, nz, dist) {
    if (dist > 200) return false;
    const g = this.track.query(nx, nz, {});
    if (g.out || Math.abs(g.lat) > (this.track.roadHalf[g.mainIdx] || 8) + 1) return false;
    const N = this.track.N;
    const ahead = ((g.mainIdx - k.mainIdx) % N + N) % N;
    return ahead > N - 260 || ahead < 12; // behind the old spot (or right beside it)
  }

  // Too many impossible moves: out of the race (and last in the results)
  disqualify(r) {
    r.dq = true;
    if (r.client) this.hooks.sendTo(r.client, { t: 'error', msg: 'You were removed from this race for impossible movement. If that was lag, try a steadier connection.' });
    this.hooks.broadcast({ t: 'fx', kind: 'dq', rid: r.rid });
  }

  takeBox(r, b) {
    b.active = false;
    b.respawnAt = this.now() + 3500;
    const rank = this.ranking();
    const pos = rank.indexOf(r);
    const frac = rank.length > 1 ? pos / (rank.length - 1) : 0;
    r.item = rollItem(frac);
    r.uses = r.item === 'triple' ? 3 : 1;
    if (r.client) this.hooks.sendTo(r.client, { t: 'item', item: r.item });
    if (r.bot) r.brain.itemAt = this.now() + 1000 * (r.brain.diff.itemDelay[0] + Math.random() * (r.brain.diff.itemDelay[1] - r.brain.diff.itemDelay[0]));
  }

  useItem(r) {
    if (!r.item || r.finished) return;
    const item = r.item;
    // triple acorns stay in hand until all three are used
    if (item === 'triple' && (r.uses = (r.uses || 3) - 1) > 0) { /* keep it */ } else r.item = null;
    const k = r.k;
    const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
    const now = this.now();
    switch (item) {
      case 'acorn':
      case 'triple':
        if (r.bot) { k.boost = Math.max(k.boost, item === 'triple' ? 1.0 : 1.3); k.boostPow = 1; }
        break;
      case 'storm': {
        // everyone ahead of you gets caught in a shower of pine needles
        const rank = this.ranking();
        const pos = rank.indexOf(r);
        for (let i = 0; i < pos; i++) this.hit(rank[i], 'storm', r);
        break;
      }
      case 'woodpecker': {
        const rank = this.ranking();
        const lead = rank.find((x) => x !== r && !x.finished);
        this.entities.push({
          id: entityId++, type: 'woodpecker', owner: r.rid, target: lead && rank.indexOf(lead) < rank.indexOf(r) ? lead.rid : null,
          x: k.x + fx * 3, y: k.y + 2.5, z: k.z + fz * 3, i: k.mainIdx, lat: 0, born: now, life: 26000,
        });
        break;
      }
      case 'shield':
        r.shield = true;
        r.shieldUntil = now + 20000;
        break;
      case 'missile': {
        const rank = this.ranking();
        const pos = rank.indexOf(r);
        const target = pos > 0 ? rank[pos - 1] : null;
        this.entities.push({
          id: entityId++, type: 'missile', owner: r.rid, target: target ? target.rid : null,
          x: k.x + fx * 3, y: k.y + 1, z: k.z + fz * 3, i: k.mainIdx, lat: 0, born: now, life: 14000,
          hm: k.mainIdx,
        });
        break;
      }
      case 'sap':
        this.entities.push({
          id: entityId++, type: 'sap', owner: r.rid,
          x: k.x - fx * 4, y: k.y + 0.05, z: k.z - fz * 4, born: now, life: 30000,
        });
        break;
    }
    this.hooks.broadcast({ t: 'fx', kind: 'use', item, rid: r.rid });
  }

  hit(r, kind, by) {
    const now = this.now();
    if (r.finished || r.gone || now < r.hitImmune) return;
    if (r.shield) {
      r.shield = false;
      this.hooks.broadcast({ t: 'fx', kind: 'shieldPop', rid: r.rid });
      return;
    }
    r.hitImmune = now + 600;
    if (r.bot) {
      if (kind === 'missile' || kind === 'woodpecker') { r.k.spin = 1.3; r.k.boost = 0; r.k.drift = 0; r.k.driftCharge = 0; r.k.r += Math.random() < 0.5 ? 6 : -6; }
      else if (kind === 'storm') r.k.slow = 1.3;
      else r.k.slow = 1.8;
    } else if (r.client) {
      this.hooks.sendTo(r.client, { t: 'hit', kind, by: by?.name || '' });
    }
    this.hooks.broadcast({ t: 'fx', kind: 'hit', what: kind, rid: r.rid, by: by?.rid || 0 });
  }

  finishRacer(r, time, best) {
    r.finished = true;
    r.time = time;
    r.best = best;
    const place = this.racers.filter((x) => x.finished).length;
    r.place = place;
    if (!this.firstFinishAt && !r.bot) this.firstFinishAt = this.now();
    this.hooks.broadcast({ t: 'finished', rid: r.rid, name: r.name, place, time });
  }

  tick() {
    if (this.over) return;
    const now = this.now();
    const dt = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;
    if (dt <= 0) return; // paused
    const t = now - this.startAt;
    const live = this.racers.filter((r) => !r.gone);

    if (t >= 0) {
      // ---- bots ----
      const humans = live.filter((r) => !r.bot);
      const bestHuman = humans.length ? Math.max(...humans.map((h) => raceProgress(h.k))) : null;
      for (const r of live) {
        if (!r.bot) continue;
        const k = r.k;
        // gentle rubber band to keep races close to the humans
        let rubber = 1;
        if (bestHuman != null) {
          const gap = raceProgress(k) - bestHuman;
          if (gap > 0.12) rubber = 0.93;
          else if (gap < -0.2) rubber = 1.04;
        }
        if (r.finished) rubber = 0.75;
        const input = botInput(k, r.brain, this.track, dt, rubber);
        stepKart(k, input, dt, this.track, this.botOpts);
        k.ev.length = 0;
        // stuck?
        if (Math.abs(k.speed) < 2 && k.spin <= 0) {
          r.brain.stuck += dt;
          if (r.brain.stuck > 2.5) { placeKart(k, this.track.respawnPoint(k.mainIdx), this.track, this.botOpts); r.brain.stuck = 0; }
        } else r.brain.stuck = 0;
        if (!r.finished && updateLap(k, this.track)) {
          const lapTime = t - r.lapStartT;
          r.lapStartT = t;
          if (r.best == null || lapTime < r.best) r.best = lapTime;
          if (k.lap >= this.laps) this.finishRacer(r, t, r.best);
        }
        // items
        if (this.mode === 'items' && !r.finished) {
          if (!r.item) {
            for (const b of this.boxes) {
              if (b.active && Math.abs(b.x - k.x) < 3 && Math.abs(b.z - k.z) < 3) { this.takeBox(r, b); break; }
            }
          } else if (now > r.brain.itemAt) {
            this.botUseItem(r);
          }
        }
      }
      // collisions: bots push themselves (and each other) away from everyone
      for (let a = 0; a < live.length; a++) {
        for (let b = a + 1; b < live.length; b++) {
          const A = live[a], B = live[b];
          if (A.bot && B.bot) collideKarts(A.k, B.k);
          else if (A.bot) collideKarts(A.k, B.k, true);
          else if (B.bot) collideKarts(B.k, A.k, true);
        }
      }
    }

    // ---- items / boxes / entities ----
    for (const b of this.boxes) if (!b.active && now > b.respawnAt) b.active = true;
    for (const r of live) if (r.shield && now > r.shieldUntil) r.shield = false;
    this.updateEntities(dt, now, live);

    // ---- end of race ----
    const humans = live.filter((r) => !r.bot);
    if (humans.length === 0) { this.over = true; this.hooks.onEnd([]); return; }
    if (!this.endAt) {
      if (humans.every((r) => r.finished)) this.endAt = now + 3500;
      else if (this.firstFinishAt && now - this.firstFinishAt > 45000) this.endAt = now;
      else if (t > this.laps * 150000) this.endAt = now;
    }
    if (this.endAt && now >= this.endAt) { this.finishUp(); return; }

    // ---- snapshots ----
    this.snapAcc += dt;
    if (this.snapAcc >= 1 / SNAPSHOT_RATE) {
      this.snapAcc = 0;
      this.sendSnapshot(now, live);
    }
  }

  botUseItem(r) {
    const k = r.k;
    if (r.item === 'storm' || r.item === 'woodpecker') {
      const rank = this.ranking();
      if (rank.indexOf(r) === 0) { r.brain.itemAt = this.now() + 2000; return; } // nobody ahead to hit
    }
    if (r.item === 'triple' && r.uses > 1) r.brain.itemAt = this.now() + 1200;
    if (r.item === 'missile') {
      const rank = this.ranking();
      if (rank.indexOf(r) === 0) { r.brain.itemAt = this.now() + 1500; return; }
    }
    if ((r.item === 'acorn' || r.item === 'triple') && (Math.abs(k.steer) > 0.6 || k.surface === 'verge' || k.drift)) return;
    this.useItem(r);
  }

  updateEntities(dt, now, live) {
    const M = this.track.main;
    for (const e of this.entities) {
      if (now - e.born > e.life) { e.dead = true; continue; }
      if (e.type === 'missile' || e.type === 'woodpecker') {
        const target = e.target ? live.find((r) => r.rid === e.target && !r.finished) : null;
        const speed = e.type === 'woodpecker' ? 90 : 72;
        let homing = false;
        if (target) {
          const dx = target.k.x - e.x, dz = target.k.z - e.z;
          const d = Math.hypot(dx, dz);
          if (d < 40) {
            homing = true;
            const step = Math.min(d, speed * dt);
            e.x += (dx / d) * step; e.z += (dz / d) * step;
            e.y += (target.k.y + 1 - e.y) * Math.min(1, dt * 6);
          } else {
            const g = this.track.query(target.k.x, target.k.z, { hm: target.k.mainIdx, hs: -1 });
            e.lat += (Math.max(-6, Math.min(6, g.lat)) - e.lat) * Math.min(1, dt * 1.5);
          }
        }
        if (!homing) {
          e.i = M.wrap(e.i + (speed * dt) / M.spacing);
          const ii = Math.round(e.i) % M.N;
          const tgtX = M.px[ii] + M.rx[ii] * e.lat;
          const tgtZ = M.pz[ii] + M.rz[ii] * e.lat;
          // ease from the launch point onto the track line
          const f = Math.min(1, dt * 8);
          e.x += (tgtX - e.x) * f; e.z += (tgtZ - e.z) * f;
          e.y += (M.py[ii] + 1 - e.y) * f;
        } else {
          e.i = M.nearest(e.x, e.z, Math.round(e.i)).i;
        }
        for (const r of live) {
          if (r.rid === e.owner && now - e.born < 1200) continue;
          if (r.finished) continue;
          if (Math.abs(r.k.x - e.x) < 2.6 && Math.abs(r.k.z - e.z) < 2.6 && Math.abs(r.k.y + 0.8 - e.y) < 3) {
            this.hit(r, e.type, this.racers.find((x) => x.rid === e.owner));
            e.dead = true;
            break;
          }
        }
      } else if (e.type === 'sap') {
        for (const r of live) {
          if (r.rid === e.owner && now - e.born < 1000) continue;
          if (Math.hypot(r.k.x - e.x, r.k.z - e.z) < 2.9 && Math.abs(r.k.y - e.y) < 2) {
            this.hit(r, 'sap', this.racers.find((x) => x.rid === e.owner));
            e.dead = true;
            break;
          }
        }
      }
    }
    this.entities = this.entities.filter((e) => !e.dead);
  }

  sendSnapshot(now, live) {
    const ks = live.map((r) => {
      const k = r.k;
      const flags = (k.boost > 0 ? 1 : 0) | (k.spin > 0 ? 2 : 0) | (r.shield ? 4 : 0) | (r.finished ? 8 : 0) | (!k.onGround ? 16 : 0);
      const dl = r.bot ? (k.drift ? driftLevel(k.driftCharge) : 0) : (k.dl || 0);
      return [r.rid, r2(k.x), r2(k.y), r2(k.z), Math.round(k.yaw * 1000) / 1000, Math.round(k.speed * 10) / 10, k.drift || 0, dl, flags, r2(k.steer || 0), k.lap || 0, r2(k.skid || 0)];
    });
    const order = this.ranking().map((r) => r.rid);
    const ents = this.entities.map((e) => [e.id, e.type === 'missile' ? 1 : e.type === 'woodpecker' ? 3 : 2, r2(e.x), r2(e.y), r2(e.z)]);
    const bx = this.mode === 'items' ? this.boxes.filter((b) => !b.active).map((b) => b.id) : [];
    this.hooks.broadcast({ t: 'snap', st: now, k: ks, o: order, e: ents, bx });
  }

  finishUp() {
    this.over = true;
    const elapsed = this.now() - this.startAt;
    const list = this.ranking();
    const results = list.map((r, idx) => {
      let time = r.time;
      let est = false;
      if (!r.finished) {
        if (r.bot) {
          const p = Math.max(0.05, raceProgress(r.k));
          time = Math.round(elapsed + (this.laps - p) * (elapsed / p));
          est = true;
        } else time = null;
      }
      if (r.dq) time = null;
      return { rid: r.rid, name: r.name, car: r.car, color: r.color, style: r.style, bot: r.bot, time, best: r.dq ? null : r.best, est, place: idx + 1, finished: r.finished && !r.dq, dq: !!r.dq };
    });
    for (const res of results) {
      const r = this.racers.find((x) => x.rid === res.rid);
      if (r && r.client && !r.dq && this.hooks.onRecord) this.hooks.onRecord(r.client, res.place, res.best, this.track.id, results.length, this.laps);
    }
    this.hooks.onEnd(results);
  }
}
