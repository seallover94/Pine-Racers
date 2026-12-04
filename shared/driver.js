// A computer driver for the real-car physics: plans a safe speed for every
// point of the track, brakes before corners and steers along a racing line.
// Used by the server's bots and by your car's autopilot after the finish.
import { CARS } from './config.js';
import { G, DRIFT_TURN, handlingOf, steerLimitFor } from './physics.js';

const cache = new Map();

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Signed curvature of the main loop at every sample (+ = turning left)
const curvCache = new Map();
export function curvature(track) {
  if (curvCache.has(track)) return curvCache.get(track);
  const M = track.main;
  const out = new Float32Array(M.N);
  const W = 10;
  for (let i = 0; i < M.N; i++) {
    const a = M.wrap(i - W), b = M.wrap(i + W);
    const d = wrapAngle(Math.atan2(M.tx[b], M.tz[b]) - Math.atan2(M.tx[a], M.tz[a]));
    out[i] = d / (2 * W * M.spacing);
  }
  curvCache.set(track, out);
  return out;
}

// Safe speed (m/s) at every sample for a car, before skill scaling
export function speedProfile(track, carId, gripMul = 1) {
  const key = track.id + ':' + carId + ':' + gripMul;
  if (cache.has(key)) return cache.get(key);
  const c = CARS[carId];
  const M = track.main;
  const curv = curvature(track);
  const N = M.N;
  const v = new Float32Array(N);
  const grip = track.grip || new Float32Array(N).fill(1);
  for (let i = 0; i < N; i++) {
    // use the tightest curvature nearby
    let kmax = 0;
    for (let o = -6; o <= 6; o += 2) kmax = Math.max(kmax, Math.abs(curv[M.wrap(i + o)]));
    const R = 1 / Math.max(kmax, 1e-4);
    const latA = c.mu * gripMul * grip[i] * G * 0.8;      // keep a margin
    v[i] = Math.min(c.maxSpeed * 1.05, Math.sqrt(latA * R));
  }
  // braking zones: you can only lose speed so fast (less on ice and snow)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = N - 1; i >= 0; i--) {
      const nx = v[(i + 1) % N];
      const decel = c.brake * 0.62 * Math.min(1, grip[i] * 1.1);
      const lim = Math.sqrt(nx * nx + 2 * decel * M.spacing);
      if (v[i] > lim) v[i] = lim;
    }
  }
  cache.set(key, v);
  return v;
}

// state: { lane, skill } (kept by the caller between frames)
export function driveInput(k, track, state) {
  const M = track.main;
  const c = CARS[k.car];
  const H = handlingOf(state.handling);
  const prof = speedProfile(track, k.car, (state.gripMul || 1) * H.grip);
  const curv = curvature(track);
  const u = k.u;
  const au = Math.abs(u);

  // racing line: drift towards the inside of the coming corner
  const ahead = M.wrap(k.mainIdx + Math.round(28 / M.spacing));
  const turn = curv[ahead];
  const inside = Math.max(-7, Math.min(7, -turn * 260)); // right is +lat, so a left turn pulls to -lat
  // pure pursuit steering
  const Ld = 7 + Math.max(0, u) * 0.4;
  const i = M.wrap(k.mainIdx + Math.round(Ld / M.spacing));
  const half = Math.max(0.5, Math.min(track.roadHalf[i], track.roadHalf[k.mainIdx]) - 3);
  const lane = Math.max(-half, Math.min(half, (state.lane || 0) * 0.5 + inside));
  const tx = M.px[i] + M.rx[i] * lane, tz = M.pz[i] + M.rz[i] * lane;
  const dx = tx - k.x, dz = tz - k.z;
  const fwd = dx * Math.sin(k.yaw) + dz * Math.cos(k.yaw);
  const left = dx * Math.cos(k.yaw) - dz * Math.sin(k.yaw);
  const alpha = Math.atan2(left, Math.max(0.1, fwd));
  const L = c.a + c.b;
  const want = Math.atan((2 * L * Math.sin(alpha)) / Ld);  // + = steer left
  const lim = steerLimitFor(c, au, H);
  let steer = -want / lim;
  steer -= k.slip * 0.6;   // catch slides

  // speed control
  const look = M.wrap(k.mainIdx + Math.round((4 + au * 0.3) / M.spacing));
  let vt = Math.min(prof[look], prof[k.mainIdx]) * (state.skill || 1);
  if (Math.abs(alpha) > 0.6) vt = Math.min(vt, 12); // way off line: slow down
  const input = { up: false, down: false, steer, drift: false };
  if (u < vt - 0.3) input.up = true;
  else if (u > vt + 1.2) input.down = true;

  // ---- drifting drivers: drift through the corners, release for a mini-turbo ----
  if (state.drifty) {
    // how tight is the road over the next stretch?
    let tight = 0, tightSign = 0;
    for (let d = 8; d <= 34; d += 4) {
      const kk = M.wrap(k.mainIdx + Math.round(d / M.spacing));
      if (Math.abs(curv[kk]) > tight) { tight = Math.abs(curv[kk]); tightSign = Math.sign(curv[kk]); }
    }
    // the turn rate the travel direction needs to follow the line (pure pursuit)
    const travel = k.yaw + (k.driftAngle || 0);
    const tf = dx * Math.sin(travel) + dz * Math.cos(travel);
    const tl = dx * Math.cos(travel) - dz * Math.sin(travel);
    const rNeed = (2 * Math.max(0, au) * Math.sin(Math.atan2(tl, Math.max(0.1, tf)))) / Ld; // + = left
    // (drifts turn less on slippery roads, see physics.js)
    const scale = Math.min(1, au / 14) * (0.4 + 0.6 * Math.min(1, state.gripMul || 1));
    const [w, t] = DRIFT_TURN;
    const dt = state.dt || 1 / 60;
    if (!k.drift) {
      state.driftT = 0;
      const dir = -tightSign;                // left turn -> drift left (-1)
      // only drift when the corner really needs at least the widest drift
      if (!state.driftCool && tight > 1 / 70 && u > 13 && dir !== 0 && -dir * rNeed > w * scale) {
        input.drift = true;
        input.steer = dir;
        input.up = true; input.down = false;
      }
      state.driftCool = Math.max(0, (state.driftCool || 0) - dt);
    } else {
      state.driftT = (state.driftT || 0) + dt;
      const dir = k.drift;
      const need = -dir * rNeed;             // turn needed in the drift's direction
      const into = ((need / Math.max(0.1, scale)) - w) / (t - w) * 2 - 1;
      input.drift = true;
      input.steer = Math.max(-1, Math.min(1, into)) * dir;
      input.up = u < vt * 1.25; input.down = false;
      // let go when the corner opens up (or the drift would be too tight)
      if (state.driftT > 0.35 && (tight < 1 / 140 || need < w * scale * 0.5)) {
        input.drift = false;
        input.steer = steer;
        state.driftCool = 0.5;
      }
    }
  }
  return input;
}

export function wrap(a) { return wrapAngle(a); }
