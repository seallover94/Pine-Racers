// Car physics, shared by the browser (your car) and the server (bots).
//
// A smooth, relaxed driving model: the car follows its front wheels, and
// when you ask for more turn than the tyres can give it gently runs wide
// instead of spinning. Sideways sliding fades out smoothly. Shift is a
// handbrake that lets the tail swing out for a lazy slide. Weight still
// matters: heavier cars accelerate slower, and the body leans and dips
// (that part is drawn in the browser from the accelerations here).
//
// Units are metres, seconds and kilograms. Frame: forward = (sin yaw, cos yaw),
// left = (cos yaw, -sin yaw). Positive yaw rate turns left.
import { CARS, SURFACES } from './config.js';

export const G = 9.81;
export const AIR_GRAVITY = 21;      // a bit stronger than real so jumps stay short
export const KART_RADIUS = 1.7;
// Arcade drifting: hold drift to slide, charge through three spark colours,
// release for a mini-turbo. Charge needed for blue / orange / purple:
export const DRIFT_LEVELS = [0.55, 1.2, 2.0];  // seconds of drifting for each mini-turbo level
export const DRIFT_BOOST = [0, 0.7, 1.2, 1.8];   // mini-turbo seconds per level
export const BOOST_POW = [1, 0.85, 1.0, 1.15];  // mini-turbo strength per level
export const DRIFT_ANGLE = 0.42;                // how far the nose swings in (rad)
export const DRIFT_MIN_SPEED = 8;               // m/s needed to start a drift
export const DRIFT_TURN = [0.25, 1.6];          // turn rate (rad/s) steering out of / into the drift
// how a drift's turn rate depends on steering (-1 = out, +1 = in) and speed
export function driftTurnRate(into, speed) {
  return (DRIFT_TURN[0] + (DRIFT_TURN[1] - DRIFT_TURN[0]) * (into + 1) / 2) * Math.min(1, speed / 14);
}
const NO_UPGRADE = { power: 1, grip: 1, brake: 1 };
const NO_PERK = {};
const SUB = 2;                                  // physics sub-steps per call

const SURFACE = SURFACES;

// Derived constants per car
const DERIVED = {};
for (const [id, c] of Object.entries(CARS)) {
  const P = c.mass * c.accel * 13; // engine power: full shove until ~13 m/s
  const roll = 0.012 * c.mass * G;
  const dragK = (P / c.maxSpeed - roll) / (c.maxSpeed * c.maxSpeed);
  DERIVED[id] = { P, dragK, L: c.a + c.b };
}

export function createKart(car, pos) {
  return {
    car: CARS[car] ? car : 'sports',
    x: pos.x, y: pos.y, z: pos.z, yaw: pos.yaw,
    vx: 0, vz: 0, vy: 0, r: 0,          // world velocity, yaw rate
    u: 0, v: 0,                         // forward / left speed in the car's frame
    delta: 0,                           // front wheel angle
    ax: 0, ay: 0,                       // accelerations (for body lean)
    onGround: true, air: 0,
    steer: 0,
    slip: 0, rearSlip: 0, skid: 0,      // slide angle and 0..1 tyre squeal
    drift: 0, driftCharge: 0, driftAngle: 0, recoverDir: 0,
    boost: 0, boostPow: 1, spin: 0, slow: 0, hop: 0,
    surface: 'road', tunnel: false,
    hm: -1, hs: -1, mainIdx: 0, lat: 0, fenceLat: 19, path: 0,
    speed: 0,
    ev: [],
  };
}

export function driftLevel(charge) {
  if (charge >= DRIFT_LEVELS[2]) return 3;
  if (charge >= DRIFT_LEVELS[1]) return 2;
  if (charge >= DRIFT_LEVELS[0]) return 1;
  return 0;
}

