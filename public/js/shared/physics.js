// Relaxed arcade driving with hold-to-drift and three-stage mini-turbos.
// Steering: +1 = right. Heading 0 faces +z; turning right lowers the heading.

import { clamp, wrapAngle } from './math.js';

export const DRIFT = {
  minSpeed: 9,          // m/s needed to start a drift
  cancelSpeed: 6.5,     // drift ends (no reward) below this
  hopVel: 3.4,
  pendingWindow: 0.32,  // seconds after the hop in which a steer starts the drift
  stageAt: [0.85, 1.8, 2.9], // charge seconds for blue, orange, purple
  boostTime: [0, 0.7, 1.15, 1.7],
  boostKick: [0, 2.0, 3.2, 4.4],
  curve: 0.027,   // drift path curvature with neutral steering (1/m)
  tighten: 0.026, // extra curvature when steering into the drift
  widen: 0.019,   // less curvature when steering out of it
};

/** Tightest normal (non-drift) turn the car can make at speed v, in 1/m. */
export function maxCurvature(stats, v) {
  return (stats.handling * 0.034 * (1 + 1.4 * Math.max(0, 1 - v / 10))) / (1 + v / 40);
}

export const SURFACE = {
  road: { speed: 1, turn: 1, drag: 0 },
  grass: { speed: 0.6, turn: 0.88, drag: 3 },
  snow: { speed: 0.62, turn: 0.82, drag: 3 },
  water: { speed: 0.42, turn: 0.75, drag: 6 },
};

const GRAVITY = 22;
const CAR_RADIUS = 1.25;

export function makeCar(stats, start) {
  return {
    stats,
    x: start.x, y: start.y, z: start.z,
    heading: start.heading, moveHeading: start.heading,
    speed: 0, vy: 0, steer: 0,
    grounded: true, hint: start.index ?? -1,
    drift: { active: false, dir: 0, charge: 0, stage: 0, pending: 0 },
    prevDrift: false,
    boost: 0, boostLevel: 0,
    spin: 0, shield: 0,
    surface: 'road', dist: 0, lateral: 0,
    lastPad: -1, padCooldown: 0,
    events: [],
  };
}

