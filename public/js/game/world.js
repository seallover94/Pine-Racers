// Builds a track's world: terrain, valleys, lakes, the road, bridges,
// tunnels, buildings, trees, grass, water, sky, and everything you can crash
// into or smash through. Works for every track in shared/track.js.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getTrack } from '/shared/track.js';
import { curvature } from '/shared/driver.js';
import { rng, fbm, vnoise, smoothstep, lerp, canvasTexture, addWind, windUniforms } from './util.js';
import { getTextures } from './textures.js';
import { createWeatherFx } from './weather-fx.js';

export const WATER_Y = -0.6;

// The track the module is currently building / answering heights for
let track, M, SC, INFO, HW, FENCE, CURV, SNOW = false, DESERT = false;
export let PODIUM = { x: -40, z: 170 };
let grid = new Map();

function bindTrack(t) {
  track = t;
  M = t.main;
  SC = t.short;
  INFO = t.info;
  HW = INFO.halfWidth;
  FENCE = HW + INFO.verge;
  CURV = curvature(t);
  SNOW = INFO.theme === 'snow';
  DESERT = INFO.theme === 'desert';
  PODIUM = INFO.podium || { x: -40, z: 170 };
  LAND = LANDS[INFO.id] || LANDS.pines;
  RIVER = INFO.river || [];
  const tm = M.indexAtU((INFO.tunnel[0] + INFO.tunnel[1]) / 2);
  RIDGE = { x: M.px[tm], z: M.pz[tm], tx: M.tx[tm], tz: M.tz[tm] };
  grid = new Map();
  addPath(M, 0);
  addPath(SC, 1);
}

// ------------------------------------------------------------------
// Fast "how close is the track" lookups
// ------------------------------------------------------------------
const CELL = 16;
const gkey = (ix, iz) => (ix + 2000) * 5000 + (iz + 2000);
function addPath(path, id) {
  for (let k = 0; k < path.N; k++) {
    const key = gkey(Math.floor(path.px[k] / CELL), Math.floor(path.pz[k] / CELL));
    let arr = grid.get(key);
    if (!arr) grid.set(key, (arr = []));
    arr.push(id, k);
  }
}

function nearTrack(x, z, reach = 4) {
  const ix = Math.floor(x / CELL), iz = Math.floor(z / CELL);
  let best = null, bd = Infinity;
  for (let a = -reach; a <= reach; a++) {
    for (let b = -reach; b <= reach; b++) {
      const arr = grid.get(gkey(ix + a, iz + b));
      if (!arr) continue;
      for (let n = 0; n < arr.length; n += 2) {
        const P = arr[n] === 0 ? M : SC;
        const k = arr[n + 1];
        const dx = P.px[k] - x, dz = P.pz[k] - z;
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = { path: arr[n], k }; }
      }
    }
  }
  if (!best) return null;
  const P = best.path === 0 ? M : SC;
  const k = best.k;
  const lat = (x - P.px[k]) * P.rx[k] + (z - P.pz[k]) * P.rz[k];
  return { path: best.path, k, d: Math.sqrt(bd), lat, y: P.py[k] };
}

const inRange = (k, r, pad = 0) => k >= r[0] - pad && k <= r[1] + pad;

// Keep lateral offsets from folding over on the inside of tight corners
function clampLat(k, lat) {
  const c = CURV[k];
  if (Math.abs(c) < 1e-4) return lat;
  const R = 1 / Math.abs(c);
  if (c > 0 && lat < 0) return Math.max(lat, -0.9 * R);   // left turn: inside is -lat
  if (c < 0 && lat > 0) return Math.min(lat, 0.9 * R);
  return lat;
}

// ------------------------------------------------------------------
// Landscape shape
// ------------------------------------------------------------------
let RIVER = [];
let RIDGE = null;
function riverDist(x, z) {
  let best = Infinity;
  for (let i = 0; i < RIVER.length - 1; i++) {
    const [ax, az] = RIVER[i], [bx, bz] = RIVER[i + 1];
    const vx = bx - ax, vz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz)));
    const d = Math.hypot(x - ax - vx * t, z - az - vz * t);
    if (d < best) best = d;
  }
  return best;
}

function lakeE(x, z) {
  const L = INFO.lake;
  if (!L) return 9;
  return Math.hypot((x - L.x) / L.rx, (z - L.z) / L.rz) + (fbm(x * 0.015 + 11, z * 0.015 - 4) - 0.5) * 0.3;
}
function pondE(x, z) {
  const P = INFO.pond;
  if (!P) return 9;
  return Math.hypot((x - P.x) / P.rx, (z - P.z) / P.rz) + (fbm(x * 0.03, z * 0.03) - 0.5) * 0.25;
}
// Is this spot on the frozen lake's ice?
function onIce(x, z) { return !!(INFO.lake && INFO.lake.frozen && lakeE(x, z) < 1.0); }

// Each track's landscape: mountains, high ground, a rock ridge for the tunnel
const LANDS = {
  pines: {
    mountains: [
      { x: 370, z: -255, r: 240, h: 175, p: 1.6 },
      { x: 290, z: -40, r: 120, h: 20, p: 1.6 },   // foothill under the switchbacks
      { x: 460, z: 30, r: 230, h: 120, p: 1.5 },
      { x: 430, z: -470, r: 250, h: 180, p: 1.5 },
      { x: 90, z: -500, r: 240, h: 130, p: 1.6 },
      { x: -270, z: -480, r: 230, h: 120, p: 1.6 },
      { x: -540, z: -120, r: 220, h: 95, p: 1.5 },
      { x: -500, z: 270, r: 220, h: 75, p: 1.5 },
      { x: -60, z: 540, r: 260, h: 70, p: 1.5 },
      { x: 320, z: 450, r: 240, h: 85, p: 1.5 },
    ],
    plateau: (x, z) => 23 * smoothstep(-40, -135, z) * smoothstep(-225, -80, x),
    ridge: true,
  },
  sawmill: {
    mountains: [
      { x: 430, z: -120, r: 240, h: 95, p: 1.6 },   // the slope the switchbacks climb
      { x: -470, z: -60, r: 250, h: 110, p: 1.6 },  // hillside behind the avalanche shed
      { x: 100, z: -540, r: 260, h: 170, p: 1.5 },
      { x: -300, z: -540, r: 240, h: 160, p: 1.5 },
      { x: 460, z: -460, r: 260, h: 190, p: 1.5 },
      { x: 540, z: 60, r: 230, h: 120, p: 1.5 },
      { x: -570, z: 220, r: 220, h: 95, p: 1.5 },
      { x: -80, z: 540, r: 260, h: 85, p: 1.5 },
      { x: 360, z: 430, r: 240, h: 100, p: 1.5 },
    ],
    plateau: (x, z) => 27 * smoothstep(-40, -150, z),
    ridge: false,
  },
};
LANDS.canyon = {
  mountains: [
    { x: 300, z: -330, r: 150, h: 70, p: 1, mesa: true },
    { x: -260, z: -360, r: 160, h: 85, p: 1, mesa: true },
    { x: 470, z: 40, r: 170, h: 60, p: 1, mesa: true },
    { x: 40, z: -520, r: 220, h: 120, p: 1.5 },
    { x: -520, z: -160, r: 200, h: 75, p: 1, mesa: true },
    { x: -520, z: 260, r: 200, h: 55, p: 1.5 },
    { x: -60, z: 520, r: 240, h: 60, p: 1, mesa: true },
    { x: 380, z: 420, r: 230, h: 80, p: 1.5 },
    { x: 560, z: -300, r: 200, h: 140, p: 1.5 },
  ],
  plateau: (x, z) => 18 * smoothstep(-35, -105, z),
  ridge: true,
};
let LAND = LANDS.pines;

function natural(x, z) {
  let h = 0.7 + Math.max(0, fbm(x * 0.0065 + 3.1, z * 0.0065 - 7.7) - 0.32) * 14;
  h += (vnoise(x * 0.09, z * 0.09) - 0.5) * 0.6;
  const pl = LAND.plateau(x, z);
  h += pl * (0.92 + 0.16 * fbm(x * 0.01, z * 0.01, 2));
  for (const m of LAND.mountains) {
    const d = Math.hypot(x - m.x, z - m.z) * (m.mesa ? 0.85 + 0.3 * fbm(x * 0.008 + m.x, z * 0.008, 2) : 1);
    if (d < m.r) {
      const f = 1 - d / m.r;
      // a mesa: steep cliff, then a flat top with a ledge; a mountain: a rounded peak
      if (m.mesa) h += m.h * (smoothstep(0.0, 0.18, f) * 0.62 + smoothstep(0.32, 0.42, f) * 0.38);
      else h += m.h * Math.pow(f, m.p) * (0.78 + 0.44 * fbm(x * 0.02 + m.x, z * 0.02 + m.z));
    }
  }
  if (LAND.ridge) {
    const dx = x - RIDGE.x, dz = z - RIDGE.z;
    const a = dx * RIDGE.tx + dz * RIDGE.tz;
    const b = -dx * RIDGE.tz + dz * RIDGE.tx;
    const e = Math.hypot(a / 90, b / 80);
    if (e < 1) h += 16 * smoothstep(1, 0.45, e) * (0.85 + 0.3 * fbm(x * 0.03, z * 0.03));
  }
  const e = lakeE(x, z);
  if (e < 1.2) {
    const L = INFO.lake;
    // a frozen mountain lake sits on the high ground; a normal one is a basin
    const bed = L.frozen ? L.y - 1.6 : -6;
    h = lerp(h, bed, smoothstep(1.06, 0.8, e));
  }
  const pe = pondE(x, z);
  if (pe < 1.2) h = lerp(h, -3.5, smoothstep(1.06, 0.75, pe));
  // the river, and the valley it has cut through the plateau
  const rd = riverDist(x, z) + (vnoise(x * 0.04, z * 0.04) - 0.5) * 6;
  const valleyHalf = 11 + pl * 1.6;
  if (rd < valleyHalf + 6) {
    const bed = -2.8;
    const t = smoothstep(valleyHalf, 5, rd);
    h = lerp(h, bed, t * t * (1.4 - 0.4 * t));
  }
  return h;
}

// Final ground height with the track flattened in
const TUN_HALF = 17;
function groundInfo(x, z) {
  const n = natural(x, z);
  const t = nearTrack(x, z);
  const out = { h: n, inTunnel: false, latMain: 99, natural: n, trackD: t ? t.d : 999 };
  if (!t) return out;
  const inner = (t.path === 0 ? Math.min(FENCE, track.fence[t.k]) : INFO.shortcut.limit) + 1.5;
  let w = smoothstep(inner, inner + 30, t.d);
  // Under the bridge the valley stays open. Towards each end the ground rises
  // in an embankment that meets the road where the deck ends.
  const [ba, bb] = track.bridgeRange;
  const bIn = t.path === 0 ? Math.min(t.k - ba, bb - t.k) : -1; // samples inside the span
  const onBridge = bIn > 0;
  if (onBridge) {
    const rd = riverDist(x, z);
    const open = smoothstep(0, 14, bIn); // 0 at the deck ends, 1 well inside
    w = Math.max(w, open * (1 - smoothstep(30, 55, rd)));
  }
  // keep the frozen lake flat rather than flattening it to the road
  if (onIce(x, z)) w = Math.max(w, smoothstep(HW + 2, HW + 10, t.d));
  out.h = lerp(t.y - 0.3, n, w);
  if (onBridge && bIn > 4 && Math.abs(t.lat) < HW + 6) out.h = Math.min(out.h, t.y - 2.5);
  if (t.path === 0) {
    out.latMain = Math.abs(t.lat);
    if (INFO.tunnelStyle === 'rock' && inRange(t.k, track.tunnelRange)) {
      if (Math.abs(t.lat) < TUN_HALF) { out.inTunnel = true; out.h = t.y + 12; }
      else if (Math.abs(t.lat) < 36) out.h = Math.max(n, t.y + 12);
    }
  }
  return out;
}

// The terrain mesh is a grid of flat triangles. Anything placed on the ground
// (fences, trees, bridge legs, your car off the road) must use the height of
// those triangles, not the smooth formula, or it floats or sinks between
// grid points.
let TERR = null;
function terrainAt(x, z) {
  const T = TERR;
  if (!T) return groundInfo(x, z).h;
  const fx = (x - T.X0) / T.STEP, fz = (z - T.Z0) / T.STEP;
  const i = Math.floor(fx), j = Math.floor(fz);
  if (i < 0 || j < 0 || i >= T.nx || j >= T.nz) return groundInfo(x, z).h;
  const u = fx - i, v = fz - j;
  const H = T.h, W = T.W;
  const ha = H[j * W + i], hb = H[j * W + i + 1], hc = H[(j + 1) * W + i], hd = H[(j + 1) * W + i + 1];
  if ((i + j) % 2 === 0) {
    // split along b-c
    return u + v <= 1 ? ha + (hb - ha) * u + (hc - ha) * v : hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
  }
  // split along a-d
  return v >= u ? ha + (hd - hc) * u + (hc - ha) * v : ha + (hb - ha) * u + (hd - hb) * v;
}

// Height you drive on (the ice sheet counts as ground)
export function heightAt(x, z) {
  const h = terrainAt(x, z);
  if (onIce(x, z)) return Math.max(h, INFO.lake.y);
  return h;
}
// Surface for driving off the road (the browser's physics asks this)
export function surfaceAt(x, z) {
  if (onIce(x, z)) return 'ice';
  return SNOW ? 'deepsnow' : DESERT ? 'sand' : 'grass';
}

const C = (hex) => new THREE.Color(hex);

// The look: 'lowpoly' = the original faceted, flat-coloured style.
let LOWPOLY = true; // set by buildWorld from Settings > Graphics > Style
let ROAD_SNOW = null; // per-sample snow cover of the road (built with the road)