export function placeKart(k, pos, track, opts = {}) {
  k.x = pos.x; k.z = pos.z; k.yaw = pos.yaw;
  k.vx = k.vz = k.vy = 0; k.r = 0; k.u = 0; k.v = 0; k.delta = 0;
  k.drift = 0; k.driftCharge = 0; k.driftAngle = 0; k.boost = 0; k.boostPow = 1; k.spin = 0; k.slow = 0;
  k.hm = -1; k.hs = -1;
  const g = track.query(k.x, k.z, k, opts);
  k.y = g.h; k.onGround = true; k.mainIdx = g.mainIdx; k.lat = g.lat; k.fenceLat = g.fenceLat; k.path = g.path;
}

// Max front-wheel angle at a given speed: lots of lock when slow, gentle when fast
export function steerLimit(c, u) {
  return c.steer / (1 + (u * u) / 380);
}

// Handling styles. 'arcade' (the default) is quick and forgiving, in the
// spirit of Polytrack: instant steering, lots of grip, the car goes where it
// points and walls guide you along. 'classic' is the older, more realistic feel.
export const HANDLING = {
  arcade: { yawEase: 16, grip: 1.8, steer: 1.15, steerFade: 1100, steerEase: 14, wheelRate: 7, latGrip: 22, accel: 1.3, brake: 1.3, wallKeep: 0.95, wallKeepHard: 0.78, wallBounce: 0.12, wallSpin: 0.35, airSteer: 1.4 },
  classic: { yawEase: 7, grip: 1, steer: 1, steerFade: 380, steerEase: 4.5, wheelRate: 1.8, latGrip: 8.5, accel: 1, brake: 1, wallKeep: 0.85, wallKeepHard: 0.55, wallBounce: 1, wallSpin: 1, airSteer: 0 },
};
export function handlingOf(name) { return HANDLING[name] || HANDLING.arcade; }
// The most the front wheels turn at speed u for a handling style
export function steerLimitFor(c, u, h = HANDLING.arcade) {
  return (c.steer * h.steer) / (1 + (u * u) / h.steerFade);
}

// input: { up, down, left, right, drift, steer? (-1..1, + = right), throttle? brake? (0..1) }
// opts:  { speedMul, gripMul, fenceWalls, heightFn, surfaceFn, waterY, obstacles(x, z), handling: 'arcade'|'classic' }
export function stepKart(k, input, dt, track, opts = {}) {
  const h = dt / SUB;
  let g;
  for (let s = 0; s < SUB; s++) g = subStep(k, input, h, track, opts);
  k.speed = k.u;
  return g;
}