/** Advance one car by dt seconds. world.broken is a Set of obstacle ids. */
export function stepCar(car, input, dt, track, world = { broken: new Set() }) {
  const st = car.stats;
  const ev = car.events;
  dt = Math.min(dt, 0.05);

  car.steer += (input.steer - car.steer) * Math.min(1, dt * 12);
  car.padCooldown = Math.max(0, car.padCooldown - dt);
  car.shield = Math.max(0, car.shield - dt);

  let g = track.ground(car.x, car.z, car.hint);
  car.hint = g.index;
  const surf = SURFACE[g.surface] || SURFACE.road;
  car.surface = g.surface;

  // ---- Spin-out from hazards: no control for a moment.
  if (car.spin > 0) {
    car.spin -= dt;
    car.heading = wrapAngle(car.heading + 10 * dt);
    car.speed *= Math.max(0, 1 - 2.2 * dt);
    endDrift(car, false);
    input = { throttle: 0, brake: 0, steer: 0, drift: false };
  }

  // ---- Longitudinal
  let vmax = st.maxSpeed * surf.speed;
  if (car.boost > 0) vmax = Math.max(vmax, st.maxSpeed * (g.surface === 'road' ? 1.3 : 1.12));
  if (car.drift.active) vmax *= 0.985;
  const throttle = clamp(input.throttle, 0, 1), brake = clamp(input.brake, 0, 1);
  if (car.boost > 0) {
    car.speed += st.accel * 1.6 * dt;
  } else if (throttle > 0 && car.speed >= -0.5) {
    const r = clamp(car.speed / vmax, 0, 1);
    car.speed += st.accel * throttle * (1 - r * r) * dt;
  }
  if (brake > 0) {
    if (car.speed > 0.5) car.speed -= st.brake * brake * dt;
    else if (throttle < 0.1) car.speed = Math.max(-11, car.speed - 9 * brake * dt);
  }
  if (throttle === 0 && brake === 0 && car.boost <= 0) {
    const drag = (2.2 + 0.0015 * car.speed * car.speed) * dt;
    car.speed = Math.abs(car.speed) <= drag ? 0 : car.speed - Math.sign(car.speed) * drag;
  }
  if (surf.drag && Math.abs(car.speed) > 2) car.speed -= Math.sign(car.speed) * surf.drag * dt;
  if (car.speed > vmax) car.speed -= Math.min(car.speed - vmax, (car.speed - vmax) * 1.8 * dt + 4 * dt);
  car.boost = Math.max(0, car.boost - dt);
  if (car.boost === 0) car.boostLevel = 0;

  // ---- Drift (hold to drift, release for a mini-turbo)
  const d = car.drift;
  const pressed = input.drift && !car.prevDrift;
  car.prevDrift = !!input.drift;
  if (pressed && car.grounded && car.speed > DRIFT.minSpeed && !d.active) {
    car.vy = DRIFT.hopVel;
    car.grounded = false;
    d.pending = DRIFT.pendingWindow;
    ev.push({ type: 'hop' });
  }
  if (d.pending > 0 && !d.active) {
    d.pending -= dt;
    if (input.drift && Math.abs(input.steer) > 0.3 && car.speed > DRIFT.minSpeed) {
      d.active = true;
      d.dir = Math.sign(input.steer);
      d.charge = 0;
      d.stage = 0;
      d.pending = 0;
      ev.push({ type: 'driftStart', dir: d.dir });
    }
    if (!input.drift) d.pending = 0;
  }
  if (d.active) {
    if (!input.drift) {
      endDrift(car, true);
    } else if (car.speed < DRIFT.cancelSpeed) {
      endDrift(car, false);
    } else {
      const into = clamp(input.steer * d.dir, -1, 1);
      // Steering into the drift charges faster, steering out of it slower.
      d.charge += dt * st.driftCharge * (0.75 + (into > 0 ? 0.7 * into : 0.35 * into));
      let stage = 0;
      for (let s = 0; s < 3; s++) if (d.charge >= DRIFT.stageAt[s]) stage = s + 1;
      if (stage > d.stage) { d.stage = stage; ev.push({ type: 'driftStage', stage }); }
    }
  }

  // ---- Steering (curvature based, so turning feels the same at any speed)
  const absV = Math.abs(car.speed);
  let turn;
  if (d.active) {
    const into = clamp(input.steer * d.dir, -1, 1);
    const k = DRIFT.curve + (into > 0 ? into * DRIFT.tighten : into * DRIFT.widen);
    turn = d.dir * k * Math.max(absV, 12);
  } else {
    turn = car.steer * maxCurvature(st, absV) * absV * surf.turn * (car.speed < 0 ? -1 : 1);
  }
  car.heading = wrapAngle(car.heading - turn * dt);

  // The direction of travel follows the nose; much more loosely while drifting.
  let k = d.active ? 3.2 : st.grip * (g.surface === 'snow' ? 0.75 : 1);
  if (absV < 1.5 || car.speed < 0) k = 40;
  car.moveHeading = wrapAngle(car.moveHeading + wrapAngle(car.heading - car.moveHeading) * Math.min(1, k * dt));

  // ---- Integrate
  const px = car.x, pz = car.z;
  car.x += Math.sin(car.moveHeading) * car.speed * dt;
  car.z += Math.cos(car.moveHeading) * car.speed * dt;

  g = track.ground(car.x, car.z, car.hint);
  car.hint = g.index;

  // ---- Walls: bridges and tunnels have hard edges, everything has an outer fence.
  const lim = g.walled ? g.halfWidth - 1.1 : g.outer;
  const lat = g.lateral;
  if (Math.abs(lat) > lim) {
    if (g.walled && Math.abs(lat) > lim + 3) {
      // Came from outside the bridge/tunnel (e.g. off-road next to it): just block.
      car.x = px; car.z = pz;
      car.speed *= 0.3;
      endDrift(car, false);
      ev.push({ type: 'wall', strength: 0.6 });
    } else {
      const push = Math.sign(lat) * lim - lat;
      car.x += g.tz * push;
      car.z += -g.tx * push;
      const roadHeading = Math.atan2(g.tx, g.tz);
      const rel = wrapAngle(car.moveHeading - roadHeading);
      const impact = Math.abs(Math.sin(rel));
      car.speed *= 1 - 0.55 * impact;
      // Scrape along the wall rather than sticking to it.
      const fwd = Math.abs(rel) < Math.PI / 2 ? roadHeading : wrapAngle(roadHeading + Math.PI);
      car.heading = wrapAngle(car.heading + wrapAngle(fwd - car.heading) * 0.35);
      car.moveHeading = wrapAngle(car.moveHeading + wrapAngle(fwd - car.moveHeading) * 0.7);
      if (impact > 0.3) endDrift(car, false);
      if (impact > 0.12) ev.push({ type: 'wall', strength: impact });
    }
    g = track.ground(car.x, car.z, car.hint);
  }

  // ---- Obstacles
  for (const o of track.obstaclesNear(car.x, car.z)) {
    if (world.broken.has(o.id)) continue;
    const rr = o.r * (o.s || 1) * (o.type === 'tree' ? 0.7 : 1) + CAR_RADIUS;
    const dx = car.x - o.x, dz = car.z - o.z;
    const dist2 = dx * dx + dz * dz;
    if (dist2 >= rr * rr) continue;
    if (o.breakable) {
      world.broken.add(o.id);
      car.speed *= o.type === 'fence' ? 0.8 : 0.86;
      ev.push({ type: 'break', id: o.id, kind: o.type });
      continue;
    }
    const dist = Math.sqrt(dist2) || 0.01;
    const nx = dx / dist, nz = dz / dist;
    car.x = o.x + nx * rr;
    car.z = o.z + nz * rr;
    const vx = Math.sin(car.moveHeading), vz = Math.cos(car.moveHeading);
    const into = -(vx * nx + vz * nz) * Math.sign(car.speed || 1);
    if (into > 0) {
      car.speed *= 1 - 0.65 * into / Math.sqrt(st.weight);
      endDrift(car, false);
      ev.push({ type: 'crash', strength: into });
    }
  }

  // ---- Vertical: follow the ground, fly a little off crests and hops.
  const gy = g.y;
  if (car.vy > 0 || car.y > gy + 0.05) {
    car.vy -= GRAVITY * dt;
    car.y += car.vy * dt;
    if (car.y <= gy) {
      if (!car.grounded && car.vy < -6) ev.push({ type: 'land', strength: Math.min(1, -car.vy / 15) });
      car.y = gy; car.vy = 0; car.grounded = true;
    } else {
      car.grounded = car.y - gy < 0.25;
    }
  } else {
    // Driving over a crest at speed: let the car leave the ground a touch.
    const drop = car.y - gy;
    car.y = gy;
    car.vy = 0;
    car.grounded = true;
    if (drop > 0.35 && absV > 25) { car.y += drop; car.vy = -1; car.grounded = false; }
  }

  // ---- Boost pads
  if (car.padCooldown === 0) {
    for (const p of track.boostPads) {
      let dd = g.dist - p.dist;
      if (dd > track.length / 2) dd -= track.length;
      if (dd < -track.length / 2) dd += track.length;
      if (Math.abs(dd) < p.len / 2 && Math.abs(g.lateral - p.lateral) < p.halfWidth && car.speed > 0) {
        car.boost = Math.max(car.boost, 1.3);
        car.boostLevel = Math.max(car.boostLevel, 2);
        car.speed = Math.max(car.speed, st.maxSpeed * 1.05);
        car.padCooldown = 1;
        ev.push({ type: 'pad' });
      }
    }
  }

  car.surface = g.surface;
  car.dist = g.dist;
  car.lateral = g.lateral;
  return car;
}