// Plain one-colour stand-ins for the detailed textures, so every material
// keeps a sensible colour in the low-poly look.
function solidTex(hex) {
  const c = document.createElement('canvas');
  c.width = c.height = 2;
  const x = c.getContext('2d');
  x.fillStyle = hex; x.fillRect(0, 0, 2, 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
let _flat = null;
function flatTextures() {
  if (_flat) return _flat;
  const real = getTextures();
  const c = document.createElement('canvas');
  c.width = c.height = 2;
  const x = c.getContext('2d');
  x.fillStyle = 'rgb(128,128,255)'; x.fillRect(0, 0, 2, 2);
  const flatN = new THREE.CanvasTexture(c);
  _flat = {
    asphalt: solidTex('#5a5e66'), asphaltN: flatN, grass: solidTex('#ffffff'), grassN: flatN,
    dirt: solidTex('#9a7a58'), dirtN: flatN, rock: solidTex('#8e8b84'), rockN: flatN,
    bark: solidTex('#6b4426'), barkN: flatN, wood: solidTex('#a87a4c'), woodN: flatN,
    siding: solidTex('#b8392c'), shingles: solidTex('#4b3a33'), shinglesN: flatN,
    water: real.water, cloud: real.cloud, glow: real.glow,
  };
  return _flat;
}

// Give every triangle one colour (with a little random variation): the low-poly look
function facetColors(geo, colorAt, r, jitter = 0.08) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i += 3) {
    colorAt(i, tmp);
    const j = 1 - jitter / 2 + r() * jitter;
    for (let k = 0; k < 3; k++) { cols[(i + k) * 3] = tmp.r * j; cols[(i + k) * 3 + 1] = tmp.g * j; cols[(i + k) * 3 + 2] = tmp.b * j; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------
// Terrain: smooth, textured, coloured by height/slope/wetness
// ------------------------------------------------------------------
function buildTerrain(r, tex) {
  const X0 = -650, X1 = 760, Z0 = -660, Z1 = 660, STEP = LOWPOLY ? 6 : 5;
  const nx = Math.round((X1 - X0) / STEP), nz = Math.round((Z1 - Z0) / STEP);
  const W = nx + 1, count = W * (nz + 1);
  const pos = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const col = new Float32Array(count * 3);
  const TUN = new Uint8Array(count);
  const LAT = new Float32Array(count);
  const TD = new Float32Array(count);
  const HG = new Float32Array(count);
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      const x = X0 + i * STEP, z = Z0 + j * STEP;
      const g = groundInfo(x, z);
      const id = j * W + i;
      pos[id * 3] = x; pos[id * 3 + 1] = g.h; pos[id * 3 + 2] = z;
      HG[id] = g.h;
      uv[id * 2] = x / 9; uv[id * 2 + 1] = z / 9;
      TUN[id] = g.inTunnel ? 1 : 0; LAT[id] = g.latMain; TD[id] = g.trackD;
    }
  }
  TERR = { X0, Z0, STEP, nx, nz, W, h: HG };
  // colours
  const grassA = C(LOWPOLY ? '#62a042' : '#5b8f3a'), grassB = C(LOWPOLY ? '#7ab651' : '#6f9e45'), grassC = C(LOWPOLY ? '#579238' : '#4d7f33'), dry = C(LOWPOLY ? '#93b45a' : '#8c9a55');
  const sand = C('#c9b88a'), wet = C('#7d7458'), rock = C('#8a877f'), rockDark = C('#6c6a64'), snow = C('#f1f4f6'), forest = C('#3f6b2c');
  const tmp = new THREE.Color();
  const hAt = (i, j) => pos[(Math.min(nz, Math.max(0, j)) * W + Math.min(nx, Math.max(0, i))) * 3 + 1];
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      const id = j * W + i;
      const x = pos[id * 3], y = pos[id * 3 + 1], z = pos[id * 3 + 2];
      const gx = (hAt(i + 1, j) - hAt(i - 1, j)) / (2 * STEP), gz = (hAt(i, j + 1) - hAt(i, j - 1)) / (2 * STEP);
      const slope = Math.hypot(gx, gz);
      const n = fbm(x * 0.02, z * 0.02, 2);
      tmp.copy(grassA).lerp(grassB, n).lerp(grassC, Math.max(0, fbm(x * 0.006 + 9, z * 0.006, 2) - 0.45) * 2);
      if (TD[id] > 60) tmp.lerp(forest, 0.35);              // shaded forest floor
      if (TD[id] < 40) tmp.lerp(dry, 0.3 * (1 - TD[id] / 40)); // trampled grass near the road
      const nearWater = lakeE(x, z) < 1.18 || riverDist(x, z) < 20;
      if (y < -0.3) tmp.copy(wet).lerp(sand, Math.min(1, (y + 6) / 6) * 0.6);
      else if (y < 1.2 && nearWater) tmp.lerp(sand, 0.75);
      const rockAmt = smoothstep(0.55, 1.0, slope) + smoothstep(70, 95, y + vnoise(x * 0.04, z * 0.04) * 15);
      if (rockAmt > 0) tmp.lerp(n > 0.5 ? rock : rockDark, Math.min(1, rockAmt));
      const snowAmt = smoothstep(110, 125, y + vnoise(x * 0.05, z * 0.05) * 20) * (1 - smoothstep(1.0, 1.6, slope));
      if (snowAmt > 0) tmp.lerp(snow, snowAmt);
      if (SNOW) {
        // winter: snow everywhere except steep rock, with slushy edges by the road
        const drift = 0.9 + fbm(x * 0.03, z * 0.03, 2) * 0.12;
        tmp.setRGB(0.9 * drift, 0.93 * drift, 0.98 * drift);
        if (TD[id] < 34) tmp.lerp(C('#b8b4ad'), 0.35 * (1 - TD[id] / 34));
        const rk = smoothstep(0.75, 1.25, slope);
        if (rk > 0) tmp.lerp(n > 0.5 ? rock : rockDark, Math.min(0.85, rk));
        if (y < -0.3) tmp.copy(wet).lerp(C('#9aa3a8'), 0.5);
        if (INFO.lake && lakeE(x, z) < 1.05) tmp.setRGB(0.62, 0.72, 0.8); // lake bed under the ice
      }
      if (DESERT) {
        const sandA = C('#e3b27c'), sandB = C('#d49a62'), red = C('#b9583a'), redDark = C('#8f4430'), bandL = C('#d9845a'), scrub = C('#a8a05c');
        tmp.copy(sandA).lerp(sandB, fbm(x * 0.015, z * 0.015, 2));
        if (TD[id] > 70) tmp.lerp(scrub, Math.max(0, fbm(x * 0.03 + 7, z * 0.03, 2) - 0.55) * 1.2);
        if (TD[id] < 30) tmp.lerp(C('#caa176'), 0.35 * (1 - TD[id] / 30)); // packed sand near the road
        // cliffs and high ground are red rock, in layers
        const rocky = Math.max(smoothstep(0.45, 0.9, slope), smoothstep(14, 26, y));
        if (rocky > 0) {
          const band = Math.floor((y + vnoise(x * 0.02, z * 0.02) * 3) / 4) % 2 ? red : bandL;
          tmp.lerp(slope > 0.9 ? redDark : band, Math.min(1, rocky));
        }
        if (y < -0.3) tmp.copy(C('#a7865e'));
        else if (y < 1.2 && nearWater) tmp.lerp(C('#8fa25a'), 0.6); // green by the oasis
      }
      const j2 = 0.94 + r() * 0.08;
      col[id * 3] = tmp.r * j2; col[id * 3 + 1] = tmp.g * j2; col[id * 3 + 2] = tmp.b * j2;
    }
  }
  const idx = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
      const tris = (i + j) % 2 === 0 ? [[a, c, b], [b, c, d]] : [[a, c, d], [a, d, b]];
      for (const t of tris) {
        // cut the terrain away above the tunnel road
        if ((TUN[t[0]] || TUN[t[1]] || TUN[t[2]]) && LAT[t[0]] < TUN_HALF + 1 && LAT[t[1]] < TUN_HALF + 1 && LAT[t[2]] < TUN_HALF + 1) continue;
        idx.push(t[0], t[1], t[2]);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  if (LOWPOLY) {
    // faceted: each triangle gets one colour, flat lighting
    const vc = geo.attributes.color;
    const avg = (i, out) => {
      const a = geo.index.getX(i), b = geo.index.getX(i + 1), c = geo.index.getX(i + 2);
      out.setRGB((vc.getX(a) + vc.getX(b) + vc.getX(c)) / 3, (vc.getY(a) + vc.getY(b) + vc.getY(c)) / 3, (vc.getZ(a) + vc.getZ(b) + vc.getZ(c)) / 3);
    };
    const flat = facetColors(geo, avg, r, 0.1);
    const mesh = new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }));
    mesh.receiveShadow = true;
    return mesh;
  }
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, map: tex.grass, normalMap: tex.grassN, normalScale: new THREE.Vector2(0.6, 0.6), roughness: 0.95,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// ------------------------------------------------------------------
// Road surface, markings, kerbs, verges, shortcut
// ------------------------------------------------------------------
// Indexed strip along a path between lateral offsets. `lats` may be an
// array, or a function of the sample index returning one (same length).
function strip(P, ks, lats, { y = 0.02, uScale = 1 / 6.5, vScale = 1 / 6.5, clamp = false, yAt = null } = {}) {
  const pos = [], uv = [], idx = [];
  const n = typeof lats === 'function' ? lats(ks[0]).length : lats.length;
  ks.forEach((k, row) => {
    for (const lat0 of typeof lats === 'function' ? lats(k) : lats) {
      const lat = clamp ? clampLat(k, lat0) : lat0;
      const vx = P.px[k] + P.rx[k] * lat, vz = P.pz[k] + P.rz[k] * lat;
      pos.push(vx, yAt ? yAt(vx, vz, k, lat0, P.py[k]) : P.py[k] + y, vz);
      uv.push(lat0 * uScale, k * P.spacing * vScale);
    }
    if (row > 0) {
      const a = (row - 1) * n, b = row * n;
      // wound so the faces point up (they used to point down, so the road,
      // verges and shortcut were culled and you saw the grass underneath)
      for (let c = 0; c < n - 1; c++) idx.push(a + c, a + c + 1, b + c, a + c + 1, b + c + 1, b + c);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// list of sample indices forming runs (skipping ranges), closed loop
function runs(skip) {
  return runsBy((k) => (skip(k) ? null : 'x')).map((r) => r.ks);
}

// contiguous runs grouped by a key (null = skip); neighbouring runs share
// their end sample so there are no gaps
function runsBy(keyFn) {
  const out = [];
  let cur = null;
  for (let k = 0; k <= M.N; k += 2) {
    const kk = k % M.N;
    const key = keyFn(kk);
    if (!cur || key !== cur.key) {
      if (cur && cur.key != null) { cur.ks.push(kk); if (cur.ks.length > 1) out.push(cur); }
      cur = { key, ks: [] };
    }
    if (key != null) cur.ks.push(kk);
  }
  if (cur && cur.key != null && cur.ks.length > 1) out.push(cur);
  return out;
}

function quadsMesh(list, material) {
  const pos = [], colArr = [];
  for (const q of list) {
    const [a, b, c, d, col] = q;
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) colArr.push(col.r, col.g, col.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

function buildRoad(tex) {
  const group = new THREE.Group();
  const RH = track.roadHalf;
  const mats = {
    road: new THREE.MeshStandardMaterial({ map: tex.asphalt, normalMap: tex.asphaltN, normalScale: new THREE.Vector2(0.8, 0.8), roughness: 0.88, color: SNOW ? '#d6dade' : '#e8e8e8' }),
    snow: new THREE.MeshStandardMaterial({ map: tex.dirt, normalMap: tex.dirtN, normalScale: new THREE.Vector2(0.7, 0.7), roughness: 0.75, color: '#f4f6fa' }),
    ice: new THREE.MeshStandardMaterial({ color: '#eef3f7', roughness: 0.6, transparent: true, opacity: 0.55, depthWrite: false }),
  };
  mats.road.userData.road = true;
  // How snowy the road is (0..1): snow drifts in gradually over ~30 m either
  // side of a snow zone instead of switching all at once
  const snowW = new Float32Array(M.N);
  {
    const inSnow = (k) => track.zoneSurf[M.wrap(k)] === 'snow';
    const R = 20;
    for (let k = 0; k < M.N; k++) {
      let d = R + 1; // samples to the nearest zone edge (signed: + inside)
      for (let o = 0; o <= R; o++) {
        if (inSnow(k) !== inSnow(k + o) || inSnow(k) !== inSnow(k - o)) { d = o; break; }
      }
      const s = inSnow(k) ? Math.min(R, d) : -Math.min(R, d);
      snowW[k] = smoothstep(-R, R, s);
    }
  }
  ROAD_SNOW = snowW;
  // the low-poly look keeps snow on the same strip as the asphalt so it can blend
  const surfKey = (k) => {
    if (inRange(k, track.bridgeRange, 1)) return null;
    const z = track.zoneSurf[k];
    if (LOWPOLY && z === 'snow') return 'road';
    return z || 'road';
  };
  const rr = rng(77);
  const facetMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85 });
  facetMat.userData.road = true;
  const asphalt = C(SNOW ? '#46494f' : DESERT ? '#55524f' : '#4f535b'), snowCol = C('#eef1f5'), slush = C('#a9aeb7'), tmpC = new THREE.Color();
  const sandRoad = C('#cda070');
  for (const run of runsBy(surfKey)) {
    const lats = (k) => [-RH[k], -RH[k] * 0.75, -RH[k] / 2, -RH[k] / 4, 0, RH[k] / 4, RH[k] / 2, RH[k] * 0.75, RH[k]];
    let g = strip(M, run.ks, lats, { clamp: true, y: run.key === 'ice' ? 0.03 : 0.02 });
    let mat = mats[run.key] || mats.road;
    if (LOWPOLY && run.key !== 'ice') {
      // faceted asphalt: every triangle a slightly different grey, with snow
      // patches that thicken into a snow-covered road (cleaner in the wheel tracks)
      const cols = 8; // lateral cells per row
      const pos = g.attributes.position;
      g = facetColors(g, (i, out) => {
        const t = i / 3;
        const row = Math.floor(t / (cols * 2));
        const cell = Math.floor((t % (cols * 2)) / 2);
        const k = run.ks[Math.min(run.ks.length - 1, row + 1)];
        const w = snowW[k];
        if (run.key === 'dirt') return out.copy(sandRoad).offsetHSL(0, 0, (rr() - 0.5) * 0.04);
        if (w <= 0.001) return out.copy(asphalt);
        const lat = (cell + 0.5) / cols * 2 - 1;            // -1..1 across the road
        const tracks = Math.abs(Math.abs(lat) - 0.45) < 0.2 ? 0.35 : 0; // where wheels run
        const edge = Math.abs(lat) > 0.8 ? 0.25 : 0;
        const n = vnoise(k * 0.21 + cell * 3.1, cell * 0.7) * 0.6 + rr() * 0.4;
        const cover = w * 1.25 + edge - tracks;
        if (n < cover - 0.15) out.copy(snowCol);
        else if (n < cover + 0.1) out.copy(tmpC.copy(asphalt).lerp(slush, 0.75));
        else out.copy(asphalt);
        return out;
      }, rr, 0.1);
      void pos;
      mat = facetMat;
    }
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    group.add(m);
  }
  // verges out to the fence (trampled grass, or snow)
  const vergeMat = LOWPOLY
    ? new THREE.MeshStandardMaterial({ color: SNOW ? '#eef1f5' : DESERT ? '#d7a873' : '#86a853', roughness: 0.95, flatShading: true })
    : SNOW
      ? new THREE.MeshStandardMaterial({ map: tex.dirt, normalMap: tex.dirtN, color: '#eef1f5', roughness: 0.9 })
      : new THREE.MeshStandardMaterial({ map: tex.dirt, normalMap: tex.dirtN, color: '#a5a77a', roughness: 0.95 });
  const skipNarrow = (k) => inRange(k, track.bridgeRange, 1) || inRange(k, track.tunnelRange, 2) || track.zoneSurf[k] === 'ice';
  for (const ks of runs(skipNarrow)) {
    for (const side of [-1, 1]) {
      const lats = (k) => {
        // starts right at the asphalt edge so there is never a slot beside the road
        const a = RH[k], e = RH[k] + 1.2, b = Math.max(e + 1, track.fence[k] + 1.5);
        const l = [a, e, e + (b - e) / 2, b];
        return side < 0 ? l.map((v) => -v).reverse() : l;
      };
      // the edge touching the kerb stays at road level, the rest lies on the ground
      const yAt = (x, z, k, lat, py) => (Math.abs(lat) <= RH[k] + 1.21 ? py : Math.max(py - 3, terrainAt(x, z) + 0.06));
      const g = strip(M, ks, lats, { y: 0.0, clamp: true, yAt });
      const m = new THREE.Mesh(g, vergeMat);
      m.receiveShadow = true;
      group.add(m);
    }
  }
  // markings and kerbs
  const white = C('#f2f0e8'), red = C('#c8392e'), kw = C('#f4f1ea');
  const quads = [];
  const P = (k, lat, dy) => { const l = clampLat(k, lat); return [M.px[k] + M.rx[k] * l, M.py[k] + dy, M.pz[k] + M.rz[k] * l]; };
  for (let k = 0; k < M.N; k += 2) {
    const k2 = M.wrap(k + 2);
    if (inRange(k, track.bridgeRange, 2)) continue;
    const zone = track.zoneSurf[k];
    if (zone === 'ice') continue;
    const h1 = RH[k], h2 = RH[k2];
    const curv = Math.abs(CURV[k]);
    const corner = curv > 1 / 70;
    const snowy = ROAD_SNOW ? ROAD_SNOW[k] : (zone ? 1 : 0);
    if ((!zone || zone === 'snow') && snowy < 0.55 && Math.floor(k * 7.3) % 10 >= snowy * 18) {
      // edge lines
      for (const s of [-1, 1]) {
        quads.push([P(k, s * (h1 - 0.9), 0.035), P(k2, s * (h2 - 0.9), 0.035), P(k2, s * (h2 - 0.55), 0.035), P(k, s * (h1 - 0.55), 0.035), white]);
      }
      // dashed centre line
      if (Math.floor((k * M.spacing) / 5) % 2 === 0) quads.push([P(k, -0.15, 0.035), P(k2, -0.15, 0.035), P(k2, 0.15, 0.035), P(k, 0.15, 0.035), white]);
    }
    // kerbs on corners (raised a touch, red and white)
    if (corner) {
      const stripe = Math.floor((k * M.spacing) / 2.4) % 2 === 0 ? red : kw;
      for (const s of [-1, 1]) {
        quads.push([P(k, s * h1, 0.05), P(k2, s * h2, 0.05), P(k2, s * (h2 + 1.2), 0.1), P(k, s * (h1 + 1.2), 0.1), stripe]);
      }
    } else if (!SNOW) {
      for (const s of [-1, 1]) {
        quads.push([P(k, s * h1, 0.02), P(k2, s * h2, 0.02), P(k2, s * (h2 + 1.2), 0.0), P(k, s * (h1 + 1.2), 0.0), C('#6d6a5e')]);
      }
    }
  }
  // start line chequers
  const s0 = track.startIdx;
  const cells = 16;
  for (let row = 0; row < 3; row++) {
    for (let c = 0; c < cells; c++) {
      const l0 = -HW + (c * 2 * HW) / cells, l1 = -HW + ((c + 1) * 2 * HW) / cells;
      const k0 = M.wrap(s0 + row), k1 = M.wrap(s0 + row + 1);
      quads.push([P(k0, l0, 0.05), P(k1, l0, 0.05), P(k1, l1, 0.05), P(k0, l1, 0.05), (row + c) % 2 ? C('#111111') : C('#f5f5f5')]);
    }
  }
  const lineMesh = quadsMesh(quads, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
  lineMesh.receiveShadow = true;
  group.add(lineMesh);

  // shortcut: a bumpy dirt track, or a plank logging road
  const ks = [];
  for (let k = 0; k < SC.N; k += 2) ks.push(k);
  const lim = INFO.shortcut.limit;
  const dirtMat = LOWPOLY
    ? new THREE.MeshStandardMaterial({ color: INFO.shortcut.surface === 'wood' ? '#a87a4c' : '#9a7550', roughness: 0.95, flatShading: true })
    : INFO.shortcut.surface === 'wood'
    ? new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, roughness: 0.85, color: '#cbb9a0' })
    : new THREE.MeshStandardMaterial({ map: tex.dirt, normalMap: tex.dirtN, normalScale: new THREE.Vector2(1.5, 1.5), roughness: 1, color: '#d8c8b0' });
  const dg = strip(SC, ks, [-lim - 0.8, -lim / 2, 0, lim / 2, lim + 0.8], { y: 0.0, uScale: 1 / 5, vScale: 1 / 5 });
  const dm = new THREE.Mesh(dg, dirtMat);
  dm.receiveShadow = true;
  group.add(dm);
  return group;
}

// ------------------------------------------------------------------
// Instancing helpers
// ------------------------------------------------------------------
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _e = new THREE.Euler();
function setInst(mesh, i, o) {
  _p.set(o.x, o.y, o.z);
  _e.set(o.rx || 0, o.ry || 0, o.rz || 0, 'YXZ');
  _q.setFromEuler(_e);
  _s.set(o.sx ?? o.s ?? 1, o.sy ?? o.s ?? 1, o.sz ?? o.s ?? 1);
  _m4.compose(_p, _q, _s);
  mesh.setMatrixAt(i, _m4);
}
function instanced(geo, mat, list, { cast = true, receive = true } = {}) {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  list.forEach((o, i) => {
    setInst(mesh, i, o);
    if (o.color) mesh.setColorAt(i, o.color);
  });
  mesh.count = list.length;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.userData.list = list;
  return mesh;
}
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

// A beam between two points (box along local Z)
function beamTo(a, b, w, h) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  return {
    x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, z: (a[2] + b[2]) / 2,
    ry: Math.atan2(dx, dz), rx: -Math.atan2(dy, Math.hypot(dx, dz)), sx: w, sy: h, sz: len,
  };
}

function colorGeo(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex);
  const arr = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < arr.length; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

// noisy blob (for bushes, leaf clusters, rocks)
function blob(radius, detail, amount, seed) {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = vnoise(v.x * 1.3 + seed, v.y * 1.3 + v.z * 0.7 + seed * 2);
    v.multiplyScalar(1 + (n - 0.5) * amount);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------
// Obstacles: things you crash into or smash through
// ------------------------------------------------------------------
const OB_CELL = 12;
class Obstacles {
  constructor() { this.map = new Map(); this.all = []; this.out = []; }
  add(o) {
    o.gid = this.all.length;
    this.all.push(o);
    const key = gkey(Math.floor(o.x / OB_CELL), Math.floor(o.z / OB_CELL));
    let arr = this.map.get(key);
    if (!arr) this.map.set(key, (arr = []));
    arr.push(o);
    return o;
  }
  near(x, z) {
    const out = this.out;
    out.length = 0;
    const ix = Math.floor(x / OB_CELL), iz = Math.floor(z / OB_CELL);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const arr = this.map.get(gkey(ix + a, iz + b));
      if (arr) for (const o of arr) if (!o.broken || !o.breakable) out.push(o);
    }
    return out;
  }
}

// ------------------------------------------------------------------
// Breakable fences
// ------------------------------------------------------------------
function buildFences(tex, obstacles) {
  const posts = [], rails = [];
  const segments = [];
  const q = { hm: -1, hs: -1 };
  const millSpan = INFO.shortcut.style === 'mill' ? millRange() : null;
  const addLine = (P, isMain) => {
    const SPACE = Math.round(4 / P.spacing);
    for (const side of [-1, 1]) {
      let prev = null;
      for (let k = 0; k < P.N; k += SPACE) {
        if (!P.closed && (k < 10 || k > P.N - 10)) { prev = null; continue; }
        if (isMain && (inRange(k, track.tunnelRange, 30) || inRange(k, track.bridgeRange, 30))) { prev = null; continue; }
        if (isMain && track.fence[k] >= track.limit[k] - 0.5) { prev = null; continue; } // open ice: no fence
        if (!isMain && millSpan && k > millSpan[0] - 8 && k < millSpan[1] + 8) { prev = null; continue; } // mill walls instead
        const lim = isMain ? track.fence[k] : INFO.shortcut.limit;
        const lat = isMain ? clampLat(k, side * (lim + 0.4)) : side * (lim + 0.4);
        if (Math.abs(lat) < Math.abs(lim) - 1) { prev = null; continue; } // folded inside a hairpin
        const x = P.px[k] + P.rx[k] * lat, z = P.pz[k] + P.rz[k] * lat;
        q.hm = -1; q.hs = -1;
        const g = track.query(x, z, q);
        const otherInside = isMain ? (g.path === 1 && Math.abs(g.lat) < INFO.shortcut.limit + 1)
          : (g.path === 0 && Math.abs(g.lat) < FENCE + 1);
        if (otherInside) { prev = null; continue; }
        const y = Math.min(P.py[k] + 0.3, terrainAt(x, z)) - 0.05;
        const cur = { x, y, z, post: posts.length };
        posts.push({ x, y, z, ry: (k * 1.7) % 6 });
        if (prev && Math.hypot(x - prev.x, z - prev.z) < 8) {
          const seg = { id: segments.length, rails: [], post: cur.post, broken: false, obs: [] };
          for (const hgt of [0.55, 1.05]) {
            seg.rails.push(rails.length);
            rails.push(beamTo([prev.x, prev.y + hgt, prev.z], [x, y + hgt, z], 0.12, 0.16));
          }
          // three bump circles along the rail
          for (const f of [0.2, 0.5, 0.8]) {
            seg.obs.push(obstacles.add({
              x: prev.x + (x - prev.x) * f, z: prev.z + (z - prev.z) * f, r: 0.7,
              breakable: true, slow: 0.72, kind: 'fence', seg: seg.id, broken: false,
            }));
          }
          segments.push(seg);
        }
        prev = cur;
      }
    }
  };
  addLine(M, true);
  addLine(SC, false);
  const mat = new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, color: '#c9b8a2', roughness: 0.9 });
  const postGeo = new THREE.CylinderGeometry(0.13, 0.16, 2.2, 7);
  postGeo.translate(0, 0.3, 0); // 0.8 m of post below the ground line

  const postMesh = instanced(postGeo, mat, posts);
  const railMesh = instanced(new THREE.BoxGeometry(1, 1, 1), mat, rails);
  return { postMesh, railMesh, segments };
}