function subStep(k, input, dt, track, opts) {
  const c = CARS[k.car];
  const D = DERIVED[k.car];
  const m = c.mass;
  const L = D.L;
  const mul = opts.speedMul || 1;
  const locked = k.spin > 0;

  // ---- inputs ----
  let steerIn = 0;
  if (!locked) {
    steerIn = input.steer != null ? Math.max(-1, Math.min(1, input.steer))
      : (input.right ? 1 : 0) - (input.left ? 1 : 0);
  }
  // pedals: keys are all-or-nothing, a controller trigger can press part way (0..1)
  const thrAmt = locked ? 0 : (input.throttle != null ? Math.max(0, Math.min(1, input.throttle)) : (input.up ? 1 : 0));
  const brkAmt = locked ? 0 : (input.brake != null ? Math.max(0, Math.min(1, input.brake)) : (input.down ? 1 : 0));
  const throttle = thrAmt > 0.02;
  const brakeIn = brkAmt > 0.02;
  const driftBtn = !locked && input.drift;
  const up = (opts.upgrade || NO_UPGRADE);
  const H = handlingOf(opts.handling);
  const PK = c.perk || NO_PERK;          // this car's driving style (see CARS in config.js)

  // ---- velocity in the car's frame ----
  let fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
  let u = k.vx * fx + k.vz * fz;
  const au = Math.abs(u);

  // ---- smooth steering: keys ease the wheels in and out ----
  k.steer += (steerIn - k.steer) * Math.min(1, dt * (k.drift ? Math.max(7, H.steerEase * 0.7) : H.steerEase));
  const target = -k.steer * steerLimitFor(c, au, H);  // right key -> negative (right) angle
  const rate = H.wheelRate;                          // rad/s the wheels can turn
  k.delta += Math.max(-rate * dt, Math.min(rate * dt, target - k.delta));
  const delta = k.delta;

  // ---- grip of this surface ----
  const surf = SURFACE[k.surface] || SURFACE.road;
  const off = PK.offroad || 0;          // off-road cars lose less grip on rough ground
  const sMu = surf.mu < 1 ? 1 - (1 - surf.mu) * (1 - off) : surf.mu;
  const muSurf = sMu * (opts.gripMul || 1) * up.grip;
  const aMax = c.mu * muSurf * G * H.grip * (locked ? 0.5 : 1); // most sideways acceleration the tyres can give

  // ---- arcade drift: hold the drift button and steer ----
  // Starting: needs a direction, some speed and the wheels on the ground.
  if (!k.drift && driftBtn && k.onGround && u > DRIFT_MIN_SPEED && Math.abs(steerIn) > 0.25) {
    k.drift = Math.sign(steerIn);      // +1 = drifting right, -1 = drifting left
    k.driftCharge = 0;
    k.ev.push('driftStart');
  }
  // Ending: let go of the button (mini-turbo), or too slow / hit / airborne too long.
  if (k.drift && (!driftBtn || u < DRIFT_MIN_SPEED - 2 || locked || k.air > 0.6)) {
    if (!driftBtn && !locked && u >= DRIFT_MIN_SPEED - 2) {
      const lvl = driftLevel(k.driftCharge);
      if (lvl > 0) {
        k.boost = Math.max(k.boost, DRIFT_BOOST[lvl] * (PK.turboLen || 1));
        k.boostPow = Math.max(k.boost > 0 && k.boostPow ? k.boostPow : 0, BOOST_POW[lvl]);
        k.ev.push({ type: 'miniturbo', level: lvl });
      } else k.ev.push('driftEnd');
    } else k.ev.push('driftEnd');
    k.drift = 0;
    k.driftCharge = 0;
  }

  // ---- turning ----
  if (k.drift && k.onGround) {
    // The direction you travel curves at a rate you control: steer into the
    // drift to tighten it, away from it to widen it. Speed is kept.
    const into = k.steer * k.drift;                   // -1 wide .. +1 tight
    const turn = driftTurnRate(into, au) * (c.driftTurn || 1) * (0.4 + 0.6 * Math.min(1, opts.gripMul || 1));
    k.r += (-k.drift * turn - k.r) * Math.min(1, dt * 9);
    // the nose swings into the corner while the car slides sideways
    // (driftAngle is signed: travel direction = nose + driftAngle)
    k.driftAngle += (k.drift * DRIFT_ANGLE - k.driftAngle) * Math.min(1, dt * 6);
    k.driftCharge += dt * (1 + 0.25 * Math.max(0, into)) * (surf.mu > 0.6 ? 1 : 0.6) * (PK.driftRate || 1);
  } else if (k.onGround && !locked) {
    // normal driving: follow the front wheels, run wide when out of grip
    let rWant = (u * Math.tan(delta)) / L;
    const demand = Math.abs(u * rWant);
    if (demand > aMax) rWant *= aMax / demand;        // gentle understeer, never a spin
    k.r += (rWant - k.r) * Math.min(1, dt * (k.driftAngle ? Math.max(10, H.yawEase) : H.yawEase));
  } else if (locked) {
    k.r *= Math.exp(-1.2 * dt);                       // hit by a pinecone: spin down slowly
  } else if (H.airSteer) {
    // arcade: you can turn a little in the air to line up the landing
    k.r += (-k.steer * H.airSteer - k.r) * Math.min(1, dt * 4);
  } else {
    k.r *= Math.exp(-0.6 * dt);                       // in the air
  }
  if (!k.drift) {
    k.driftAngle *= Math.exp(-6 * dt);
    if (Math.abs(k.driftAngle) < 0.005) k.driftAngle = 0;
  }
  k.yaw += k.r * dt;
  if (k.yaw > Math.PI) k.yaw -= Math.PI * 2;
  if (k.yaw < -Math.PI) k.yaw += Math.PI * 2;

  // ---- velocity ----
  // In a drift the car travels along (nose + drift angle): it slides
  // sideways smoothly with no speed lost to the slide. After the drift the
  // nose and the travel direction come back together over ~0.4 s.
  const side = k.drift || k.driftAngle !== 0;
  const travel = k.yaw + k.driftAngle;
  fx = Math.sin(travel); fz = Math.cos(travel);
  const lx = fz, lz = -fx;
  u = k.vx * fx + k.vz * fz;
  let v = k.vx * lx + k.vz * lz;
  if (side) { // (also in the air: a drift carries over jumps)
    // all of the speed goes along the travel direction
    u = Math.hypot(u, v) * Math.sign(u || 1);
    v = 0;
  } else if (k.onGround) {
    const latGrip = H.latGrip * Math.min(1.2, muSurf);
    const vTarget = v * Math.exp(-latGrip * dt);
    const maxChange = aMax * dt * 1.1;
    v += Math.max(-maxChange, Math.min(maxChange, vTarget - v));
  } else {
    v *= Math.exp(-0.3 * dt);
  }

  // ---- speed ----
  const boosting = k.boost > 0;
  const bp = boosting ? (k.boostPow || 1) * (PK.boostPow || 1) : 1;
  const u0 = u;
  if (k.onGround) {
    const traction = aMax * (k.drift ? 1.3 : 1);      // you can't accelerate harder than the grip allows
    if (brakeIn && u > 0.8) {
      u -= Math.min(c.brake * up.brake * H.brake, traction * 1.05) * brkAmt * dt * (k.drift ? 0.6 : 1);
      if (u < 0) u = 0;
    } else if (brakeIn) {
      if (u > -9) u -= Math.min(c.accel * 0.55, traction) * brkAmt * dt;
    } else if (throttle) {
      // launch perk: a hard push from low speed that fades out before top speed
      const launch = 1 + ((PK.accel || 1) - 1) * Math.max(0, 1 - au / (c.maxSpeed * 0.85));
      const P = D.P * mul * up.power * launch * (boosting ? 1.4 * bp : 1);
      const F = Math.min(m * c.accel * H.accel * launch * mul * up.power * (boosting ? 1.4 * bp : 1), P / Math.max(1, au));
      u += Math.min(F / m, traction) * thrAmt * dt;
      if (u < -0.5) u += c.brake * 0.6 * dt;          // W while rolling backwards brakes
    }
    if (boosting && !brakeIn) u += 5 * bp * dt;
  }
  // a boost raises your top speed by roughly 12-25% depending on its strength
  const boostTop = boosting ? 1 + 0.18 * bp + 0.04 : 1;
  let drag = D.dragK / (boostTop * boostTop) / (mul * mul * up.power);
  if (k.drift) drag *= 1.06;                          // drifting costs a touch of top speed
  if (k.slow > 0) { drag *= 5; k.slow -= dt; }
  const rollF = surf.roll * (surf.roll > 0.02 ? 1 - off : 1) * G;
  const resist = k.onGround ? (drag * u * Math.abs(u)) / m + rollF * Math.sign(u) * Math.min(1, Math.abs(u)) : (drag * u * Math.abs(u) * 0.6) / m;
  u -= resist * dt;
  if (k.onGround && !throttle && !brakeIn && Math.abs(u) < 0.3) u *= 0.9;
  if (locked) { k.spin -= dt * (PK.spinRecover || 1); u *= 1 - dt * 1.2; }
  if (k.boost > 0) { k.boost -= dt; if (k.boost <= 0) k.boostPow = 1; }

  k.vx = fx * u + lx * v;
  k.vz = fz * u + lz * v;
  // speeds in the nose frame (for the HUD, camera, sound and effects)
  const nfx = Math.sin(k.yaw), nfz = Math.cos(k.yaw);
  const nu = k.vx * nfx + k.vz * nfz;
  const nv = k.vx * nfz - k.vz * nfx;
  // accelerations for the body lean (smoothed)
  k.ax += ((u - u0) / dt - k.ax) * Math.min(1, dt * 6);
  k.ay += (nu * k.r - k.ay) * Math.min(1, dt * 6);
  k.u = nu; k.v = nv;
  k.slip = Math.abs(nu) > 1 ? Math.atan2(nv, Math.abs(nu)) : 0;
  k.rearSlip = k.slip;
  k.skid = k.onGround ? Math.min(1, Math.max(0, (Math.abs(k.slip) - 0.06) * 4) + (k.drift ? 0.5 : 0) + (brakeIn && nu > 14 ? 0.25 : 0)) : 0;

  // ---- move ----
  k.x += k.vx * dt;
  k.z += k.vz * dt;
  const gq = track.query(k.x, k.z, k, opts);
  if (gq.out) {
    k.x = gq.cx; k.z = gq.cz;
    collideWall(k, -gq.nx, -gq.nz, 0.2, false, H); // query gives the outward normal
  }
  if (opts.obstacles) {
    for (const o of opts.obstacles(k.x, k.z)) {
      const dx = k.x - o.x, dz = k.z - o.z;
      const d = Math.hypot(dx, dz);
      const min = o.r + 1.2;
      if (d >= min || d < 1e-4) continue;
      if (o.breakable) {
        if (!o.broken) {
          o.broken = true;
          k.ev.push({ type: 'break', obj: o });
          const keep = o.slow ?? 0.85;
          k.vx *= keep; k.vz *= keep;
        }
        continue;
      }
      const nx = dx / d, nz = dz / d;
      k.x = o.x + nx * min; k.z = o.z + nz * min;
      collideWall(k, nx, nz, 0.25, true, H);
    }
  }
  k.surface = gq.surface;
  k.tunnel = gq.tunnel;
  k.mainIdx = gq.mainIdx;
  k.path = gq.path;
  k.lat = gq.lat;
  k.fenceLat = gq.fenceLat;

  // ---- vertical ----
  if (k.onGround) {
    const dy = gq.h - k.y;
    if (dy > -0.5) {
      k.vy = Math.max(-25, Math.min(30, dy / dt));
      k.y = gq.h;
    } else {
      k.onGround = false;
      k.air = 0;
    }
  }
  if (!k.onGround) {
    k.air += dt;
    k.vy -= AIR_GRAVITY * dt;
    k.y += k.vy * dt;
    if (k.y <= gq.h) {
      k.y = gq.h;
      if (k.air > 0.25) k.ev.push('land');
      k.vy = 0;
      k.onGround = true;
      k.air = 0; // (a long jump used to leave this set, which ended every later drift at once)
    }
  }

  const padT = 1.0 * ((CARS[k.car].perk || NO_PERK).padLen || 1);
  if (k.onGround && gq.surface === 'boost' && k.boost < padT) {
    k.boost = padT;
    k.boostPow = Math.max(k.boostPow || 1, (CARS[k.car].perk || NO_PERK).padPow || 1);
    k.ev.push('pad');
  }
  return gq;
}

