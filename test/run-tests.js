// Run with: npm test
// Physics, drift, AI and server checks. No browser needed.
'use strict';
const path = require('path');
const assert = require('assert');
const fs = require('fs');
const os = require('os');

const shared = (f) => 'file://' + path.join(__dirname, '..', 'public', 'js', 'shared', f);
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

(async () => {
  const { getTrack, TRACK_IDS } = await import(shared('tracks.js'));
  const { makeCar, stepCar, DRIFT, maxCurvature, gearbox } = await import(shared('physics.js'));
  const { carStats, CAR_IDS } = await import(shared('cars.js'));
  const { makeBrain, aiInput } = await import(shared('ai.js'));
  const { wrapAngle } = await import(shared('math.js'));

  const DT = 1 / 120;
  const IN = (o = {}) => ({ throttle: 1, brake: 0, steer: 0, drift: false, ...o });

  /** A car on a long straight of the given track at a given speed. */
  function carAt(trackId = 'pines', frac = 0.02, speed = 30, carId = 'rally') {
    const t = getTrack(trackId);
    const p = t.pointAt(frac * t.length, 0);
    const c = makeCar(carStats(carId), p);
    c.y = p.y;
    c.speed = speed;
    return { t, c, world: { broken: new Set() } };
  }
  function run(c, t, secs, input, world, dt = DT) {
    const evs = [];
    const n = Math.round(secs / dt);
    for (let i = 0; i < n; i++) {
      stepCar(c, typeof input === 'function' ? input(i * dt) : input, dt, t, world);
      evs.push(...c.events);
      c.events.length = 0;
    }
    return evs;
  }
  /** Hop + steer into a drift and hold it. */
  function startDrift(c, t, world, dir = 1) {
    run(c, t, DT, IN({ drift: true, steer: dir }), world);
    run(c, t, 0.05, IN({ drift: true, steer: dir }), world);
    return c.drift.active;
  }

  // ---------------------------------------------------------------- track
  test('tracks build, loop closes and never overlaps itself', () => {
    for (const id of TRACK_IDS) {
      const t = getTrack(id);
      assert(t.length > 1500 && t.length < 3000, id + ' length ' + t.length);
      const gap = Math.hypot(t.x[0] - t.x[t.count - 1], t.z[0] - t.z[t.count - 1]);
      assert(gap < t.spacing * 1.5, 'loop closes');
      for (let i = 0; i < t.count; i += 3) for (let j = i + 40; j < t.count; j += 3) {
        if (t.count - (j - i) < 40) continue;
        const d = Math.hypot(t.x[i] - t.x[j], t.z[i] - t.z[j]);
        assert(d > t.w[i] + t.w[j] + 4, `${id}: samples ${i} and ${j} overlap`);
      }
    }
  });
  test('road grades stay drivable (under 8%) except tiny deck joins', () => {
    for (const id of TRACK_IDS) {
      const t = getTrack(id);
      for (let i = 0; i < t.count; i++) {
        const j = (i + 1) % t.count;
        const dy = Math.abs(t.y[j] - t.y[i]);
        assert(dy / t.spacing < 0.08 || dy < 0.3, `${id} grade at ${i}`);
      }
    }
  });
  test('bridges sit above water and props never sit on the road', () => {
    for (const id of TRACK_IDS) {
      const t = getTrack(id);
      for (let i = 0; i < t.count; i++) if (t.tag[i] === 'bridge') assert(t.y[i] > t.waterLevel + 3, `${id} deck ${i} above water`);
      for (const o of t.obstacles) {
        const q = t.query(o.x, o.z);
        assert(Math.abs(q.lateral) > q.halfWidth + 1, `${id} ${o.type} on road`);
      }
    }
  });
  test('terrain meets the road edge (no floating verges)', () => {
    for (const id of TRACK_IDS) {
      const t = getTrack(id);
      for (let i = 0; i < t.count; i += 5) {
        if (t.tag[i]) continue;
        for (const s of [-1, 1]) {
          const off = t.w[i] + 1;
          const x = t.x[i] + t.tz[i] * off * s, z = t.z[i] - t.tx[i] * off * s;
          const h = t.terrainHeight(x, z);
          assert(Math.abs(h - t.y[i]) < 0.6, `${id} edge ${i} gap ${(h - t.y[i]).toFixed(2)}`);
        }
      }
    }
  });
  test('query: lateral sign and distance are consistent', () => {
    const t = getTrack('pines');
    for (const f of [0.1, 0.33, 0.6, 0.9]) {
      const p = t.pointAt(f * t.length, 3);
      const q = t.query(p.x, p.z);
      assert(Math.abs(q.lateral - 3) < 0.2, 'lateral ' + q.lateral);
      assert(Math.abs(q.dist - f * t.length) < 2, 'dist');
    }
  });

  // ---------------------------------------------------------------- driving basics
  test('accelerates to top speed on a straight, then holds it', () => {
    const { t, c, world } = carAt('pines', 0.0, 0);
    run(c, t, 12, (tt) => IN({ steer: aiSteer(c, t) }), world);
    assert(c.speed > c.stats.maxSpeed * 0.9 && c.speed <= c.stats.maxSpeed * 1.01, 'speed ' + c.speed);
  });
  test('brakes to a stop, then reverses', () => {
    const { t, c, world } = carAt('pines', 0.02, 30);
    run(c, t, 2.5, IN({ throttle: 0, brake: 1 }), world);
    assert(c.speed < 0, 'reversing ' + c.speed);
    assert(c.speed >= -11.01, 'reverse capped');
  });
  test('off-road is slower than road; water slower still', () => {
    const { c, t } = carAt();
    const top = c.stats.maxSpeed;
    for (const [surf, lim] of [['grass', 0.62], ['water', 0.45]]) {
      const car = makeCar(c.stats, t.pointAt(0));
      car.speed = top;
      // Fake a surface by stepping on a stub track that reports it.
      const stub = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), surface: surf, walled: false, outer: 1e9 }), obstaclesNear: () => [], boostPads: [], length: t.length };
      run(car, stub, 6, IN(), { broken: new Set() });
      assert(car.speed < top * lim + 0.5, `${surf} speed ${car.speed.toFixed(1)}`);
    }
  });
  test('gearbox gives sensible gears and rpm', () => {
    assert.strictEqual(gearbox(0, 40).gear, 'N');
    assert.strictEqual(gearbox(-3, 40).gear, 'R');
    let prev = 0;
    for (let v = 1; v <= 40; v += 3) { const g = +gearbox(v, 40).gear; assert(g >= prev); prev = g; }
    assert(prev >= 5);
  });

  // ---------------------------------------------------------------- drift: starting
  test('drift needs speed: no drift below the minimum', () => {
    const { t, c, world } = carAt('pines', 0.02, DRIFT.minSpeed - 2);
    assert(!startDrift(c, t, world));
  });
  test('drift starts with hop + steer at speed (left and right)', () => {
    for (const dir of [-1, 1]) {
      const { t, c, world } = carAt('pines', 0.02, 25);
      assert(startDrift(c, t, world, dir));
      assert.strictEqual(c.drift.dir, dir);
    }
  });
  test('hop then steer inside the window still starts a drift', () => {
    const { t, c, world } = carAt('pines', 0.02, 25);
    run(c, t, 0.15, IN({ drift: true }), world);
    assert(!c.drift.active);
    run(c, t, 0.05, IN({ drift: true, steer: 1 }), world);
    assert(c.drift.active);
  });
  test('steering after the window misses the drift', () => {
    const { t, c, world } = carAt('pines', 0.02, 25);
    run(c, t, DRIFT.pendingWindow + 0.1, IN({ drift: true }), world);
    run(c, t, 0.1, IN({ drift: true, steer: 1 }), world);
    assert(!c.drift.active);
  });
  test('holding drift button without a fresh press does not re-trigger', () => {
    const { t, c, world } = carAt('pines', 0.02, 25);
    startDrift(c, t, world);
    run(c, t, 0.2, IN({ drift: false }), world);
    run(c, t, 0.05, IN({ drift: true, steer: 1 }), world); // fresh press
    assert(c.drift.active);
  });

  // ---------------------------------------------------------------- drift: charging
  function chargeTimes(carId, steerRel) {
    const { t, c, world } = carAt('pines', 0.02, 30, carId);
    startDrift(c, t, world, 1);
    const times = [];
    let time = 0;
    // Open space: disable walls so we only test charging.
    const open = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), walled: false, outer: 1e9, surface: 'road' }), obstaclesNear: () => [] };
    while (time < 10 && times.length < 3) {
      stepCar(c, IN({ drift: true, steer: steerRel }), DT, open, world);
      for (const e of c.events) if (e.type === 'driftStage') times.push(time);
      c.events.length = 0;
      time += DT;
      if (!c.drift.active) break;
    }
    return times;
  }
  test('sparks go blue → orange → purple in order', () => {
    const { t, c, world } = carAt('pines', 0.02, 30);
    startDrift(c, t, world, 1);
    const open = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), walled: false, outer: 1e9, surface: 'road' }), obstaclesNear: () => [] };
    const stages = [];
    for (let i = 0; i < 4 / DT; i++) { stepCar(c, IN({ drift: true, steer: 1 }), DT, open, world); for (const e of c.events) if (e.type === 'driftStage') stages.push(e.stage); c.events.length = 0; }
    assert.deepStrictEqual(stages, [1, 2, 3]);
    assert.strictEqual(c.drift.stage, 3, 'stays at purple');
  });
  test('steering into the drift charges faster than steering out', () => {
    const into = chargeTimes('rally', 1), neutral = chargeTimes('rally', 0), out = chargeTimes('rally', -1);
    assert(into[2] < neutral[2] && neutral[2] < out[2], `${into[2]} ${neutral[2]} ${out[2]}`);
  });
  test('every car reaches purple in a sensible time', () => {
    for (const id of CAR_IDS) {
      const times = chargeTimes(id, 1);
      assert.strictEqual(times.length, 3, id);
      assert(times[2] > 1.5 && times[2] < 3.5, `${id} purple at ${times[2].toFixed(2)}s`);
    }
  });
  test('drift tightness: into < neutral < out in turning radius', () => {
    const turn = (s) => {
      const { t, c, world } = carAt('pines', 0.02, 28);
      const open = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), walled: false, outer: 1e9, surface: 'road' }), obstaclesNear: () => [] };
      startDrift(c, t, world, 1);
      const h0 = c.heading;
      for (let i = 0; i < 1 / DT; i++) stepCar(c, IN({ drift: true, steer: s }), DT, open, world);
      return Math.abs(wrapAngle(c.heading - h0));
    };
    const a = turn(1), b = turn(0), d = turn(-1);
    assert(a > b && b > d && d > 0.05, `${a} ${b} ${d}`);
  });

  // ---------------------------------------------------------------- drift: releasing
  for (const stage of [0, 1, 2, 3]) {
    test(`release at stage ${stage} gives ${stage ? 'a level ' + stage + ' mini-turbo' : 'no boost'}`, () => {
      const { t, c, world } = carAt('pines', 0.02, 30);
      const open = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), walled: false, outer: 1e9, surface: 'road' }), obstaclesNear: () => [] };
      startDrift(c, t, world, 1);
      let guard = 0;
      while (c.drift.stage < stage && guard++ < 1000) stepCar(c, IN({ drift: true, steer: 1 }), DT, open, world);
      c.events.length = 0;
      const before = c.speed;
      stepCar(c, IN({ drift: false }), DT, open, world);
      if (stage === 0) {
        assert.strictEqual(c.boost, 0);
        assert(!c.events.some((e) => e.type === 'miniTurbo'));
      } else {
        const ev = c.events.find((e) => e.type === 'miniTurbo');
        assert(ev && ev.stage === stage);
        assert(Math.abs(c.boost - DRIFT.boostTime[stage]) < 0.02, 'boost time ' + c.boost);
        assert(c.speed > before + DRIFT.boostKick[stage] - 0.5, 'speed kick');
      }
      assert(!c.drift.active);
    });
  }
  test('bigger mini-turbos carry you further', () => {
    const far = (stage) => {
      const { t, c, world } = carAt('pines', 0.02, 30);
      const open = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), walled: false, outer: 1e9, surface: 'road' }), obstaclesNear: () => [], boostPads: [] };
      startDrift(c, t, world, 1);
      while (c.drift.stage < stage) stepCar(c, IN({ drift: true, steer: 1 }), DT, open, world);
      stepCar(c, IN(), DT, open, world);
      const x0 = c.x, z0 = c.z;
      c.heading = c.moveHeading = 0;
      for (let i = 0; i < 2 / DT; i++) stepCar(c, IN(), DT, open, world);
      return Math.hypot(c.x - x0, c.z - z0);
    };
    const d1 = far(1), d2 = far(2), d3 = far(3);
    assert(d1 < d2 && d2 < d3, `${d1} ${d2} ${d3}`);
  });
  test('slowing below the cancel speed ends the drift with no boost', () => {
    const { t, c, world } = carAt('pines', 0.02, 30);
    startDrift(c, t, world, 1);
    run(c, t, 1.0, IN({ drift: true, steer: 1 }), world);
    c.speed = DRIFT.cancelSpeed - 1;
    run(c, t, DT * 2, IN({ drift: true, steer: 1, throttle: 0, brake: 1 }), world);
    assert(!c.drift.active);
    assert.strictEqual(c.boost, 0);
  });
  test('hitting a bridge rail cancels the drift', () => {
    const t = getTrack('pines');
    const bi = t.tag.indexOf('bridge') + 10;
    const p = t.pointAt(bi * t.spacing, 0);
    const c = makeCar(carStats('rally'), p);
    c.y = p.y; c.speed = 30;
    const world = { broken: new Set() };
    startDrift(c, t, world, 1);
    c.heading = c.moveHeading = p.heading - 0.9; // aim at the right-hand rail
    const evs = run(c, t, 0.8, IN({ drift: true, steer: 1 }), world);
    assert(evs.some((e) => e.type === 'wall'), 'hit the rail');
    assert(!c.drift.active, 'drift cancelled');
    assert(Math.abs(c.lateral) <= c.hint >= 0 ? t.w[c.hint] : 99, 'kept on the bridge');
  });

  // ---------------------------------------------------------------- frame rates
  test('drift and boost behave the same at 30, 60, 120 and 144 fps', () => {
    const results = [30, 60, 120, 144].map((fps) => {
      const dt = 1 / fps;
      const { t, c, world } = carAt('pines', 0.02, 30);
      const open = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), walled: false, outer: 1e9, surface: 'road' }), obstaclesNear: () => [], boostPads: [] };
      stepCar(c, IN({ drift: true, steer: 1 }), dt, open, world);
      let time = 0, purple = null;
      while (time < 4) {
        stepCar(c, IN({ drift: true, steer: 1 }), dt, open, world);
        time += dt;
        if (purple === null && c.drift.stage === 3) purple = time;
      }
      stepCar(c, IN(), dt, open, world);
      return { purple, boost: c.boost, speed: c.speed };
    });
    const base = results[2];
    for (const r of results) {
      assert(Math.abs(r.purple - base.purple) < 0.1, `purple ${r.purple} vs ${base.purple}`);
      assert(Math.abs(r.boost - base.boost) < 0.1, 'boost');
      assert(Math.abs(r.speed - base.speed) < 2, `speed ${r.speed} vs ${base.speed}`);
    }
  });

  // ---------------------------------------------------------------- corners with a scripted drifter
  /** A simple human-like driver: follows the road, drifts long bends, releases on exit. */
  function aiSteer(c, t) {
    const tp = t.pointAt(c.dist + 10 + Math.max(0, c.speed) * 0.5, 0);
    return Math.max(-1, Math.min(1, -wrapAngle(Math.atan2(tp.x - c.x, tp.z - c.z) - c.heading) * 2.4));
  }
  for (const id of ['pines', 'sawmill']) for (const carId of CAR_IDS) {
    test(`hard AI drives a clean lap of ${id} in the ${carId} (with drifts and turbos)`, () => {
      const t = getTrack(id);
      const s = t.gridSlot(0);
      const c = makeCar(carStats(carId), s);
      c.y = s.y;
      const brain = makeBrain('hard', 0, 3);
      const world = { broken: new Set() };
      let time = 0, travelled = 0, last = null, walls = 0, turbos = 0, off = 0;
      while (travelled < t.length && time < 120) {
        stepCar(c, aiInput(c, brain, t, DT, [c]), DT, t, world);
        if (last !== null) { let d = c.dist - last; if (d < -t.length / 2) d += t.length; travelled += d; }
        last = c.dist;
        for (const e of c.events) { if (e.type === 'wall' || e.type === 'crash') walls++; if (e.type === 'miniTurbo') turbos++; }
        c.events.length = 0;
        if (c.surface !== 'road') off += DT;
        time += DT;
      }
      assert(travelled >= t.length, `finished (${travelled.toFixed(0)}/${t.length.toFixed(0)})`);
      assert(time < 75, 'lap time ' + time.toFixed(1));
      assert(walls === 0, 'wall/crash hits: ' + walls);
      assert(off < 1, 'off-road seconds ' + off.toFixed(1));
      assert(turbos >= 1, 'used mini-turbos');
    });
  }
  test('S-curve: drift left, release, drift right', () => {
    const { t, c, world } = carAt('pines', 0.02, 30);
    const open = { ...t, ground: (x, z, h) => ({ ...t.ground(x, z, h), walled: false, outer: 1e9, surface: 'road' }), obstaclesNear: () => [] };
    startDrift(c, open, world, -1);
    for (let i = 0; i < 1.2 / DT; i++) stepCar(c, IN({ drift: true, steer: -1 }), DT, open, world);
    c.events.length = 0;
    stepCar(c, IN(), DT, open, world);
    assert(c.events.some((e) => e.type === 'miniTurbo'), 'first turbo');
    run(c, open, 0.1, IN(), world);
    startDrift(c, open, world, 1);
    assert(c.drift.active && c.drift.dir === 1, 'second drift goes right');
  });

  // ---------------------------------------------------------------- world interactions
  test('boost pads give a boost', () => {
    const t = getTrack('pines');
    const pad = t.boostPads[0];
    const p = t.pointAt(pad.dist - 15, pad.lateral);
    const c = makeCar(carStats('rally'), p);
    c.y = p.y; c.speed = 25;
    const evs = run(c, t, 1, IN({ steer: 0 }), { broken: new Set() });
    assert(evs.some((e) => e.type === 'pad'));
  });
  test('fences and bushes break and slow you; trees and boulders stop you', () => {
    const t = getTrack('pines');
    for (const type of ['fence', 'bush', 'tree', 'rock']) {
      const o = t.obstacles.find((x) => x.type === type && !x.far && Math.abs(t.query(x.x, x.z).lateral) < t.query(x.x, x.z).halfWidth + 25);
      const c = makeCar(carStats('rally'), { x: o.x, z: o.z - 8, y: 0, heading: 0, index: -1 });
      c.y = t.ground(c.x, c.z).y;
      c.speed = 25;
      const world = { broken: new Set() };
      const evs = run(c, t, 0.6, IN({ throttle: 0 }), world);
      if (type === 'fence' || type === 'bush') {
        assert(evs.some((e) => e.type === 'break' && e.id === o.id), type + ' breaks');
        assert(world.broken.has(o.id));
      } else {
        assert(evs.some((e) => e.type === 'crash'), type + ' crash');
        assert(Math.hypot(c.x - o.x, c.z - o.z) >= o.r * (o.s || 1) * 0.7, 'not inside the ' + type);
      }
    }
  });
  test('normal steering cannot take the tightest corner flat out (needs braking or a drift)', () => {
    let maxC = 0;
    for (const id of TRACK_IDS) for (const k of getTrack(id).curv) maxC = Math.max(maxC, Math.abs(k));
    assert(maxCurvature(carStats('rally'), 41) < maxC);
    assert(maxCurvature(carStats('rally'), 15) > maxC);
  });
  test('upgrades raise stats, and can be switched off (Time Trial)', () => {
    const base = carStats('rally', {}), up = carStats('rally', { engine: 3, tyres: 3, brakes: 3 });
    assert(up.maxSpeed > base.maxSpeed && up.handling > base.handling && up.brake > base.brake);
    const off = carStats('rally', { engine: 3, tyres: 3, brakes: 3 }, false);
    assert.strictEqual(off.maxSpeed, base.maxSpeed);
  });

  // ---------------------------------------------------------------- server
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinerush-'));
  process.env.DATA_DIR = dataDir;
  const { server } = require('../server.js');
  await new Promise((r) => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (p, body, token) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

  test('server: register, log in, wrong password rejected', async () => {
    const r = await post('/api/register', { name: 'Tester', password: 'secret12' });
    assert.strictEqual(r.status, 200);
    assert(r.body.token);
    const dup = await post('/api/register', { name: 'tester', password: 'whatever1' });
    assert.strictEqual(dup.status, 409);
    const ok = await post('/api/login', { name: 'TESTER', password: 'secret12' });
    assert.strictEqual(ok.status, 200);
    const bad = await post('/api/login', { name: 'Tester', password: 'nope' });
    assert.strictEqual(bad.status, 401);
    await new Promise((res) => setTimeout(res, 400)); // accounts are saved on a short delay
    const raw = fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8');
    assert(!raw.includes('secret12'), 'password never stored in plain text');
    assert(JSON.parse(raw).tester.hash.length === 128, 'scrypt hash stored');
  });
  test('server: lap times are validated, ranked and only improve', async () => {
    const r = await post('/api/register', { name: 'Speedy', password: 'secret12' });
    const tok = r.body.token;
    assert.strictEqual((await post('/api/times', { track: 'pines', time: 10, car: 'rally' }, tok)).status, 400, 'impossibly fast');
    assert.strictEqual((await post('/api/times', { track: 'pines', time: 60 }, null)).status, 401, 'needs sign in');
    const a = await post('/api/times', { track: 'pines', time: 60.5, car: 'rally' }, tok);
    assert(a.body.improved && a.body.rank === 1);
    const b = await post('/api/times', { track: 'pines', time: 65, car: 'rally' }, tok);
    assert(!b.body.improved);
    const list = await fetch(base + '/api/times?track=pines').then((x) => x.json());
    assert.strictEqual(list.times[0].time, 60.5);
  });
  test('server: buying cars and upgrades spends coins server-side', async () => {
    const r = await post('/api/register', { name: 'Buyer', password: 'secret12' });
    const tok = r.body.token;
    const u = await post('/api/buy', { kind: 'upgrade', car: 'rally', upgrade: 'engine' }, tok);
    assert.strictEqual(u.body.profile.owned.rally.engine, 1);
    assert.strictEqual(u.body.profile.coins, 150);
    const tooPricey = await post('/api/buy', { kind: 'car', car: 'muscle' }, tok);
    assert.strictEqual(tooPricey.status, 400);
    const notOwned = await post('/api/buy', { kind: 'upgrade', car: 'buggy', upgrade: 'engine' }, tok);
    assert.strictEqual(notOwned.status, 400);
  });
  test('server: static files and path traversal blocked', async () => {
    const ok = await fetch(base + '/');
    assert.strictEqual(ok.status, 200);
    const bad = await fetch(base + '/../server.js');
    assert.notStrictEqual(bad.status, 200);
    const three = await fetch(base + '/vendor/three/build/three.module.js');
    assert.strictEqual(three.status, 200);
  });

  test('server: repeated bad logins are rate limited', async () => {
    let last;
    for (let i = 0; i < 7; i++) last = await post('/api/login', { name: 'Tester', password: 'bad' + i });
    assert.strictEqual(last.status, 429);
  });

  // ---------------------------------------------------------------- run
  let pass = 0, fail = 0;
  for (const t of tests) {
    try {
      await t.fn();
      pass++;
      console.log('  ✓ ' + t.name);
    } catch (e) {
      fail++;
      console.log('  ✗ ' + t.name + '\n      ' + (e.message || e));
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})();