// ------------------------------------------------------------------
// The tall trestle bridge over the river valley
// ------------------------------------------------------------------
function buildTrestle(tex) {
  const group = new THREE.Group();
  const [a, b] = track.bridgeRange;
  const planks = [], beams = [], posts = [], footings = [];
  const r = rng(77);
  const woods = ['#a6784a', '#9a6c42', '#b08352', '#8d623b'];
  // deck planks
  for (let k = a - 3; k <= b + 3; k++) {
    const yaw = Math.atan2(M.tx[k], M.tz[k]);
    planks.push({ x: M.px[k], y: M.py[k] - 0.16, z: M.pz[k], ry: yaw, sx: 2 * HW + 3, sy: 0.3, sz: 0.74, color: new THREE.Color(woods[Math.floor(r() * woods.length)]) });
  }
  const P = (k, lat, dy) => [M.px[k] + M.rx[k] * lat, M.py[k] + dy, M.pz[k] + M.rz[k] * lat];
  // stringers, railings
  for (let k = a - 3; k < b + 3; k += 4) {
    const k2 = Math.min(b + 3, k + 4);
    for (const lat of [-HW - 1, -HW / 2, 0, HW / 2, HW + 1]) beams.push(beamTo(P(k, lat, -0.55), P(k2, lat, -0.55), 0.4, 0.5));
    for (const s of [-1, 1]) {
      const lat = s * (HW + 1.2);
      posts.push(beamTo(P(k, lat, -0.3), P(k, lat, 1.4), 0.24, 0.24));
      beams.push(beamTo(P(k, lat, 1.35), P(k2, lat, 1.35), 0.2, 0.22));
      beams.push(beamTo(P(k, lat, 0.7), P(k2, lat, 0.7), 0.14, 0.16));
      beams.push(beamTo(P(k, lat, 0.12), P(k2, lat, 0.12), 0.3, 0.24)); // curb log
    }
  }
  // trestle bents down to the valley floor
  for (let k = a; k <= b; k += 10) {
    const top = M.py[k] - 0.8;
    const ground = Math.min(top - 1, heightAt(M.px[k], M.pz[k]) - 0.5);
    const hgt = top - ground;
    if (hgt < 2) continue;
    const spread = 2 + hgt * 0.12; // legs lean out at the bottom
    const legs = [[-HW + 1, -HW + 1 - spread], [-4, -4], [4, 4], [HW - 1, HW - 1 + spread]];
    for (const [lt, lb] of legs) {
      const t = P(k, lt, -0.8), bt = [M.px[k] + M.rx[k] * lb, ground, M.pz[k] + M.rz[k] * lb];
      posts.push(beamTo(t, bt, 0.5, 0.5));
      footings.push({ x: bt[0], y: ground + 0.2, z: bt[2], s: 1.2 });
    }
    // horizontal girts and X bracing every ~6 m
    const levels = Math.max(1, Math.floor(hgt / 6));
    for (let l = 0; l <= levels; l++) {
      const f = l / levels;
      const y = top - f * hgt;
      const lw = -HW + 1 - spread * f, rw = HW - 1 + spread * f;
      const L = [M.px[k] + M.rx[k] * lw, y, M.pz[k] + M.rz[k] * lw];
      const R = [M.px[k] + M.rx[k] * rw, y, M.pz[k] + M.rz[k] * rw];
      beams.push(beamTo(L, R, 0.28, 0.32));
      if (l < levels) {
        const f2 = (l + 1) / levels, y2 = top - f2 * hgt;
        const lw2 = -HW + 1 - spread * f2, rw2 = HW - 1 + spread * f2;
        const L2 = [M.px[k] + M.rx[k] * lw2, y2, M.pz[k] + M.rz[k] * lw2];
        const R2 = [M.px[k] + M.rx[k] * rw2, y2, M.pz[k] + M.rz[k] * rw2];
        beams.push(beamTo(L, R2, 0.2, 0.22));
        beams.push(beamTo(R, L2, 0.2, 0.22));
      }
    }
    // longitudinal bracing to the next bent
    if (k + 10 <= b) {
      for (const lat of [-4, 4]) beams.push(beamTo(P(k, lat, -0.9), P(k + 10, lat, -0.9 - hgt * 0.5), 0.2, 0.2));
    }
  }
  const mat = new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, roughness: 0.9, color: '#d0c0a8' });
  const plankMat = new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, roughness: 0.85 });
  const box = new THREE.BoxGeometry(1, 1, 1);
  group.add(instanced(box, plankMat, planks));
  group.add(instanced(box, mat, beams));
  group.add(instanced(box, mat, posts));
  const stone = new THREE.MeshStandardMaterial({ map: getTextures().rock, normalMap: getTextures().rockN, color: '#b5b0a6', roughness: 0.95 });
  group.add(instanced(blob(1, 1, 0.3, 3), stone, footings));
  // stone abutments at both ends
  const abut = [];
  for (const k of [a - 2, b + 2]) {
    for (let n = 0; n < 14; n++) {
      // beside the road, half buried in the embankment
      const lat = (n % 2 ? 1 : -1) * (HW + 3.5 + r() * 9);
      const kk = k + Math.round((r() - 0.5) * 8);
      const ax = M.px[kk] + M.rx[kk] * lat, az = M.pz[kk] + M.rz[kk] * lat;
      const s = 1.4 + r() * 1.8;
      abut.push({ x: ax, y: terrainAt(ax, az) - s * 0.35, z: az, s, rx: r() * 3, ry: r() * 3 });
    }
  }
  group.add(instanced(blob(1, 1, 0.35, 8), stone, abut));
  return group;
}

// ------------------------------------------------------------------
// Rock tunnel through the ridge
// ------------------------------------------------------------------
function buildTunnel(tex) {
  const [a0, b0] = track.tunnelRange;
  const a = a0 - 6, b = b0 + 6;
  const K = 16;
  const rings = [];
  const STEP = 3;
  const inW = HW + 1.6, inH = 9.5, outW = 25, outH = 18;
  for (let k = a; k <= b; k += STEP) {
    const inner = [], outer = [];
    for (let j = 0; j <= K; j++) {
      const th = (Math.PI * j) / K;
      const n = 1 + (vnoise(k * 0.11, j * 0.8) - 0.5) * 0.3;
      const P = (lat, h) => [M.px[k] + M.rx[k] * lat, M.py[k] + h, M.pz[k] + M.rz[k] * lat];
      inner.push(P(Math.cos(th) * inW, j === 0 || j === K ? -0.5 : Math.sin(th) * inH));
      outer.push(P(Math.cos(th) * outW * n, j === 0 || j === K ? -2 : Math.sin(th) * outH * n));
    }
    rings.push({ k, inner, outer });
  }
  const pos = [], uv = [], idx = [];
  let vi = 0;
  const quad = (A, B, Cc, D, u0, u1, v0, v1) => {
    pos.push(...A, ...B, ...Cc, ...D);
    uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    idx.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
    vi += 4;
  };
  for (let n = 0; n < rings.length - 1; n++) {
    const A = rings[n], B = rings[n + 1];
    for (let j = 0; j < K; j++) {
      quad(A.inner[j], B.inner[j], B.inner[j + 1], A.inner[j + 1], n * 0.4, (n + 1) * 0.4, j * 0.35, (j + 1) * 0.35);
      quad(A.outer[j], A.outer[j + 1], B.outer[j + 1], B.outer[j], n * 0.6, (n + 1) * 0.6, j * 0.5, (j + 1) * 0.5);
    }
  }
  for (const R of [rings[0], rings[rings.length - 1]]) {
    for (let j = 0; j < K; j++) quad(R.inner[j], R.outer[j], R.outer[j + 1], R.inner[j + 1], 0, 1, j * 0.3, (j + 1) * 0.3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ map: tex.rock, normalMap: tex.rockN, normalScale: new THREE.Vector2(1.5, 1.5), color: DESERT ? '#c8714c' : '#9a958c', roughness: 0.95, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(g, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.add(mesh);
  // lamps along the ceiling
  const lampMat = new THREE.MeshStandardMaterial({ color: '#ffe2b0', emissive: '#ffc46b', emissiveIntensity: 4 });
  const lamps = [];
  for (let k = a0 + 6; k < b0 - 3; k += 14) {
    for (const lat of [-6, 6]) lamps.push({ x: M.px[k] + M.rx[k] * lat, y: M.py[k] + 8.2, z: M.pz[k] + M.rz[k] * lat, ry: Math.atan2(M.tx[k], M.tz[k]) });
  }
  group.add(instanced(new THREE.BoxGeometry(0.5, 0.22, 1.8), lampMat, lamps, { cast: false }));
  // timber portal frames
  const frames = [];
  for (const k of [a0 - 5, b0 + 5]) {
    const P = (lat, h) => [M.px[k] + M.rx[k] * lat, M.py[k] + h, M.pz[k] + M.rz[k] * lat];
    frames.push(beamTo(P(-inW + 0.4, 0), P(-inW + 0.8, 7.5), 0.9, 0.9));
    frames.push(beamTo(P(inW - 0.4, 0), P(inW - 0.8, 7.5), 0.9, 0.9));
    frames.push(beamTo(P(-inW, 7.8), P(inW, 7.8), 0.9, 1.0));
  }
  const wood = new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, color: '#8f7a64', roughness: 0.9 });
  group.add(instanced(new THREE.BoxGeometry(1, 1, 1), wood, frames));
  return group;
}

// ------------------------------------------------------------------
// Log ramps
// ------------------------------------------------------------------
function buildRamps(tex) {
  const group = new THREE.Group();
  const logs = [];
  const sides = [];
  for (const ramp of track.ramps) {
    const [l0, l1] = ramp.lat;
    const pos = [], uv = [], idx = [];
    for (let d = 0; d <= ramp.n; d++) {
      const k = M.wrap(ramp.start + d);
      const h = (ramp.h * d) / ramp.n;
      for (const lat of [l0, l1]) {
        pos.push(M.px[k] + M.rx[k] * lat, M.py[k] + h + 0.03, M.pz[k] + M.rz[k] * lat);
        uv.push(lat / 4, d * M.spacing / 4);
      }
      if (d > 0) { const a = (d - 1) * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      if (d % 2 === 0 && d < ramp.n) {
        const lm = (l0 + l1) / 2;
        logs.push({ x: M.px[k] + M.rx[k] * lm, y: M.py[k] + h + 0.1, z: M.pz[k] + M.rz[k] * lm, ry: Math.atan2(M.tx[k], M.tz[k]), sx: l1 - l0 + 0.6, sy: 1, sz: 1 });
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, roughness: 0.9, side: THREE.DoubleSide }));
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    // side and back walls
    const ke = M.wrap(ramp.start + ramp.n);
    for (const lat of [l0, l1]) {
      const k0 = ramp.start;
      sides.push(beamTo([M.px[k0] + M.rx[k0] * lat, M.py[k0], M.pz[k0] + M.rz[k0] * lat], [M.px[ke] + M.rx[ke] * lat, M.py[ke] + ramp.h / 2, M.pz[ke] + M.rz[ke] * lat], 0.3, ramp.h / 1.4));
    }
    const lm = (l0 + l1) / 2;
    sides.push({ x: M.px[ke] + M.rx[ke] * lm, y: M.py[ke] + ramp.h / 2, z: M.pz[ke] + M.rz[ke] * lm, ry: Math.atan2(M.tx[ke], M.tz[ke]), sx: l1 - l0, sy: ramp.h, sz: 0.3 });
  }
  const logGeo = new THREE.CylinderGeometry(0.32, 0.32, 1, 9);
  logGeo.rotateZ(Math.PI / 2);
  group.add(instanced(logGeo, new THREE.MeshStandardMaterial({ map: getTextures().bark, normalMap: getTextures().barkN, roughness: 0.95 }), logs));
  group.add(instanced(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: tex.wood, color: '#8d7258', roughness: 0.95 }), sides));
  return group;
}