// Bounce off a wall or a tree. n = unit normal pointing away from the wall.
function collideWall(k, nx, nz, restitution, hard = false, H = HANDLING.arcade) {
  const vn = k.vx * nx + k.vz * nz;
  if (vn >= 0) return;
  const tx = -nz, tz = nx;
  const vt = k.vx * tx + k.vz * tz;
  // scraping along slows you down, more the harder you hit: a head-on smack
  // costs the full amount once, a light grind along the wall almost nothing
  const sp = Math.hypot(k.vx, k.vz);
  const hit = Math.min(1, -vn / (sp * 0.35 + 0.5));
  const keepT = 1 - (1 - (hard ? H.wallKeepHard : H.wallKeep)) * hit;
  const bounce = restitution * H.wallBounce;
  k.vx = tx * vt * keepT - nx * vn * bounce;
  k.vz = tz * vt * keepT - nz * vn * bounce;
  k.r *= hard ? 0.3 : 0.6;
  // a glancing hit nudges the nose away from the wall
  k.r += (vt > 0 ? -1 : 1) * Math.min(1.2, -vn * 0.04) * (hard ? 1.5 : 1) * H.wallSpin;
  // arcade: a glancing scrape turns the car to run along the wall
  if (H.wallSpin < 1 && -vn < Math.abs(vt) * 0.6) {
    const along = Math.atan2(tx * Math.sign(vt || 1), tz * Math.sign(vt || 1));
    let d = along - k.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) < 0.8) k.yaw += d * 0.25;
  }
  if (-vn > 4) k.ev.push({ type: 'crash', power: -vn, hard });
  // a proper smack into a wall ends the drift (no mini-turbo)
  if (k.drift && -vn > 7) { k.drift = 0; k.driftCharge = 0; k.ev.push('driftEnd'); }
}

