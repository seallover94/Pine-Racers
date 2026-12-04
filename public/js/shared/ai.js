// Computer drivers: follow the road, slow for bends, drift the long ones.

import { clamp, wrapAngle } from './math.js';
import { maxCurvature } from './physics.js';

export const AI_LEVELS = {
  easy: { speedMul: 0.84, cornerG: 13, drift: false, mistakes: 0.35, itemDelay: [2, 6] },
  medium: { speedMul: 0.93, cornerG: 17, drift: true, mistakes: 0.15, itemDelay: [1, 4] },
  hard: { speedMul: 1.0, cornerG: 21, drift: true, mistakes: 0.03, itemDelay: [0.5, 2] },
};

export function makeBrain(level, lane, seed = 1) {
  return { level: AI_LEVELS[level] || AI_LEVELS.medium, lane, laneTarget: lane, wobble: seed * 13.7, drifting: false, driftTimer: 0, t: 0, itemTimer: 0 };
}

/** Return the input for one AI car. others: other cars for simple avoidance. */
export function aiInput(car, brain, track, dt, others = [], rubber = 0) {
  brain.t += dt;
  const L = brain.level;
  const v = Math.max(0, car.speed);
  // Gentle lane changes plus a little weave so cars do not stack.
  brain.lane += (brain.laneTarget - brain.lane) * Math.min(1, dt * 0.8);
  const hwHere = track.pointAt(car.dist).halfWidth;
  let lane = clamp(brain.lane + Math.sin(brain.t * 0.3 + brain.wobble) * L.mistakes * 3, -hwHere + 2, hwHere - 2);

  // Avoid the car directly ahead.
  for (const o of others) {
    if (o === car) continue;
    let dd = o.dist - car.dist;
    if (dd < -track.length / 2) dd += track.length;
    if (dd > 0 && dd < 14 && Math.abs(o.lateral - car.lateral) < 2.6) {
      lane = car.lateral + (o.lateral > car.lateral ? -3 : 3);
      lane = clamp(lane, -hwHere + 1.8, hwHere - 1.8);
    }
  }

  const look = 9 + v * 0.5;
  const tp = track.pointAt(car.dist + look, lane);
  const want = Math.atan2(tp.x - car.x, tp.z - car.z);
  const err = wrapAngle(want - car.heading);

  // Corner speed from the sharpest bend coming up.
  let maxCurv = 0;
  const range = 15 + v * 1.4;
  for (let s = 0; s < range; s += 4) {
    const i = Math.floor(((car.dist + s) % track.length) / track.spacing) % track.count;
    maxCurv = Math.max(maxCurv, Math.abs(track.curv[i]));
  }
  const top = car.stats.maxSpeed * L.speedMul * (1 + rubber);
  let cornerV = maxCurv > 1e-4 ? Math.sqrt(L.cornerG / maxCurv) : top;
  // Never faster than the car can actually steer through.
  while (cornerV > 8 && maxCurvature(car.stats, cornerV) < maxCurv * 1.15) cornerV -= 1;
  const targetV = Math.min(top, cornerV);

  let steer = clamp(-err * 2.4, -1, 1);
  let throttle = v < targetV ? 1 : v < targetV + 2 ? 0.3 : 0;
  let brake = v > targetV + 5 ? 0.7 : 0;
  if (car.speed < 3 && Math.abs(err) > 1.2) { throttle = 1; brake = 0; }

  // Drift through long, steady bends.
  let drift = false;
  if (L.drift) {
    if (brain.drifting) {
      brain.driftTimer += dt;
      const dir = car.drift.dir || brain.dir;
      // Steer relative to the drift: +1 tightens, -1 widens.
      steer = clamp(-err * 3 * dir, -1, 1) * dir;
      const bendLeft = maxCurv > 0.007;
      const overTurning = Math.sign(-err) !== dir && Math.abs(err) > 0.3;
      drift = brain.driftTimer < 0.4 || (bendLeft && !overTurning && brain.driftTimer < 4.5);
      if (car.drift.stage >= 1 && !bendLeft) drift = false;
      if (!car.drift.active && brain.driftTimer > 0.5) drift = false;
      if (!drift) brain.drifting = false;
    } else if (maxCurv > 0.016 && v > 19 && Math.abs(err) > 0.1 && brain.t > 1 && v < targetV + 6) {
      brain.drifting = true;
      brain.driftTimer = 0;
      brain.dir = Math.sign(-err);
      drift = true;
      steer = brain.dir;
    }
    if (drift) brake = 0;
  }

  return { throttle, brake, steer, drift, useItem: false };
}