// ------------------------------------------------------------------
// Boost pads: a raised metal plate with lit chevrons set into it, side
// rails with amber lights, and arrows painted on the road before it
// ------------------------------------------------------------------
function buildPads() {
  const tex = canvasTexture(128, 256, (ctx, w, h) => {
    ctx.fillStyle = '#17191d'; ctx.fillRect(0, 0, w, h);
    // brushed plate lines
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    for (let y = 0; y < h; y += 6) ctx.fillRect(0, y, w, 2);
    const grd = ctx.createLinearGradient(0, 0, 0, 128);
    grd.addColorStop(0, '#ffd23a'); grd.addColorStop(1, '#ff7a1a');
    ctx.fillStyle = grd;
    for (let i = 0; i < 2; i++) {
      const y = i * 128;
      ctx.save(); ctx.translate(0, y);
      ctx.beginPath();
      ctx.moveTo(10, 84); ctx.lineTo(64, 20); ctx.lineTo(118, 84); ctx.lineTo(118, 120);
      ctx.lineTo(64, 60); ctx.lineTo(10, 120); ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  const topMat = new THREE.MeshStandardMaterial({ map: tex, emissive: '#ff8a1a', emissiveMap: tex, emissiveIntensity: 0.9, roughness: 0.45, metalness: 0.2 });
  const railMat = new THREE.MeshStandardMaterial({ color: '#c3c8cf', roughness: 0.35, metalness: 0.5 });
  const lightMat = new THREE.MeshStandardMaterial({ color: '#ffb340', emissive: '#ff9a1a', emissiveIntensity: 1.2, roughness: 0.3 });
  const arrowMat = new THREE.MeshStandardMaterial({ color: '#ffb02e', emissive: '#ff8a00', emissiveIntensity: 0.3, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -3 });
  const group = new THREE.Group();
  const H = 0.13;          // how far the plate stands up from the road
  const lights = [];
  for (const p of track.pads) {
    const steps = 10;
    const ks = [];
    for (let s = 0; s <= steps; s++) ks.push(M.wrap(p.start + Math.round((s / steps) * p.n)));
    // the ends slope down to the road like a ramp lip
    const lift = (s) => (s === 0 || s === steps ? 0.15 : 1);
    const at = (k, lat, h) => [M.px[k] + M.rx[k] * lat, M.py[k] + h, M.pz[k] + M.rz[k] * lat];
    // a strip through a cross-section of (lat, height) points
    const strip = (sec, uvFn) => {
      const pos = [], uv = [], idx = [];
      const n = sec.length;
      ks.forEach((k, s) => {
        sec.forEach(([lat, h], j) => { pos.push(...at(k, p.lat + lat, 0.02 + h * lift(s))); uv.push(uvFn ? uvFn(j, s)[0] : 0, uvFn ? uvFn(j, s)[1] : 0); });
        if (s > 0) for (let j = 0; j < n - 1; j++) {
          const a0 = (s - 1) * n + j, b0 = s * n + j;
          idx.push(a0, a0 + 1, b0, a0 + 1, b0 + 1, b0); // (wound to face up)
        }
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };
    const w = p.w;
    const top = new THREE.Mesh(strip([[-w, H], [w, H]], (j, s) => [j, (s / steps) * 1.6]), topMat);
    top.receiveShadow = true;
    group.add(top);
    for (const side of [-1, 1]) {
      // bevelled side rail: road -> slope -> flat top -> inner lip
      const sec = [[side * (w + 0.6), 0], [side * (w + 0.42), H + 0.05], [side * (w + 0.04), H + 0.05], [side * w, H]];
      if (side > 0) sec.reverse();
      const rail = new THREE.Mesh(strip(sec), railMat);
      rail.castShadow = false; rail.receiveShadow = true;
      group.add(rail);
      // a row of small amber lights along the rail top
      for (let s = 1; s < steps; s += 2) lights.push([...at(ks[s], p.lat + side * (w + 0.23), 0.02 + H + 0.06), Math.atan2(M.tx[ks[s]], M.tz[ks[s]])]);
    }
    // painted arrows 15..40 m before the pad
    const arrows = [];
    for (const back of [16, 28, 40]) {
      const k = M.wrap(p.start - Math.round(back / M.spacing));
      const k2 = M.wrap(k + Math.round(4 / M.spacing));
      const Pt = (kk, lat) => [M.px[kk] + M.rx[kk] * lat, M.py[kk] + 0.045, M.pz[kk] + M.rz[kk] * lat];
      const cl = p.lat;
      arrows.push([Pt(k, cl - 2.8), Pt(k2, cl), Pt(k, cl + 2.8)]);
      arrows.push([Pt(M.wrap(k - 3), cl - 2.8), Pt(M.wrap(k2 - 3), cl), Pt(M.wrap(k - 3), cl + 2.8)]);
    }
    const ap = [];
    for (const [A, B, Cc] of arrows) {
      const aw = 0.55;
      for (const [P0, P1] of [[A, B], [B, Cc]]) {
        const dx = P1[0] - P0[0], dz = P1[2] - P0[2];
        const l = Math.hypot(dx, dz);
        const nx = (-dz / l) * aw, nz = (dx / l) * aw;
        ap.push(P0[0] - nx, P0[1], P0[2] - nz, P1[0] - nx, P1[1], P1[2] - nz, P1[0] + nx, P1[1], P1[2] + nz);
        ap.push(P0[0] - nx, P0[1], P0[2] - nz, P1[0] + nx, P1[1], P1[2] + nz, P0[0] + nx, P0[1], P0[2] + nz);
      }
    }
    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.Float32BufferAttribute(ap, 3));
    ag.computeVertexNormals();
    const am = new THREE.Mesh(ag, arrowMat);
    am.material.side = THREE.DoubleSide;
    group.add(am);
  }
  if (lights.length) {
    const lg = new THREE.BoxGeometry(0.22, 0.05, 0.5);
    const inst = new THREE.InstancedMesh(lg, lightMat, lights.length);
    const m4 = new THREE.Matrix4();
    lights.forEach((v, i) => { m4.makeRotationY(v[3]).setPosition(v[0], v[1], v[2]); inst.setMatrixAt(i, m4); });
    group.add(inst);
  }
  return { group, tex, lightMat };
}

// ------------------------------------------------------------------
// Item boxes with light beams you can see from far away
// ------------------------------------------------------------------
function buildItemBoxes() {
  const tex = canvasTexture(128, 128, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#e2ecff');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 12; ctx.strokeRect(6, 6, w - 12, h - 12);
    ctx.font = 'bold 90px Georgia, serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(40,40,80,0.5)';
    ctx.strokeText('?', w / 2, h / 2 + 6);
    ctx.fillStyle = '#ffffff'; ctx.fillText('?', w / 2, h / 2 + 6);
  });
  const mat = new THREE.MeshPhysicalMaterial({
    map: tex, color: '#9fd8ff', emissive: '#3c7cff', emissiveIntensity: 0.9, transparent: true, opacity: 0.9,
    roughness: 0.1, metalness: 0.1, clearcoat: 1,
  });
  const geo = new THREE.BoxGeometry(2.4, 2.4, 2.4);
  // vertical light beam
  const beamGeo = new THREE.CylinderGeometry(0.55, 0.9, 20, 12, 1, true);
  beamGeo.translate(0, 10, 0);
  const beamTex = canvasTexture(4, 128, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,0.8)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  const beamMat = new THREE.MeshBasicMaterial({ map: beamTex, color: '#8fd0ff', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, opacity: 0.55 });
  const ringMat = new THREE.MeshBasicMaterial({ map: getTextures().glow, color: '#8fd0ff', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.7 });
  const ringGeo = new THREE.PlaneGeometry(5, 5).rotateX(-Math.PI / 2);
  const group = new THREE.Group();
  const meshes = track.boxes.map((b) => {
    const holder = new THREE.Group();
    holder.position.set(b.x, b.y, b.z);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    holder.add(m);
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.y = -1.2;
    holder.add(beam);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = -1.22;
    holder.add(ring);
    holder.userData = { base: b.y, active: true, scale: 1, phase: b.id * 0.7, cube: m, beam, ring };
    group.add(holder);
    return holder;
  });
  return { group, meshes, mat, beamMat, ringMat };
}

// ------------------------------------------------------------------
// Start gantry with countdown lights and banner
// ------------------------------------------------------------------
function buildGantry(tex) {
  const g = new THREE.Group();
  const s = track.startIdx;
  g.position.set(M.px[s], M.py[s], M.pz[s]);
  g.rotation.y = Math.atan2(M.tx[s], M.tz[s]);
  const wood = new THREE.MeshStandardMaterial({ map: tex.bark, normalMap: tex.barkN, color: '#b39a80', roughness: 0.95 });
  const pillarGeo = new THREE.CylinderGeometry(0.75, 0.9, 11, 12);
  for (const x of [-(HW + 3), HW + 3]) {
    const p = new THREE.Mesh(pillarGeo, wood);
    p.position.set(x, 5.5, 0);
    p.castShadow = true;
    g.add(p);
  }
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 2 * HW + 8, 12).rotateZ(Math.PI / 2), wood);
  beam.position.set(0, 10.4, 0);
  beam.castShadow = true;
  g.add(beam);
  const banner = canvasTexture(1024, 160, (ctx, w, h) => {
    ctx.fillStyle = '#2a3b22'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#e9dcc0'; ctx.lineWidth = 6; ctx.setLineDash([18, 10]); ctx.strokeRect(14, 14, w - 28, h - 28);
    ctx.font = 'bold 92px Georgia, serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f2e6c8';
    ctx.fillText('PINE  RUSH', w / 2, h / 2 + 6);
  });
  const bannerMat = new THREE.MeshStandardMaterial({ map: banner, roughness: 0.9 });
  for (const side of [0, Math.PI]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2 * HW + 2, 3.2), bannerMat);
    m.position.set(0, 8.3, side ? -0.06 : 0.06);
    m.rotation.y = side;
    g.add(m);
  }
  const lights = [];
  const housing = new THREE.Mesh(new THREE.BoxGeometry(6.6, 1.7, 0.8), new THREE.MeshStandardMaterial({ color: '#1b1b1b', roughness: 0.6 }));
  housing.position.set(0, 5.6, -0.3);
  housing.castShadow = true;
  g.add(housing);
  for (let i = 0; i < 3; i++) {
    const mat = new THREE.MeshStandardMaterial({ color: '#331111', emissive: '#000000', emissiveIntensity: 3 });
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 10), mat);
    l.position.set(-2.1 + i * 2.1, 5.6, -0.75);
    g.add(l);
    lights.push(mat);
  }
  return { group: g, lights };
}

// ------------------------------------------------------------------
// Cabin with chimney, porch and woodpile
// ------------------------------------------------------------------
function buildCabin(tex) {
  const c = INFO.cabin;
  const g = new THREE.Group();
  const y = heightAt(c.x, c.z);
  g.position.set(c.x, y - 0.2, c.z);
  g.rotation.y = c.rot;
  const T = (t, rx, ry) => { const cl = t.clone(); cl.repeat.set(rx, ry); cl.needsUpdate = true; return cl; };
  const siding = new THREE.MeshStandardMaterial({ map: T(tex.siding, 2, 1.5), roughness: 0.85 });
  const roofM = new THREE.MeshStandardMaterial({ map: T(tex.shingles, 3, 2), normalMap: T(tex.shinglesN, 3, 2), roughness: 0.9 });
  const trim = new THREE.MeshStandardMaterial({ color: '#efe9dc', roughness: 0.7 });
  const dark = new THREE.MeshStandardMaterial({ color: '#3a2a22', roughness: 0.8 });
  const stone = new THREE.MeshStandardMaterial({ map: T(tex.rock, 1, 2), normalMap: T(tex.rockN, 1, 2), color: '#9c958b', roughness: 0.95 });
  const woodM = new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, roughness: 0.9 });
  const add = (geo, m, x, yy, z, ry = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, yy, z); o.rotation.y = ry; o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  add(new THREE.BoxGeometry(10.2, 4.8, 7.2), siding, 0, 2.95, 0);
  add(new THREE.BoxGeometry(10.8, 0.6, 7.8), stone, 0, 0.3, 0);
  const tri = new THREE.Shape([new THREE.Vector2(-3.6, 0), new THREE.Vector2(3.6, 0), new THREE.Vector2(0, 2.8)]);
  const triGeo = new THREE.ExtrudeGeometry(tri, { depth: 10.0, bevelEnabled: false });
  triGeo.translate(0, 0, -5.0);
  add(triGeo, siding, 0, 5.35, 0, Math.PI / 2);
  const pitch = Math.atan2(2.8, 3.6);
  const panelLen = Math.hypot(2.8, 3.6) + 1.0;
  for (const s of [-1, 1]) {
    const p = add(new THREE.BoxGeometry(11.6, 0.3, panelLen), roofM, 0, 6.9, s * 1.85);
    p.rotation.x = s * pitch;
  }
  add(new THREE.BoxGeometry(11.8, 0.35, 0.5), dark, 0, 8.3, 0);
  add(new THREE.BoxGeometry(1.2, 4, 1.2), stone, 3.2, 7.6, 1.4);
  add(new THREE.BoxGeometry(1.5, 0.3, 1.5), dark, 3.2, 9.65, 1.4);
  add(new THREE.BoxGeometry(1.6, 2.7, 0.2), woodM, -1.5, 1.95, 3.65);
  add(new THREE.BoxGeometry(1.9, 0.2, 0.25), trim, -1.5, 3.4, 3.66);
  const glow = new THREE.MeshStandardMaterial({ color: '#ffe3a1', emissive: '#ffcc66', emissiveIntensity: 1.2 });
  for (const wx of [1.6, 3.6]) {
    add(new THREE.BoxGeometry(1.4, 1.2, 0.2), glow, wx, 2.6, 3.65);
    add(new THREE.BoxGeometry(1.7, 0.16, 0.28), trim, wx, 3.25, 3.68);
    add(new THREE.BoxGeometry(1.7, 0.16, 0.28), trim, wx, 1.95, 3.68);
    add(new THREE.BoxGeometry(0.12, 1.2, 0.26), trim, wx, 2.6, 3.7);
  }
  for (const wz of [-1.5, 1.5]) add(new THREE.BoxGeometry(0.2, 1.2, 1.4), glow, 5.12, 2.6, wz);
  add(new THREE.BoxGeometry(6, 0.3, 2.6), woodM, -1, 0.55, 4.9);
  for (const px of [-3.7, 1.7]) add(new THREE.CylinderGeometry(0.15, 0.15, 3, 8), woodM, px, 2, 6.0);
  const porchRoof = add(new THREE.BoxGeometry(6.4, 0.22, 2.9), roofM, -1, 3.55, 5.0);
  porchRoof.rotation.x = 0.18;
  const logGeo = new THREE.CylinderGeometry(0.28, 0.28, 2.2, 10).rotateZ(Math.PI / 2);
  const logM = new THREE.MeshStandardMaterial({ map: tex.bark, normalMap: tex.barkN, roughness: 0.95 });
  for (let row = 0; row < 3; row++) for (let n = 0; n < 5 - row; n++) add(logGeo, logM, -6.6, 0.4 + row * 0.5, -2 + n * 0.58 + row * 0.29, Math.PI / 2);
  const chimneyTop = new THREE.Vector3(3.2, 9.9, 1.4);
  g.updateMatrixWorld(true);
  chimneyTop.applyMatrix4(g.matrixWorld);
  return { group: g, chimneyTop };
}

// ------------------------------------------------------------------
// Dock and rowboat
// ------------------------------------------------------------------
function buildDock(tex) {
  const g = new THREE.Group();
  const L = INFO.lake;
  let z = L.z;
  while (z < L.z + 200 && natural(L.x + 20, z) < 0.2) z += 1;
  const x0 = L.x + 20;
  const plankM = new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, roughness: 0.9 });
  const postM = new THREE.MeshStandardMaterial({ map: tex.bark, roughness: 0.95 });
  for (let i = 0; i < 16; i++) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.2, 0.85), plankM);
    p.position.set(x0, 0.35, z - i * 0.95 + 2);
    p.castShadow = p.receiveShadow = true;
    g.add(p);
  }
  for (let i = 0; i < 4; i++) for (const s of [-1.5, 1.5]) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 3.4, 8), postM);
    p.position.set(x0 + s, -1.2, z - i * 4.5 + 1);
    g.add(p);
  }
  const boat = new THREE.Group();
  const hull = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#b5533a', roughness: 0.7, side: THREE.DoubleSide }));
  hull.scale.set(1.1, 0.55, 2.4);
  boat.add(hull);
  const seat = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.1, 0.4), plankM);
  seat.position.y = -0.2;
  boat.add(seat);
  boat.position.set(x0 + 3.4, -0.25, z - 9);
  boat.rotation.y = 0.25;
  g.add(boat);
  return { group: g, boat };
}