// Push two cars apart. If `onlyA` is set only car a moves (used for cars
// whose position is controlled by someone else).
export function collideKarts(a, b, onlyA = false) {
  const dx = a.x - b.x, dz = a.z - b.z;
  const d2 = dx * dx + dz * dz;
  const min = KART_RADIUS * 2;
  if (d2 >= min * min || d2 < 1e-6 || Math.abs(a.y - b.y) > 2.5) return false;
  const d = Math.sqrt(d2);
  const nx = dx / d, nz = dz / d;
  const overlap = min - d;
  const ma = CARS[a.car]?.mass ?? 1300, mb = CARS[b.car]?.mass ?? 1300;
  const shareA = onlyA ? 1 : mb / (ma + mb);
  const shareB = onlyA ? 0 : ma / (ma + mb);
  a.x += nx * overlap * shareA; a.z += nz * overlap * shareA;
  if (!onlyA) { b.x -= nx * overlap * shareB; b.z -= nz * overlap * shareB; }
  const bvx = b.vx || 0, bvz = b.vz || 0;
  const rel = (a.vx - bvx) * nx + (a.vz - bvz) * nz;
  if (rel < 0) {
    const e = 0.35;
    const j = (-(1 + e) * rel) / (1 / ma + 1 / mb);
    a.vx += (nx * j) / ma; a.vz += (nz * j) / ma;
    if (!onlyA) { b.vx -= (nx * j) / mb; b.vz -= (nz * j) / mb; }
    const side = (Math.sin(a.yaw) * nz - Math.cos(a.yaw) * nx);
    a.r = (a.r || 0) + side * Math.min(0.8, -rel * 0.05) * (mb / (ma + mb));
    return true;
  }
  return false;
}

// A pretend six-speed gearbox, so the HUD and the engine sound agree.
// Returns { gear: 'R' | 'N' | 1..6, rpm: 0..1 of the redline }.
const SHIFT = [0, 0.15, 0.3, 0.46, 0.63, 0.82, 1.2];
export const REDLINE = 8000;
export function gearbox(speed, maxSpeed, throttle = false) {
  const s = Math.abs(speed) / maxSpeed;
  if (speed < -0.5) return { gear: 'R', rpm: Math.min(1, 0.18 + s * 3) };
  if (s < 0.01) return { gear: 'N', rpm: throttle ? 0.55 : 0.12 };
  let g = 1;
  while (g < 6 && s > SHIFT[g]) g++;
  const f = (s - SHIFT[g - 1]) / (SHIFT[g] - SHIFT[g - 1]);
  const rpm = g === 1 ? 0.14 + f * 0.82 : 0.52 + f * 0.44;
  return { gear: g, rpm: Math.min(1, rpm + (throttle ? 0.02 : 0)) };
}