export function endDrift(car, reward) {
  const d = car.drift;
  if (!d.active) { d.pending = 0; return; }
  const stage = d.stage;
  d.active = false; d.dir = 0; d.charge = 0; d.stage = 0; d.pending = 0;
  if (reward && stage > 0) {
    car.boost = Math.max(car.boost, DRIFT.boostTime[stage]);
    car.boostLevel = stage;
    car.speed += DRIFT.boostKick[stage];
    car.events.push({ type: 'miniTurbo', stage });
  } else {
    car.events.push({ type: 'driftEnd', rewarded: false });
  }
}

/** Approximate gear and rpm for the dashboard. */
export function gearbox(speed, maxSpeed) {
  const v = Math.abs(speed);
  if (speed < -0.5) return { gear: 'R', rpm: 0.3 + Math.min(0.5, v / 12) };
  if (v < 0.5) return { gear: 'N', rpm: 0.12 };
  const tops = [0.22, 0.4, 0.58, 0.76, 0.92, 2].map((f) => f * maxSpeed);
  let gi = 0;
  while (v > tops[gi]) gi++;
  const lo = gi === 0 ? 0 : tops[gi - 1];
  const hi = Math.min(tops[gi], maxSpeed * 1.35);
  const rpm = 0.25 + 0.72 * clamp((v - lo) / Math.max(1, hi - lo), 0, 1);
  return { gear: String(gi + 1), rpm };
}