// ------------------------------------------------------------------
// Trees, bushes, rocks, grass and flowers
// ------------------------------------------------------------------
function makePineFoliage(seed, snowy = false) {
  const r = rng(seed);
  const parts = [];
  const tiers = 7;
  for (let i = 0; i < tiers; i++) {
    const f = i / (tiers - 1);
    const rad = 3.1 - f * 2.4;
    const h = 2.6 - f * 0.9;
    const y = 2.2 + f * 8.2;
    const c = new THREE.ConeGeometry(rad, h, 11, 2, true);
    const p = c.attributes.position;
    for (let v = 0; v < p.count; v++) {
      const vy = p.getY(v);
      const bottom = vy < -h / 2 + 0.01;
      let x = p.getX(v), z = p.getZ(v);
      const ang = Math.atan2(z, x);
      const jag = bottom ? 1 + (Math.sin(ang * 5 + i) * 0.12 + (r() - 0.5) * 0.18) : 1;
      x *= jag; z *= jag;
      p.setXYZ(v, x, vy + (bottom ? -0.35 - r() * 0.25 : 0), z);
    }
    c.rotateY(r() * 6);
    c.translate(0, y + h / 2, 0);
    c.computeVertexNormals();
    // colour: darker at the bottom and inside, lighter tips
    const cols = new Float32Array(p.count * 3);
    for (let v = 0; v < p.count; v++) {
      const vy = p.getY(v) - y;
      const t = Math.min(1, Math.max(0, vy / h));
      const shade = 0.55 + 0.45 * (1 - t) * 0.6 + f * 0.25;
      cols[v * 3] = 0.16 * shade + 0.02; cols[v * 3 + 1] = 0.36 * shade + 0.04; cols[v * 3 + 2] = 0.17 * shade + 0.02;
      if (snowy) {
        // snow sits on the upper part of every tier
        const s = Math.min(1, Math.max(0, (t - 0.25) * 1.6 + (r() - 0.5) * 0.3));
        cols[v * 3] += (0.92 - cols[v * 3]) * s; cols[v * 3 + 1] += (0.95 - cols[v * 3 + 1]) * s; cols[v * 3 + 2] += (1.0 - cols[v * 3 + 2]) * s;
      }
    }
    c.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    c.deleteAttribute('uv');
    parts.push(c);
  }
  return mergeGeometries(parts);
}

function makeLeafy(seed) {
  const r = rng(seed);
  const parts = [];
  const blobs = [[0, 5.0, 0, 2.4], [1.3, 5.9, 0.4, 1.8], [-1.2, 5.6, -0.6, 1.9], [0.3, 6.8, -0.5, 1.6], [-0.4, 4.4, 1.1, 1.6]];
  blobs.forEach(([x, y, z, s], i) => {
    const b = blob(s, 2, 0.45, seed + i * 3);
    b.translate(x, y, z);
    const p = b.attributes.position;
    const cols = new Float32Array(p.count * 3);
    for (let v = 0; v < p.count; v++) {
      const t = (p.getY(v) - 3) / 5;
      const k = 0.65 + t * 0.45 + (r() - 0.5) * 0.1;
      cols[v * 3] = k; cols[v * 3 + 1] = k; cols[v * 3 + 2] = k;
    }
    b.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    b.deleteAttribute('uv');
    parts.push(b);
  });
  return mergeGeometries(parts);
}

function buildVegetation(r, avoid, tex, obstacles) {
  const group = new THREE.Group();
  const pines = [], leafy = [], trunksP = [], trunksL = [], bushes = [], rocks = [], flowers = [], shrooms = [];
  const leafCols = ['#5a9a3e', '#6aa646', '#4f8d38', '#7bab4a', '#8fae4a', '#b6a23a', '#c9813a'];
  const flowerCols = ['#ffffff', '#ffd84a', '#ff8fbf', '#b48cff', '#ff6b5a'];
  const X0 = -620, X1 = 720, Z0 = -630, Z1 = 630;
  const STEP = 6.2;
  for (let x = X0; x < X1; x += STEP) {
    for (let z = Z0; z < Z1; z += STEP) {
      const px = x + (r() - 0.5) * STEP * 0.95, pz = z + (r() - 0.5) * STEP * 0.95;
      const t = nearTrack(px, pz);
      const dTrack = t ? t.d : 999;
      const lim = t && t.path === 1 ? INFO.shortcut.limit + 4 : FENCE + 4;
      if (dTrack < lim) continue;
      if (avoid.some((a) => Math.hypot(px - a.x, pz - a.z) < a.r)) continue;
      if (lakeE(px, pz) < 1.08 && INFO.lake?.frozen) continue;
      if (pondE(px, pz) < 1.1) continue;
      const h = heightAt(px, pz);
      if (h < 0.5) {
        if (h < 0.2 && h > -1.6 && r() < 0.05) rocks.push({ x: px, y: h - 0.3, z: pz, s: 0.6 + r() * 1.2, sy: 0.6, rx: r() * 3, ry: r() * 3 });
        continue;
      }
      const sl = Math.abs(heightAt(px + 2, pz) - h) + Math.abs(heightAt(px, pz + 2) - h);
      const density = fbm(px * 0.012 + 40, pz * 0.012 - 9, 3);
      const nearFactor = smoothstep(lim, lim + 25, dTrack);
      const close = dTrack < INFO.outer + 12; // inside the drivable forest band
      if (h > 85 || sl > 4.5) {
        if (r() < 0.04) rocks.push({ x: px, y: h - 0.6, z: pz, s: 1.8 + r() * 3.5, rx: r() * 3, ry: r() * 3 });
        continue;
      }
      const roll = r();
      if (DESERT) {
        // sparse desert: tall cacti, scrubby trees by the water, dry bushes and rocks
        const nearWater = lakeE(px, pz) < 1.6 || riverDist(px, pz) < 30;
        if (roll < (nearWater ? 0.12 : 0.025) * (0.3 + 0.7 * nearFactor)) {
          const s = 0.8 + r() * 0.6;
          if (!nearWater || r() < 0.3) {
            pines.push({ x: px, y: h - 0.2, z: pz, s, sy: s * (0.85 + r() * 0.4), ry: r() * 6.28, color: new THREE.Color().setHSL(0.3, 0.2, 0.85 + r() * 0.15) });
            if (close) obstacles.add({ x: px, z: pz, r: 0.5 * s + 0.1, breakable: false, kind: 'tree' });
          } else {
            leafy.push({ x: px, y: h - 0.2, z: pz, s, ry: r() * 6.28, color: new THREE.Color(['#7d9a42', '#6f8c3c', '#93a14a'][Math.floor(r() * 3)]) });
            trunksL.push({ x: px, y: h - 0.2, z: pz, s, ry: r() * 6.28 });
            if (close) obstacles.add({ x: px, z: pz, r: 0.45 * s + 0.15, breakable: false, kind: 'tree' });
          }
        } else if (roll < 0.1) {
          const s = 0.5 + r() * 0.6;
          const o = { x: px, y: h + 0.1, z: pz, s, sy: s * 0.6, ry: r() * 6, color: new THREE.Color().setHSL(0.12 + r() * 0.06, 0.3, 0.42 + r() * 0.1) };
          bushes.push(o);
          if (close) o.ob = obstacles.add({ x: px, z: pz, r: 0.9 * s, breakable: true, slow: 0.92, kind: 'bush', idx: bushes.length - 1, broken: false });
        } else if (roll < 0.135) {
          const s = 0.5 + r() * 2.2;
          const o = { x: px, y: h - 0.3, z: pz, s, sy: s * 0.7, rx: r() * 3, ry: r() * 3 };
          rocks.push(o);
          if (close) {
            const small = s < 1.1;
            o.ob = obstacles.add({ x: px, z: pz, r: 0.85 * s, breakable: small, slow: 0.78, kind: small ? 'rock' : 'boulder', idx: rocks.length - 1, broken: false });
          }
        }
        continue;
      }
      if (roll < (density - 0.27) * 1.7 * (0.3 + 0.7 * nearFactor)) {
        const s = 0.75 + r() * 0.75;
        if (r() < 0.78 || h > 25 || SNOW) {
          const o = { x: px, y: h - 0.2, z: pz, s, sy: s * (0.9 + r() * 0.35), ry: r() * 6.28, color: new THREE.Color().setHSL(0.25 + r() * 0.06, 0.3, 0.82 + r() * 0.18) };
          pines.push(o);
          trunksP.push({ x: px, y: h - 0.2, z: pz, s, sy: o.sy, ry: o.ry });
          if (close) obstacles.add({ x: px, z: pz, r: 0.45 * s + 0.15, breakable: false, kind: 'tree' });
        } else {
          const s2 = 0.75 + r() * 0.55;
          leafy.push({ x: px, y: h - 0.2, z: pz, s: s2, ry: r() * 6.28, color: new THREE.Color(leafCols[Math.floor(r() * leafCols.length)]) });
          trunksL.push({ x: px, y: h - 0.2, z: pz, s: s2, ry: r() * 6.28 });
          if (close) obstacles.add({ x: px, z: pz, r: 0.45 * s2 + 0.15, breakable: false, kind: 'tree' });
        }
      } else if (roll < 0.6 && r() < 0.2) {
        const s = 0.7 + r() * 0.8;
        const o = { x: px, y: h + 0.15, z: pz, s, sy: s * (0.6 + r() * 0.3), ry: r() * 6, color: SNOW ? new THREE.Color().setHSL(0.4, 0.15, 0.75 + r() * 0.15) : new THREE.Color().setHSL(0.27 + r() * 0.05, 0.45, 0.28 + r() * 0.1) };
        bushes.push(o);
        if (close) { o.ob = obstacles.add({ x: px, z: pz, r: 0.9 * s, breakable: true, slow: 0.9, kind: 'bush', idx: bushes.length - 1, broken: false }); }
      } else if (r() < 0.03) {
        const s = 0.5 + r() * 2.0;
        const o = { x: px, y: h - 0.3, z: pz, s, sy: s * 0.7, rx: r() * 3, ry: r() * 3 };
        rocks.push(o);
        if (close) {
          const small = s < 1.1;
          o.ob = obstacles.add({ x: px, z: pz, r: 0.85 * s, breakable: small, slow: 0.78, kind: small ? 'rock' : 'boulder', idx: rocks.length - 1, broken: false });
        }
      }
      if (dTrack < lim + 45 && !SNOW) {
        if (r() < 0.25) {
          const col = new THREE.Color(flowerCols[Math.floor(r() * flowerCols.length)]);
          const n = 2 + Math.floor(r() * 5);
          for (let f = 0; f < n; f++) {
            const fx = px + (r() - 0.5) * 4, fz = pz + (r() - 0.5) * 4;
            flowers.push({ x: fx, y: heightAt(fx, fz) + 0.3, z: fz, s: 0.7 + r() * 0.5, ry: r() * 6, color: col });
          }
        }
        if (r() < 0.01) shrooms.push({ x: px + 1, y: heightAt(px + 1, pz), z: pz, s: 0.7 + r() * 0.7, ry: r() * 6 });
      }
    }
  }
  const leafMat = addWind(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }), LOWPOLY ? 0.035 : 0.02);
  const barkMat = new THREE.MeshStandardMaterial({ map: tex.bark, normalMap: tex.barkN, roughness: 0.95 });
  group.add(instanced(DESERT ? makeCactus() : LOWPOLY ? makePineLow(SNOW) : makePineFoliage(4, SNOW), DESERT ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, flatShading: true }) : leafMat, pines));
  const trunkP = new THREE.CylinderGeometry(0.22, 0.42, LOWPOLY ? 2.6 : 3.4, LOWPOLY ? 6 : 8); trunkP.translate(0, LOWPOLY ? 1.3 : 1.7, 0);
  group.add(instanced(trunkP, barkMat, trunksP));
  const leafMat2 = addWind(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 0.02);
  group.add(instanced(LOWPOLY ? makeRoundLow() : makeLeafy(9), leafMat2, leafy));
  const trunkL = new THREE.CylinderGeometry(0.24, 0.45, LOWPOLY ? 3.4 : 4.6, LOWPOLY ? 6 : 8); trunkL.translate(0, LOWPOLY ? 1.7 : 2.3, 0);
  group.add(instanced(trunkL, barkMat, trunksL));
  const bushMesh = instanced(LOWPOLY ? new THREE.IcosahedronGeometry(1.3, 0) : blob(1.3, 2, 0.5, 21), new THREE.MeshStandardMaterial({ roughness: 0.9 }), bushes);
  group.add(bushMesh);
  const rockMesh = instanced(LOWPOLY ? new THREE.DodecahedronGeometry(1, 0) : blob(1, 2, 0.55, 33), new THREE.MeshStandardMaterial({ map: tex.rock, normalMap: tex.rockN, normalScale: new THREE.Vector2(1.5, 1.5), color: DESERT ? '#c0704c' : '#b3ada3', roughness: 0.95 }), rocks);
  group.add(rockMesh);
  const flowerGeo = mergeGeometries([
    colorGeo(new THREE.OctahedronGeometry(0.18, 0), '#ffffff'),
    colorGeo(new THREE.CylinderGeometry(0.025, 0.025, 0.4, 3).translate(0, -0.2, 0), '#3f7a2e'),
  ]);
  group.add(instanced(flowerGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), flowers, { cast: false }));
  const cap = colorGeo(new THREE.SphereGeometry(0.45, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), '#c9382c'); cap.translate(0, 0.55, 0);
  const stem = colorGeo(new THREE.CylinderGeometry(0.14, 0.18, 0.6, 8), '#f3ead8'); stem.translate(0, 0.3, 0);
  group.add(instanced(mergeGeometries([cap, stem]), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), shrooms));
  return { group, bushMesh, rockMesh, bushes, rocks };
}

// A saguaro cactus: a tall ribbed column with two arms
function makeCactus() {
  const green = '#4f8a46', dark = '#3f7339';
  const col = (geo, c) => colorGeo(geo, c);
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.42, 0.48, 5.2, 8);
  trunk.translate(0, 2.6, 0);
  parts.push(col(trunk, green));
  const cap = new THREE.SphereGeometry(0.42, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  cap.translate(0, 5.2, 0);
  parts.push(col(cap, green));
  for (const [s, y, up] of [[1, 2.0, 1.6], [-1, 2.8, 1.2]]) {
    const out = new THREE.CylinderGeometry(0.28, 0.28, 0.9, 7);
    out.rotateZ(Math.PI / 2);
    out.translate(s * 0.75, y, 0);
    parts.push(col(out, dark));
    const arm = new THREE.CylinderGeometry(0.28, 0.3, up, 7);
    arm.translate(s * 1.15, y + up / 2 - 0.1, 0);
    parts.push(col(arm, green));
    const tip = new THREE.SphereGeometry(0.28, 7, 3, 0, Math.PI * 2, 0, Math.PI / 2);
    tip.translate(s * 1.15, y + up - 0.1, 0);
    parts.push(col(tip, green));
  }
  return mergeGeometries(parts.map((g) => g.toNonIndexed()));
}

// Original low-poly pine: four stacked 7-sided cones
function makePineLow(snowy) {
  const parts = [];
  const tiers = [[2.7, 3.4, 2.0], [2.15, 3.0, 3.9], [1.55, 2.6, 5.6], [0.9, 2.0, 7.1]];
  const greens = ['#2f6b3a', '#357540', '#2b6235', '#3a7d45'];
  tiers.forEach(([rad, h, y], i) => {
    const c = new THREE.ConeGeometry(rad, h, 7, 1).toNonIndexed();
    c.rotateY(i * 0.45);
    c.translate(0, y + h / 2 - 0.4, 0);
    const p = c.attributes.position;
    const cols = new Float32Array(p.count * 3);
    const base = new THREE.Color(greens[i]), white = new THREE.Color('#eef3f8'), tmp = new THREE.Color();
    for (let v = 0; v < p.count; v += 3) {
      tmp.copy(base);
      // snow on the upper faces of each tier
      if (snowy && (p.getY(v) + p.getY(v + 1) + p.getY(v + 2)) / 3 > y + h * 0.15) tmp.lerp(white, 0.85);
      for (let q = 0; q < 3; q++) { cols[(v + q) * 3] = tmp.r; cols[(v + q) * 3 + 1] = tmp.g; cols[(v + q) * 3 + 2] = tmp.b; }
    }
    c.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    c.deleteAttribute('uv');
    c.computeVertexNormals();
    parts.push(c);
  });
  return mergeGeometries(parts);
}

// Original low-poly round tree: a few faceted blobs
function makeRoundLow() {
  const parts = [[0, 4.6, 0, 2.4], [1.0, 5.9, 0.4, 1.7], [-1.1, 5.4, -0.5, 1.5]].map(([x, y, z, s]) => {
    const g = new THREE.IcosahedronGeometry(s, 0);
    g.translate(x, y, z);
    const cols = new Float32Array(g.attributes.position.count * 3).fill(1);
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.deleteAttribute('uv');
    return g;
  });
  return mergeGeometries(parts);
}

// Original grass tufts: three little cones
function buildTufts(r, count) {
  const parts = [
    new THREE.ConeGeometry(0.12, 0.9, 3).translate(0, 0.45, 0).rotateZ(0.2),
    new THREE.ConeGeometry(0.12, 0.7, 3).translate(0.15, 0.35, 0.1).rotateZ(-0.25),
    new THREE.ConeGeometry(0.12, 0.8, 3).translate(-0.1, 0.4, -0.12).rotateX(0.25),
  ];
  const tuft = mergeGeometries(parts);
  const list = [];
  let tries = 0;
  while (list.length < count && tries < count * 3) {
    tries++;
    const k = Math.floor(r() * M.N);
    if (inRange(k, track.bridgeRange, 30) || inRange(k, track.tunnelRange, 20)) continue;
    const side = r() < 0.5 ? -1 : 1;
    const lat = side * (FENCE + 1 + Math.pow(r(), 1.3) * 40);
    const x = M.px[k] + M.rx[k] * lat + (r() - 0.5) * 3, z = M.pz[k] + M.rz[k] * lat + (r() - 0.5) * 3;
    const t = nearTrack(x, z, 2);
    if (t && t.path === 1 && Math.abs(t.lat) < INFO.shortcut.limit + 0.5) continue;
    const y = heightAt(x, z);
    if (y < 0.3) continue;
    if (DESERT && r() < 0.6) continue; // sparse in the desert
    list.push({ x, y, z, s: 0.6 + r() * 0.8, ry: r() * 6, color: DESERT ? new THREE.Color().setHSL(0.11 + r() * 0.04, 0.35, 0.45 + r() * 0.12) : new THREE.Color().setHSL(0.27 + r() * 0.05, 0.45, 0.3 + r() * 0.12) });
  }
  return instanced(tuft, addWind(new THREE.MeshStandardMaterial({ flatShading: true, roughness: 1 }), 0.12), list, { cast: false });
}

// Lots of individual grass blades near the road
function buildGrass(r, count) {
  const blade = new THREE.BufferGeometry();
  blade.setAttribute('position', new THREE.Float32BufferAttribute([-0.06, 0, 0, 0.06, 0, 0, 0.01, 1, 0.02], 3));
  blade.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0.2, 0, 1, 0.2, 0, 1, 0.2], 3));
  blade.setAttribute('color', new THREE.Float32BufferAttribute([0.35, 0.45, 0.3, 0.35, 0.45, 0.3, 1, 1, 0.85], 3));
  const list = [];
  let tries = 0;
  while (list.length < count && tries < count * 3) {
    tries++;
    const k = Math.floor(r() * M.N);
    if (inRange(k, track.bridgeRange, 30) || inRange(k, track.tunnelRange, 20)) continue;
    const side = r() < 0.5 ? -1 : 1;
    const lat = side * (HW + 1.5 + Math.pow(r(), 1.4) * 42);
    const x = M.px[k] + M.rx[k] * lat + (r() - 0.5) * 2, z = M.pz[k] + M.rz[k] * lat + (r() - 0.5) * 2;
    const t = nearTrack(x, z, 2);
    if (t && ((t.path === 0 && Math.abs(t.lat) < HW + 1.2) || (t.path === 1 && Math.abs(t.lat) < INFO.shortcut.limit + 0.5))) continue;
    const y = heightAt(x, z);
    if (y < 0.3) continue;
    const s = 0.45 + r() * 0.7;
    list.push({ x, y: y - 0.05, z, sx: 1 + r(), sy: s, sz: 1, ry: r() * 6.28, rx: (r() - 0.5) * 0.4, color: new THREE.Color().setHSL(0.22 + r() * 0.07, 0.45 + r() * 0.2, 0.32 + r() * 0.14) });
  }
  const mat = addWind(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 }), 0.16);
  return instanced(blade, mat, list, { cast: false });
}

function buildShoreRocks(r, tex) {
  const rocks = [];
  const L = INFO.lake;
  for (const W of [L, INFO.pond]) {
    if (!W) continue;
    const baseY = W.frozen ? W.y : 0;
    const n = W === L ? 260 : 70;
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const e = 0.92 + r() * 0.2;
      const x = W.x + Math.cos(a) * W.rx * e, z = W.z + Math.sin(a) * W.rz * e;
      const h = terrainAt(x, z);
      if (Math.abs(h - baseY) > 2.5) continue;
      const t = nearTrack(x, z);
      if (t && t.d < FENCE + 3) continue;
      rocks.push({ x, y: h - 0.2, z, s: 0.5 + r() * 1.6, sy: 0.4 + r() * 0.6, rx: r() * 3, ry: r() * 3 });
    }
  }
  // boulders along the river
  for (let i = 0; i < 160; i++) {
    const seg = Math.floor(r() * (RIVER.length - 1));
    const t = r();
    const [ax, az] = RIVER[seg], [bx, bz] = RIVER[seg + 1];
    const x = ax + (bx - ax) * t + (r() - 0.5) * 30, z = az + (bz - az) * t + (r() - 0.5) * 30;
    const h = heightAt(x, z);
    if (h > 6 || h < -2.5) continue;
    rocks.push({ x, y: h - 0.3, z, s: 0.8 + r() * 2.2, sy: 0.5 + r() * 0.5, rx: r() * 3, ry: r() * 3 });
  }
  const pads = [];
  for (let i = 0; i < (L && !L.frozen ? 70 : 0); i++) {
    const a = r() * Math.PI * 2, e = 0.45 + r() * 0.45;
    const x = L.x + Math.cos(a) * L.rx * e, z = L.z + Math.sin(a) * L.rz * e;
    if (heightAt(x, z) > -1.5) continue;
    pads.push({ x, y: WATER_Y + 0.1, z, s: 0.8 + r() * 0.8, ry: r() * 6, color: new THREE.Color().setHSL(0.28, 0.5, 0.3 + r() * 0.1) });
  }
  const g = new THREE.Group();
  g.add(instanced(LOWPOLY ? new THREE.DodecahedronGeometry(1, 0) : blob(1, 1, 0.5, 44), new THREE.MeshStandardMaterial({ map: tex.rock, normalMap: tex.rockN, color: SNOW ? '#d4d6da' : '#b8b2a6', roughness: 0.9 }), rocks));
  const padGeo = new THREE.CylinderGeometry(1, 1, 0.06, 14, 1, false, 0.4, Math.PI * 1.85);
  g.add(instanced(padGeo, new THREE.MeshStandardMaterial({ roughness: 0.5 }), pads, { cast: false }));
  return g;
}

// ------------------------------------------------------------------
// Water: reflective, rippling
// ------------------------------------------------------------------
function buildWater(tex) {
  // cover the river, the pond and any unfrozen lake
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const grow = (x, z, r) => { minX = Math.min(minX, x - r); maxX = Math.max(maxX, x + r); minZ = Math.min(minZ, z - r); maxZ = Math.max(maxZ, z + r); };
  for (const [x, z] of RIVER) grow(x, z, 40);
  for (const W of [INFO.lake, INFO.pond]) if (W && !W.frozen) { grow(W.x, W.z, Math.max(W.rx, W.rz) * 1.2); }
  const w = maxX - minX, d = maxZ - minZ;
  if (LOWPOLY) {
    // the original faceted water: a fine grid whose points bob in little waves
    const geo = new THREE.PlaneGeometry(w, d, Math.round(w / 5), Math.round(d / 5));
    geo.rotateX(-Math.PI / 2);
    geo.translate((minX + maxX) / 2, WATER_Y, (minZ + maxZ) / 2);
    const mat = new THREE.MeshStandardMaterial({ color: SNOW ? '#3d7f99' : '#2f8fc4', transparent: true, opacity: 0.84, roughness: 0.08, metalness: 0.15, flatShading: true });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = windUniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          transformed.y += sin(position.x * 0.21 + uTime * 1.3) * 0.13 + cos(position.z * 0.17 + uTime * 1.05) * 0.13
            + sin((position.x + position.z) * 0.37 + uTime * 2.1) * 0.05;`);
    };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return { mesh, normal: new THREE.Texture() };
  }
  const geo = new THREE.PlaneGeometry(w, d, 1, 1);
  geo.rotateX(-Math.PI / 2);
  geo.translate((minX + maxX) / 2, WATER_Y, (minZ + maxZ) / 2);
  const n = tex.water.clone();
  n.wrapS = n.wrapT = THREE.RepeatWrapping;
  n.repeat.set(w / 14, d / 14);
  n.needsUpdate = true;
  const mat = new THREE.MeshPhysicalMaterial({
    color: SNOW ? '#1f4f5e' : '#2b6e7e', roughness: 0.06, metalness: 0, transparent: true, opacity: 0.86,
    normalMap: n, normalScale: new THREE.Vector2(0.35, 0.35), clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.2,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return { mesh, normal: n };
}

// ------------------------------------------------------------------
// Sky dome, soft clouds, far mountains
// ------------------------------------------------------------------
export const SKY = { top: new THREE.Color('#3d7fc4'), horizon: new THREE.Color('#cfe0ea'), sunDir: new THREE.Vector3(0.5, 0.55, 0.32).normalize() };

function buildSky() {
  const geo = new THREE.SphereGeometry(2600, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: SKY.top }, horizon: { value: SKY.horizon }, sunDir: { value: SKY.sunDir } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position.z = gl_Position.w; }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 sunDir; varying vec3 vDir;
      void main(){
        float h = max(vDir.y, 0.0);
        vec3 col = mix(horizon, top, pow(h, 0.45));
        col = mix(col, horizon * 0.9, smoothstep(0.0, -0.25, vDir.y));
        float s = max(dot(normalize(vDir), sunDir), 0.0);
        col += vec3(1.0, 0.88, 0.68) * (pow(s, 900.0) * 6.0 + pow(s, 40.0) * 0.35 + pow(s, 6.0) * 0.12);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

function buildClouds(r, tex) {
  const group = new THREE.Group();
  if (LOWPOLY) {
    // the original puffy low-poly clouds
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', flatShading: true, roughness: 1, emissive: SNOW ? '#f2c4b0' : '#dfe8f2', emissiveIntensity: 0.35, fog: false });
    for (let i = 0; i < 26; i++) {
      const parts = [];
      const n = 4 + Math.floor(r() * 5);
      for (let j = 0; j < n; j++) {
        const s = 6 + r() * 9;
        const g = new THREE.IcosahedronGeometry(s, 0);
        g.translate((j - n / 2) * 8 + (r() - 0.5) * 6, (r() - 0.3) * 5 + (j === Math.floor(n / 2) ? 4 : 0), (r() - 0.5) * 10);
        parts.push(g);
      }
      const geo = mergeGeometries(parts);
      geo.scale(1, 0.62, 1);
      const m = new THREE.Mesh(geo, mat);
      const a = r() * Math.PI * 2, d = 250 + r() * 750;
      m.position.set(Math.cos(a) * d, 150 + r() * 120, Math.sin(a) * d);
      m.rotation.y = r() * 6;
      m.userData.speed = 1.5 + r() * 2.5;
      group.add(m);
    }
    return group;
  }
  const mat = new THREE.SpriteMaterial({ map: tex.cloud, transparent: true, depthWrite: false, fog: false, opacity: 0.92, color: SNOW ? '#ffc6a6' : '#ffffff' });
  for (let i = 0; i < 34; i++) {
    const cluster = new THREE.Group();
    const a = r() * Math.PI * 2, d = 300 + r() * 900;
    cluster.position.set(Math.cos(a) * d, 190 + r() * 140, Math.sin(a) * d);
    const n = 3 + Math.floor(r() * 4);
    for (let j = 0; j < n; j++) {
      const s = new THREE.Sprite(mat);
      const sz = 90 + r() * 110;
      s.scale.set(sz * 1.6, sz, 1);
      s.position.set((j - n / 2) * 60 + (r() - 0.5) * 40, (r() - 0.5) * 20, (r() - 0.5) * 50);
      cluster.add(s);
    }
    cluster.userData.speed = 2 + r() * 3;
    group.add(cluster);
  }
  return group;
}

function buildFarMountains(r) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2 + r() * 0.1;
    const d = 950 + r() * 300;
    const h = 180 + r() * 260;
    const geo = new THREE.ConeGeometry(170 + r() * 150, h, 12, 6);
    const pos = geo.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const y = pos.getY(k);
      if (y < h / 2 - 1) {
        const n = vnoise(pos.getX(k) * 0.02 + i * 7, pos.getZ(k) * 0.02 + y * 0.01);
        pos.setX(k, pos.getX(k) * (0.8 + n * 0.4));
        pos.setZ(k, pos.getZ(k) * (0.8 + n * 0.4));
        pos.setY(k, y + (n - 0.5) * 30);
      }
    }
    geo.computeVertexNormals();
    const cols = new Float32Array(pos.count * 3);
    const cA = new THREE.Color(SNOW ? '#6a6f93' : DESERT ? '#a8583c' : '#58775f'), cB = new THREE.Color(SNOW ? '#9a96b2' : DESERT ? '#d39470' : '#7f8f98'), cS = new THREE.Color(SNOW ? '#f6e6e2' : DESERT ? '#e2b08a' : '#eef3f6');
    const snowLine = SNOW ? [0.3, 0.45] : DESERT ? [0.8, 0.95] : [0.66, 0.78];
    const tmp = new THREE.Color();
    for (let k = 0; k < pos.count; k++) {
      const t = pos.getY(k) / h + 0.5;
      tmp.copy(cA).lerp(cB, smoothstep(0.25, 0.55, t)).lerp(cS, smoothstep(snowLine[0], snowLine[1], t));
      cols[k * 3] = tmp.r; cols[k * 3 + 1] = tmp.g; cols[k * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    const m = new THREE.Mesh(geo, mat);
    m.position.set(Math.cos(a) * d + 50, h / 2 - 30, Math.sin(a) * d);
    group.add(m);
  }
  return group;
}

// ------------------------------------------------------------------
// Sawmill Ridge pieces
// ------------------------------------------------------------------
// The straight part of the shortcut that runs through the mill: between the
// two door points given in the track definition (a little inside each)
function millRange() {
  const [p, q] = INFO.shortcut.mill;
  const near = (x, z) => {
    let best = 0, bd = Infinity;
    for (let k = 0; k < SC.N; k++) { const d = (SC.px[k] - x) ** 2 + (SC.pz[k] - z) ** 2; if (d < bd) { bd = d; best = k; } }
    return best;
  };
  const a = near(p[0], p[1]), b = near(q[0], q[1]);
  return [Math.min(a, b) + 3, Math.max(a, b) - 3];
}

function woodMat(tex, color = '#c9b8a2') {
  return new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, color, roughness: 0.9 });
}

// Rope tube along a list of points
function rope(points, radius, mat) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const m = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, points.length * 4), radius, 6, false), mat);
  m.castShadow = true;
  return m;
}

// Narrow rope suspension bridge over the gorge
function buildRopeBridge(tex) {
  const group = new THREE.Group();
  const deck = new THREE.Group();
  const [a, b] = track.bridgeRange;
  const BH = INFO.bridgeHalf ?? HW;
  const r = rng(91);
  const woods = ['#a6784a', '#9a6c42', '#b08352', '#8d623b', '#7d5634'];
  const planks = [], beams = [];
  const P = (k, lat, dy) => [M.px[k] + M.rx[k] * lat, M.py[k] + dy, M.pz[k] + M.rz[k] * lat];
  for (let k = a - 3; k <= b + 3; k++) {
    const yaw = Math.atan2(M.tx[k], M.tz[k]);
    planks.push({ x: M.px[k], y: M.py[k] - 0.12, z: M.pz[k], ry: yaw + (r() - 0.5) * 0.03, sx: 2 * BH + 1.4, sy: 0.22, sz: 0.62 + r() * 0.1, color: new THREE.Color(woods[Math.floor(r() * woods.length)]) });
  }
  for (let k = a - 3; k < b + 3; k += 4) {
    const k2 = Math.min(b + 3, k + 4);
    for (const s of [-1, 1]) beams.push(beamTo(P(k, s * (BH + 0.5), -0.4), P(k2, s * (BH + 0.5), -0.4), 0.35, 0.4));
  }
  const box = new THREE.BoxGeometry(1, 1, 1);
  deck.add(instanced(box, new THREE.MeshStandardMaterial({ map: tex.wood, normalMap: tex.woodN, roughness: 0.85 }), planks));
  deck.add(instanced(box, woodMat(tex, '#8f7a64'), beams));
  group.add(deck);
  // towers at each end and the sagging main cables
  const ropeMat = new THREE.MeshStandardMaterial({ color: '#b89766', roughness: 1 });
  const towerMat = new THREE.MeshStandardMaterial({ map: tex.bark, normalMap: tex.barkN, color: '#b39a80', roughness: 0.95 });
  const ends = [a - 6, b + 6];
  const towerTop = 11;
  for (const k of ends) {
    for (const s of [-1, 1]) {
      const base = P(k, s * (BH + 1.6), -6);
      base[1] = Math.min(base[1], terrainAt(base[0], base[2]) - 1);
      const top = P(k, s * (BH + 1.3), towerTop);
      const t = new THREE.Mesh(box, towerMat);
      Object.assign(t.position, { x: (base[0] + top[0]) / 2, y: (base[1] + top[1]) / 2, z: (base[2] + top[2]) / 2 });
      t.scale.set(0.9, top[1] - base[1], 0.9);
      t.castShadow = true;
      group.add(t);
    }
    const beam = beamTo(P(k, -BH - 1.8, towerTop - 0.6), P(k, BH + 1.8, towerTop - 0.6), 0.7, 0.7);
    const bm = new THREE.Mesh(box, towerMat);
    setMeshFrom(bm, beam);
    group.add(bm);
  }
  for (const s of [-1, 1]) {
    const pts = [];
    const hangers = [];
    const n = 24;
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const k = Math.round(ends[0] + (ends[1] - ends[0]) * f);
      const sag = (towerTop - 1.6) * (1 - Math.pow(2 * f - 1, 2));
      pts.push(P(k, s * (BH + 1.3), towerTop - 0.4 - sag));
      if (i > 0 && i < n && i % 2 === 0) hangers.push([P(k, s * (BH + 1.3), towerTop - 0.4 - sag), P(k, s * (BH + 0.6), 1.2)]);
    }
    group.add(rope(pts, 0.11, ropeMat));
    for (const [p, q] of hangers) group.add(rope([p, q], 0.04, ropeMat));
    // hand ropes along the deck
    for (const hgt of [0.6, 1.15]) {
      const hp = [];
      for (let k = a - 3; k <= b + 3; k += 6) hp.push(P(k, s * (BH + 0.6), hgt + Math.sin(k * 0.21) * 0.04));
      deck.add(rope(hp, 0.05, ropeMat));
    }
    const posts = [];
    for (let k = a - 3; k <= b + 3; k += 6) posts.push(beamTo(P(k, s * (BH + 0.6), -0.3), P(k, s * (BH + 0.6), 1.3), 0.18, 0.18));
    deck.add(instanced(box, woodMat(tex, '#8f7a64'), posts));
  }
  return { group, deck };
}

function setMeshFrom(mesh, o) {
  mesh.position.set(o.x, o.y, o.z);
  mesh.rotation.set(o.rx || 0, o.ry || 0, o.rz || 0, 'YXZ');
  mesh.scale.set(o.sx ?? 1, o.sy ?? 1, o.sz ?? 1);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
}

// Avalanche shed: a wooden roof over the road with gaps that let light through
function buildShed(tex) {
  const group = new THREE.Group();
  const [a, b] = track.tunnelRange;
  const mid = Math.round((a + b) / 2);
  // which side is uphill?
  const up = natural(M.px[mid] + M.rx[mid] * 30, M.pz[mid] + M.rz[mid] * 30) > natural(M.px[mid] - M.rx[mid] * 30, M.pz[mid] - M.rz[mid] * 30) ? 1 : -1;
  const W = HW + 1.4;
  const P = (k, lat, dy) => [M.px[k] + M.rx[k] * lat, M.py[k] + dy, M.pz[k] + M.rz[k] * lat];
  const posts = [], beams = [], boards = [], snowBoards = [], wall = [];
  const STEP = Math.round(4 / M.spacing);
  for (let k = a; k <= b; k += STEP) {
    const k2 = Math.min(b, k + STEP);
    const hUp = 7.4, hDown = 6.4;
    for (const s of [-1, 1]) posts.push(beamTo(P(k, s * W, 0), P(k, s * W, s === up ? hUp : hDown), 0.45, 0.45));
    beams.push(beamTo(P(k, -W - 1, up < 0 ? hUp + 0.2 : hDown + 0.2), P(k, W + 1, up > 0 ? hUp + 0.2 : hDown + 0.2), 0.4, 0.5));
    if (k2 > k) {
      // boards along the roof with gaps between them
      for (let lat = -W - 0.8; lat <= W + 0.8; lat += 1.7) {
        const f = (lat * up + W) / (2 * W);
        const y = hDown + 0.5 + (hUp - hDown) * Math.max(0, Math.min(1, f));
        boards.push(beamTo(P(k, lat, y), P(k2, lat, y), 0.95, 0.12));
        snowBoards.push(beamTo(P(k, lat, y + 0.15), P(k2, lat, y + 0.15), 0.9, 0.18));
      }
      // solid plank wall on the uphill side
      wall.push(beamTo(P(k, up * (W + 0.3), hUp / 2), P(k2, up * (W + 0.3), hUp / 2), 0.3, hUp));
    }
  }
  const box = new THREE.BoxGeometry(1, 1, 1);
  const wm = woodMat(tex, '#b39c80');
  group.add(instanced(box, wm, posts));
  group.add(instanced(box, wm, beams));
  group.add(instanced(box, wm, boards));
  group.add(instanced(box, woodMat(tex, '#8d7a62'), wall));
  group.add(instanced(box, new THREE.MeshStandardMaterial({ color: '#f4f7fb', roughness: 0.85 }), snowBoards));
  return group;
}

// The sawmill the shortcut runs through, with a water wheel, saws and crates
function buildMill(tex, obstacles, r) {
  const g = new THREE.Group();
  const [a, b] = millRange();
  const mid = Math.floor((a + b) / 2);
  // line the building up with the road: from one door to the other
  const yaw = Math.atan2(SC.px[b] - SC.px[a], SC.pz[b] - SC.pz[a]);
  const L = Math.hypot(SC.px[b] - SC.px[a], SC.pz[b] - SC.pz[a]);
  const lim = INFO.shortcut.limit;
  const W = 2 * (lim + 1.1);
  const H = 8;
  const y0 = SC.py[mid];
  g.position.set((SC.px[a] + SC.px[b]) / 2, y0, (SC.pz[a] + SC.pz[b]) / 2);
  g.rotation.y = yaw;
  const siding = new THREE.MeshStandardMaterial({ map: tex.siding, roughness: 0.85, color: '#9a7a6a' });
  const roofM = new THREE.MeshStandardMaterial({ map: tex.shingles, normalMap: tex.shinglesN, roughness: 0.9 });
  const snowM = new THREE.MeshStandardMaterial({ color: '#f4f7fb', roughness: 0.85 });
  const dark = new THREE.MeshStandardMaterial({ color: '#2f241d', roughness: 0.9 });
  const steel = new THREE.MeshStandardMaterial({ color: '#cfd3d8', metalness: 0.9, roughness: 0.3 });
  const glow = new THREE.MeshStandardMaterial({ color: '#ffe3a1', emissive: '#ffbf5e', emissiveIntensity: 1.6 });
  const add = (geo, m, x, y, z, ry = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.rotation.y = ry; o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  // long side walls with glowing windows
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.4, H, L), siding, s * W / 2, H / 2, 0);
    for (let z = -L / 2 + 4; z < L / 2 - 3; z += 6) add(new THREE.BoxGeometry(0.2, 1.4, 2), glow, s * (W / 2 + 0.12), 4.6, z);
  }
  // end walls above / beside big open doorways
  for (const e of [-1, 1]) {
    add(new THREE.BoxGeometry(W, 2.6, 0.4), siding, 0, H - 1.3, e * L / 2);
    for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.9, H, 0.6), dark, s * (W / 2 - 0.45), H / 2, e * L / 2);
  }
  // roof and snow
  const pitch = 0.42, half = W / 2 + 1, panel = half / Math.cos(pitch);
  for (const s of [-1, 1]) {
    const p = add(new THREE.BoxGeometry(panel, 0.3, L + 2), roofM, s * half / 2, H + Math.tan(pitch) * half / 2, 0);
    p.rotation.z = -s * pitch;
    const sn = add(new THREE.BoxGeometry(panel * 0.96, 0.25, L + 1.6), snowM, s * half / 2, H + Math.tan(pitch) * half / 2 + 0.25, 0);
    sn.rotation.z = -s * pitch;
  }
  // chimney with smoke
  add(new THREE.BoxGeometry(1.2, 4, 1.2), new THREE.MeshStandardMaterial({ map: tex.rock, color: '#9c958b' }), W / 4, H + 3, -L / 4);
  // inside: saw benches with spinning blades, hanging lamps
  const blades = [];
  for (let z = -L / 2 + 6; z < L / 2 - 5; z += 9) {
    for (const s of [-1, 1]) {
      add(new THREE.BoxGeometry(1.6, 1, 4), woodMat(tex, '#8d7258'), s * (W / 2 - 1.2), 0.5, z);
      const blade = add(new THREE.CylinderGeometry(0.9, 0.9, 0.06, 28), steel, s * (W / 2 - 1.2), 1.4, z);
      blade.rotation.order = 'ZYX'; // spin about its own axis, then stand it upright
      blade.rotation.z = Math.PI / 2;
      blades.push(blade);
    }
    add(new THREE.BoxGeometry(0.4, 0.2, 0.4), glow, 0, H - 1.6, z);
  }
  // water wheel on the side facing the pond
  const pond = INFO.pond;
  const sideToPond = pond ? Math.sign((pond.x - SC.px[mid]) * Math.cos(yaw) - (pond.z - SC.pz[mid]) * Math.sin(yaw)) || 1 : 1;
  const wheel = new THREE.Group();
  wheel.position.set(sideToPond * (W / 2 + 1.4), 3.8, 0);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(3.6, 0.18, 6, 24), woodMat(tex, '#7d6248'));
  rim.rotation.y = Math.PI / 2;
  wheel.add(rim);
  for (let i = 0; i < 12; i++) {
    const paddle = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.12, 1.2), woodMat(tex, '#8d7258'));
    const ang = (i / 12) * Math.PI * 2;
    paddle.position.set(0, Math.sin(ang) * 3.6, Math.cos(ang) * 3.6);
    paddle.rotation.x = -ang;
    wheel.add(paddle);
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 3.6), woodMat(tex, '#7d6248'));
    spoke.position.set(0, Math.sin(ang) * 1.8, Math.cos(ang) * 1.8);
    spoke.rotation.x = -ang;
    wheel.add(spoke);
  }
  wheel.traverse((o) => { o.castShadow = true; });
  g.add(wheel);
  g.updateMatrixWorld(true);
  const toWorld = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(g.matrixWorld);
  // solid walls for the physics (circles along both side walls)
  for (let z = -L / 2; z <= L / 2; z += 1.4) {
    for (const s of [-1, 1]) {
      const p = toWorld(s * (W / 2), 0, z);
      obstacles.add({ x: p.x, z: p.z, r: 0.6, breakable: false, kind: 'wall' });
    }
  }
  // crates on the floor: smash them, or weave between them
  const crates = [];
  const crateList = [];
  let ci = 0;
  for (let z = -L / 2 + 5; z < L / 2 - 4; z += 4.5) {
    const lat = (r() < 0.5 ? -1 : 1) * (1 + r() * (lim - 2));
    const p = toWorld(lat, 0, z);
    const s = 1.1 + r() * 0.4;
    crateList.push({ x: p.x, y: y0 + s / 2, z: p.z, s, ry: yaw + r() * 0.6 });
    crates.push(obstacles.add({ x: p.x, z: p.z, r: 0.75 * s, breakable: true, slow: 0.84, kind: 'crate', debris: 'crate', broken: false, inst: ci++ }));
  }
  const crateTex = tex.wood.clone();
  crateTex.repeat.set(1, 1);
  crateTex.needsUpdate = true;
  const crateMesh = instanced(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: crateTex, color: '#d6b98f', roughness: 0.85 }), crateList);
  for (const c of crates) c.mesh = crateMesh;
  const chimneyTop = toWorld(W / 4, H + 5.2, -L / 4);
  return { group: g, wheel, blades, chimneyTop, crateMesh };
}

// Log flume along the first straight, with logs floating down it
function buildFlume(tex) {
  const group = new THREE.Group();
  const k0 = M.indexAtU(0.6), k1 = M.indexAtU(2.75);
  const lat = -(FENCE + 9);
  const pts = [];
  const steps = Math.floor((((k1 - k0) % M.N) + M.N) % M.N / 6);
  for (let s = 0; s <= steps; s++) {
    const k = M.wrap(k0 + s * 6);
    const x = M.px[k] + M.rx[k] * lat, z = M.pz[k] + M.rz[k] * lat;
    pts.push({ x, z, y: Math.max(M.py[k], terrainAt(x, z)) + 2.8, yaw: Math.atan2(M.tx[k], M.tz[k]) });
  }
  const trough = [], legs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i], q = pts[i + 1];
    trough.push(beamTo([p.x, p.y, p.z], [q.x, q.y, q.z], 2.2, 0.25));
    for (const s of [-1, 1]) {
      const ox = Math.cos(p.yaw) * 1.1 * s, oz = -Math.sin(p.yaw) * 1.1 * s;
      trough.push(beamTo([p.x + ox, p.y + 0.5, p.z + oz], [q.x + ox, q.y + 0.5, q.z + oz], 0.2, 1.0));
      if (i % 2 === 0) legs.push(beamTo([p.x + ox, p.y, p.z + oz], [p.x + ox * 1.6, terrainAt(p.x + ox * 1.6, p.z + oz * 1.6) - 0.3, p.z + oz * 1.6], 0.3, 0.3));
    }
  }
  const box = new THREE.BoxGeometry(1, 1, 1);
  group.add(instanced(box, woodMat(tex, '#b39c80'), trough));
  group.add(instanced(box, woodMat(tex, '#8d7a62'), legs));
  // water in the trough
  const water = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i], q = pts[i + 1];
    water.push(beamTo([p.x, p.y + 0.3, p.z], [q.x, q.y + 0.3, q.z], 1.9, 0.1));
  }
  group.add(instanced(box, new THREE.MeshStandardMaterial({ color: '#4d8fa6', roughness: 0.1, metalness: 0.1, emissive: '#10303a' }), water, { cast: false }));
  // floating logs
  const logGeo = new THREE.CylinderGeometry(0.4, 0.4, 3, 10).rotateX(Math.PI / 2);
  const logs = new THREE.InstancedMesh(logGeo, new THREE.MeshStandardMaterial({ map: tex.bark, normalMap: tex.barkN, roughness: 0.95 }), 7);
  logs.castShadow = true;
  logs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(logs);
  return { group, pts, logs };
}

// Lumber yard by the start: stacks of cut logs (solid) and a little shed
function buildLumberYard(tex, obstacles, r) {
  const group = new THREE.Group();
  const logs = [];
  const s0 = track.startIdx;
  const spots = [];
  for (const du of [-90, -45, 0, 40, 85]) {
    for (const side of [-1, 1]) {
      if (r() < 0.25) continue;
      const k = M.wrap(s0 + Math.round(du / M.spacing));
      const lat = side * (FENCE + 7 + r() * 10);
      if (side < 0 && du > -20) continue; // keep the flume side clear
      spots.push({ x: M.px[k] + M.rx[k] * lat, z: M.pz[k] + M.rz[k] * lat, yaw: Math.atan2(M.tx[k], M.tz[k]) });
    }
  }
  for (const sp of spots) {
    const y = terrainAt(sp.x, sp.z);
    const fx = Math.sin(sp.yaw), fz = Math.cos(sp.yaw);
    for (let row = 0; row < 4; row++) {
      for (let n = 0; n < 6 - row; n++) {
        const off = (n - (5 - row) / 2) * 0.9;
        logs.push({ x: sp.x + Math.cos(sp.yaw) * off, y: y + 0.45 + row * 0.78, z: sp.z - Math.sin(sp.yaw) * off, ry: sp.yaw, s: 1 });
      }
    }
    obstacles.add({ x: sp.x, z: sp.z, r: 3.4, breakable: false, kind: 'logs' });
    obstacles.add({ x: sp.x + fx * 3, z: sp.z + fz * 3, r: 3, breakable: false, kind: 'logs' });
    obstacles.add({ x: sp.x - fx * 3, z: sp.z - fz * 3, r: 3, breakable: false, kind: 'logs' });
  }
  const logGeo = new THREE.CylinderGeometry(0.42, 0.42, 9, 10).rotateX(Math.PI / 2);
  group.add(instanced(logGeo, new THREE.MeshStandardMaterial({ map: tex.bark, normalMap: tex.barkN, roughness: 0.95 }), logs));
  // snow on top of the stacks
  const caps = spots.map((sp) => ({ x: sp.x, y: terrainAt(sp.x, sp.z) + 3.35, z: sp.z, ry: sp.yaw, sx: 1.6, sy: 0.25, sz: 8.6 }));
  group.add(instanced(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#f4f7fb', roughness: 0.85 }), caps));
  return { group, spots };
}

// Breakable log piles at the final chicane
function buildChicanePiles(tex, obstacles) {
  const list = [];
  const piles = [];
  for (const u of INFO.chicanePiles || []) {
    const k = M.indexAtU(u);
    const inside = CURV[k] > 0 ? -1 : 1;
    const lat = clampLat(k, inside * (HW + 2.6));
    const x = M.px[k] + M.rx[k] * lat, z = M.pz[k] + M.rz[k] * lat, y = M.py[k];
    const yaw = Math.atan2(M.tx[k], M.tz[k]);
    const idxs = [];
    for (let row = 0; row < 3; row++) {
      for (let n = 0; n < 3 - row; n++) {
        const off = (n - (2 - row) / 2) * 0.85;
        idxs.push(list.length);
        list.push({ x: x + Math.cos(yaw) * off, y: y + 0.42 + row * 0.74, z: z - Math.sin(yaw) * off, ry: yaw, s: 1 });
      }
    }
    piles.push({ x, z, idxs });
  }
  const logGeo = new THREE.CylinderGeometry(0.4, 0.4, 4.5, 10).rotateX(Math.PI / 2);
  const mesh = instanced(logGeo, new THREE.MeshStandardMaterial({ map: getTextures().bark, normalMap: getTextures().barkN, roughness: 0.95 }), list);
  for (const p of piles) {
    obstacles.add({ x: p.x, z: p.z, r: 2.2, breakable: true, slow: 0.7, kind: 'pile', debris: 'fence', broken: false, mesh, idxs: p.idxs });
  }
  return mesh;
}

// Frozen lake: an ice sheet with snow drifts and orange marker poles along the route
function buildIce(tex, r) {
  const group = new THREE.Group();
  const L = INFO.lake;
  const geo = new THREE.CircleGeometry(1, 72).rotateX(-Math.PI / 2);
  geo.scale(L.rx * 1.08, 1, L.rz * 1.08);
  const n = tex.water.clone();
  n.wrapS = n.wrapT = THREE.RepeatWrapping;
  n.repeat.set(0.02, 0.02);
  n.needsUpdate = true;
  const ice = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({
    color: '#bcd6e4', roughness: 0.12, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04, normalMap: n, normalScale: new THREE.Vector2(0.15, 0.15), transparent: true, opacity: 0.93,
  }));
  ice.position.set(L.x, L.y, L.z);
  ice.receiveShadow = true;
  group.add(ice);
  // drifts of snow on the ice
  const drifts = [];
  for (let i = 0; i < 60; i++) {
    const a = r() * Math.PI * 2, e = Math.sqrt(r()) * 0.95;
    const x = L.x + Math.cos(a) * L.rx * e, z = L.z + Math.sin(a) * L.rz * e;
    const t = nearTrack(x, z, 2);
    if (t && t.d < HW + 2) continue;
    drifts.push({ x, y: L.y + 0.02, z, sx: 3 + r() * 8, sy: 0.25 + r() * 0.3, sz: 2 + r() * 5, ry: r() * 3 });
  }
  group.add(instanced(blob(1, 2, 0.3, 5), new THREE.MeshStandardMaterial({ color: '#f2f5f9', roughness: 0.9 }), drifts, { cast: false }));
  // marker poles along the icy route
  const poles = [];
  for (let k = 0; k < M.N; k += Math.round(18 / M.spacing)) {
    if (track.zoneSurf[k] !== 'ice') continue;
    for (const s of [-1, 1]) poles.push({ x: M.px[k] + M.rx[k] * s * (HW + 1.5), y: M.py[k] + 0.9, z: M.pz[k] + M.rz[k] * s * (HW + 1.5) });
  }
  const poleGeo = new THREE.CylinderGeometry(0.07, 0.07, 1.8, 6);
  group.add(instanced(poleGeo, new THREE.MeshStandardMaterial({ color: '#ff7a1a', emissive: '#7a2a00', emissiveIntensity: 0.4, roughness: 0.5 }), poles));
  return group;
}

// Gently falling snow around the camera
class Snowfall {
  constructor(scene, count) {
    this.count = count;
    this.box = { w: 140, h: 60 };
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * this.box.w;
      pos[i * 3 + 1] = Math.random() * this.box.h;
      pos[i * 3 + 2] = (Math.random() - 0.5) * this.box.w;
    }
    this.speed = new Float32Array(count).map(() => 1.8 + Math.random() * 1.6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ color: '#ffffff', size: 0.22, map: getTextures().glow, transparent: true, depthWrite: false, opacity: 0.9 }));
    this.points.frustumCulled = false;
    this.pos = pos;
    this.geo = g;
    scene.add(this.points);
  }
  update(dt, time, c) {
    const p = this.pos, hw = this.box.w / 2;
    for (let i = 0; i < this.count; i++) {
      let x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      y -= this.speed[i] * dt;
      x += Math.sin(time * 0.7 + i) * 0.4 * dt + 0.6 * dt;
      z += Math.cos(time * 0.5 + i * 1.3) * 0.3 * dt;
      // keep flakes in a box that follows the camera
      if (y < c.y - 12) y += this.box.h;
      if (y > c.y + this.box.h - 12) y -= this.box.h;
      if (x < c.x - hw) x += this.box.w; else if (x > c.x + hw) x -= this.box.w;
      if (z < c.z - hw) z += this.box.w; else if (z > c.z + hw) z -= this.box.w;
      p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z;
    }
    this.geo.attributes.position.needsUpdate = true;
  }
}

// ------------------------------------------------------------------
// Main entry: build the world for one track
// ------------------------------------------------------------------
export function buildWorld(renderer, quality = 'high', trackId = 'pines', style = 'lowpoly') {
  LOWPOLY = style !== 'detailed';
  TERR = null;
  ROAD_SNOW = null;
  bindTrack(getTrack(trackId));
  const r = rng(1234567);
  const tex = LOWPOLY ? flatTextures() : getTextures();
  // sky and light for the theme
  if (SNOW) {
    SKY.top.set('#3a3f7d'); SKY.horizon.set('#f0a272'); SKY.sunDir.set(-0.62, 0.17, 0.42).normalize();
  } else if (DESERT) {
    SKY.top.set('#2f7fd0'); SKY.horizon.set('#f4d9b0'); SKY.sunDir.set(0.35, 0.75, -0.3).normalize();
  } else if (LOWPOLY) {
    SKY.top.set('#3f8fd9'); SKY.horizon.set('#cfe7f5'); SKY.sunDir.set(0.45, 0.62, 0.35).normalize();
  } else {
    SKY.top.set('#3d7fc4'); SKY.horizon.set('#cfe0ea'); SKY.sunDir.set(0.5, 0.55, 0.32).normalize();
  }
  const scene = new THREE.Scene();
  scene.background = SKY.horizon.clone();
  scene.fog = new THREE.FogExp2(SKY.horizon.clone(), SNOW ? 0.0016 : DESERT ? 0.0009 : LOWPOLY ? 0.001 : 0.0012);

  const hemi = SNOW ? new THREE.HemisphereLight('#a9b4dc', '#e9dcd6', 1.0)
    : DESERT ? new THREE.HemisphereLight('#fff0d8', '#a8653c', 1.15)
    : LOWPOLY ? new THREE.HemisphereLight('#d6ecff', '#5f7d3c', 1.25)
      : new THREE.HemisphereLight('#cfe3f7', '#5d6b3c', 0.85);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(SNOW ? '#ffb27a' : DESERT ? '#fff2da' : LOWPOLY ? '#fff0d4' : '#fff1da', SNOW ? 2.5 : DESERT ? 2.9 : LOWPOLY ? 2.7 : 3.1);
  sun.castShadow = true;
  const sz = quality === 'low' ? 1024 : quality === 'medium' ? 2048 : 4096;
  sun.shadow.mapSize.set(sz, sz);
  const sc = sun.shadow.camera;
  sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90; sc.near = 1; sc.far = 800;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.35;
  scene.add(sun);
  scene.add(sun.target);

  scene.add(buildSky());

  // environment map for reflections on paint, glass, water and ice
  const pm = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(buildSky());
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: SNOW ? '#d9d6de' : DESERT ? '#b9774a' : '#4a603a' }));
  ground.position.y = -30;
  envScene.add(ground);
  scene.environment = pm.fromScene(envScene, 0.03, 0.1, 6000).texture;
  scene.environmentIntensity = 0.7;
  pm.dispose();

  const obstacles = new Obstacles();
  const avoid = [
    { x: M.px[track.startIdx], z: M.pz[track.startIdx], r: 26 },
    { x: PODIUM.x, z: PODIUM.z, r: 16 },
    { x: PODIUM.x, z: PODIUM.z + 16, r: 10 },
  ];
  if (INFO.cabin) avoid.push({ x: INFO.cabin.x, z: INFO.cabin.z, r: 16 });

  scene.add(buildTerrain(r, tex));
  scene.add(buildRoad(tex));
  const fences = buildFences(tex, obstacles);
  scene.add(fences.postMesh, fences.railMesh);
  let ropeBridge = null;
  if (INFO.bridgeStyle === 'rope') { ropeBridge = buildRopeBridge(tex); scene.add(ropeBridge.group); }
  else scene.add(buildTrestle(tex));
  if (INFO.tunnelStyle === 'shed') scene.add(buildShed(tex));
  else scene.add(buildTunnel(tex));
  scene.add(buildRamps(tex));
  const pads = buildPads();
  scene.add(pads.group);
  const boxes = buildItemBoxes();
  scene.add(boxes.group);
  const gantry = buildGantry(tex);
  scene.add(gantry.group);

  // buildings and props
  let cabin = null, dock = null, mill = null, flume = null, piles = null;
  if (SNOW) {
    mill = buildMill(tex, obstacles, r);
    scene.add(mill.group);
    avoid.push({ x: mill.group.position.x, z: mill.group.position.z, r: 30 });
    flume = buildFlume(tex);
    scene.add(flume.group);
    for (const p of flume.pts) avoid.push({ x: p.x, z: p.z, r: 6 });
    const yard = buildLumberYard(tex, obstacles, r);
    scene.add(yard.group);
    for (const sp of yard.spots) avoid.push({ x: sp.x, z: sp.z, r: 9 });
    piles = buildChicanePiles(tex, obstacles);
    scene.add(piles);
    if (INFO.lake?.frozen) scene.add(buildIce(tex, r));
    cabin = { chimneyTop: mill.chimneyTop };
  } else {
    const c = buildCabin(tex);
    scene.add(c.group);
    cabin = c;
    dock = buildDock(tex);
    scene.add(dock.group);
  }
  const veg = buildVegetation(r, avoid, tex, obstacles);
  scene.add(veg.group);
  if (!SNOW && LOWPOLY) {
    scene.add(buildTufts(r, quality === 'low' ? 4000 : 9000));
  } else if (!SNOW) {
    const grassCount = quality === 'low' ? 25000 : quality === 'medium' ? 60000 : 110000;
    scene.add(buildGrass(r, grassCount));
  }
  scene.add(buildShoreRocks(r, tex));
  const water = buildWater(tex);
  scene.add(water.mesh);
  const clouds = buildClouds(r, tex);
  scene.add(clouds);
  scene.add(buildFarMountains(r));
  const snowfall = SNOW ? new Snowfall(scene, quality === 'low' ? 1500 : 4000) : null;

  // the low-poly look: flat, faceted lighting on every solid surface
  if (LOWPOLY) {
    scene.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (m.isMeshStandardMaterial && !m.flatShading) { m.flatShading = true; m.needsUpdate = true; }
      }
    });
  }

  // hide / show breakable things
  const hideInst = (mesh, i) => { mesh.setMatrixAt(i, ZERO); mesh.instanceMatrix.needsUpdate = true; };
  const showInst = (mesh, i) => { setInst(mesh, i, mesh.userData.list[i]); mesh.instanceMatrix.needsUpdate = true; };
  const flumeM = new THREE.Matrix4(), flumeQ = new THREE.Quaternion(), flumeP = new THREE.Vector3(), flumeS = new THREE.Vector3(1, 1, 1), yAxis = new THREE.Vector3(0, 1, 0);

  // rain, snow, fog and night (off until a race asks for them)
  const weatherFx = createWeatherFx({ scene, sun, hemi, sky: SKY, clouds });

  const world = {
    setWeather(id) { weatherFx.setWeather(id); },
    get weather() { return weatherFx.current; },
    trackId: INFO.id, style: LOWPOLY ? 'lowpoly' : 'detailed', track,
    scene, sun, hemi, boxes, gantry, cabin, obstacles, heightAt, surfaceAt,
    obstaclesNear: (x, z) => obstacles.near(x, z),
    // Break an obstacle (fence section, bush, rock, crate, log pile). Returns debris info.
    breakObstacle(o) {
      if (o.kind === 'fence') {
        const seg = fences.segments[o.seg];
        if (!seg || seg.broken) return null;
        seg.broken = true;
        for (const ob of seg.obs) ob.broken = true;
        for (const ri of seg.rails) hideInst(fences.railMesh, ri);
        hideInst(fences.postMesh, seg.post);
        return { kind: 'fence', x: o.x, z: o.z };
      }
      o.broken = true;
      if (o.kind === 'bush') { hideInst(veg.bushMesh, o.idx); return { kind: 'bush', x: o.x, z: o.z }; }
      if (o.kind === 'rock') { hideInst(veg.rockMesh, o.idx); return { kind: 'rock', x: o.x, z: o.z }; }
      if (o.kind === 'crate') { hideInst(o.mesh, o.inst); return { kind: 'crate', x: o.x, z: o.z }; }
      if (o.kind === 'pile') { for (const i of o.idxs) hideInst(o.mesh, i); return { kind: 'fence', x: o.x, z: o.z }; }
      return null;
    },
    resetBreakables() {
      for (const seg of fences.segments) {
        if (!seg.broken) continue;
        seg.broken = false;
        for (const ob of seg.obs) ob.broken = false;
        for (const ri of seg.rails) showInst(fences.railMesh, ri);
        showInst(fences.postMesh, seg.post);
      }
      for (const o of obstacles.all) {
        if (!o.broken) continue;
        o.broken = false;
        if (o.kind === 'bush') showInst(veg.bushMesh, o.idx);
        if (o.kind === 'rock') showInst(veg.rockMesh, o.idx);
        if (o.kind === 'crate') showInst(o.mesh, o.inst);
        if (o.kind === 'pile') for (const i of o.idxs) showInst(o.mesh, i);
      }
    },
    setBoxesVisible(v) { boxes.group.visible = v; },
    setBoxActive(id, active) {
      const m = boxes.meshes[id];
      if (!m) return;
      if (active && !m.userData.active) m.userData.scale = 0.01;
      m.userData.active = active;
    },
    resetBoxes() { for (const m of boxes.meshes) { m.userData.active = true; m.userData.scale = 1; m.visible = true; } },
    setStartLights(n) {
      gantry.lights.forEach((mat, i) => {
        if (n === 'go') { mat.color.set('#22ff66'); mat.emissive.set('#22ff55'); }
        else if (i < n) { mat.color.set('#ff3b30'); mat.emissive.set('#ff2a1a'); }
        else { mat.color.set('#331111'); mat.emissive.set('#000000'); }
      });
    },
    update(dt, time, focus, camPos) {
      windUniforms.uTime.value = time;
      weatherFx.update(dt, time, camPos);
      water.normal.offset.set(time * 0.006, time * 0.011);
      pads.tex.offset.y = -time * 1.8;
      pads.lightMat.emissiveIntensity = 0.9 + (Math.sin(time * 8) > 0 ? 0.6 : 0); // the rail lights blink
      if (focus) {
        sun.position.set(focus.x + SKY.sunDir.x * 320, focus.y + SKY.sunDir.y * 320, focus.z + SKY.sunDir.z * 320);
        sun.target.position.set(focus.x, focus.y, focus.z);
      }
      const hue = (time * 0.12) % 1;
      boxes.mat.color.setHSL(hue, 0.75, 0.75);
      boxes.mat.emissive.setHSL((hue + 0.1) % 1, 0.9, 0.4);
      boxes.beamMat.color.setHSL(hue, 0.8, 0.65);
      boxes.ringMat.color.setHSL(hue, 0.8, 0.65);
      for (const m of boxes.meshes) {
        const u = m.userData;
        const target = u.active ? 1 : 0;
        u.scale += (target - u.scale) * Math.min(1, dt * (u.active ? 4 : 14));
        m.visible = u.scale > 0.03;
        m.scale.setScalar(u.scale);
        u.cube.rotation.set(time * 0.8 + u.phase, time * 1.1 + u.phase, 0.4);
        m.position.y = u.base + 0.2 + Math.sin(time * 2 + u.phase) * 0.25;
      }
      for (const c of clouds.children) {
        c.position.x += c.userData.speed * dt;
        if (c.position.x > 1300) c.position.x = -1300;
      }
      if (dock) {
        dock.boat.position.y = -0.25 + Math.sin(time * 1.3) * 0.06;
        dock.boat.rotation.z = Math.sin(time * 0.9) * 0.03;
      }
      if (mill) {
        mill.wheel.rotation.x -= dt * 0.8;
        for (const b of mill.blades) b.rotation.y += dt * 30;
      }
      if (ropeBridge) ropeBridge.deck.position.y = Math.sin(time * 1.4) * 0.05;
      if (flume) {
        // logs float down the flume and loop back to the start
        const n = flume.pts.length - 1;
        for (let i = 0; i < 7; i++) {
          const f = ((time * 0.035 + i / 7) % 1) * n;
          const j = Math.floor(f), t = f - j;
          const p = flume.pts[j], q = flume.pts[Math.min(n, j + 1)];
          flumeP.set(p.x + (q.x - p.x) * t, p.y + 0.55 + (q.y - p.y) * t, p.z + (q.z - p.z) * t);
          flumeQ.setFromAxisAngle(yAxis, Math.atan2(q.x - p.x, q.z - p.z));
          flumeM.compose(flumeP, flumeQ, flumeS);
          flume.logs.setMatrixAt(i, flumeM);
        }
        flume.logs.instanceMatrix.needsUpdate = true;
      }
      if (snowfall && camPos) snowfall.update(dt, time, camPos);
    },
    dispose() {
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      });
      if (scene.environment) scene.environment.dispose();
    },
  };
  return world;
}
